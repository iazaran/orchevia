import { describe, expect, it } from 'vitest';
import listing from '../test/run-file-listing.json';
import outputs from '../test/run-file-outputs.json';
import {
  canOpenFile,
  fileKindOf,
  isListedRunFile,
  requestedRunPaths,
  returnedRunPaths,
  commandRunPaths,
  creatorSeries,
  formatBytes,
  previewDataUrl,
  workspaceFolder,
  workspaceFolderName,
} from './outputs';

describe('run files', () => {
  // Shared with `kinds_follow_the_extension` in crates/core/src/outputs.rs.
  it('reads the kind from the extension like the desktop app', () => {
    const cases: [string, string][] = [
      ['cover.PNG', 'image'],
      ['a/b/shot.webp', 'image'],
      ['logo.svg', 'image'],
      ['clip.mp4', 'video'],
      ['clip.webm', 'video'],
      ['voice.mp3', 'audio'],
      ['deck.pdf', 'pdf'],
      ['post.md', 'markdown'],
      ['data.csv', 'text'],
      ['requested.patch', 'text'],
      ['page.html', 'text'],
      ['brief.docx', 'document'],
      ['archive.zip', 'other'],
      ['Makefile', 'other'],
      ['.env', 'other'],
    ];
    for (const [name, kind] of cases) expect(fileKindOf(name), name).toBe(kind);
  });

  it('matches the desktop path, request and result rules', () => {
    expect(listing.length).toBeGreaterThan(20);
    for (const { path, listed } of listing)
      expect(isListedRunFile(path), path).toBe(listed);
    for (const sample of outputs) {
      if (sample.prompt !== undefined)
        expect(requestedRunPaths(sample.prompt)).toEqual(sample.paths);
      else
        expect(
          returnedRunPaths(sample.stdout, sample.metadata, sample.creator === true),
        ).toEqual(sample.paths);
    }
  });

  it('recognizes optional charts and alternative image formats only with the legacy creator instructions', () => {
    const example = 'Write image-1.svg, image-2.svg and so on.';
    expect(creatorSeries(example, 3)).toEqual([]);
    const instruction =
      ' Save files in the current folder only, overwrite your own earlier versions, and end by listing the files you wrote.';
    expect(creatorSeries(example + instruction, 3)).toEqual([
      'image-1.svg',
      'image-2.svg',
      'image-3.svg',
    ]);
    expect(
      creatorSeries('Save chart-1.png, chart-2.png and so on.' + instruction, 0),
    ).toEqual(['chart-1.png', 'chart-2.png', 'chart-3.png']);
  });

  it('limits shell simulations to named outputs and the current run folder', () => {
    expect(
      commandRunPaths(
        ['-c', 'echo private > stage.json; echo final > outputs/result.csv'],
        'r',
      ),
    ).toEqual(['outputs/result.csv']);
    expect(
      commandRunPaths(
        ['-c', "echo x > outputs/private.json; echo 'Output: requested.patch'"],
        'r',
      ),
    ).toEqual(['requested.patch']);
    expect(commandRunPaths(['--output', 'result.pdf', 'input.jpg'], 'r')).toEqual([
      'result.pdf',
    ]);
    expect(
      commandRunPaths(
        [
          '-c',
          'cat inputs/in.md; echo x > outputs/r/file.json; cat outputs/old/file.json',
        ],
        'r',
      ),
    ).toEqual(['outputs/r/file.json']);
  });

  it('never offers to open scripts or programs', () => {
    expect(canOpenFile('x.mp4')).toBe(true);
    expect(canOpenFile('x.csv')).toBe(true);
    for (const name of [
      'run.sh',
      'tool.py',
      'app.js',
      'x.desktop',
      'x.command',
      'x.exe',
      'page.html',
      'feed.xml',
      'image-1.svg',
    ])
      expect(canOpenFile(name), name).toBe(false);
  });

  it('formats sizes and data URLs', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB');
    expect(
      previewDataUrl({
        path: '/x.png',
        kind: 'image',
        mime: 'image/png',
        size: 4,
        base64: 'iVBORw==',
        truncated: false,
      }),
    ).toBe('data:image/png;base64,iVBORw==');
    expect(
      previewDataUrl({
        path: '/x.mp4',
        kind: 'video',
        mime: 'video/mp4',
        size: 9e9,
        truncated: true,
      }),
    ).toBeNull();
  });
});

describe('workspace folders', () => {
  // Shared with `folder_names_are_readable_and_safe` in crates/core/src/workspace.rs.
  it('names folders like the desktop app', () => {
    const cases: [string, string, string][] = [
      ['Blog Post from a Brief', 'wf-mwxtc6717ulqfo', 'Blog Post from a Brief (7ulqfo)'],
      ['a/b\\c:d', 'wf-1', 'a-b-c-d (wf1)'],
      ['../escape', 'x', 'escape (x)'],
      ['  ..hidden  ', 'ABCdef123', 'hidden (def123)'],
      ['Tabs\tand\nnewlines', 'wf', 'Tabs-and-newlines (wf)'],
      ['Résumé ✨ kit', 'wf', 'Résumé - kit (wf)'],
      ['///', 'wf-7', 'Workflow (wf7)'],
      ['...', '..', 'Workflow'],
      ['trailing dots...', 'wf', 'trailing dots (wf)'],
    ];
    for (const [name, id, expected] of cases)
      expect(workspaceFolderName(name, id), name).toBe(expected);
    expect(Array.from(workspaceFolderName('x'.repeat(200), 'abc'))).toHaveLength(86);
    expect(workspaceFolderName('Same', 'wf-aaaaaa')).not.toBe(
      workspaceFolderName('Same', 'wf-bbbbbb'),
    );
  });

  it('joins the root and the folder name', () => {
    expect(
      workspaceFolder('/home/me/Documents/Orchevia/', 'Launch kit / spring', 'w'),
    ).toBe('/home/me/Documents/Orchevia/Launch kit - spring (w)');
  });
});
