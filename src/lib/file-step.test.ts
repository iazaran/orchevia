import { describe, expect, it } from 'vitest';
import shared from '../test/file-step.json';
import {
  asName,
  fileList,
  filePath,
  fileProblems,
  isTooLong,
  joinPlace,
  needsCare,
  numberedPath,
  splitPlace,
  type FileWork,
} from './file-step';
import { originsOf } from './outside';
import { rowsFor, tableFile } from './table-file';
import type { Workflow, WorkflowNode } from './workflow';

// `crates/core/src/file_step_tests.rs` reads the same file.
describe('what the core and the interface share', () => {
  it.each(shared.names)('makes a name of %j', (text, name) => {
    expect(asName(text)).toBe(name);
  });

  it.each(shared.rows)('adds rows: $about', (row) => {
    const add = (): unknown => rowsFor(row.head, row.text, row.sign ?? ',', true);
    if (row.error !== undefined) expect(add).toThrow(row.error);
    else
      expect(add()).toEqual({
        lines: row.lines,
        count: row.count,
        leftOut: row.leftOut ?? [],
      });
  });

  it.each(shared.recordProblems as [Partial<FileWork>, string[]][])(
    'knows what a table misses: %j',
    (work, problems) => {
      const records = { fields: [{ name: 'Number', type: 'text', key: true }] };
      const whole = { action: 'record', records, ...work } as FileWork;
      expect(fileProblems(whole)).toEqual(problems);
    },
  );

  it.each(shared.tables)('makes a table of %j', (text = '', table, kind) => {
    expect(tableFile(text, kind === 'tsv' ? '\t' : ',', true)).toBe(table);
  });
});

const step = (id: string, type: WorkflowNode['type'], file?: FileWork): WorkflowNode => ({
  id,
  type,
  position: { x: 0, y: 0 },
  config: file === undefined ? {} : { file },
});
const flow = (...nodes: WorkflowNode[]): Workflow => ({
  id: 'w',
  name: 'W',
  schemaVersion: 6,
  nodes,
  edges: [],
});

describe('where a file goes', () => {
  const saved: FileWork = { action: 'save', path: 'notes/a.md', text: 'x' };
  const workflow = flow(step('ai', 'agent'), step('file', 'file', saved));
  const vars = {
    'node.ai.output': '../../.ssh/keys\nmore',
    'node.file.output': '/work/notes/a (2).md',
    'input.folder': '/work/My notes',
    'input.mailSubject': '../Offer: 50%',
    'run.date': '2026-12-24',
  };
  const place = (
    action: FileWork['action'],
    path: string,
    outside: string[] = [],
  ): string => filePath({ action, path, text: 'x' }, originsOf(workflow, outside), vars);

  it('lets only the person choose the folder', () => {
    expect(place('save', '{{input.folder}}/{{run.date}}.md')).toBe(
      '/work/My notes/2026-12-24.md',
    );
    // What a step wrote is a name in that folder, never another place.
    expect(place('save', 'out/{{node.ai.output}}.md')).toBe('out/ssh-keys.md');
    expect(place('add', '{{node.file.output}}')).toBe('/work/notes/a (2).md');
    // Reading may follow a path that a step found, unless others wrote it.
    expect(place('read', '{{input.mailSubject}}', ['mailSubject'])).toBe('Offer- 50%');
  });

  it('says what is wrong with a path', () => {
    expect(() => place('save', '{{node.ai.output}}.pdf')).toThrow('.pdf file');
    expect(() => place('read', '{{node.ai.output}}')).toThrow('more than one line');
    expect(() =>
      filePath({ action: 'save', path: '{{node.ai}}.md' }, originsOf(workflow, []), {
        'node.ai': '...',
      }),
    ).toThrow('The file has no name');
    expect(() => place('save', 'in/{{node.ai.output}}/../../b.md')).toThrow(
      'cannot stand after a name',
    );
    expect(place('save', 'in/../{{node.ai.output}}.md')).toBe('in/../ssh-keys.md');
  });

  it('wants a name for the file that it writes, however its path is written', () => {
    const says: Record<string, string> = { name: 'Write the name', text: 'saves texts' };
    for (const [path = '', wrong] of shared.paths) {
      const problem = fileProblems({ action: 'save', path: path ?? '', text: 'x' })[0];
      if (wrong === null || wrong === undefined)
        expect(problem, path ?? '').toBeUndefined();
      else {
        expect(problem, path ?? '').toContain(says[wrong]);
        expect(() => place('save', path ?? '')).toThrow(says[wrong]);
      }
    }
    for (const [path, climbs] of shared.climbs as [string, boolean][])
      if (climbs) expect(() => place('save', path), path).toThrow('cannot stand after');
      else expect(place('save', path)).toMatch(/\.\.\/ssh-keys\.md$/);
    expect(fileProblems({ action: 'save', path: '.', text: 'x' })).toHaveLength(1);
    expect(fileProblems({ action: 'list', path: '/work/' })).toEqual([]);
    expect(fileProblems({ action: 'save', path: '.env', text: 'x' })).toEqual([]);
  });

  it('knows when a text is not all the person’s own', () => {
    const care = (text: string, outside: string[] = []): boolean =>
      needsCare({ action: 'add', path: 'a.csv', text }, originsOf(workflow, outside));
    expect(care('{{input.folder}} {{run.date}}')).toBe(false);
    expect(care('{{node.ai.output}}')).toBe(true);
    expect(care('{{input.mailSubject}}', ['mailSubject'])).toBe(true);
  });
});

describe('the settings of the step', () => {
  it('names what is missing', () => {
    expect(fileProblems({ action: 'list', path: ' ' })).toEqual([
      'Choose the folder to list.',
    ]);
    expect(fileProblems({ action: 'save', path: '' })).toEqual([
      'Choose the file.',
      'Write what goes into the file.',
    ]);
    expect(fileProblems({ action: 'read', path: 'offer.pdf' })).toEqual([]);
  });

  it.each([
    ['notes/a.md', 'notes', 'a.md'],
    ['a.md', '', 'a.md'],
    ['/a.md', '/', 'a.md'],
    ['C:\\Work\\a.md', 'C:\\Work', 'a.md'],
    ['C:\\a.md', 'C:\\', 'a.md'],
    ['', '', ''],
  ])('shows %j as a folder and a name', (path, folder, name) => {
    expect(splitPlace(path)).toEqual({ folder, name });
    expect(joinPlace(folder, name)).toBe(path);
  });

  it('gives a whole list, and says what is not in it', () => {
    const files = Array.from({ length: 1200 }, (_, n) => ({ name: `${String(n)}.md` }));
    const { text, note } = fileList(files, 1200);
    expect(JSON.parse(text)).toHaveLength(1000);
    expect(note).toBe(
      'The folder has 200 more files. Only the newest 1000 are in the list.',
    );
    const long = files.slice(0, 1000).map(({ name }) => ({ name: name.padEnd(400) }));
    const short = fileList(long, 1000);
    expect(short.text.length).toBeLessThanOrEqual(200_000);
    expect(JSON.parse(short.text)).toHaveLength(429);
    expect(fileList([], 0)).toEqual({ text: '[]', note: '' });
    expect(isTooLong('é'.repeat(200_000))).toBe(false);
    expect(isTooLong('é'.repeat(200_001))).toBe(true);
  });

  it('counts files with the same name', () => {
    expect(numberedPath('a/week.md', 1)).toBe('a/week.md');
    expect(numberedPath('a.b/week.md', 2)).toBe('a.b/week (2).md');
    expect(numberedPath('a.b/week', 3)).toBe('a.b/week (3)');
  });
});
