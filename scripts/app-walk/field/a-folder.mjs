// Cases A1 to A3: tell what is new in a folder.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { COMMON, FOLDER, PAGES } from './words.mjs';

const NAME = 'Scans';

export async function folderCases({ me, test, files, folder, ais, told, later }) {
  const place = join(folder, NAME);
  mkdirSync(place);
  const bring = (...names) => {
    for (const name of names) copyFileSync(join(files, 'a', name), join(place, name));
  };
  const state = () =>
    readdirSync(place)
      .sort()
      .map((name) => {
        const { size, mtimeMs, mode } = statSync(join(place, name));
        return [name, size, mtimeMs, mode, readFileSync(join(place, name), 'hex')].join();
      });
  /** What the window calls new: the part in front of the list of everything. */
  const fresh = async (count) => {
    await me.sees(new RegExp(`${count} new files? since`));
    const text = await me.text();
    return text.slice(
      text.search(/\d+ new files? since/),
      text.indexOf('All files, the newest first'),
    );
  };

  await test('A1', async () => {
    await me.press(FOLDER.open);
    await me.fill(FOLDER.folder, place);
    await me.press(FOLDER.look);
    await me.sees(FOLDER.empty);
    bring('menu.txt', 'Gäste.csv');
    const before = state();
    await me.press(FOLDER.again);
    const news = await fresh(2);
    await me.picture('A1');
    assert.match(news, /Gäste\.csv/);
    assert.match(news, /menu\.txt/);
    assert.deepEqual(state(), before, 'the files changed');
    assert.equal(ais.questions().length, 0, 'an AI was asked');
    assert.deepEqual(await me.ask('list_agent_profiles'), [], 'an AI is set up');
    return 'Both names are there, no AI is set up, and the files are the same byte by byte.';
  });

  await test('A2', async () => {
    await me.press(FOLDER.again);
    await me.sees(FOLDER.nothing);
    bring('plan.txt');
    await me.press(FOLDER.again);
    const news = await fresh(1);
    await me.picture('A2');
    assert.match(news, /plan\.txt/);
    assert.doesNotMatch(news, /menu|Gäste/);
    return 'Without a change it says that nothing is new, then only plan.txt.';
  });

  await test('A3', async () => {
    const byItself = `${FOLDER.tell} in ${NAME}`;
    const openPlace = async () => {
      await me.press(FOLDER.open);
      await me.press(NAME, FOLDER.before);
    };
    const again = async () => {
      await me.quit();
      await me.open();
      await me.sees(PAGES.home, 90);
      await openPlace();
      // Only the file of this pause: the others were told or shown before.
      await me.sees(`1 file ${FOLDER.cameInThePause}`);
      await me.press(byItself);
    };
    await me.press(FOLDER.tell);
    await me.sees(FOLDER.fromNowOn);
    await me.press(byItself);
    await me.sees(FOLDER.paused);
    bring('notes.txt');
    await again();
    await me.sees('notes.txt');
    await me.sees(FOLDER.stayPaused);
    await me.picture('A3 the question');
    await me.press(FOLDER.tellMe);
    await me.sees(FOLDER.comesNow);
    await me.press(COMMON.close);
    await me.press(PAGES.inbox);
    await me.sees('notes.txt');
    await me.picture('A3 the Inbox');
    // Once more, with the other answer.
    await me.press(PAGES.home);
    await openPlace();
    await me.press(byItself);
    await me.sees(FOLDER.paused);
    copyFileSync(join(files, 'a', 'notes.txt'), join(place, 'in the second pause.txt'));
    await again();
    await me.press(FOLDER.fromNow);
    await me.sees(FOLDER.fromNowOn);
    await me.picture('A3 from now on');
    await me.press(COMMON.close);
    const count = async (name) =>
      (await told()).filter((one) => one.includes(name)).length;
    const check = async () => {
      assert.equal(await count('notes.txt'), 1, 'notes.txt was not told once');
      for (const name of ['menu.txt', 'Gäste.csv', 'plan.txt', 'in the second pause.txt'])
        assert.equal(await count(name), 0, `${name} was told`);
    };
    await check();
    // The app looks every minute. The last look at the messages comes much later.
    later('A3', 150, check);
    return 'It asks what to do with the file of the pause. “Tell me about it” gives one message, “Start from now” gives none, also minutes later.';
  });
}
