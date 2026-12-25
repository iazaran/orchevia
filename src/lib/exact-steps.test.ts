import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { outsideKind } from './exact-steps';
import type { WorkflowNode } from './workflow';

// The engine reads the same cases.
const { cases } = JSON.parse(readFileSync('src/test/outside-kinds.json', 'utf8')) as {
  cases: (Pick<WorkflowNode, 'type' | 'config'> & { kind: string | null })[];
};

it.each(cases)('knows what $type does outside: $kind $config', ({ kind, ...node }) => {
  expect(outsideKind({ ...node, id: 'one', position: { x: 0, y: 0 } })).toBe(kind);
});
