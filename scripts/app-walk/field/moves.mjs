// What a person does again and again: make a workflow, start it, wait for its question.
import { pause, until } from '../page.mjs';
import {
  AIS,
  ASKS,
  COMMON,
  FORM,
  PAGES,
  RUN,
  STEPS,
  TEMPLATES,
  afterAll,
  between,
  menuOf,
} from './words.mjs';

/**
 * Runs inside the page: the run that is open. The list beside it says the same words about
 * others, so they are not read here. A question and its answers stand before the facts.
 */
function openRun() {
  const plain = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
  const open = [...document.querySelectorAll('.run-detail')].find((el) =>
    el.checkVisibility({ visibilityProperty: true }),
  );
  const state = plain(open?.querySelector('.run-header .status-pill')?.innerText);
  const facts = plain(open?.querySelector('.run-facts')?.innerText);
  const [, id] = /run id (run-\w+)/i.exec(facts) ?? [];
  if (!state || !id) return null;
  const says = plain(open.innerText);
  return {
    state: state.toLowerCase(),
    id,
    asks: says.slice(0, Math.max(says.indexOf(facts), 0)),
    says,
  };
}

export function moves(me) {
  const known = new Set();
  const run = () => me.run(openRun);
  const wait = async (what, seconds, check) =>
    until(what, seconds, async () => {
      const now = await run();
      return now && check(now) ? now : null;
    }).catch(async (error) => {
      const now = await run();
      throw new Error(
        `${error.message}\n  The run: ${now?.says.slice(0, 1500) ?? (await me.text()).slice(0, 1500)}`,
        { cause: error },
      );
    });
  /** The settings of a new step come with it, so nothing is typed into those of another. */
  const adding = async (work) => {
    const steps = async () =>
      (await me.look()).controls.filter((it) =>
        it.name.startsWith(menuOf('').slice(0, -1)),
      ).length;
    const before = await steps();
    await work();
    await until('the new step', 60, async () => (await steps()) > before);
    await pause(300);
  };
  const all = {
    run,
    /** The run stops at this question. */
    waitsFor: (question) =>
      wait(
        `the question “${question}”`,
        120,
        ({ state, asks }) => state === RUN.waiting && asks.includes(question),
      ),
    /**
     * A question that opens looks once at the destination by itself. What changes after
     * this is not on the screen yet, as for somebody who left the window open.
     */
    async firstLook() {
      await pause(700);
      await until('the first look', 60, async () => {
        const { controls } = await me.look();
        return (
          controls.some((it) => it.name === RUN.lookAgain && it.enabled) &&
          controls.some((it) => it.name === RUN.approve && it.enabled)
        );
      });
    },
    /**
     * The end, with the last steps on the page: they come a moment later. `earlier` is the
     * run that this one goes on from.
     */
    over: (earlier) =>
      wait(
        'the end of the run',
        120,
        ({ id, state, says }) =>
          id !== earlier &&
          ['succeeded', 'failed', 'cancelled'].includes(state) &&
          !says.includes(RUN.updating),
      ),
    async openWorkflow(name) {
      await me.press(PAGES.workflows);
      await me.press(name);
    },
    async openSteps(name) {
      await all.openWorkflow(name);
      await me.press(STEPS.look);
    },
    /** Starts a workflow with the answers to its questions, and waits until it is there. */
    async start(name, answers) {
      await all.openWorkflow(name);
      await me.press(FORM.run);
      for (const [question, answer] of Object.entries(answers)) {
        // The window that picks files belongs to the system, not to the app.
        if (question === ASKS.files) await me.press(FORM.writePaths);
        await me.fill(question, answer);
      }
      await until(
        'the check before the start',
        60,
        async () => !(await me.has(FORM.checking)),
      );
      await me.press(FORM.start);
      const now = await wait('the new run', 60, ({ id }) => !known.has(id));
      known.add(now.id);
      return now;
    },
    async addAi(which, kind) {
      await me.press(PAGES.settings);
      await me.press(AIS.tab);
      await me.press(AIS.add);
      await me.choose(AIS.which, which);
      await me.choose(AIS.work, kind);
      await me.press(AIS.save);
      await me.sees(`${which} — ${kind}`);
    },
    async fromTemplate(name, { fields = {}, startsByMail = false, allow = false } = {}) {
      await me.press(PAGES.templates);
      await me.press(TEMPLATES.use, name);
      // Here a person starts it, and no mailbox.
      if (startsByMail) await me.press(TEMPLATES.byItself);
      for (const [field, value] of Object.entries(fields)) await me.fill(field, value);
      await me.answerAboutRights();
      if (allow) {
        await me.press(TEMPLATES.allow);
        await me.press(TEMPLATES.allowYes);
      }
      await me.press(TEMPLATES.create);
      await me.sees(FORM.run);
      await until(
        'the new workflow',
        60,
        async () => (await me.isThere(STEPS.isNew)) && (await me.isThere(name)),
      ).catch(async (error) => {
        // What the form says stands at its end.
        throw new Error(
          `${error.message}\n  It says: …${(await me.text()).slice(-700)}`,
          {
            cause: error,
          },
        );
      });
    },
    /** Adds a step at a place: `[before, after]`, or the name of the step whose ways end. */
    async addStep(place, choice) {
      await adding(async () => {
        await me.press(
          Array.isArray(place) ? between(place[0], place[1]) : afterAll(place),
        );
        await me.press(choice);
      });
    },
    ifItFails: (step, choice) =>
      adding(async () => {
        await me.press(menuOf(step));
        await me.press(STEPS.ifItFails);
        await me.press(choice);
      }),
    /** A new workflow. The old one stays on the page until the new one is there. */
    async newWorkflow(name) {
      await me.press(PAGES.workflows);
      await me.press(STEPS.isNew);
      // The simple view asks how to begin.
      await me.pressIfThere(STEPS.empty);
      await until('the new workflow', 60, async () =>
        /^Untitled \d+$/.test(await me.read(STEPS.name)),
      );
      await me.fill(STEPS.name, name);
    },
    /** Back to a page without a window in front, whatever happened before. */
    async tidy() {
      for (let count = 0; count < 4; count += 1) {
        const open = await me.run(
          () => document.querySelector('[aria-modal="true"]') !== null,
        );
        if (!open) return;
        const { controls } = await me.look();
        const way = [COMMON.cancel, COMMON.close].find((name) =>
          controls.some((it) => it.name.startsWith(name)),
        );
        if (!way) return;
        await me.press(way);
        await pause(400);
      }
    },
  };
  return all;
}
