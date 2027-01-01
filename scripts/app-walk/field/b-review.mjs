// Cases B1 to B5: a code review with a comment that needs a yes.
import { copyFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { devicesDecide } from './b-devices.mjs';
import {
  AIS,
  ASKS,
  NAMED,
  PAGES,
  RUN,
  SENT,
  SETTINGS,
  STEPS,
  TEMPLATES,
} from './words.mjs';

const WORDS = 'Free shipping should include orders of exactly 100.';
const TRY = 'Try the orders';
const ASK = 'Post the comment?';
const POST = 'Post it';
const DOUBT = `\`\`\`finding
severity: P1
file: shipping.py
line: 5
title: Orders of exactly 100 pay for shipping
explanation: The text says 100 or more, but the code asks for more than 100.
fix: Use >= 100.
\`\`\`
Proposed test: an order of exactly 100 ships for free.`;

export async function reviewCases({
  me,
  go,
  test,
  prepare,
  notHere,
  files,
  folder,
  ais,
  devices,
}) {
  const shop = join(folder, 'shop');
  const code = (version) =>
    copyFileSync(join(files, 'b', `shipping-${version}.py`), join(shop, 'shipping.py'));
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Ana', '-c', 'user.email=ana@example.test', ...args],
      { cwd: shop },
    );
  /** The change on GitHub and in the folder, as after a pull. */
  const version = async (which) => {
    code(which);
    await ais.change(which);
  };
  const start = async (question) => {
    await go.start(TEMPLATES.review, { [ASKS.pullRequest]: '42' });
    return go.waitsFor(question);
  };
  const texts = async () => (await ais.comments()).map(({ text }) => text);

  await prepare('B', 'The review', async () => {
    mkdirSync(shop);
    code('a');
    copyFileSync(join(files, 'b', 'try_orders.py'), join(shop, 'try_orders.py'));
    git('init', '-q', '-b', 'main');
    git('remote', 'add', 'origin', 'git@github.com:acme/shop.git');
    git('add', '.');
    git('commit', '-qm', 'Free shipping');
    ais.answer([
      {
        who: 'claude',
        to: ['Review pull request #42'],
        says: 'The change works. There is nothing to report.',
      },
      {
        who: 'codex',
        to: ['Deep review of pull request #42', 'total >= 100'],
        says: 'The change does what the text says. There is nothing to report.',
      },
      { who: 'codex', to: ['Deep review of pull request #42'], says: DOUBT },
    ]);
    await go.addAi('Codex', AIS.thorough);
    await go.fromTemplate(TEMPLATES.review, { fields: { [TEMPLATES.repository]: shop } });
  });

  await test('B1', async () => {
    await start(NAMED.postFindings);
    await me.press(RUN.disagree);
    await me.sees(RUN.notSame);
    await me.sees('Deep review: Says it is not fine (P1).');
    await me.sees('Fast review: Says it is fine.');
    await me.sees(`${RUN.notRun} Proposed test: an order of exactly 100 ships for free.`);
    await me.picture('B1');
    // Nothing tried the code here, so nothing may say that 100 failed.
    assert.doesNotMatch((await go.run()).says, /100: pays|1 check failed/i);
    return 'It shows what each one says, and “A proposed test. It was not run” for the order of 100.';
  });

  await test('B2', async () => {
    if ((await go.run())?.state !== 'waiting') await start(NAMED.postFindings);
    const asked = ais.questions().length;
    const before = await texts();
    await me.press(RUN.change);
    await me.fill(RUN.text, WORDS);
    await me.picture('B2 changed');
    await me.press(RUN.approveChanged);
    assert.equal((await go.over()).state, 'succeeded');
    assert.deepEqual(await texts(), [...before, WORDS]);
    assert.equal(ais.questions().length, asked, 'an AI was asked again');
    await start(NAMED.postFindings);
    const posts = ais.posts().length;
    await me.press(RUN.reject);
    await go.over();
    await me.picture('B2 after a no');
    assert.deepEqual(
      await texts(),
      [...before, WORDS],
      'something was posted after a no',
    );
    assert.equal(ais.posts().length, posts, 'it tried to post after a no');
    return 'One comment with exactly these words, no question to an AI after the change, and nothing after a no.';
  });

  await prepare('B', 'The review with a test', async () => {
    // The template has no step that tries the code, so a person adds one.
    await go.openSteps(TEMPLATES.review);
    await go.addStep('Fetch diff', STEPS.program);
    await me.fill(STEPS.name, TRY);
    await me.fill(SETTINGS.programName, 'python3');
    await me.fill(SETTINGS.args, 'try_orders.py\nshipping.py');
    await go.ifItFails(TRY, STEPS.approval);
    await me.fill(STEPS.name, ASK);
    await me.fill(SETTINGS.whatToSee, 'One of the orders is wrong. Post this comment?');
    await me.tick(STEPS.exact);
    await go.addStep([ASK, 'End'], STEPS.github);
    await me.fill(STEPS.name, POST);
    await me.choose(SETTINGS.whatToDo, SETTINGS.comment);
    await me.fill(SETTINGS.number, '42');
    await me.fill(SETTINGS.commentText, WORDS);
    await me.sees(`${POST} Comment on pull request #42`);
    await me.picture('B the steps');
  });

  await test('B3', async () => {
    const before = await texts();
    const posts = ais.posts().length;
    const seen = await start(ASK);
    assert.match(seen.says, /99: pays, right 100: pays, WRONG 101: free, right/);
    await go.firstLook();
    await version('b');
    await me.press(RUN.approve);
    await me.sees(RUN.oldYes);
    await me.sees('aaaaaaa is now bbbbbbb');
    await me.picture('B3 the old yes');
    assert.deepEqual(await texts(), before, 'the old yes posted');
    await me.press(RUN.checkNew);
    const now = await go.over();
    await me.picture('B3 checked again');
    assert.equal(now.state, 'succeeded');
    assert.match(now.says, /99: pays, right 100: free, right 101: free, right/);
    assert.deepEqual(await texts(), before, 'something was posted for the new version');
    assert.equal(ais.posts().length, posts);
    return 'The old yes does not count and nothing is posted. “Check the new version” tried 99, 100 and 101 again before the run ended.';
  });

  await test('B4', async () => {
    await version('a');
    await start(ASK);
    const before = await texts();
    const posts = ais.posts().length;
    await ais.loseTheNextAnswer();
    await me.press(RUN.approve);
    await go.over();
    await me.sees(RUN.mayBeThere);
    await me.sees(RUN.unsure);
    await me.picture('B4 the answer is lost');
    assert.deepEqual(await texts(), [...before, WORDS]);
    await me.crash();
    await me.open();
    await me.sees(PAGES.home, 90);
    ais.back();
    await me.press(PAGES.runs);
    await me.press(`${TEMPLATES.review} failed`);
    await me.sees(RUN.mayBeThere);
    // The comment is there, so there is nothing left to ask.
    const broken = await go.run();
    await me.press(RUN.goOn);
    const after = await go.over(broken.id);
    assert.equal(after.state, 'succeeded');
    const rows = await me.ask('get_run_results', { runId: after.id });
    assert.ok(!rows.some(({ status }) => status === 'paused'), 'it asked once more');
    assert.deepEqual(await texts(), [...before, WORDS], 'there is a second comment');
    assert.equal(ais.posts().length, posts + 1, 'it posted again');
    await me.press(PAGES.runs);
    await me.press(SENT.open);
    await me.sees(SENT.foundThere);
    await me.picture('B4 found there');
    return 'It says that it does not know. After a crash and a new start it looks at the destination, finds the comment and posts no second one.';
  });

  await test('B5', async () => {
    await version('a');
    const waiting = async () => {
      const { id } = await start(ASK);
      const rows = await me.ask('get_run_results', { runId: id });
      const row = rows.filter(({ status }) => status === 'paused').at(-1);
      const { seen } = JSON.parse(row.structuredJson).exact;
      return {
        runId: id,
        approved: true,
        note: null,
        expectedApprovalId: row.id,
        reviewed: { seen, edits: [] },
      };
    };
    const refused = (answer) =>
      me.ask('approve_run', answer).then(
        () => null,
        (error) => error.message,
      );
    // Two answers at the same moment.
    let answer = await waiting();
    let before = await texts();
    const both = await me.askTogether(['approve_run', answer], ['approve_run', answer]);
    assert.equal(both.filter(({ done }) => done).length, 1, JSON.stringify(both));
    await go.over();
    assert.deepEqual(await texts(), [...before, WORDS]);
    // Both again later, a yes and a no.
    assert.ok(await refused(answer), 'a second yes counted');
    assert.ok(await refused({ ...answer, approved: false }), 'a later no counted');
    // An answer for the older version, and then the old question once more.
    answer = await waiting();
    before = await texts();
    await go.firstLook();
    await version('b');
    await refused(answer);
    await me.sees(RUN.oldYes);
    assert.ok(await refused(answer), 'the old question could be answered again');
    assert.deepEqual(await texts(), before, 'an old approval posted');
    await me.picture('B5 the old answer');
    await me.press(RUN.reject);
    await go.over();
    assert.deepEqual(await texts(), before);
    await version('a');
    if (devices)
      return devicesDecide({
        me,
        go,
        devices,
        ais,
        waiting,
        version,
        texts,
        question: ASK,
        words: WORDS,
      });
    return notHere(
      'A phone and a phone that may only look need a local copy of the web service. On the computer alone, two answers at the same moment gave one comment, and a later answer, an old question and a yes for an older version were refused.',
    );
  });
}
