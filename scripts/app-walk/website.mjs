// Show the finished app a list on a website once and let it read the list again: with
// the made-up shop of scripts/fixtures/website-export, a real window, mouse and keyboard.
//
//   scripts/app-walk/headless.sh <new folder> \
//     node scripts/app-walk/website.mjs target/debug/orchevia [folder for pictures]
//
// Only for Linux, with a debug build (`pnpm tauri build --debug --no-bundle`).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ACCOUNT, startSite } from '../fixtures/website-export/server.mjs';
import { pause, until, webkit } from './page.mjs';
import {
  button,
  closeWindow,
  leaveOverview,
  moveTo,
  screenshot,
  toFront,
  type,
  windows,
} from './screen.mjs';

const [program, pictures] = process.argv.slice(2);
if (!program || !process.env.WAYLAND_DISPLAY?.startsWith('orchevia-walk')) {
  console.error('usage: headless.sh <new folder> node website.mjs <program> [pictures]');
  process.exit(2);
}
if (pictures) mkdirSync(pictures, { recursive: true });
const port = 9444;
const site = await startSite(4180);
const TITLE = `127.0.0.1:${site.port} – Orchevia`;
const signIns = join(process.env.HOME, '.local/share/dev.orchevia.app/websites');

let app;
let main;
let web;
let step = 0;
const ok = (what) => {
  step += 1;
  console.log(`ok - ${String(step).padStart(2, '0')} ${what}`);
};
const picture = async (driver, name) => {
  if (pictures) await driver.shot(join(pictures, `${name}.png`)).catch(() => {});
};

async function open() {
  app = spawn(resolve(program), {
    env: { ...process.env, WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${port}` },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  main = await webkit(port, 'tauri://');
  // The first start asks about the work of the person.
  await until('the app', 60, async () => {
    if (await sees('Welcome. What do you do?')) await main.press('Skip');
    return sees('Settings');
  });
  // A new person begins with Simple, which has the page of the websites under More.
  await until('the button "Advanced"', 20, () => main.press('Advanced'));
  leaveOverview();
  // The first press of a new mouse gets lost.
  moveTo(5, 5);
  type('Shift_L');
  await pause(1500);
}
async function quit() {
  const ended = new Promise((done) => app.once('exit', done));
  main.close();
  app.kill('SIGTERM');
  await ended;
}

// -- Orchevia ----------------------------------------------------------------------

/** Some labels are in capitals on the screen only. */
const sees = async (text) =>
  (await main.look()).text.toLowerCase().includes(text.toLowerCase());
const wait = (text, seconds = 30) => until(`"${text}"`, seconds, () => sees(text));
const press = (name) => until(`the button "${name}"`, 20, () => main.press(name));
/** What a command of the app answers. */
async function invoke(command, args = {}) {
  await main.run(
    (name, given) => {
      window.walkAnswer = undefined;
      window.__TAURI_INTERNALS__.invoke(name, given).then(
        (value) => (window.walkAnswer = { value }),
        (error) => (window.walkAnswer = { error: String(error) }),
      );
    },
    command,
    args,
  );
  const answer = await until(command, 180, () => main.run(() => window.walkAnswer));
  if (answer.error !== undefined) throw new Error(`${command}: ${answer.error}`);
  return answer.value;
}
const fill = (label, value) =>
  until(`the field "${label}"`, 10, () =>
    main.run(
      (name, text) => {
        const field = [...document.querySelectorAll('[aria-modal] input')].find(
          (el) =>
            el.labels?.[0]?.textContent.trim() === name ||
            el.getAttribute('aria-label') === name,
        );
        if (!field) return false;
        const { set } = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        );
        set.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      },
      label,
      value,
    ),
  );
/** The website answers again: until then a press would get lost. */
const ready = () =>
  until('the website', 30, async () =>
    (await main.look()).controls.some(
      (it) => it.name === 'This is the list' && it.enabled,
    ),
  );
const showing = async () => (await invoke('website_showing'))?.showing;

// -- The website -------------------------------------------------------------------

const website = async () => {
  web = await webkit(port, 'http://');
};
/** Where the last press was. */
let at = { x: 0, y: 0 };
async function mouse(x, y) {
  moveTo(x, y);
  await pause(120);
  button(true);
  await pause(60);
  button(false);
  await pause(350);
}
/** The page that a press opened is there. A person sees that, and a press on the
 * page before it would get lost. */
const settled = () =>
  until('a page that stays', 20, async () => {
    const page = () =>
      web.run(() => {
        window.walkSaw ??= Math.random();
        return document.readyState === 'complete' ? window.walkSaw : null;
      });
    const seen = await page().catch(() => null);
    await pause(800);
    return seen !== null && (await page().catch(() => null)) === seen;
  });
/** Press something in the website with the real mouse. `find` runs in the page. */
async function click(find, ...args) {
  await settled();
  const place = await until(`${String(find)} ${args.join()}`, 15, () =>
    web.run(
      (code, given) => {
        const el = (0, eval)(`(${code})`)(...given);
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const box = el.getBoundingClientRect();
        return [box.x + box.width / 2, box.y + box.height / 2];
      },
      String(find),
      args,
    ),
  );
  const own = await until('the window with the website', 10, () => {
    const found = windows().find((it) => it.title === TITLE);
    if (found && !found.front) toFront(TITLE);
    return found?.front ? found : null;
  });
  at = { x: own.x + place[0], y: own.y + own.height - 700 + place[1] };
  await mouse(at.x, at.y);
}
const link = (text) =>
  [...document.querySelectorAll('a')].find((a) => a.textContent === text);
const byName = (name) => document.querySelector(`[name=${name}]`);
const keys = (text) => type(...[...text].map((c) => (c === '-' ? 'minus' : c)));

/** Type into a field, once more when the busy computer lost a key. */
const write = (name, text) =>
  until(`the text in ${name}`, 30, async () => {
    await web.run((field) => {
      document.getElementsByName(field)[0].value = '';
    }, name);
    await click(byName, name);
    keys(text);
    await pause(300);
    return web.run(
      (field, wanted) => document.getElementsByName(field)[0].value === wanted,
      name,
      text,
    );
  });

async function signIn() {
  await write('user', ACCOUNT.user);
  await write('password', ACCOUNT.password);
  await click(() => document.querySelector('form button'));
}
const steps = async (count) =>
  until(`${count} steps`, 20, async () => (await showing())?.steps.length === count);
/** Something that is not kept, and why. */
async function refused(reason, ...how) {
  const before = (await showing()).steps.length;
  await click(...how);
  const note = await until(`a note like ${reason}`, 10, async () => {
    const now = (await showing()).note;
    return now !== null && reason.test(now) ? now : null;
  });
  assert.equal((await showing()).steps.length, before);
  return note;
}

try {
  await open();
  await press('Settings');
  await press('Websites');
  await wait('No websites yet');
  await picture(main, 'websites-empty');
  await press('Show a list');
  await fill('Address of the website', `127.0.0.1:${site.port}/orders`);
  await picture(main, 'address');
  await press('Open the website');
  await wait('The website is open in the other window');
  await website();
  await picture(main, 'open');
  ok('the website opens in a window of its own');

  // Nothing of Orchevia can be reached from there.
  await web.run(() => {
    window.answers = {};
    const { invoke: call } = window.__TAURI_INTERNALS__ ?? {};
    for (const name of [
      'list_keys',
      'list_website_exports',
      'run_website_export',
      'plugin:dialog|open',
    ])
      Promise.resolve()
        .then(() => call(name, { id: 'x' }))
        .then(
          () => (window.answers[name] = 'allowed'),
          (error) => (window.answers[name] = `refused: ${String(error)}`),
        );
  });
  await pause(1000);
  const answers = await web.run(() => ({
    ...window.answers,
    tauri: typeof window.__TAURI__,
  }));
  assert.equal(answers.tauri, 'undefined');
  for (const name of [
    'list_keys',
    'list_website_exports',
    'run_website_export',
    'plugin:dialog|open',
  ])
    assert.match(answers[name], /^refused/, name);
  ok('the website reaches no command of Orchevia');

  // The website gets no file, also not while the person signs in.
  for (const field of [
    () => document.querySelector('input[type=file]'),
    () =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Attach'),
    () => document.querySelector('iframe'),
  ]) {
    await click(field);
    await pause(1500);
    if (pictures) screenshot(join(pictures, 'file.png'));
    assert.deepEqual(
      windows()
        .map((it) => it.title)
        .sort(),
      [TITLE, 'Orchevia'].sort(),
      `${String(field)} opened a window`,
    );
  }
  assert.match((await showing()).note ?? '', /never uploads/);
  ok('the website gets no file');

  await press('Start showing');
  await wait('Sign in first');
  await signIn();
  await until('the sign-in', 20, async () => (await showing()).signIn === false);
  await press('Start showing');
  await ready();
  assert.deepEqual((await showing()).steps, []);
  const kept = JSON.stringify(await showing());
  assert.ok(!kept.includes(ACCOUNT.password) && !kept.includes(ACCOUNT.user));
  ok('signing in is not kept');

  await click(link, 'Orders');
  await steps(1);
  console.log(
    '  ',
    await refused(/delete|remove/i, () => document.querySelector('td button')),
  );
  console.log('  ', await refused(/leads to localhost/, link, 'Another website'));
  console.log('  ', await refused(/file/i, link, 'Download'));
  console.log(
    '  ',
    await refused(/file/i, () => document.querySelector('input[type=file]')),
  );
  await click(byName, 'q');
  keys('moss');
  await click(() => document.querySelector('h1'));
  console.log('  ', (await showing()).note);
  assert.deepEqual(site.changes(), []);
  assert.equal(windows().length, 2);
  ok('nothing that changes, leaves or gives a file is pressed');

  await click(byName, 'status');
  type('Down');
  await pause(200);
  type('Return');
  await steps(2);
  console.log('  ', (await showing()).steps, (await showing()).note);
  await picture(web, 'chosen-filter');
  await click(byName, 'from');
  // A day of the second week in the calendar of the system, which opens below.
  await pause(800);
  await mouse(at.x - 31, at.y + 107);
  if (pictures) screenshot(join(pictures, 'calendar.png'));
  await steps(3);
  assert.match((await showing()).steps[2], /“From”/);
  console.log('  ', (await showing()).steps);
  // What wants a second window opens in the same one.
  await click(link, 'New window');
  await steps(4);
  assert.equal(windows().length, 2);
  ok('a choice and a date are kept, and there is only one window');
  await picture(main, 'way');

  // Once more from the start, for the whole list.
  await press('Start again');
  await ready();
  await click(link, 'Orders');
  await steps(1);
  await press('This is the list');
  await wait('Point at the list in the other window');
  await click(() => document.querySelector('td'));
  await wait('Columns to read');
  await picture(main, 'columns');
  await picture(web, 'chosen-list');
  await fill('Name', 'Open orders');
  await fill('Name in the result for Amount', 'Price');
  await press('Save');
  await wait('Open orders is saved');
  assert.ok(!windows().some((it) => it.title === TITLE), 'the window stays open');
  const [saved] = await invoke('list_website_exports');
  assert.deepEqual(saved.columns, ['Order', 'Customer', 'Date', 'Price', 'Status']);
  ok('the list is chosen and saved');

  const seen = new Set();
  const watch = setInterval(() => windows().forEach((it) => seen.add(it.title)), 500);
  await press('Read Open orders now');
  await wait('23 rows from 3 pages', 60);
  clearInterval(watch);
  assert.ok(!seen.has(TITLE), 'the window was shown');
  await picture(main, 'result');
  await press('Close');
  ok('it reads three pages again, in a window that nobody sees');

  await quit();
  await open();
  const read = async () => invoke('run_website_export', { id: saved.id });
  const rows = async () => (await read()).reading;
  const stops = async (why, reason) => {
    const { stopped, reading } = await read();
    assert.ok(stopped, `it went on: ${JSON.stringify(reading)?.slice(0, 300)}`);
    console.log('  ', stopped.message);
    assert.equal(stopped.why, why);
    assert.match(stopped.message, reason);
  };
  const usual = await rows();
  assert.equal(usual.rows.length, 23);
  assert.deepEqual(usual.rows[3], [
    '1004',
    '=HYPERLINK("http://bad.example")',
    '2026-11-05',
    '€ 34.25',
    'Open',
  ]);
  ok('it is still signed in after the app was closed');

  const shop = {
    version: 1,
    twoTables: false,
    repeatNext: false,
    slow: false,
    lazy: false,
  };
  site.set({ ...shop, version: 2 });
  await stops('changed', /“Amount”.*“Total”/s);
  ok('it stops when a column has another name');
  site.set({ ...shop, version: 3 });
  await stops('changed', /Date/);
  ok('it stops when two columns changed places under their names');
  site.set({ ...shop, version: 4 });
  assert.deepEqual((await rows()).rows, usual.rows);
  ok('another order of whole columns changes nothing');
  site.set({ ...shop, version: 5 });
  const extra = await rows();
  assert.deepEqual(extra.rows, usual.rows);
  assert.match(extra.notes.join(), /Channel/);
  ok('it tells about a new column and goes on');
  site.set({ ...shop, twoTables: true });
  await stops('unclear', /2 /);
  ok('it stops when two lists fit');
  site.set({ ...shop, repeatNext: true });
  await stops('changed', /page/);
  ok('it stops when the next page is the same again');
  site.set({ ...shop, slow: true });
  assert.deepEqual((await rows()).rows, usual.rows);
  ok('it waits for a list that comes later');
  site.set({ ...shop, lazy: true });
  const lazy = await rows();
  assert.deepEqual(lazy.rows, usual.rows);
  console.log('  ', lazy.notes);
  ok('it reads a list that waits until somebody can see it');
  site.set(shop);

  const workflow = {
    schemaVersion: 1,
    id: 'website-walk',
    name: 'Orders every morning',
    nodes: ['start', 'http', 'end'].map((kind, at) => ({
      id: kind,
      type: kind,
      label: kind,
      position: { x: 0, y: at * 100 },
      config:
        kind === 'http' ? { website: { exportId: saved.id, name: saved.name } } : {},
    })),
    edges: [
      { id: 'a', source: 'start', target: 'http' },
      { id: 'b', source: 'http', target: 'end' },
    ],
  };
  const template = await invoke('list_workflows');
  workflow.schemaVersion =
    template[0]?.definition.schemaVersion ?? workflow.schemaVersion;
  await invoke('save_workflow', { workflow });
  const run = async () => {
    const { runId } = await invoke('run_workflow', { workflowId: workflow.id });
    return until('the end of the run', 90, async () => {
      const found = (await invoke('get_run_results', { runId })).find(
        (row) => row.nodeId === 'http' && row.status !== 'running',
      );
      return found;
    });
  };
  const done = await run();
  assert.equal(done.status, 'succeeded', done.error);
  assert.equal(done.stdout.split('\n')[0], 'Order,Customer,Date,Price,Status');
  assert.equal(done.stdout.split('\n').length, 24);
  ok('a workflow reads it');

  site.expire();
  const failed = await run();
  assert.equal(failed.status, 'failed');
  console.log('  ', failed.error);
  await stops('signIn', /sign in again/);
  await press('Settings');
  await press('Websites');
  await wait('Stopped');
  await picture(main, 'signed-out');
  await press('Sign in again for Open orders');
  await press('Open the website');
  await website();
  await wait('Sign in in the other window');
  await signIn();
  await until('the sign-in', 20, async () => (await showing())?.signIn === false);
  await press('I am signed in');
  await wait('You are signed in to');
  assert.equal((await rows()).rows.length, 23);
  ok('it says when the sign-in is over, and one sign-in is enough');

  // A person can stop it, and nothing stays open.
  site.set({ ...shop, slow: true });
  await press('Read Open orders now');
  await pause(1500);
  await press('Stop reading');
  await wait('You stopped it');
  site.set(shop);
  assert.equal((await rows()).rows.length, 23);
  ok('it can be stopped, and works again after that');

  // Another website for the sign-in is asked about.
  site.expire();
  site.set({ ...shop, elsewhere: true });
  await press('Show a list');
  await fill('Address of the website', `http://127.0.0.1:${site.port}`);
  await press('Open the website');
  await wait(`localhost:${site.port}`);
  await picture(main, 'asks');
  await press('Open it');
  await website();
  await signIn();
  await until('the shop', 20, async () => {
    const now = await showing();
    return now.signIn === false && now.page.startsWith(site.address);
  });
  await press('Start showing');
  await ready();
  await click(link, 'Customers');
  await steps(1);
  await press('This is the list');
  await wait('Point at the list in the other window');
  // With the keyboard: Tab goes from list to list, Enter chooses.
  await click(() => document.querySelector('h1'));
  type('Tab');
  await pause(400);
  await picture(web, 'keyboard');
  type('Return');
  await wait('Columns to read');
  await picture(main, 'cards');
  await fill('Name', 'Customers');
  await press('Save');
  await wait('Customers is saved');
  const cards = (await invoke('list_website_exports')).find(
    (it) => it.name === 'Customers',
  );
  const people = (await invoke('run_website_export', { id: cards.id })).reading;
  console.log('  ', people);
  assert.equal(people.rows.length, 5);
  ok('a sign-in on another website and a list of cards work');

  // A choice that waits for its button, a filter that only hides rows, and another table
  // with the same columns below.
  site.set({ elsewhere: false });
  await press('Show a list');
  await fill('Address of the website', site.address);
  await press('Open the website');
  await website();
  await signIn();
  await until('the sign-in', 20, async () => (await showing()).signIn === false);
  await press('Start showing');
  await ready();
  await click(link, 'Stock');
  await steps(1);
  await click(byName, 'shelf');
  type('Down');
  await pause(200);
  type('Return');
  await steps(2);
  await click(() => document.querySelector('form button'));
  await steps(3);
  await click(() => document.getElementById('missing'));
  await steps(4);
  console.log('  ', (await showing()).steps);
  await press('This is the list');
  await wait('Point at the list in the other window');
  await click(() => document.querySelector('td'));
  await wait('Columns to read');
  await fill('Name', 'Missing parts');
  await press('Save');
  await wait('Missing parts is saved');
  const missing = (await invoke('list_website_exports')).find(
    (it) => it.name === 'Missing parts',
  );
  const parts = async () => invoke('run_website_export', { id: missing.id });
  const wanted = [
    ['Part 1', 'A', '0'],
    ['Part 7', 'A', '0'],
  ];
  assert.deepEqual((await parts()).reading?.rows, wanted);
  ok('it chooses and filters again, and leaves out what the filter hides');
  site.set({ newColumn: true });
  assert.deepEqual((await parts()).reading?.rows, wanted);
  ok('a new column does not lead it to the other table');
  site.set({ newColumn: false, deafFilter: true });
  const deaf = await parts();
  assert.ok(deaf.stopped, `it went on: ${JSON.stringify(deaf.reading)}`);
  console.log('  ', deaf.stopped.message);
  site.set({ deafFilter: false });
  ok('it stops when the filter does nothing any more');
  await invoke('delete_website_export', { id: missing.id });

  // A list in an article, with the keyboard alone.
  await press('Show a list');
  await fill('Address of the website', `${site.address}/news`);
  await press('Open the website');
  await website();
  await signIn();
  await until('the sign-in', 20, async () => (await showing()).signIn === false);
  await click(link, 'News');
  await press('Start showing');
  await ready();
  await press('This is the list');
  await wait('Point at the list in the other window');
  await click(() => document.querySelector('h1'));
  type('Tab');
  await pause(400);
  await picture(web, 'article');
  type('Return');
  await wait('Columns to read');
  await press('Cancel');
  await wait('Stop showing?');
  await press('Stop');
  await until('the end of its sign-in', 20, () => readdirSync(signIns).length === 2);
  ok('the keyboard finds a list in an article, and a showing that ends leaves nothing');

  // Every list has its own sign-in, and deleting one takes it along.
  assert.deepEqual(readdirSync(signIns).sort(), [saved.id, cards.id].sort());
  await invoke('delete_website_export', { id: saved.id });
  assert.ok(!existsSync(join(signIns, saved.id)), 'the sign-in is still there');
  assert.equal(
    (await invoke('run_website_export', { id: cards.id })).reading.rows.length,
    5,
  );
  await quit();
  await open();
  assert.deepEqual(readdirSync(signIns), [cards.id]);
  ok('deleting a list deletes its sign-in');

  // A person closes the window with the website, and then Orchevia.
  site.set({ elsewhere: false });
  await press('Settings');
  await press('Websites');
  await press('Show a list');
  await fill('Address of the website', site.address);
  await press('Open the website');
  await website();
  closeWindow(TITLE);
  await wait('The window with the website was closed');
  await fill('Address of the website', site.address);
  await press('Open the website');
  await website();
  await wait('The website is open in the other window');
  const ended = new Promise((done) => app.once('exit', done));
  closeWindow('Orchevia');
  assert.equal(await Promise.race([ended, pause(20_000).then(() => 'still open')]), 0);
  await open();
  await pause(1500);
  assert.deepEqual(readdirSync(signIns), [cards.id]);
  ok('closing either window ends the showing and leaves no sign-in behind');

  assert.deepEqual(site.changes(), []);
  ok('the website got no request that changes something');
  await quit();
  await site.close();
  process.exit(0);
} catch (error) {
  console.error(error);
  if (main) {
    await picture(main, 'failed');
    console.error(
      'Orchevia shows:',
      (await main.look().catch(() => ({ text: '' }))).text.slice(0, 2500),
    );
    console.error(
      'State:',
      JSON.stringify(await invoke('website_showing').catch(() => null))?.slice(0, 1500),
    );
  }
  if (web) await picture(web, 'failed-website');
  app?.kill('SIGKILL');
  process.exit(1);
}
