#!/usr/bin/env node
// Goes through the 18 cases of `comparison/cases.json` in the finished app, as a person does
// it, and prints one line for each of them:
//
//   scripts/app-walk/headless.sh <new folder> \
//     node scripts/app-walk/field.mjs <orchevia> <folder for pictures> [a] [b] [c] [d] [x]
//
// The AIs, GitHub and the destination are programs of this computer. The letters choose
// some of the four jobs. What a case is about is looked up where it happens: in the files,
// in the table and at the destination. `x` is more than the cases ask: the app ends, or a
// person pauses, in the moment in which a watcher tells about a file.
// `APP_WALK_SERVICE=<folder>` is a copy of the web service with what it needs to run. Then
// two phones take part in B5, for which the app must know http://127.0.0.1:8787.
// `APP_WALK_VIEW=simple` or `advanced` chooses the view, else it is the one of a first start.
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pause } from './page.mjs';
import { folderCases } from './field/a-folder.mjs';
import { person } from './field/app.mjs';
import { reviewCases } from './field/b-review.mjs';
import { startDevices } from './field/devices.mjs';
import { invoiceCases } from './field/c-invoices.mjs';
import { noteCases } from './field/d-notes.mjs';
import { moves } from './field/moves.mjs';
import { standIns } from './field/stand-ins.mjs';
import { AIS, PAGES, START, VIEWS } from './field/words.mjs';
import { MORE, momentCases } from './field/x-moment.mjs';

const JOBS = {
  a: folderCases,
  b: reviewCases,
  c: invoiceCases,
  d: noteCases,
  x: momentCases,
};
/** Adapters that Orchevia could start, and `gh`. */
const PROGRAMS = ['claude', 'codex', 'gemini', 'opencode', 'antigravity', 'muse', 'gh'];

const [program, pictures, ...chosen] = process.argv.slice(2);
if (!program || !pictures || chosen.some((job) => !JOBS[job])) {
  console.error('field.mjs <orchevia> <folder for pictures> [a] [b] [c] [d] [x]');
  process.exit(2);
}
// The walk writes files into the home folder and starts from nothing.
if (realpathSync(process.env.HOME) === realpathSync(userInfo().homedir)) {
  console.error('This needs a home folder of its own. Start it with headless.sh.');
  process.exit(2);
}

const jobs = chosen.length > 0 ? chosen : Object.keys(JOBS);
const files = fileURLToPath(new URL('../../comparison/files', import.meta.url));
const { cases } = JSON.parse(readFileSync(join(files, '..', 'cases.json'), 'utf8'));
const folder = mkdtempSync(join(tmpdir(), 'field-'));
const started = Date.now();
const results = new Map();
const waiting = [];
const broken = new Map();

const me = person({
  program,
  folder,
  port: Number(process.env.APP_WALK_PORT ?? 9351),
  pictures: resolve(pictures),
});
const ais = await standIns(me.programs, folder);
const go = moves(me);
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
const say = (text) =>
  console.error(
    `${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s ${text}`,
  );

const service = jobs.includes('b') && process.env.APP_WALK_SERVICE;
let devices;

class NotHere extends Error {}
const context = {
  me,
  go,
  ais,
  get devices() {
    return devices;
  },
  files,
  folder,
  notHere: (why) => {
    throw new NotHere(why);
  },
  /** Every message that the app kept, as text. Asked from the core, to count them all. */
  told: async () =>
    (await me.ask('list_notifications', { limit: 200, unreadOnly: false })).map(
      ({ title, body }) => `${title}\n${body}`,
    ),
  /** Looks once more, so many seconds from now. */
  later: (id, seconds, check) =>
    waiting.push({ id, check, at: Date.now() + seconds * 1000 }),
  /** What cases of these jobs need. When it does not work, they fail with its reason. */
  async prepare(needing, name, work) {
    say(`prepare ${name}`);
    try {
      await work();
    } catch (error) {
      await me.picture(`prepare ${name} failed`);
      for (const job of needing)
        broken.set(job, `${name} could not be prepared: ${error.message}`);
      say(error.stack);
      await go.tidy().catch(() => {});
    }
  },
  async test(id, work) {
    say(id);
    let result;
    try {
      if (broken.has(id[0])) throw new Error(broken.get(id[0]));
      result = ['passed', await work()];
    } catch (error) {
      if (error instanceof NotHere) result = ['not possible here', error.message];
      else {
        if (!broken.has(id[0])) {
          await me.picture(`${id} failed`);
          say(error.stack);
        }
        result = ['failed', error.message];
        await go.tidy().catch(() => {});
      }
    }
    results.set(id, result);
    say(`${id} ${result[0]}`);
  },
};

try {
  if (service)
    devices = await startDevices({
      service: resolve(service),
      folder,
      pictures: resolve(pictures),
      port: Number(process.env.APP_WALK_PORT ?? 9351) + 1,
    });
  await me.open();
  await me.sees(START.question, 90);
  await me.onlyStandIns(PROGRAMS);
  await me.picture('first start');
  await me.pressIfThere(START.all);
  await me.press(START.work);
  await me.press(START.next);
  if (jobs.includes('a')) await folderCases(context);
  else await me.press('Skip');
  await me.sees(PAGES.home);
  // Without this it stays in the view in which the app begins.
  const view = VIEWS[process.env.APP_WALK_VIEW];
  if (view) await me.press(view);
  if (jobs.some((job) => 'bcd'.includes(job)))
    await context.prepare('BCD', 'The AI', () => go.addAi('Claude Code', AIS.general));
  for (const job of jobs.filter((one) => one !== 'a')) await JOBS[job](context);
  for (const { id, check, at } of waiting) {
    if (results.get(id)?.[0] !== 'passed') continue;
    say(`${id} once more in ${Math.max(0, Math.round((at - Date.now()) / 1000))}s`);
    await pause(Math.max(0, at - Date.now()));
    await check().catch((error) => results.set(id, ['failed', error.message]));
  }
  await me.onlyStandIns(PROGRAMS);
} catch (error) {
  await me.picture('stopped');
  console.error(error);
  broken.set('all', `The walk stopped: ${error.message}`);
} finally {
  await me.stop().catch(() => {});
  await devices?.stop();
  await ais.stop();
}

for (const { id, name } of [...cases, ...MORE].filter((one) => jobs.includes(one.job))) {
  const [how, seen] = results.get(id) ?? [
    'failed',
    broken.get('all') ?? 'It did not run.',
  ];
  console.log(`${id} ${how}: ${name}. ${oneLine(seen).slice(0, 700)}`);
  if (how === 'failed') process.exitCode = 1;
}
if (me.problems.length > 0) {
  console.log(
    `The page reported ${me.problems.length} errors: ${oneLine(me.problems.join(' | ')).slice(0, 1000)}`,
  );
  process.exitCode = 1;
}
if (me.inTheWay() > 0)
  console.log(
    `${me.inTheWay()} messages had to be closed, because they covered a button.`,
  );
console.log(`Pictures: ${resolve(pictures)}. Files: ${folder}`);
if (broken.has('all')) process.exitCode = 1;
