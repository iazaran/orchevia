import { describe, expect, it } from 'vitest';
import cases from '../test/outside.json';
import { originsOf, outsideInputsOf, scriptProblem } from './outside';
import type { WatcherKind } from './scheduler';
import { safeEventValue, safeLink } from './watch';
import type { Workflow } from './workflow';

describe('texts of others in a run', () => {
  // The same cases as in `outside_tests.rs`.
  it.each(cases)('$name', ({ kind, nodes, origins, problems }) => {
    const workflow = { nodes, edges: [] } as unknown as Workflow;
    const found = originsOf(workflow, outsideInputsOf(kind as WatcherKind));
    if (origins !== null)
      expect(
        Object.fromEntries(
          [...found.kinds].filter(
            ([name]) => name.startsWith('node.') && !name.endsWith('.output'),
          ),
        ),
      ).toEqual(origins);
    expect(
      workflow.nodes
        .filter((node) => scriptProblem(node, found) !== null)
        .map((node) => node.id),
    ).toEqual(problems);
  });

  it('says how to write the script instead', () => {
    const [node] = [
      {
        id: 'a',
        type: 'command',
        config: { executable: 'sh', args: ['-c', '{{ input.entryUrl }}'] },
      },
    ] as unknown as Workflow['nodes'];
    if (node === undefined) throw new Error('no step');
    const origins = originsOf(
      { nodes: [node], edges: [] } as unknown as Workflow,
      outsideInputsOf('newEntry'),
    );
    expect(scriptProblem(node, origins)).toContain('{{input.entryUrl}}');
  });

  it('cleans the address of a page like the app does', () => {
    expect(safeLink('https://a.example/x?utm_source=feed&id=1&fbclid=2#top')).toBe(
      'https://a.example/x?id=1#top',
    );
    expect(safeLink('https://a.example/?utm_source=x')).toBe('https://a.example/');
    expect(safeLink('https://a.example/é b')).toBe('https://a.example/%C3%A9%20b');
    expect(safeEventValue('entryUrl', `https://a.example/${'x'.repeat(2000)}`)).toBe(
      false,
    );
  });
});
