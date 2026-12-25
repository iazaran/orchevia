import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cleanPaths,
  inputFiles,
  inputInWords,
  inputPathKind,
  inputSettingsProblem,
  inputValueKind,
  listOfFiles,
  normalizePathInput,
  resolveRunInputs,
  createEmptyWorkflow,
} from './workflow';
import { decodeDocument } from './workflow-document';

const fixture = JSON.parse(readFileSync('src/test/path-inputs.json', 'utf8')) as {
  cases: [string, string][];
  lists: [string, string[]][];
};

describe('file and folder inputs (v0.5.2)', () => {
  it('cleans pasted paths exactly like the desktop app', () => {
    expect(fixture.cases.length).toBeGreaterThan(10);
    for (const [input, expected] of fixture.cases)
      expect(normalizePathInput(input), JSON.stringify(input)).toBe(expected);
  });

  it('reads several files exactly like the desktop app', () => {
    for (const [input, expected] of fixture.lists)
      expect(inputFiles(input), JSON.stringify(input)).toEqual(expected);
    expect(listOfFiles([])).toBe('');
    // Cleaned once more, a list stays as it is.
    const list = cleanPaths('files', ' "/a/x.txt" \n/a/x.txt\nfile:///a/y%20z.txt');
    expect(list).toBe('["/a/x.txt","/a/y z.txt"]');
    expect(cleanPaths('files', list)).toBe(list);
    expect(inputInWords(list)).toBe('x.txt, y z.txt');
    expect(inputInWords('[draft] hello')).toBe('[draft] hello');
  });

  it('takes no more files than a run does', () => {
    const inputs = [{ name: 'letters', kind: 'files' as const }];
    const list = (count: number): string =>
      Array.from({ length: count }, (_, index) => `${String(index)}.txt`).join('\n');
    const values = (count: number): Record<string, string> => ({ letters: list(count) });
    const twice = { letters: `${list(200)}\n${list(200)}` };
    expect(inputFiles(resolveRunInputs(inputs, twice)['letters'] ?? '')).toHaveLength(
      200,
    );
    expect(() => resolveRunInputs(inputs, values(201))).toThrow(
      "Workflow input 'letters' names 201 files, and 200 is the most.",
    );
    // A dry run reads nothing.
    expect(resolveRunInputs(inputs, values(201), true)).toBeDefined();
  });

  it('reports the same settings problems as Rust', () => {
    const base = { name: 'tone' };
    expect(inputSettingsProblem({ ...base, kind: 'files', options: ['a.md'] })).toBe(
      "Input 'tone' asks for files, so it cannot also offer choices.",
    );
    expect(
      inputSettingsProblem({ ...base, kind: 'file', description: 'Any.' }),
    ).toBeNull();
    expect(inputSettingsProblem({ ...base, kind: ' folder ' })).toBeNull();
    expect(inputSettingsProblem({ ...base, kind: 'image' })).toBe(
      "Input 'tone' asks for 'image'; use file, files, folder or leave it as text.",
    );
    expect(inputSettingsProblem({ ...base, kind: 'file', options: ['a.md'] })).toBe(
      "Input 'tone' asks for a file, so it cannot also offer choices.",
    );
    expect(inputSettingsProblem({ ...base, kind: 'folder', multiline: true })).toBe(
      "Input 'tone' asks for a folder, so it cannot also be long text.",
    );
  });

  it('reads the kind the editor shows', () => {
    expect(inputPathKind({ name: 'a', kind: 'file' })).toBe('file');
    expect(inputPathKind({ name: 'a', kind: 'image' })).toBeNull();
    expect(inputValueKind({ name: 'a' })).toBe('text');
    expect(inputValueKind({ name: 'a', multiline: true })).toBe('long');
    expect(inputValueKind({ name: 'a', kind: 'folder' })).toBe('folder');
    expect(inputValueKind({ name: 'a', kind: 'image' })).toBe('unknown');
  });

  it('keeps the kind through a workflow document and refuses a wrong type', () => {
    const workflow = {
      ...createEmptyWorkflow('Docs'),
      inputs: [{ name: 'doc', kind: 'file' }],
    };
    expect(decodeDocument(JSON.stringify(workflow), [], {}).inputs).toEqual([
      { name: 'doc', kind: 'file' },
    ]);
    expect(() =>
      decodeDocument(
        JSON.stringify({ ...workflow, inputs: [{ name: 'doc', kind: 1 }] }),
        [],
        {},
      ),
    ).toThrow(/kind/);
  });
});
