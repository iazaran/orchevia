// orchevia-receiver: the letter box of one Orchevia, in the Cloudflare account of
// its owner. Orchevia knows a receiver by this line, and its own by the last line
// that it adds. So leave both in.
//
// WhatsApp and Microsoft Teams bring messages only to a public address, and a
// computer at home has none. So they bring them here. Each message waits until the
// computer takes it, for seven days at most. Nobody else can read what waits:
// there is one secret, KEY, and only this Worker and the computer have it.
//
//   POST /in/<door>/<source>   a message arrives
//   GET  /in/<door>/<source>   Meta asks once whether this address is the right one
//   GET  /take                 the computer takes what waits (with KEY)
//   GET  /check                the computer asks whether all is well (with KEY)
//
// <door> and the word that Meta sends back are made from KEY (see `word`). Whoever
// knows them can bring a message, but can read nothing. The computer checks the
// signature of every message itself, so this script never sees the keys of Meta or
// Microsoft. Nothing is logged.
//
// What it uses of the free plan, measured with workerd 1.20261217 (December 2026):
//
//                                                rows read   rows written
//   a message arrives                                2             2
//   the computer takes one and then forgets it       6             2
//   the computer looks and nothing is there          3             0
//   the object slept and wakes up                   +1
//   the alarm, set at most once an hour                            1
//
// A look at the time of the alarm is not in these numbers. Each line is also one
// request to the Worker and one to the Durable Object. Free for an account each day:
// 100,000 requests, 5 million rows read and 100,000 rows written. The computer looks
// every 6 seconds for each source, and less often when there are more than three: all
// together ask at most every 2 seconds. That is 43,200 requests and 172,800 rows read
// a day, so 20,000 messages a day still fit.

const LARGEST = 256 * 1024; // bytes of one message
const MOST = 10_000; // messages that wait
const AT_ONCE = 1_000_000; // characters in one answer, so that none gets too big
const HOUR = 60 * 60 * 1000;
const WEEK = 7 * 24 * HOUR;
const SOURCE = /^[a-z0-9-]{1,40}$/;
// What the computer needs to check who sent a message. Nothing else is kept.
const HEADERS = ['authorization', 'x-hub-signature-256', 'content-type'];

export default {
  async fetch(request, env) {
    const key = env.KEY;
    // Without a real secret everybody could work out the words below.
    if (typeof key !== 'string' || key.length < 32) return empty(503);
    try {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/in/')) return await door(request, url, key, env);
      if (request.method !== 'GET') return empty(404);
      if (url.pathname !== '/take' && url.pathname !== '/check') return empty(404);
      const pass = request.headers.get('authorization') ?? '';
      if (!(await same(pass, `Bearer ${key}`))) return empty(401);
      return await box(env).fetch(`https://box${url.pathname}${url.search}`);
    } catch {
      // Such as a used up daily limit. Meta tries again after an error.
      return empty(503);
    }
  },
};

/** What comes from outside: a message, or the one question of Meta. */
async function door(request, url, key, env) {
  const [, , given, source, ...more] = url.pathname.split('/');
  if (more.length > 0 || !SOURCE.test(source ?? '')) return empty(404);
  if (!(await same(given, await word('door', key)))) return empty(404);

  if (request.method === 'GET') {
    const asked = (name) => url.searchParams.get(`hub.${name}`) ?? '';
    const right = await same(asked('verify_token'), await word('verify', key));
    if (asked('mode') !== 'subscribe' || !right) return empty(403);
    return new Response(asked('challenge'), {
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'x-content-type-options': 'nosniff',
      },
    });
  }
  if (request.method !== 'POST') return empty(404);

  const body = await textOf(request);
  if (body === null) return empty(413);
  const headers = {};
  for (const name of HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return box(env).fetch('https://box/put', {
    method: 'POST',
    body: JSON.stringify({ source, headers, body }),
  });
}

/** The content of a request, or null when it is too large. */
async function textOf(request) {
  if (Number(request.headers.get('content-length')) > LARGEST) return null;
  // The signature is over every byte, also over a mark at the start.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let text = '';
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.byteLength;
    if (size > LARGEST) return null;
    text += decoder.decode(part, { stream: true });
  }
  return text + decoder.decode();
}

/** A word that follows from KEY and does not give it away. */
async function word(name, key) {
  const bytes = await digest(`${name}:${key}`);
  return Array.from(bytes.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
}

/** Whether two texts are the same. It takes as long for a near miss as for a far one. */
async function same(one, other) {
  const [a, b] = await Promise.all([digest(one), digest(other)]);
  return a.reduce((different, byte, at) => different | (byte ^ b[at]), 0) === 0;
}

async function digest(text) {
  const bytes = new TextEncoder().encode(text);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

const empty = (status) => new Response(null, { status });
const json = (value) =>
  Response.json(value, { headers: { 'cache-control': 'no-store' } });
const box = (env) => env.BOX.get(env.BOX.idFromName('box'));

/** Keeps what waits. There is one for all sources. Only the code above reaches it. */
export class Box {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    // In the order of the questions, so an empty look reads next to nothing.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS letters (
      source TEXT NOT NULL,
      id INTEGER NOT NULL,
      at INTEGER NOT NULL,
      headers TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (source, id)
    ) WITHOUT ROWID`);
    // One row: the last id, and how many wait. Counting them each time would read
    // them all.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS state (
      one INTEGER PRIMARY KEY,
      last INTEGER NOT NULL,
      waiting INTEGER NOT NULL
    )`);
    // The ids start at the time in milliseconds. So a receiver that was deleted and
    // made again never gives an id that the computer has already taken.
    if (this.state() === undefined)
      this.sql.exec('INSERT INTO state VALUES (1, ?, 0)', Date.now());
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/put') return this.put(await request.json());
    if (url.pathname === '/take') return this.take(url.searchParams);
    return json({ ok: true, version: 1, waiting: this.state().waiting });
  }

  state() {
    return this.sql.exec('SELECT last, waiting FROM state WHERE one = 1').toArray()[0];
  }

  async put({ source, headers, body }) {
    const { last, waiting } = this.state();
    if (waiting >= MOST) return empty(503);
    const at = Date.now();
    this.storage.transactionSync(() => {
      this.sql.exec(
        'UPDATE state SET last = last + 1, waiting = waiting + 1 WHERE one = 1',
      );
      this.sql.exec(
        'INSERT INTO letters (source, id, at, headers, body) VALUES (?, ?, ?, ?, ?)',
        source,
        last + 1,
        at,
        JSON.stringify(headers),
        body,
      );
    });
    // One alarm is enough for all of them.
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(at + WEEK);
    return empty(200);
  }

  /** Forget what the computer has, and give it what came after that. */
  take(asked) {
    const source = asked.get('source') ?? '';
    const after = Number(asked.get('after') ?? 0);
    const limit = Number(asked.get('limit') ?? 50);
    if (
      !SOURCE.test(source) ||
      !Number.isSafeInteger(after) ||
      !Number.isInteger(limit) ||
      after < 0 ||
      limit < 1 ||
      limit > 100
    )
      return empty(400);

    if (after > 0) this.forget('source = ? AND id <= ?', source, after);
    const letters = [];
    let size = 0;
    let more = false;
    const waiting = this.sql.exec(
      'SELECT id, at, headers, body FROM letters WHERE source = ? ORDER BY id LIMIT ?',
      source,
      limit + 1,
    );
    for (const { id, at, headers, body } of waiting) {
      size += body.length;
      if (letters.length === limit || (letters.length > 0 && size > AT_ONCE)) {
        more = true;
        break;
      }
      letters.push({ id, at, headers: JSON.parse(headers), body });
    }
    return json({ letters, more });
  }

  /** Delete the messages that fit, and count them off. */
  forget(which, ...values) {
    this.storage.transactionSync(() => {
      const gone = this.sql
        .exec(`DELETE FROM letters WHERE ${which} RETURNING id`, ...values)
        .toArray().length;
      if (gone > 0)
        this.sql.exec('UPDATE state SET waiting = waiting - ? WHERE one = 1', gone);
    });
  }

  /** After seven days a message is deleted, also when no computer comes any more. */
  async alarm() {
    const now = Date.now();
    this.forget('at <= ?', now - WEEK);
    const { oldest } = this.sql
      .exec('SELECT MIN(at) AS oldest FROM letters')
      .toArray()[0];
    // This looks at all of them, so not more often than once an hour.
    if (oldest !== null) await this.storage.setAlarm(Math.max(oldest + WEEK, now + HOUR));
  }
}
