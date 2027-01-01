import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker, { Box } from './receiver.js';

// The same examples as in crates/core/src/receiver/tests.rs. Both sides must work out
// the same words, or no message would arrive.
const KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const DOOR = '5183b90a1c81f63ccda1a1ca9d81be0f';
const VERIFY = '40652f516c144ba2787637d504027bd0';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** What a Durable Object has: a small database, transactions and one alarm. */
function storage() {
  const db = new DatabaseSync(':memory:');
  const alarms = { at: null, set: 0 };
  return {
    alarms,
    sql: {
      exec(question, ...values) {
        const rows = db.prepare(question).all(...values);
        return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() };
      },
    },
    transactionSync(work) {
      db.exec('BEGIN');
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    getAlarm: async () => alarms.at,
    setAlarm: async (at) => {
      alarms.at = at;
      alarms.set += 1;
    },
  };
}

/** A receiver with its box. `wake` is what happens after the box slept. */
function receiver(key = KEY) {
  const kept = storage();
  let box = new Box({ storage: kept });
  const env = {
    KEY: key,
    BOX: {
      idFromName: (name) => name,
      get: (id) => {
        assert.equal(id, 'box');
        return { fetch: (url, init) => box.fetch(new Request(url, init)) };
      },
    },
  };
  const ask = (path, init) =>
    worker.fetch(new Request(`https://receiver.example${path}`, init), env);
  return {
    env,
    kept,
    ask,
    wake: () => (box = new Box({ storage: kept })),
    alarm: async () => {
      kept.alarms.at = null;
      await box.alarm();
    },
    bring: (body, source = 'whatsapp', headers = {}) =>
      ask(`/in/${DOOR}/${source}`, { method: 'POST', body, headers }),
    mine: (path, init) =>
      ask(path, { ...init, headers: { authorization: `Bearer ${KEY}` } }),
    async take(after = 0, limit = 50, source = 'whatsapp') {
      const path = `/take?source=${source}&after=${after}&limit=${limit}`;
      const answer = await this.mine(path);
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.get('cache-control'), 'no-store');
      return answer.json();
    },
    waiting: async function () {
      return (await (await this.mine('/check')).json()).waiting;
    },
  };
}

const bodies = ({ letters }) => letters.map((letter) => letter.body);

/** It says nothing at all but the number. */
async function silent(answer, status) {
  assert.equal(answer.status, status);
  assert.equal(await answer.text(), '');
  assert.equal(answer.headers.get('access-control-allow-origin'), null);
}

test('a message waits until the computer has it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1) });
  const one = receiver();
  await silent(
    await one.bring('\ufeff{"text":"Grüße 👋"}', 'whatsapp', {
      'content-type': 'application/json',
      'x-hub-signature-256': 'sha256=abc',
      authorization: 'Bearer from-microsoft',
      cookie: 'nobody needs this',
    }),
    200,
  );
  await one.bring('second');

  const first = await one.take();
  assert.equal(first.more, false);
  assert.deepEqual(first.letters[0], {
    id: first.letters[0].id,
    at: Date.UTC(2027, 0, 1),
    headers: {
      authorization: 'Bearer from-microsoft',
      'x-hub-signature-256': 'sha256=abc',
      'content-type': 'application/json',
    },
    // Byte for byte, or the signature would not fit.
    body: '\ufeff{"text":"Grüße 👋"}',
  });
  // Until the computer says that it has them, they come again.
  assert.deepEqual(await one.take(), first);
  assert.equal(await one.waiting(), 2);

  assert.deepEqual(bodies(await one.take(first.letters[0].id)), ['second']);
  assert.equal(await one.waiting(), 1);
  assert.deepEqual(await one.take(first.letters[1].id), { letters: [], more: false });
  assert.equal(await one.waiting(), 0);
});

test('each source has its own messages', async () => {
  const one = receiver();
  await one.bring('from Meta');
  await one.bring('from Microsoft', 'teams-2');
  const meta = await one.take();
  assert.deepEqual(bodies(meta), ['from Meta']);
  await one.take(Number.MAX_SAFE_INTEGER);
  assert.deepEqual(bodies(await one.take(0, 50, 'teams-2')), ['from Microsoft']);
  assert.equal(await one.waiting(), 1);
});

test('the ids only go up, after a pause and in a new receiver too', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1) });
  const one = receiver();
  await one.bring('a');
  const [a] = (await one.take()).letters;
  await one.take(a.id);
  one.wake();
  await one.bring('b');
  const [b] = (await one.take(a.id)).letters;
  assert.equal(b.id, a.id + 1);

  // Deleted at Cloudflare and made again: the computer still asks after the old id.
  t.mock.timers.tick(5_000);
  const again = receiver();
  await again.bring('c');
  assert.deepEqual(bodies(await again.take(b.id)), ['c']);
});

test('many messages come in parts', async () => {
  const one = receiver();
  for (let n = 1; n <= 101; n += 1) await one.bring(`${n}`);
  const first = await one.take(0, 100);
  assert.equal(first.letters.length, 100);
  assert.equal(first.more, true);
  const rest = await one.take(first.letters[99].id, 100);
  assert.deepEqual(bodies(rest), ['101']);
  assert.equal(rest.more, false);

  // Large ones too: an answer stays small enough to make. One always comes.
  const large = receiver();
  for (let n = 0; n < 5; n += 1) await large.bring('x'.repeat(256 * 1024));
  const some = await large.take();
  assert.equal(some.letters.length, 3);
  assert.equal(some.more, true);
  assert.equal((await large.take(some.letters[2].id)).letters.length, 2);
});

test('a question that makes no sense deletes nothing', async () => {
  const one = receiver();
  await one.bring('a');
  for (const asked of [
    'source=whatsapp&limit=0',
    'source=whatsapp&limit=101',
    'source=whatsapp&limit=1.5',
    'source=whatsapp&after=-1',
    'source=whatsapp&after=x',
    'source=whatsapp&after=1e300',
    'source=What%20is%20this',
    'after=5',
  ])
    await silent(await one.mine(`/take?${asked}`), 400);
  assert.equal(await one.waiting(), 1);
});

test('a message has at most 256 KB', async () => {
  const one = receiver();
  await silent(await one.bring('x'.repeat(256 * 1024)), 200);
  await silent(await one.bring('x'.repeat(256 * 1024 + 1)), 413);
  // The number of bytes counts, not of letters.
  await silent(await one.bring('ü'.repeat(128 * 1024 + 1)), 413);
  // Said beforehand.
  await silent(
    await one.bring('x', 'whatsapp', { 'content-length': `${256 * 1024 + 1}` }),
    413,
  );
  // Without saying how long it is.
  const body = new ReadableStream({
    start(all) {
      for (let n = 0; n < 300; n += 1) all.enqueue(new Uint8Array(1024));
      all.close();
    },
  });
  await silent(
    await one.ask(`/in/${DOOR}/whatsapp`, { method: 'POST', body, duplex: 'half' }),
    413,
  );
  assert.equal(await one.waiting(), 1);
  await silent(await one.ask(`/in/${DOOR}/whatsapp`, { method: 'POST' }), 200);
});

test('a full box sends the sender away until there is room', async () => {
  const one = receiver();
  const fill = one.kept.sql;
  fill.exec(`INSERT INTO letters
    WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM n WHERE id < 9999)
    SELECT 'whatsapp', id, 0, '{}', '' FROM n`);
  fill.exec('UPDATE state SET waiting = 9999');
  await silent(await one.bring('the last one'), 200);
  await silent(await one.bring('too many'), 503);
  one.wake();
  await silent(await one.bring('too many'), 503);
  await one.take(1);
  await silent(await one.bring('room again'), 200);
});

test('Meta can check the address', async () => {
  const one = receiver();
  const asks = (door, more) =>
    one.ask(`/in/${door}/whatsapp?${new URLSearchParams(more)}`);
  const right = {
    'hub.mode': 'subscribe',
    'hub.verify_token': VERIFY,
    'hub.challenge': '<b>1158201444</b>',
  };
  const answer = await asks(DOOR, right);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(await answer.text(), '<b>1158201444</b>');

  await silent(await asks(DOOR, { ...right, 'hub.verify_token': DOOR }), 403);
  await silent(await asks(DOOR, { ...right, 'hub.mode': 'unsubscribe' }), 403);
  await silent(await asks(DOOR, {}), 403);
  await silent(await asks(VERIFY, right), 404);
});

test('nobody else learns anything', async () => {
  const one = receiver();
  await one.bring('a secret');
  const post = { method: 'POST', body: 'x' };
  for (const [path, init] of [
    ['/'],
    ['/in'],
    ['/in/'],
    [`/in/${DOOR}`, post],
    [`/in/${DOOR}/`, post],
    [`/in/${DOOR}/whatsapp/more`, post],
    [`/in/${DOOR}/WhatsApp`, post],
    [`/in/${DOOR}/${'a'.repeat(41)}`, post],
    [`/in/${DOOR.toUpperCase()}/whatsapp`, post],
    [`/in/${'0'.repeat(32)}/whatsapp`, post],
    [`/in/${DOOR}/whatsapp`, { method: 'PUT', body: 'x' }],
    [`/in/${DOOR}/whatsapp`, { method: 'OPTIONS' }],
    ['/take?source=whatsapp', { method: 'POST' }],
    ['/check', { method: 'DELETE' }],
    ['/put', post],
    ['/check/'],
  ])
    await silent(await one.ask(path, init), 404);

  for (const authorization of [
    undefined,
    '',
    'Bearer ',
    `bearer ${KEY}`,
    `Bearer ${KEY}0`,
    `Bearer ${KEY.slice(1)}`,
    `Bearer ${DOOR}`,
    KEY,
  ])
    for (const path of [
      '/check',
      `/take?source=whatsapp&after=${Number.MAX_SAFE_INTEGER}`,
    ])
      await silent(
        await one.ask(path, { headers: authorization ? { authorization } : {} }),
        401,
      );
  assert.equal(await one.waiting(), 1);
});

test('without a real key it stays shut', async () => {
  for (const key of [undefined, '', 'short', 42]) {
    const one = receiver();
    one.env.KEY = key;
    await silent(
      await one.ask('/check', { headers: { authorization: `Bearer ${key}` } }),
      503,
    );
    await silent(
      await one.ask(`/in/${DOOR}/whatsapp`, { method: 'POST', body: 'x' }),
      503,
    );
  }
});

test('after a problem at Cloudflare the sender tries again', async () => {
  const one = receiver();
  one.env.BOX.get = () => ({
    fetch: () => Promise.reject(new Error('Exceeded allowed rows written')),
  });
  await silent(await one.bring('x'), 503);
  await silent(await one.mine('/check'), 503);
});

test('a message that cannot be kept leaves nothing behind', async () => {
  const one = receiver();
  const { exec } = one.kept.sql;
  one.kept.sql.exec = (question, ...values) => {
    if (question.startsWith('INSERT INTO letters')) throw new Error('SQLITE_FULL');
    return exec(question, ...values);
  };
  await silent(await one.bring('x'), 503);
  one.kept.sql.exec = exec;
  assert.equal(await one.waiting(), 0);
});

test('after seven days a message is deleted, also without a computer', async (t) => {
  const start = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const one = receiver();
  await one.bring('old');
  assert.equal(one.kept.alarms.at, start + 7 * DAY);
  t.mock.timers.tick(10 * 60 * 1000);
  await one.bring('ten minutes later', 'teams');
  t.mock.timers.tick(3 * DAY);
  await one.bring('newer');
  // One alarm for all of them.
  assert.equal(one.kept.alarms.set, 1);

  t.mock.timers.setTime(start + 7 * DAY);
  await one.alarm();
  assert.equal(await one.waiting(), 2);
  assert.deepEqual(bodies(await one.take()), ['newer']);
  // Not again in ten minutes: looking costs something.
  assert.equal(one.kept.alarms.at, start + 7 * DAY + HOUR);

  t.mock.timers.setTime(start + 7 * DAY + HOUR);
  await one.alarm();
  assert.equal(await one.waiting(), 1);
  assert.equal(one.kept.alarms.at, start + 10 * DAY + 10 * 60 * 1000);

  t.mock.timers.setTime(start + 11 * DAY);
  await one.alarm();
  assert.equal(await one.waiting(), 0);
  // Nothing waits, so nothing rings. The next message sets a new one.
  assert.equal(one.kept.alarms.at, null);
  await one.bring('much later');
  assert.equal(one.kept.alarms.at, start + 18 * DAY);
});

test('deploying by hand gives the same Worker as Orchevia makes', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const settings = JSON.parse(
    read('./wrangler.jsonc')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,(\s*[}\]])/g, '$1'),
  );
  const rust = read('../crates/core/src/receiver.rs');
  for (const text of [
    `"${settings.compatibility_date}"`,
    `"${settings.main}"`,
    `"${settings.name}"`,
  ])
    assert.ok(rust.includes(text), text);
  assert.deepEqual(settings.exports, {
    Box: { type: 'durable-object', storage: 'sqlite' },
  });
  // Without bundling the first line stays, and Orchevia knows the script by it.
  assert.equal(settings.no_bundle, true);
  assert.ok(read('./receiver.js').startsWith('// orchevia-receiver:'));
});
