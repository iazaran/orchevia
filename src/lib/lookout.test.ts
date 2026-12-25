import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from './backend';
import {
  beforeLine,
  clock,
  dayOrTime,
  newsLine,
  tellsOnly,
  type Looked,
} from './lookout';
import { automationTriggerInputs, validateWatcherScope, type Watcher } from './scheduler';
import { builtinTemplates } from './templates';
import { UNSAFE_FOLDER } from './watch';
import type { Workflow } from './workflow';

const NOON = new Date(2026, 11, 24, 12, 0).getTime();
const at = (day: number, hour: number): string =>
  new Date(2026, 11, day, hour, 5).toISOString();
const looked = (over: Partial<Looked>): Looked => ({
  kind: 'folder',
  place: '/in',
  name: 'in',
  at: at(24, 11),
  since: at(24, 9),
  total: 3,
  items: [],
  fresh: [],
  freshCount: 0,
  writing: [],
  writingCount: 0,
  before: null,
  repeat: null,
  ...over,
});
const template = (id: string): Workflow => {
  const found = builtinTemplates().find((one) => one.id === id);
  if (found === undefined) throw new Error(`No template ${id}`);
  return structuredClone(found.workflow);
};

describe('the sentence that answers a look', () => {
  const time = clock(at(24, 9), NOON);
  it.each([
    [{ since: null, total: 0 }, 'This folder is empty.'],
    [{ since: null, total: 1 }, 'There is 1 file.'],
    [{ since: null, kind: 'feed' as const }, 'There are 3 headlines.'],
    [{}, `Nothing new since ${time}.`],
    [{ freshCount: 1 }, `1 new file since ${time}.`],
    [{ freshCount: 2, kind: 'feed' as const }, `2 new headlines since ${time}.`],
  ])('%o', (over, text) => {
    expect(newsLine(looked(over), NOON)).toBe(text);
  });

  it('names the pause, unless the workflow works for itself', () => {
    const repeat = {
      watcherId: 'w',
      workflowId: 'wf',
      enabled: false,
      everySecs: 60,
      onlyTells: true,
    };
    expect(newsLine(looked({ freshCount: 2, repeat }), NOON)).toBe(
      '2 files came while this was paused.',
    );
    expect(
      newsLine(looked({ freshCount: 2, repeat: { ...repeat, onlyTells: false } }), NOON),
    ).toBe(`2 new files since ${time}.`);
  });

  it('gives the date only on another day', () => {
    expect(time).not.toContain('2026');
    expect(clock(at(23, 9), NOON)).toContain(new Date(at(23, 9)).toLocaleDateString());
    expect(dayOrTime(at(24, 9), NOON)).toBe(time);
    expect(dayOrTime(at(23, 9), NOON)).toBe(new Date(at(23, 9)).toLocaleDateString());
    expect(beforeLine('feed', { at: at(24, 9), count: 1, items: [] }, NOON)).toBe(
      `1 headline was new at ${time}`,
    );
  });
});

describe('the workflows behind it', () => {
  const watcher = (over: Partial<Watcher>): Watcher => ({
    id: 'w',
    name: 'W',
    workflowId: 'wf',
    kind: 'folderChanged',
    repoDir: "/home/ana/Bob's files",
    enabled: true,
    checkIntervalSecs: 60,
    ...over,
  });

  it('only tell, and get only names', () => {
    const files = template('new-files');
    expect(tellsOnly(files)).toBe(true);
    expect(tellsOnly(template('new-headlines'))).toBe(true);
    expect(tellsOnly(template('folder-table'))).toBe(false);
    // A service tells others, and a condition may choose.
    const told = (change: object): Workflow => ({
      ...files,
      nodes: files.nodes.map((node) =>
        node.type === 'message'
          ? { ...node, config: { ...node.config, ...change } }
          : node,
      ),
    });
    expect(tellsOnly(told({ sendTo: 'team' }))).toBe(false);
    expect(tellsOnly(told({ sendTo: undefined }))).toBe(false);
    const choosing = files.nodes.concat({
      id: 'choose',
      type: 'condition',
      position: { x: 0, y: 0 },
      config: {},
    });
    expect(tellsOnly({ ...files, nodes: choosing })).toBe(false);
    const inputs = automationTriggerInputs(files, watcher({}));
    expect(Object.keys(inputs)).toContain('fileNames');
    expect(Object.keys(inputs)).not.toContain('filePaths');
    expect(
      Object.keys(
        automationTriggerInputs(
          template('new-headlines'),
          watcher({ kind: 'newEntry', repoDir: '', address: 'https://a.example' }),
        ),
      ),
    ).toContain('entryList');
  });

  it('may watch a folder with any name, as long as no step uses the path', () => {
    const files = template('new-files');
    expect(validateWatcherScope(files, watcher({}), [])).toEqual([]);
    const message = files.nodes.find((node) => node.type === 'message');
    if (message === undefined) throw new Error('No message');
    message.config.message = '{{input.fileNames}} in {{input.repoDir}}';
    expect(validateWatcherScope(files, watcher({}), [])).toEqual([UNSAFE_FOLDER]);
    message.config.message = '{{input.filePath}}';
    expect(validateWatcherScope(files, watcher({}), [])).toEqual([UNSAFE_FOLDER]);
    expect(validateWatcherScope(files, watcher({ repoDir: '/in' }), [])).toEqual([]);
  });
});

describe('the preview', () => {
  let backend: ReturnType<typeof __setMockBackendForTests>;
  beforeEach(() => {
    localStorage.clear();
    backend = __setMockBackendForTests();
  });

  it('shows a believable folder where something comes now and then', async () => {
    const first = await backend.lookForNew('folder', '/home/ana/Downloads/');
    expect([first.place, first.name, first.total]).toEqual([
      '/home/ana/Downloads',
      'Downloads',
      5,
    ]);
    const counts = [];
    for (let look = 0; look < 4; look += 1)
      counts.push((await backend.lookForNew('folder', '/home/ana/Downloads')).freshCount);
    expect(counts).toEqual([1, 0, 1, 0]);
  });

  it('refuses what is no place, with the words of the computer', async () => {
    await expect(backend.lookForNew('folder', 'Downloads')).rejects.toThrow(
      'Choose a folder, or write its full path.',
    );
    await expect(backend.lookForNew('feed', 'news')).rejects.toThrow(
      'Write the address of a site or feed',
    );
    await expect(backend.repeatLookout('folder', '/in')).rejects.toThrow(
      'Look at it once first',
    );
    await expect(backend.missedByWatcher('gone')).rejects.toThrow('was deleted');
  });

  it('lists places of the same moment in one order', async () => {
    const now = vi.spyOn(Date.prototype, 'toISOString');
    now.mockReturnValue('2026-03-12T10:00:00.000Z');
    for (const path of ['/home/b', '/home/a', '/home/c'])
      await backend.lookForNew('folder', path);
    now.mockRestore();
    const places = (await backend.listLookouts()).map(({ place }) => place);
    expect(places).toEqual(['/home/a', '/home/b', '/home/c']);
  });

  it('keeps what it knows after a reload', async () => {
    backend.lookouts.demo = false;
    backend.lookouts.add('folder', '/in', 'a.txt');
    await backend.lookForNew('folder', '/in');
    const { watcherId } = await backend.repeatLookout('folder', '/in');
    const again = __setMockBackendForTests();
    again.lookouts.demo = false;
    again.lookouts.add('folder', '/in', 'b.txt');
    const look = await again.lookForNew('folder', '/in');
    expect(look.fresh.map((file) => file.name)).toEqual(['b.txt']);
    expect(look.repeat).toMatchObject({ watcherId, enabled: true, onlyTells: true });
  });

  it.each([
    ['tells every service', { sendTo: '' }],
    ['asks for the paths', { sendTo: 'inbox', message: '{{input.filePaths}}' }],
  ])('takes no work from a paused automation that %s', async (_what, change) => {
    const { lookouts } = backend;
    lookouts.demo = false;
    lookouts.add('folder', '/in', 'a.txt');
    await backend.lookForNew('folder', '/in');
    const { watcherId, workflowId } = await backend.repeatLookout('folder', '/in');
    const { definition } = (await backend.getWorkflow(workflowId))!;
    for (const node of definition.nodes)
      if (node.type === 'message') node.config = { ...node.config, ...change };
    definition.inputs = [...(definition.inputs ?? []), { name: 'filePaths' }];
    await backend.saveWorkflow(definition);
    const watcher = (await backend.listWatchers()).find(({ id }) => id === watcherId)!;
    await backend.saveWatcher({ ...watcher, enabled: false });

    lookouts.add('folder', '/in', 'b.txt');
    const names = async (): Promise<string[]> =>
      (await backend.lookForNew('folder', '/in')).fresh.map(({ name }) => name);
    expect(await names()).toEqual(['b.txt']);
    expect(await names()).toEqual([]);
    // The look has its own memory, so the automation still knows what it missed.
    const missed = await backend.missedByWatcher(watcherId);
    expect(missed.items.map(({ name }) => name)).toEqual(['b.txt']);
    await backend.resumeWatcher(watcherId, true);
    const runs = (await backend.listRuns()).filter(
      (run) => run.workflowId === workflowId,
    );
    expect(runs).toHaveLength(1);
    // Told once.
    const on = (await backend.listWatchers()).find(({ id }) => id === watcherId)!;
    await backend.saveWatcher({ ...on, enabled: false });
    expect((await backend.missedByWatcher(watcherId)).count).toBe(0);
  });

  it('starts from now without what a look showed or not', async () => {
    const { lookouts } = backend;
    lookouts.demo = false;
    lookouts.add('folder', '/in', 'a.txt');
    await backend.lookForNew('folder', '/in');
    const { watcherId } = await backend.repeatLookout('folder', '/in');
    const pause = async (): Promise<void> => {
      const own = (await backend.listWatchers()).find(({ id }) => id === watcherId)!;
      await backend.saveWatcher({ ...own, enabled: false });
    };
    await pause();
    lookouts.add('folder', '/in', 'b.txt');
    // It only tells, so a look during the pause records nothing.
    const look = await backend.lookForNew('folder', '/in');
    expect(look.fresh.map(({ name }) => name)).toEqual(['b.txt']);
    expect((await backend.missedByWatcher(watcherId)).count).toBe(1);
    await backend.resumeWatcher(watcherId, false);
    await pause();
    expect((await backend.missedByWatcher(watcherId)).count).toBe(0);
  });
});
