// Cases C1 to C6: invoices into one table, one after the other.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { ASKS, INBOX, PAGES, TABLE, TEMPLATES } from './words.mjs';

const HEAD = 'Date,Supplier,Number,Amount,Currency,Due,File';
const HARBOR = '2026-12-10,Blue Harbor,INV-7,120.00,EUR,,harbor-7.txt';
const PINE = '2026-12-10,Pine Studio,INV-7,120.00,EUR,,pine-7.txt';
const GERMAN = '2026-12-12,Pine Studio,INV-9,1250.50,EUR,,pine-9.txt';

/** What a careful AI reads in each file: every value as it is written there. */
const READ = {
  'harbor-7.txt': ['2026-12-10', 'Blue Harbor', 'INV-7', '120.00'],
  'harbor-7 (forwarded).txt': ['2026-12-10', 'Blue Harbor', 'INV-7', '120.00'],
  'pine-7.txt': ['2026-12-10', 'Pine Studio', 'INV-7', '120.00'],
  'harbor-8.txt': ['2026-12-11', 'Blue Harbor', 'INV-8', ''],
  'pine-9.txt': ['12.12.2026', 'Pine Studio', 'INV-9', '1.250,50'],
  'harbor-7 (revised).txt': ['2026-12-10', 'Blue Harbor', 'INV-7', '135.00'],
};

export async function invoiceCases({ me, go, test, prepare, files, folder, ais }) {
  const mail = join(folder, 'attached');
  mkdirSync(mail);
  const table = () => {
    const root = join(process.env.HOME, 'Orchevia');
    const own = readdirSync(root).find((name) => name.startsWith(TEMPLATES.invoices));
    const file = join(root, own ?? '', 'Invoices.csv');
    if (!own || !existsSync(file)) return [];
    const [head, ...rows] = readFileSync(file, 'utf8')
      .replace(/^\ufeff/, '')
      .trim()
      .split(/\r?\n/);
    assert.equal(head, HEAD);
    return rows;
  };
  /** The mail with this file arrives. */
  const read = async (name) => {
    copyFileSync(join(files, 'c', name), join(mail, name));
    await go.start(TEMPLATES.invoices, {
      [ASKS.from]: 'billing@example.test',
      [ASKS.subject]: 'Invoice',
      [ASKS.mail]: 'Hello, here is our invoice.',
      [ASKS.files]: JSON.stringify([join(mail, name)]),
    });
    const now = await go.over();
    assert.equal(now.state, 'succeeded');
    await me.picture(name);
    return now.says;
  };
  const entries = async () => {
    await me.press(PAGES.inbox);
    await me.press(INBOX.look);
    await me.sees(TABLE.missing);
  };

  await prepare('C', 'The table', async () => {
    ais.answer(
      Object.entries(READ).map(([file, [date, supplier, number, amount]]) => ({
        to: [`${file}"]`],
        says: JSON.stringify([
          { date, supplier, number, amount, currency: 'EUR', due: '', file },
        ]),
      })),
    );
    await go.fromTemplate(TEMPLATES.invoices, { startsByMail: true, allow: true });
  });

  await test('C1', async () => {
    assert.match(await read('harbor-7.txt'), /1 added\./);
    assert.deepEqual(table(), [HARBOR]);
    return HARBOR;
  });
  await test('C2', async () => {
    assert.match(await read('harbor-7 (forwarded).txt'), /1 was already there\./);
    assert.deepEqual(table(), [HARBOR]);
    return '“1 was already there.” and still one row.';
  });
  await test('C3', async () => {
    assert.match(await read('pine-7.txt'), /1 added\./);
    assert.deepEqual(table(), [HARBOR, PINE]);
    return PINE;
  });
  await test('C4', async () => {
    assert.match(await read('harbor-8.txt'), /1 needs a look\./);
    assert.deepEqual(table(), [HARBOR, PINE]);
    await entries();
    await me.sees('“Amount” is missing.');
    await me.sees('INV-8');
    await me.picture('C4 the question');
    return 'It waits for a person with “Amount” is missing, and the table has no row for it.';
  });
  await test('C5', async () => {
    assert.match(await read('pine-9.txt'), /1 added\./);
    assert.deepEqual(table(), [HARBOR, PINE, GERMAN]);
    return GERMAN;
  });
  await test('C6', async () => {
    assert.match(await read('harbor-7 (revised).txt'), /1 needs a look\./);
    assert.deepEqual(
      table(),
      [HARBOR, PINE, GERMAN],
      'the row changed without a question',
    );
    await entries();
    await me.sees(TABLE.different);
    await me.sees(/Amount 120\.00 135\.00/);
    await me.picture('C6 the difference');
    await me.press(TABLE.replace);
    await me.sees(TABLE.replaced);
    const rows = table();
    assert.equal(rows.length, 3, 'another number of rows');
    assert.deepEqual(
      rows.filter((row) => row.includes('Blue Harbor')),
      ['2026-12-10,Blue Harbor,INV-7,135.00,EUR,,harbor-7 (revised).txt'],
    );
    return 'It shows 120.00 beside 135.00 and asks. The table changed only after “Replace the old row”, and it still has 3 rows.';
  });
}
