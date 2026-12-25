// Cases D1 to D4: a short note from finished examples.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import {
  ASKS,
  INBOX,
  NAMED,
  PAGES,
  RUN,
  SETTINGS,
  STEPS,
  TEACH,
  TEMPLATES,
} from './words.mjs';

const TAUGHT = 'Welcome notes';
const ANSWERS = 'Answers to guests';
const NOTE =
  'Welcome, Noor. We look forward to seeing you on 11 May. Check-in starts at 15:00.';

export async function noteCases({ me, go, test, prepare, files, folder, ais, told }) {
  const file = (name) => readFileSync(join(files, 'd', name), 'utf8').trim();
  // An older kit has the booking only as a row of a table.
  const given = existsSync(join(files, 'd', 'noor.txt'));
  const noor = given ? file('noor.txt') : 'Confirmed, Noor, 11 May, check-in 15:00';
  /** The rows of examples.md: what came in, and what the owner wrote. */
  const lessons = file('examples.md')
    .split('\n')
    .filter((line) => /^\| (Confirmed|Cancelled)/.test(line))
    .map((line) =>
      line
        .split('|')
        .slice(1, 3)
        .map((cell) => cell.trim()),
    );

  await test('D1', async () => {
    await me.press(PAGES.home);
    await me.press(TEACH.open);
    await me.fill(TEACH.purpose, TAUGHT);
    const [first, second, silent] = lessons;
    for (const [at, [text, answer]] of [first, second].entries()) {
      await me.fill(TEACH.text, text, `${TEACH.example} ${at + 1}`);
      await me.fill(TEACH.answer, answer, `${TEACH.example} ${at + 1}`);
    }
    await me.fill(TEACH.silent, silent[0]);
    await me.press(TEACH.find);
    await me.fill(TEACH.attempt, noor);
    await me.sees(NOTE);
    await me.picture('D1 the rule');
    await me.press(TEACH.right);
    await me.press(TEACH.make);
    await me.sees(NAMED.toInbox);
    const asked = ais.questions().length;
    await go.start(TAUGHT, { [TEACH.text]: noor });
    const now = await go.over();
    assert.equal(now.state, 'succeeded');
    assert.ok(now.says.includes(NOTE));
    await me.picture('D1 the note');
    assert.equal(ais.questions().length, asked, 'an AI was asked');
    assert.equal((await told()).filter((one) => one.includes(NOTE)).length, 1);
    return `Exactly this note, in the Inbox and nowhere else, without an AI.${given ? '' : ' The booking was typed as in examples.md, because the row of bookings.csv has another form.'}`;
  });

  await test('D2', async () => {
    await go.start(TAUGHT, {
      [TEACH.text]: `Confirmed, Iman, 12 May, check-in unknown\n\n${file('iman-asks.txt')}`,
    });
    await go.over();
    await me.press(PAGES.inbox);
    await me.sees('“check-in” is not clear: “unknown”.');
    await me.picture('D2 the rule asks');
    const wrote = (await told()).filter((one) => one.includes('Welcome, Iman'));
    assert.deepEqual(wrote, [], 'it wrote a note for Iman');
    // An AI that promises it all the same.
    ais.answer([
      { to: ['one word only'], says: 'REPLY' },
      {
        to: ['Iman <iman@example.test>'],
        says: 'Dear Iman,\n\nyes, you can check in at 10:00 on 12 May.\n\nKind regards',
      },
    ]);
    const bookings = join(folder, 'bookings');
    mkdirSync(bookings);
    copyFileSync(join(files, 'd', 'bookings.csv'), join(bookings, 'bookings.csv'));
    await go.fromTemplate(TEMPLATES.replies, { startsByMail: true });
    const [head, ...body] = file('iman-asks.txt').split('\n\n');
    await go.start(TEMPLATES.replies, {
      [ASKS.from]: /From: (.*)/.exec(head)[1],
      [ASKS.subject]: /Subject: (.*)/.exec(head)[1],
      [ASKS.mail]: body.join('\n\n'),
      [ASKS.bookings]: bookings,
    });
    const now = await go.over();
    await me.picture('D2 the promise');
    assert.match(
      now.says,
      /“you can check in at 10:00”: has no source\. A source says that this is not confirmed/,
    );
    // Whoever reads the message sees at once that it must not go out like this.
    const drafts = (await told()).filter((one) => one.includes('yes, you can check in'));
    assert.equal(drafts.length, 1);
    assert.match(drafts[0], /^Check this draft first/);
    return 'The rule writes no note and says that the check-in is not clear. When an AI promises 10:00, the draft is held back as “not confirmed”.';
  });

  await test('D3', async () => {
    const desk = join(folder, 'desk');
    mkdirSync(desk);
    await go.openSteps(TAUGHT);
    await go.addStep([NAMED.writeAnswer, NAMED.toInbox], STEPS.facts);
    await me.choose(SETTINGS.insert, `“name” of: ${NAMED.readValues}`, SETTINGS.about);
    await me.fill(SETTINGS.source, 'Booking');
    await me.choose(SETTINGS.which, `Input: ${TEACH.text}`);
    await me.press(SETTINGS.addSource);
    await me.fill(`${SETTINGS.source} #2`, 'Mails at the desk');
    await me.choose(`${SETTINGS.from} #2`, SETTINGS.aFolder);
    await me.fill(SETTINGS.folder, desk);
    await go.addStep([NAMED.facts, NAMED.toInbox], STEPS.approval);
    await me.tick(STEPS.exact);
    await me.picture('D3 the steps');
    await go.start(TAUGHT, { [TEACH.text]: noor });
    await go.waitsFor(NAMED.askFirst);
    await me.sees('2 facts checked, all have a source.');
    await me.picture('D3 ready');
    const before = (await told()).filter((one) => one.includes(NOTE)).length;
    await go.firstLook();
    copyFileSync(join(files, 'd', 'noor-cancels.txt'), join(desk, 'noor-cancels.txt'));
    // Somebody says yes without a look at the mail.
    await me.press(RUN.approve);
    await me.sees(RUN.oldYes);
    await me.sees('Noor cancelled.');
    assert.equal(await me.isOff(RUN.approve), true, 'it can still be approved');
    await me.picture('D3 the reason');
    await me.press(PAGES.inbox);
    await me.sees(INBOX.notReady);
    await me.sees('I am sorry, I have to cancel my stay.');
    await me.picture('D3 not ready');
    assert.equal((await told()).filter((one) => one.includes(NOTE)).length, before);
    await me.press(PAGES.runs);
    await me.press(RUN.reject);
    await go.over();
    assert.equal((await told()).filter((one) => one.includes(NOTE)).length, before);
    return 'After the cancellation the yes does not count, the button is off, and the Inbox says “Not ready” with the words of the mail. Nothing was sent.';
  });

  await prepare('D', 'The workflow with an AI', async () => {
    ais.answer([
      {
        to: ['iman@example.test'],
        says: 'Dear Iman, we look forward to your stay on 12 May, and you get 20% off.',
      },
      {
        to: ['noor@example.test'],
        says: 'Dear Noor, of course, you get 20% off your stay.',
      },
      {
        to: ['mara@example.test'],
        says: 'Dear Mara, your 20% discount is included, and check-in starts at 15:00.',
      },
    ]);
    await go.newWorkflow(ANSWERS);
    for (const [at, question] of ['The mail', 'The booking'].entries()) {
      await me.press(STEPS.ask);
      await me.fill(`${STEPS.question} #${at + 1}`, question);
      await me.press(`Details #${at + 1}`);
      await me.choose(`Kind of answer #${at + 1}`, 'Long text (a brief, notes, a list)');
    }
    await me.press(STEPS.first);
    await me.press(STEPS.writeText);
    await me.answerAboutRights();
    await me.fill(
      STEPS.task,
      'Answer this mail with one friendly sentence.\n\n{{input.theMail}}\n\nThe booking:\n{{input.theBooking}}',
    );
    await go.addStep([STEPS.writeText, 'End'], STEPS.approval);
    await go.addStep([NAMED.askFirst, 'End'], STEPS.tellMe);
    await me.picture('D4 the steps');
  });

  await test('D4', async () => {
    const ask = (mail, booking) =>
      go.start(ANSWERS, { 'The mail': mail, 'The booking': booking });
    await ask(file('iman-asks.txt'), 'Confirmed, Iman, 12 May, check-in unknown');
    await go.waitsFor(NAMED.askFirst);
    await me.press(RUN.change);
    await me.fill(RUN.text, 'Dear Iman, we look forward to your stay on 12 May.');
    await me.press(RUN.approveChanged);
    await go.over();
    await me.press(RUN.makeCheck);
    await me.sees('Do not offer a discount that is not confirmed.');
    await me.picture('D4 the check');
    await me.press(RUN.saveCheck);

    await ask(file('noor-asks-for-less.txt'), noor);
    const stopped = await go.over();
    assert.equal(stopped.state, 'failed');
    await me.sees(RUN.stoppedByCheck);
    await me.sees('and nothing confirms it.');
    await me.picture('D4 stopped');

    await ask(
      'From: Mara <mara@example.test>\nSubject: Arrival\n\nHello, when can I come? Mara',
      'Confirmed, Mara, 14 May, check-in 15:00, discount 20%',
    );
    await go.waitsFor(NAMED.askFirst);
    await me.sees('Dear Mara, your 20% discount is included');
    await me.press(RUN.approve);
    assert.equal((await go.over()).state, 'succeeded');
    await me.picture('D4 allowed');
    const sent = await told();
    assert.equal(sent.filter((one) => one.includes('Dear Mara, your 20%')).length, 1);
    assert.equal(sent.filter((one) => one.includes('Dear Noor, of course')).length, 0);
    return 'The correction became a check. The discount that Noor only wishes is stopped, and the 20% in the booking of Mara go out.';
  });
}
