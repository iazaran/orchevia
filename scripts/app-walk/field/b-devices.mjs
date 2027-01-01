// Case B5 with real devices: a computer, a phone that may approve and one that may only look.
import assert from 'node:assert/strict';
import { pause, until } from '../page.mjs';
import { moves } from './moves.mjs';
import { DEVICES, PAGES, RUN, TEMPLATES } from './words.mjs';

/** Words of the website. They are not in the app. */
const WEBSITE = {
  pair: 'Pair this browser',
  compare: 'Does your computer show the same numbers?',
  same: 'Yes, they match',
  waits: 'Approve this browser on',
  code: 'Code of this browser',
};
const COMPUTER = 'Office';

/** The part of a text after these words, as somebody reads it. */
const after = async (me, words, shape) => {
  const found = await until(`a code after “${words}”`, 60, async () => {
    const text = await me.text();
    const at = text.indexOf(words);
    return at < 0 ? null : shape.exec(text.slice(at + words.length));
  });
  return found[0].trim();
};

const openDevices = async (me) => {
  await me.press(PAGES.home);
  await me.press(PAGES.settings);
  await me.press(DEVICES.tab);
};

/** Pairs the first phone with the code on the computer, and lets a second one in to look. */
async function pairPhones(me, devices) {
  await openDevices(me);
  await me.fill(DEVICES.name, COMPUTER);
  await me.press(DEVICES.connect);
  const code = await after(me, DEVICES.private, /[0-9A-F]{12}/i);
  const phone = await devices.phone('approves');
  await phone.goTo(`/app#pair=${code}`);
  await phone.press(WEBSITE.pair);
  await phone.sees(WEBSITE.compare);
  const shape = /(?:\s*[0-9A-Fa-f]{4}){3,}/;
  assert.equal(
    await after(me, DEVICES.match, shape),
    await after(phone, WEBSITE.compare, shape),
    'the numbers differ',
  );
  await phone.press(WEBSITE.same);
  await me.press(DEVICES.match);
  await me.press(DEVICES.operate);
  await me.picture('B5 pair a phone');
  await me.press(DEVICES.confirm);
  await phone.sees(PAGES.runs, 120);
  await phone.picture('B5 paired');

  const looker = await devices.phone('looks');
  await looker.goTo('/app');
  await looker.sees(WEBSITE.waits, 120);
  const own = await after(looker, WEBSITE.code, shape);
  await openDevices(me);
  assert.equal(await after(me, DEVICES.compare, shape), own, 'the codes differ');
  await me.press(DEVICES.look);
  await me.picture('B5 let a phone look');
  await me.press(DEVICES.allow);
  await looker.sees(PAGES.runs, 120);
  return { phone, looker };
}

/**
 * `waiting` starts the run and answers with what a yes to its question says. `texts` is
 * what stands at the destination.
 */
export async function devicesDecide({
  me,
  go,
  devices,
  ais,
  waiting,
  version,
  texts,
  question,
  words,
}) {
  const { phone, looker } = await pairPhones(me, devices);
  const computer = await phone.run(() =>
    new URLSearchParams(location.search).get('computer'),
  );
  const [onPhone, onLooker] = [phone, looker].map(moves);
  const opened = new Set();
  /** Opens the run: first like a tap on its message does, later in the open page. */
  const show = async (who, hands, runId) => {
    if (opened.has(who)) {
      // The newest run comes first.
      if (await who.isThere(DEVICES.allRuns)) await who.press(DEVICES.allRuns);
      else await who.press(PAGES.runs);
      await who.press(`${TEMPLATES.review} ${RUN.waiting}`);
    } else {
      await who.goTo(`/app?computer=${encodeURIComponent(computer)}&run=${runId}`);
      opened.add(who);
    }
    return until('the run on the phone', 90, async () => {
      const now = await hands.run();
      return now?.id === runId && now.asks.includes(question);
    }).catch(async (error) => {
      await who.picture('B5 no run');
      const where = await who.run(() => location.href);
      throw new Error(
        `${error.message}\n  ${where} shows: ${(await who.text()).slice(0, 1500)}\n  Its page reported: ${who.problems.join(' | ').slice(0, 800)}\n  The service refused ${devices.limits()} requests, because a limit was reached.`,
        { cause: error },
      );
    });
  };

  /** What the computer noted about the answers of a phone, the last one first. */
  const noted = async () =>
    (await me.ask('list_browser_activity', { browser: null, limit: 100 })).filter(
      ({ action }) => action === 'approve_run',
    );

  // Both answer in the same moment, the same or the opposite. The answer of the phone has
  // a longer way, so it is sometimes a little earlier.
  const winners = [];
  for (const [here, there, early] of [
    [RUN.approve, RUN.approve, 0],
    [RUN.reject, RUN.approve, 0],
    [RUN.approve, RUN.approve, 150],
    [RUN.approve, RUN.reject, 150],
    [RUN.reject, RUN.approve, 400],
    [RUN.approve, RUN.reject, 1000],
  ]) {
    const answer = await waiting();
    await show(phone, onPhone, answer.runId);
    await Promise.all([go.firstLook(), onPhone.firstLook()]);
    const before = await texts();
    const posts = ais.posts().length;
    const old = (await noted()).length;
    const pressed = phone.tap(there);
    await pause(early);
    // The question can be gone here when the phone was first.
    await me.tap(here);
    assert.ok(await pressed, 'the phone had no such button');
    const [mine, theirs] = await Promise.all([go.over(), onPhone.over()]);
    const [first] = await until('the answer of the phone', 60, async () => {
      const all = await noted();
      return all.length > old ? all : null;
    });
    await phone.picture(`B5 after ${here} and ${there}`);
    winners.push(first.ok ? 'phone' : 'computer');
    const yes = (first.ok ? there : here) === RUN.approve;
    const round = `${here} here and ${there} on the phone, which was ${early} ms earlier`;
    assert.equal(mine.state, theirs.state, `the devices differ after ${round}`);
    assert.equal(mine.state === 'succeeded', yes, `${mine.state} after ${round}`);
    const now = await texts();
    assert.deepEqual(now, yes ? [...before, words] : before, round);
    assert.equal(ais.posts().length, posts + (yes ? 1 : 0), round);
    // The same answer again, and the other one, when all is over.
    for (const approved of [true, false]) {
      const late = await phone.answerPast({ ...answer, approved });
      assert.ok(late.error, `a later ${approved ? 'yes' : 'no'} counted`);
    }
    assert.deepEqual(await texts(), now, 'a later answer posted');
  }
  const won = (who) => winners.filter((one) => one === who).length;
  assert.ok(won('phone') > 0 && won('computer') > 0, `always first: ${winners[0]}`);

  // The phone that may only look.
  const answer = await waiting();
  await show(looker, onLooker, answer.runId);
  await looker.picture('B5 only looks');
  const { controls } = await looker.look();
  const offered = controls.filter(
    ({ name, enabled }) =>
      enabled && [RUN.approve, RUN.approveChanged, RUN.reject].includes(name),
  );
  assert.deepEqual(offered, [], 'it offers an answer');
  let before = await texts();
  const refusals = [];
  const requests = (await noted()).length;
  for (const approved of [true, false]) {
    const { error } = await looker.answerPast({ ...answer, approved });
    assert.ok(error, `its ${approved ? 'yes' : 'no'} counted`);
    refusals.push(error);
  }
  // They arrived, and the computer itself refused them.
  const refused = (await noted()).slice(0, 2);
  assert.equal((await noted()).length, requests + 2, 'its request did not arrive');
  assert.ok(refused.every(({ ok }) => !ok));
  assert.equal((await go.run()).state, 'waiting', 'the question is gone');
  assert.deepEqual(await texts(), before);

  // The phone has the question open while the code changes. Its yes is for the old version.
  await show(phone, onPhone, answer.runId);
  await onPhone.firstLook();
  await version('b');
  await phone.press(RUN.approve);
  await phone.sees(RUN.oldYes, 60);
  await phone.picture('B5 the old yes');
  assert.ok((await phone.answerPast(answer)).error, 'the old question could be answered');
  assert.deepEqual(await texts(), before, 'an old approval posted');
  await me.sees(RUN.oldYes);
  await me.press(RUN.reject);
  await go.over();
  assert.deepEqual(await texts(), before);
  await version('a');
  for (const { problems } of [phone, looker]) me.problems.push(...problems);
  const asked = phone.asked() + looker.asked();
  const slower = asked
    ? ` The phones said ${asked} times that their updates are slower, and “${DEVICES.refresh}” was pressed.`
    : '';
  return `A phone and the computer answered ${winners.length} times in the same moment. The phone was first ${won('phone')} times and the computer ${won('computer')} times, only the first answer counted, and there was never a second comment. Later answers were refused. The phone that may only look has no button for it, and the computer refused its own request: “${refusals[0]}” A yes for the older version posted nothing.${slower}`;
}
