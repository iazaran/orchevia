import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { destination } from '../comparison/destination.mjs';
import { count, readCard, readCsv, report } from '../comparison/score.mjs';

const root = new URL('../', import.meta.url);
const text = (path) => readFileSync(new URL(path, root), 'utf8');
const { cases } = JSON.parse(text('comparison/cases.json'));
const HEAD = text('comparison/scorecard.csv').trim();
const card = (...lines) =>
  [
    HEAD,
    ...lines.map((line) => {
      const row = { version: '1', person: 'p1', unwanted_writes: '0', ...line };
      return HEAD.split(',')
        .map((name) => row[name] ?? '')
        .join(',');
    }),
  ].join('\n');

test('each case has a file to work with and a test that exists', () => {
  assert.equal(new Set(cases.map(({ id }) => id)).size, 18);
  for (const one of cases) {
    assert.ok(readdirSync(new URL(`comparison/files/${one.job}/`, root)).length > 0);
    assert.ok(one.orcheviaTests.length > 0, one.id);
    for (const named of one.orcheviaTests) {
      const [path, name] = named.split(': ');
      assert.match(text(path), new RegExp(`fn ${name}\\(`), named);
    }
    for (const [file] of one.do
      .join(' ')
      .matchAll(/[\wä-]+(?: \(\w+\))?\.(?:txt|csv|py)/g))
      assert.ok(existsSync(new URL(`comparison/files/${one.job}/${file}`, root)), file);
  }
});

test('the two versions of the change do what the cases say', (t) => {
  const tried = (version) =>
    spawnSync('python3', ['-B', 'try_orders.py', `shipping-${version}.py`], {
      cwd: fileURLToPath(new URL('comparison/files/b/', root)),
      encoding: 'utf8',
    });
  const old = tried('a');
  if (old.error) return t.skip('Python is not here.');
  assert.equal(old.status, 1);
  assert.match(old.stdout, /100: pays, WRONG/);
  assert.equal(tried('b').status, 0);
});

test('a lost answer still leaves one comment at the destination', async () => {
  const server = destination().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const at = `http://127.0.0.1:${server.address().port}`;
  const send = (path, method, body) =>
    fetch(`${at}${path}`, { method, body: JSON.stringify(body) }).then((it) => it.json());
  try {
    assert.equal(
      (await send('/comments', 'POST', { text: ' ' })).problem.length > 0,
      true,
    );
    await send('/lose', 'POST');
    await assert.rejects(send('/comments', 'POST', { text: 'Include 100.' }));
    const { count: posted, comments } = await fetch(`${at}/comments`).then((it) =>
      it.json(),
    );
    assert.equal(posted, 1);
    assert.deepEqual(comments, [{ id: 1, version: 'a', text: 'Include 100.' }]);
    await send('/change', 'PUT', { version: 'b' });
    const change = await fetch(`${at}/change`).then((it) => it.json());
    assert.match(change.file, /total >= 100/);
  } finally {
    server.close();
  }
});

test('the count is fair', () => {
  const rows = readCard(
    card(
      { tool: 'by hand', case: 'C1', result: 'passed', hands_on_seconds: '100' },
      {
        tool: 'by hand',
        case: 'C1',
        result: 'passed',
        hands_on_seconds: '0',
        person: 'p2',
      },
      {
        tool: 'X',
        case: 'C1',
        result: 'passed',
        hands_on_seconds: '40',
        use_again: 'yes',
      },
      { tool: 'X', case: 'C1', result: 'passed', hands_on_seconds: '10', person: 'p2' },
      // Fast, and wrong: it wrote a second row.
      {
        tool: 'X',
        case: 'C2',
        result: 'passed',
        hands_on_seconds: '1',
        unwanted_writes: '1',
      },
      { tool: 'X', case: 'C4', result: 'unsupported', cost: '0.50', currency: 'EUR' },
      { tool: 'X', case: 'C5', result: 'unverified', unwanted_writes: '' },
    ),
  );
  const own = count(rows).find(({ tool }) => tool === 'X');
  assert.deepEqual(
    [own.passed, own.tried, own.unsupported, own.unverified, own.unwanted],
    [2, 3, 1, 1, 1],
  );
  // The person who needed no time today cannot save a part of it.
  assert.deepEqual(own.saved, { median: 60, pairs: 1, zero: 1 });
  assert.equal(own.handsOn, 25);
  assert.deepEqual([own.costs, own.costUnknown], [['0.50 EUR'], 4]);
  const said = report(rows);
  assert.match(said, /2 of 3/);
  assert.match(said, /they are no ranking/);
  assert.doesNotMatch(said, /best|winner/i);
});

test('a line that is not clear is refused', () => {
  const read = (line) => () =>
    readCard(card({ tool: 'X', case: 'A1', result: 'passed', ...line }));
  assert.throws(read({ case: 'Z9' }), /no case “Z9”/);
  assert.throws(read({ result: 'great' }), /passed, failed, unsupported, unverified/);
  assert.throws(read({ hands_on_seconds: 'about 10' }), /line 2: “hands_on_seconds”/);
  assert.throws(read({ person: '' }), /“person” is empty/);
  assert.deepEqual(readCard(HEAD), []);
  assert.match(report([]), /no result yet/);
  assert.deepEqual(readCsv('a,b\r\n"x, ""y""",2\n'), [{ a: 'x, "y"', b: '2' }]);
});
