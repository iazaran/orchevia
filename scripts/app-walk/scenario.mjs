// What a person does with a new Orchevia, in the words on the screen, so that one
// script fits every system and reads the page like a screen reader does.
import { until } from './page.mjs';

export const PAGES = [
  ['Home', 'What do you want done?'],
  ['Workflows', 'Check This Computer'],
  ['Templates', 'Pick a starting point'],
  ['Runs', 'History of explicit workflow executions.'],
  ['Automations', 'Schedules, watchers, and notifications'],
  ['Inbox', 'approvals, failures, findings, feedback'],
  ['Settings', 'General'],
];
export const SECTIONS = [
  'AI agents',
  'Apps (MCP)',
  'Tools & folders',
  'Playbooks',
  'Memory',
  'Usage & costs',
  'General',
];
const CRASH = 'This view crashed instead of rendering.';

/**
 * `open` starts the app and returns its driver. Every start uses the same data
 * folder, which has to be empty at first.
 */
export async function walk(open, log = console.log) {
  const wrong = new Set();
  let app;
  let step = 0;

  /** Wait for a text, then look for what must never be on a page. */
  async function sees(text, name, seconds = 20) {
    const wanted = text.toLowerCase();
    let page;
    try {
      await until(`the text "${text}"`, seconds, async () => {
        page = await app.look();
        return page.text.includes(CRASH) || page.text.toLowerCase().includes(wanted);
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
    const leaving = app;
    app = undefined;
    await leaving.quit();
    log('ok - the app quits');
  };

  try {
    app = await open();
    await sees('See a first result', 'first start', 60);
    await press('Check this computer');
    await sees('Your first result', 'first result', 60);
    await press('Open in Runs');
    await sees('Free space', 'the run of the sample');

    for (const [name, text] of PAGES) {
      await press(name);
      await sees(text, 'page ' + name);
    }
    for (const name of SECTIONS) {
      await press(name);
      await sees(name, 'settings ' + name);
    }

    await press('Templates');
    await press('First Workflow Local approval demo · No AI needed');
    await sees('Try a run with a local command, an approval', 'a template');
    await press('Create workflow');
    await sees('First Workflow', 'the canvas');
    await press('▶ Run');
    await press('Runs');
    await sees('Approve & continue', 'a run that waits', 40);
    await press('Approve & continue');
    await sees('100%', 'the approved run', 40);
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
