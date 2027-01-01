// More than the cases ask: the app ends, or a person pauses, in the very moment in which
// a watcher tells about a file. That moment is short, so it is tried again and again.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { pause, until } from '../page.mjs';
import { COMMON, FOLDER, PAGES } from './words.mjs';

export const MORE = [
  { id: 'X1', job: 'x', name: 'Orchevia ends while it tells' },
  { id: 'X2', job: 'x', name: 'A pause while it tells' },
];
const NAME = 'Moments';
/** The message about a run that ended with Orchevia. */
const CUT = 'A workflow was interrupted';
/** How the app ends, and how many milliseconds after the run began. */
const ENDS = [
  ['quit', 0],
  ['quit', 15],
  ['crash', 0],
  ['quit', 40],
  ['crash', 25],
  ['quit', 70],
  ['crash', 60],
  ['quit', 100],
  ['crash', 90],
  ['quit', 0],
];
/** So many milliseconds after the switch can be pressed again. */
const PAUSES = [0, 0, 3, 6, 10, 15, 20, 30, 45, 60, 90, 130];

/** Only to read: it says when a run is open, and what was told about which file. */
function memory() {
  const file = join(process.env.HOME, '.local/share/dev.orchevia.app/orchevia.db');
  const ask = (query, ...values) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare(query).all(...values);
    } finally {
      db.close();
    }
  };
  const runs = (name) =>
    ask('SELECT id, status FROM runs WHERE instr(inputs, ?) > 0', name);
  return {
    runs,
    messages: () => ask('SELECT id, title, body, run_id AS run FROM notifications'),
    async begins(name) {
      const end = Date.now() + 90_000;
      const db = new DatabaseSync(file, { readOnly: true });
      const row = db.prepare('SELECT id FROM runs WHERE instr(inputs, ?) > 0');
      try {
        while (Date.now() < end) {
          if (row.get(name)) return;
          await new Promise((done) => setTimeout(done, 2));
        }
      } finally {
        db.close();
      }
      throw new Error(`Within 90 seconds nothing began to tell about ${name}.`);
    },
  };
}

/** Runs inside the page: press the switch as soon as it is on, and so much later. */
function pauseSoon(name, wait) {
  const at = () =>
    [...document.querySelectorAll('[role="switch"]')].find(
      (el) => el.getAttribute('aria-label') === name,
    );
  window.walkPaused = false;
  const timer = setInterval(() => {
    const found = at();
    if (!found || found.disabled || found.getAttribute('aria-checked') !== 'true') return;
    clearInterval(timer);
    setTimeout(() => {
      at()?.click();
      window.walkPaused = true;
    }, wait);
  }, 1);
}

export async function momentCases({ me, test, prepare, folder, later }) {
  const place = join(folder, NAME);
  const byItself = `${FOLDER.tell} in ${NAME}`;
  const base = memory();
  // Home shows it only to people who are new, so this goes the way that is always there.
  const openFolders = async () => {
    await me.press(PAGES.search);
    await me.fill(PAGES.searchFor, FOLDER.open);
    await me.press(FOLDER.open);
  };
  const openPlace = async () => {
    await openFolders();
    await me.press(NAME, FOLDER.before);
    await me.sees(FOLDER.tell);
  };
  const isOn = () =>
    me.run(
      (name) =>
        [...document.querySelectorAll('[role="switch"]')]
          .find((el) => el.getAttribute('aria-label') === name)
          ?.getAttribute('aria-checked') === 'true',
      byItself,
    );
  const isPaused = () => until('the pause', 45, async () => !(await isOn()));
  /** A file comes in a pause. Afterwards the question about it is on the screen. */
  const comesInAPause = async (name) => {
    await openPlace();
    if (await isOn()) await me.press(byItself);
    await isPaused();
    writeFileSync(join(place, name), `${name}\n`);
    // A file of the last two seconds may still be written, so it would wait a minute.
    await pause(2300);
    await me.press(COMMON.close);
    await openPlace();
    await me.sees(FOLDER.cameInThePause);
    await me.press(byItself);
    await me.sees(FOLDER.stayPaused);
  };
  /**
   * What a person heard about each of these files. A run that Orchevia cut short says so in
   * a message of its own. When the run had told about its file before, both are right.
   */
  const heard = (names) => {
    const all = base.messages();
    return names.map((name) => {
      const runs = base.runs(name).map(({ id }) => id);
      const cut = all.filter(({ title, run }) => title === CUT && runs.includes(run));
      const told = all.filter(({ title, body }) => title !== CUT && body.includes(name));
      return {
        name,
        told: told.length,
        cut: cut.length,
        twice:
          told.length > 1 ||
          new Set(cut.map(({ run }) => run)).size < cut.length ||
          // One run told about it, and another one worked on it again.
          (told.length > 0 && cut.some(({ run }) => run !== told[0].run)),
      };
    });
  };
  /** Goes on, waits for the messages, and says what is missing or came twice. */
  const everyFileOnce = async (names) => {
    await openPlace();
    if (!(await isOn())) {
      await me.press(byItself);
      // It asks only when a file waits.
      await pause(1500);
      if (await me.has(FOLDER.tellAll)) await me.press(FOLDER.tellAll);
    }
    await me.press(COMMON.close);
    await until('a message about every file', 150, () =>
      heard(names).every(({ told, cut }) => told + cut > 0),
    ).catch(() => {});
    const wrong = () => {
      const all = heard(names);
      const list = (some) => some.map(({ name }) => name).join(', ');
      const lost = all.filter(({ told, cut }) => told + cut === 0);
      const twice = all.filter((one) => one.twice);
      assert.ok(
        lost.length + twice.length === 0,
        `Of ${names.length} files, ${lost.length} were never told${lost.length ? ` (${list(lost)})` : ''} and ${twice.length} were told twice${twice.length ? ` (${list(twice)})` : ''}.`,
      );
    };
    wrong();
    return wrong;
  };

  await prepare('X', 'The folder', async () => {
    mkdirSync(place);
    await openFolders();
    await me.fill(FOLDER.folder, place);
    await me.press(FOLDER.look);
    await me.sees(FOLDER.empty);
    await me.press(FOLDER.tell);
    await me.sees(FOLDER.fromNowOn);
    await me.press(COMMON.close);
  });

  await test('X1', async () => {
    const names = [];
    for (const [how, wait] of ENDS) {
      const name = `ended ${String(names.length + 1).padStart(2, '0')}.txt`;
      names.push(name);
      await comesInAPause(name);
      const begun = base.begins(name);
      // The hand rests a moment after a press, and by then the whole run can be over.
      const pressed = me.press(FOLDER.tellAll);
      await Promise.race([begun, pressed.then(() => begun)]);
      await pause(wait);
      await me[how]();
      await pressed.catch(() => {});
      await me.open();
      await me.sees(PAGES.home, 90);
    }
    const open = names.filter((name) =>
      base.runs(name).some(({ status }) => status !== 'succeeded'),
    ).length;
    const check = await everyFileOnce(names).catch((error) => {
      throw new Error(`The app ended ${open} times in an open run. ${error.message}`);
    });
    assert.ok(open > 0, 'The app never ended in an open run, so this proves nothing.');
    later('X1', 90, async () => check());
    const all = heard(names);
    const both = all.filter(({ told, cut }) => told > 0 && cut > 0).length;
    const only = all.filter(({ told, cut }) => told === 0 && cut > 0).length;
    return `The app ended ${open} of ${names.length} times in an open run, and nothing was lost: ${names.length - both - only} files have their own message, ${only} the message that the run was interrupted, and ${both} have both.`;
  });

  await test('X2', async () => {
    const before = new Set(base.messages().map(({ id }) => id));
    const names = [];
    let waited = 0;
    for (const wait of PAUSES) {
      const name = `paused ${String(names.length + 1).padStart(2, '0')}.txt`;
      names.push(name);
      await comesInAPause(name);
      await me.run(pauseSoon, byItself, wait);
      await me.press(FOLDER.tellAll);
      await until('the switch', 45, () => me.run(() => window.walkPaused));
      await isPaused();
      // A run that began ends all the same.
      await pause(600);
      if (heard([name])[0].told === 0) waited += 1;
      await me.press(COMMON.close);
    }
    const check = await everyFileOnce(names);
    const others = base
      .messages()
      .filter(
        ({ id, body }) => !before.has(id) && !names.some((it) => body.includes(it)),
      );
    assert.deepEqual(
      others.map(({ title, body }) => `${title}: ${body}`),
      [],
      'It told more than the files',
    );
    later('X2', 90, async () => check());
    return `Paused ${names.length} times right after “${FOLDER.tellMe}”. ${waited} files had to wait for the end of the pause. Each of them was told once, and there was no other message.`;
  });
}
