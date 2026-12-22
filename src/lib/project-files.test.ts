import { beforeEach, expect, it } from 'vitest';
import { __setMockBackendForTests } from './backend';
import {
  CHANGED_IN_FOLDER,
  projectFileName,
  projectFileRisks,
  toAnyComputer,
  toThisComputer,
  type ProjectFile,
} from './project-files';
import { createDefaultProfile } from './agents';
import { checkNested } from './nested';
import { fileBeside, isProjectFileName } from './project-file-name';
import { RISK_LABELS } from './scheduler';
import { newId, type Workflow } from './workflow';

const FOLDER = '/work/app';
const SIMPLE = JSON.stringify(
  {
    version: 1,
    name: 'Weekly notes',
    nodes: [
      { key: 'start', type: 'start', config: {} },
      {
        key: 'write',
        type: 'agent',
        label: 'Write',
        role: 'implementation',
        profileName: 'Their helper',
        config: { prompt: 'Write notes' },
      },
      {
        key: 'check',
        type: 'command',
        config: { executable: 'make', args: ['check'], workingDir: './docs' },
      },
      { key: 'end', type: 'end', config: {} },
    ],
    edges: [
      { from: 'start', to: 'write' },
      { from: 'write', to: 'check' },
      { from: 'check', to: 'end' },
    ],
    defaults: { repoDir: '.' },
  },
  null,
  2,
);

let backend: ReturnType<typeof __setMockBackendForTests>;

beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  for (const profile of await backend.listAgentProfiles())
    await backend.deleteAgentProfile(profile.id);
  await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    id: 'p1',
    name: 'My helper',
    role: 'implementation',
  });
});

const write = (file: string, text: string): void => {
  backend.projectFiles.write(FOLDER, file, text);
};
const only = async (): Promise<ProjectFile> => {
  const { files } = await backend.listProjectFiles(FOLDER);
  expect(files).toHaveLength(1);
  return files[0]!;
};
const importFile = async (file: string): Promise<Workflow> => {
  const { text, stamp } = await backend.readProjectFile(FOLDER, file);
  const workflow = { ...(await backend.decodeWorkflowDocument(text)), id: newId('wf') };
  await backend.saveWorkflow(workflow);
  await backend.linkProjectFile(workflow.id, FOLDER, file, stamp);
  return workflow;
};
/** Read the preview, then save. */
const save = async (id: string, file: string): Promise<void> => {
  const { stamp } = await backend.previewProjectSave(id, FOLDER, file);
  await backend.saveProjectFile(id, FOLDER, file, stamp);
};
const rename = async (id: string, name: string): Promise<void> => {
  const stored = await backend.getWorkflow(id);
  await backend.saveWorkflow({ ...stored!.definition, name });
};

it('takes a file through every state', async () => {
  expect((await backend.listProjectFiles(FOLDER)).files).toEqual([]);
  write('notes.json', SIMPLE);
  expect(await only()).toMatchObject({ state: 'new', name: 'Weekly notes', steps: 2 });
  expect((await only()).workflowId).toBeUndefined();

  const workflow = await importFile('notes.json');
  expect(workflow.defaults?.repoDir).toBe(FOLDER);
  expect(workflow.nodes[2]?.config.workingDir).toBe(`${FOLDER}/docs`);
  expect(workflow.nodes[1]?.config.agentProfileId).toBe('p1');
  expect(await only()).toMatchObject({ state: 'same', workflowId: workflow.id });

  // Another layout is not a change, moving steps on the canvas neither.
  write('notes.json', JSON.stringify(JSON.parse(SIMPLE)));
  await backend.saveWorkflow({
    ...workflow,
    nodes: workflow.nodes.map((n) => ({ ...n, position: { x: 900, y: 0 } })),
  });
  expect((await only()).state).toBe('same');

  write('notes.json', SIMPLE.replace('Weekly notes', 'Team notes'));
  expect((await only()).state).toBe('fileChanged');
  await rename(workflow.id, 'My notes');
  expect((await only()).state).toBe('bothChanged');
  // The same change on both sides. From here they are the same again.
  await rename(workflow.id, 'Team notes');
  expect((await only()).state).toBe('same');
  await rename(workflow.id, 'My notes');
  expect((await only()).state).toBe('hereChanged');
  await save(workflow.id, 'notes.json');
  expect((await only()).state).toBe('same');

  // The preview keeps its files over a reload.
  backend = __setMockBackendForTests();
  expect((await only()).state).toBe('same');
  await backend.deleteWorkflow(workflow.id);
  expect((await only()).state).toBe('new');
});

it('changes only what changed when it saves', async () => {
  write('notes.json', SIMPLE);
  const { id } = await importFile('notes.json');
  await save(id, 'notes.json');
  const first = (await backend.readProjectFile(FOLDER, 'notes.json')).stamp;
  expect(first).toContain('Their helper');
  expect(first).not.toContain('My helper');
  expect(first).toContain('"repoDir": "."');
  expect(first).toContain('"workingDir": "./docs"');
  expect(first.endsWith('}\n')).toBe(true);
  await rename(id, 'Team notes');
  await save(id, 'notes.json');
  const second = (await backend.readProjectFile(FOLDER, 'notes.json')).stamp;
  expect(second).toBe(first.replace('Weekly notes', 'Team notes'));
});

it('never replaces what somebody else wrote', async () => {
  write('notes.json', SIMPLE);
  const { id } = await importFile('notes.json');
  await rename(id, 'Mine');
  const theirs = SIMPLE.replace('Weekly notes', 'Theirs');
  write('notes.json', theirs);
  await expect(save(id, 'notes.json')).rejects.toThrow(CHANGED_IN_FOLDER);
  write('other.json', theirs);
  await expect(backend.previewProjectSave(id, FOLDER, 'other.json')).rejects.toThrow(
    /already in this folder/,
  );
  await save(id, 'mine.json');
  expect(await backend.projectFileLink(id)).toEqual({
    folder: FOLDER,
    file: 'mine.json',
  });
  const { stamp } = await backend.readProjectFile(FOLDER, 'mine.json');
  write('mine.json', theirs);
  await expect(backend.linkProjectFile(id, FOLDER, 'mine.json', stamp)).rejects.toThrow(
    /changed while/,
  );
});

it('writes only what the preview showed', async () => {
  write('notes.json', SIMPLE);
  const { id } = await importFile('notes.json');
  await rename(id, 'Mine');
  const { stamp } = await backend.previewProjectSave(id, FOLDER, 'notes.json');
  await rename(id, 'Changed elsewhere');
  await expect(backend.saveProjectFile(id, FOLDER, 'notes.json', stamp)).rejects.toThrow(
    /Read the new preview/,
  );
  expect((await backend.readProjectFile(FOLDER, 'notes.json')).stamp).toBe(SIMPLE);
});

it('takes the newer version completely or not at all', async () => {
  write('notes.json', SIMPLE);
  const { id } = await importFile('notes.json');
  await rename(id, 'Mine');
  const mine = (await backend.getWorkflow(id))!;
  const theirs = { ...mine.definition, name: 'Theirs' };
  const copy = { ...mine.definition, id: 'wf-copy', name: 'Mine (copy)' };
  const newer = SIMPLE.replace('Weekly notes', 'Theirs');
  write('notes.json', newer);
  const link = { folder: FOLDER, file: 'notes.json' };
  const before = await backend.listWorkflows();
  await expect(
    backend.takeProjectFile(theirs, mine.updatedAt, copy, link, SIMPLE),
  ).rejects.toThrow(/changed while/);
  await expect(
    backend.takeProjectFile(theirs, mine.createdAt, copy, link, newer),
  ).rejects.toThrow(/A newer workflow was saved/);
  expect(await backend.listWorkflows()).toEqual(before);

  const taken = await backend.takeProjectFile(theirs, mine.updatedAt, copy, link, newer);
  expect(taken.stored.name).toBe('Theirs');
  expect(taken.copy?.id).toBe('wf-copy');
  expect(await only()).toMatchObject({ state: 'same', stamp: newer });
  // The version here stays in the history.
  const [kept] = await backend.listWorkflowVersions(id);
  expect((await backend.getWorkflowVersion(id, kept!.id))?.definition.name).toBe('Mine');
});

it('warns about keys and folders of this computer', async () => {
  write('notes.json', SIMPLE);
  const { id } = await importFile('notes.json');
  const before = await backend.previewProjectSave(id, FOLDER, 'notes.json');
  expect(before.notes).toEqual([]);
  const { definition } = (await backend.getWorkflow(id))!;
  definition.nodes[2]!.config.args = [`${FOLDER}/data`, `ghp_${'a1B2'.repeat(9)}`];
  await backend.saveWorkflow({ ...definition });
  const after = await backend.previewProjectSave(id, FOLDER, 'notes.json');
  expect(after.notes).toHaveLength(2);
});

it('says why a file cannot be opened', async () => {
  write('a.json', '{');
  write('b.json', '[]');
  write('c.json', '{"nodes":[],"connections":{}}');
  const { files } = await backend.listProjectFiles(FOLDER);
  expect(files.map((f) => f.problem)).toEqual([
    expect.stringContaining('valid JSON'),
    expect.stringContaining('not an Orchevia'),
    expect.stringContaining('not an Orchevia'),
  ]);
  await expect(backend.listProjectFiles('relative')).rejects.toThrow(/full path/);
});

it('names files plainly', () => {
  expect(projectFileName('Weekly notes: Überblick!')).toBe('weekly-notes-uberblick.json');
  expect(projectFileName('日本語')).toBe('workflow.json');
  for (const name of ['Ä 1', '', '../x', '.hidden', 'x'.repeat(200)])
    expect(isProjectFileName(projectFileName(name))).toBe(true);
  for (const name of ['../x.json', 'a/b.json', '.x.json', '.json', 'a.txt', 'a\\b.json'])
    expect(isProjectFileName(name)).toBe(false);
});

it('leaves a folder outside the project as it is', () => {
  const change = (path: string, by: typeof toAnyComputer): string => {
    const document = { defaults: { repoDir: path }, nodes: [] };
    by(document, FOLDER);
    return document.defaults.repoDir;
  };
  for (const [file, here] of [
    ['.', '/work/app'],
    ['./a/b', '/work/app/a/b'],
  ] as const) {
    expect(change(file, toThisComputer)).toBe(here);
    expect(change(here, toAnyComputer)).toBe(file);
  }
  for (const path of ['./../other', '../other', '~/x', '/etc', '/work/app/../x', 'src']) {
    expect(change(path, toThisComputer)).toBe(path);
    expect(change(path, toAnyComputer)).toBe(path);
  }
});

/** A file whose only step runs another workflow. */
const runs = (name: string, workflowId: string): string =>
  JSON.stringify({
    version: 1,
    name,
    nodes: [
      { key: 'start', type: 'start', config: {} },
      { key: 'below', type: 'workflow', label: 'Look closer', config: { workflowId } },
      { key: 'end', type: 'end', config: {} },
    ],
    edges: [
      { from: 'start', to: 'below' },
      { from: 'below', to: 'end' },
    ],
  });
const target = async (id: string): Promise<string | undefined> =>
  (await backend.getWorkflow(id))!.definition.nodes[1]?.config.workflowId;
const states = async (): Promise<string[]> =>
  (await backend.listProjectFiles(FOLDER)).files.map((file) => file.state);

it('lets files name each other, opened in any order', async () => {
  write('notes.json', SIMPLE);
  write('all.json', runs('All', './notes.json'));
  const all = await importFile('all.json');
  // The other one is not here yet: the step says which file to open.
  expect(await target(all.id)).toBe('./notes.json');
  const [issue] = checkNested(all, () => undefined);
  expect(issue?.message).toContain('notes.json');
  expect(await states()).toEqual(['same', 'new']);
  const notes = await importFile('notes.json');
  expect(await target(all.id)).toBe(notes.id);
  expect(await states()).toEqual(['same', 'same']);
  // The other way round, the step finds it at once.
  await backend.deleteWorkflow(all.id);
  const again = await importFile('all.json');
  expect(await target(again.id)).toBe(notes.id);
  expect(await states()).toEqual(['same', 'same']);
});

it('shows what the workflows that a file runs can do', async () => {
  const push = JSON.stringify({
    version: 1,
    name: 'Publish',
    nodes: [
      { key: 'push', type: 'command', config: { executable: 'git', args: ['push'] } },
    ],
    edges: [],
  });
  const of = async (name: string): Promise<string[]> => {
    const { files } = await backend.listProjectFiles(FOLDER);
    return projectFileRisks(files.find((f) => f.file === name)!);
  };
  const reads = [RISK_LABELS.readOnly];
  const missing = [...reads, expect.stringContaining('was not found')];
  const publishes = [...reads, RISK_LABELS.localWrite, RISK_LABELS.remoteWrite];
  write('all.json', runs('All', './middle.json'));
  // Nobody can tell what a workflow that is not there does.
  expect(await of('all.json')).toEqual(missing);
  write('middle.json', runs('Middle', './publish.json'));
  expect(await of('all.json')).toEqual(missing);
  write('publish.json', '{');
  expect(await of('all.json')).toEqual(missing);
  // Files beside it count, also through another one.
  write('publish.json', push);
  expect(await of('all.json')).toEqual(publishes);
  // So do the workflows here that the files became.
  await importFile('publish.json');
  await importFile('middle.json');
  expect(await of('all.json')).toEqual(publishes);
  // An id of another computer says nothing here, and a file may name itself.
  write('other.json', runs('Other', 'wf-elsewhere'));
  expect(await of('other.json')).toEqual(missing);
  write('self.json', runs('Self', './self.json'));
  expect(await of('self.json')).toEqual(reads);
});

it('says when the other workflow has no file', async () => {
  const notes = { ...(await backend.decodeWorkflowDocument(SIMPLE)), id: 'notes' };
  await backend.saveWorkflow(notes);
  const all = {
    ...(await backend.decodeWorkflowDocument(runs('All', 'notes'))),
    id: 'all',
  };
  await backend.saveWorkflow(all);
  const before = await backend.previewProjectSave('all', FOLDER, 'all.json');
  expect(before.notes.join(' ')).toContain(
    '“Look closer” runs “Weekly notes”, which is not in this folder',
  );
  await save('all', 'all.json');
  await save('notes', 'notes.json');
  // Now that one has a file, so the first file is out of date.
  expect(await states()).toEqual(['hereChanged', 'same']);
  const after = await backend.previewProjectSave('all', FOLDER, 'all.json');
  expect(after.notes).toEqual([]);
  expect(after.text).toContain('"./notes.json"');
  await save('all', 'all.json');
  expect(await states()).toEqual(['same', 'same']);
});

it('takes only a plain name beside the file', () => {
  expect(fileBeside(' ./notes.json ')).toBe('notes.json');
  for (const name of ['./../notes.json', './.orchevia/x.json', '/etc/passwd', 'wf-1', ''])
    expect(fileBeside(name)).toBeNull();
});
