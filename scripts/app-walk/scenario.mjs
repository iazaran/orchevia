// What a person does with a new Orchevia, in the words on the screen, so that one
// script fits every system and reads the page like a screen reader does.
import { until } from './page.mjs';

export const PAGES = [
  ['Home', 'What do you want done?'],
  // On its canvas: a small window has the list of workflows behind a menu.
  ['Workflows', 'Inspect Environment'],
  ['Templates', 'Pick a starting point'],
  ['Runs', 'Everything your workflows did'],
  ['Automations', 'What starts by itself'],
  ['Inbox', 'What needs you, and'],
  ['Settings', 'General'],
];
/** The line under the title: the name itself is on every page, in the tabs. */
export const SECTIONS = [
  ['AI agents', 'the job of each one, and what they may do'],
  ['Apps', 'What your workflows can open'],
  ['Keys', 'Keys of online services, kept safely on this computer'],
  ['Websites', 'Lists on websites that you showed once'],
  ['Tools & folders', 'Programs that some workflows need, and the folder'],
  ['Playbooks', 'What Orchevia knows about each of your projects'],
  ['Memory', 'What a run remembers for the next one'],
  ['Usage & costs', 'What the work of your AIs costs, and what it brings'],
  ['General', 'your work and how Orchevia looks'],
];
/** The page of a run says how many steps are done until all of them are. */
export const ALL_DONE =
  /First Workflow\s+succeeded\s+started\b(?![\s\S]*\d of \d+ steps? done)/i;
const CRASH = 'This view crashed instead of rendering.';

/**
 * `open` starts the app and returns its driver. Every start uses the same data
 * folder, which has to be empty at first.
 */
export async function walk(open, log = console.log) {
  const wrong = new Set();
  let app;
  let step = 0;

  /** Wait for a text or a pattern, then look for what must never be on a page. */
  async function sees(text, name, seconds = 20) {
    const there = (all) =>
      text instanceof RegExp
        ? text.test(all)
        : all.toLowerCase().includes(text.toLowerCase());
    let page;
    try {
      await until(`the text "${text}"`, seconds, async () => {
        page = await app.look();
        return page.text.includes(CRASH) || there(page.text);
      });
      if (page.text.includes(CRASH)) throw new Error(`"${name}" crashed`);
    } catch (error) {
      await app.shot('failed').catch(() => {});
      throw new Error(`${error.message}\nOn the screen: ${page?.text.slice(0, 1500)}`, {
        cause: error,
      });
    }
    step += 1;
    const label = `${String(step).padStart(2, '0')} ${name}`;
    for (const pair of page.touching ?? [])
      wrong.add(`${name}: these buttons touch: ${pair}`);
    await app.shot(label.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
    log('ok - ' + label);
  }
  const press = async (name) => {
    await until(`the button "${name}"`, 20, () => app.press(name)).catch(
      async (error) => {
        const page = await app.look();
        await app.shot('failed').catch(() => {});
        const names = page.controls.map((it) => it.name).filter(Boolean);
        throw new Error(
          `${error.message}\nButtons: ${names.join(' | ').slice(0, 1500)}`,
          {
            cause: error,
          },
        );
      },
    );
  };
  /** The app has to end by itself when a person quits it. */
  const quit = async () => {
    for (const problem of app.problems) wrong.add('The page reported: ' + problem);
    await app.quit();
    app = undefined;
    log('ok - the app quits');
  };

  try {
    app = await open();
    await sees('Welcome to Orchevia', 'first start', 60);
    await press('Developer');
    await press('Show me what it can do');
    await sees('Try it with a real task', 'the first task');
    await press('Look at a folder or this computer');
    await press('Check this computer');
    await sees('Your first result', 'first result', 60);
    await press('Open in Runs');
    await sees('Free space', 'the run of the sample');
    // Choosing a role only changes examples. Ask explicitly for the full menus.
    await press('Advanced');

    for (const [name, text] of PAGES) {
      await press(name);
      await sees(text, 'page ' + name);
    }
    for (const [name, text] of SECTIONS) {
      await press(name);
      await sees(text, 'settings ' + name);
    }

    await press('Templates');
    await press('First Workflow See how it works · No AI needed');
    await sees('Try a run with a local command, an approval', 'a template');
    await press('Create workflow');
    await sees('First Workflow', 'the canvas');
    // A wide window shows the map first, a narrow one the steps.
    await press('Steps');
    await press('Add a step. Between “Start” and “Print a message”');
    await sees('What should happen next?', 'the choice of a step');
    await press('Close');
    await press('▶ Run');
    await press('Runs');
    await sees('Approve & continue', 'a run that waits', 40);
    await press('Approve & continue');
    await sees(ALL_DONE, 'the approved run', 40);
    await press('Automations');
    await press('When something happens');
    await sees('What should start the workflow?', 'the choice of a start');
    await press('Close watcher editor');
    await quit();

    // The second start knows the data of the first.
    app = await open();
    await press('Runs');
    await sees('First Workflow', 'history after a restart', 60);
    await sees('Check This Computer', 'the older run after a restart');
    await quit();
  } finally {
    await app?.kill();
  }
  if (wrong.size > 0) throw new Error('Wrong:\n- ' + [...wrong].join('\n- '));
}
