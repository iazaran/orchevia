import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createDefaultProfile } from './agents';
import {
  asksFirst,
  chosenFileProblem,
  pickedNameProblem,
  ruleSign,
} from './picked-names';
import { createEmptyWorkflow, type Workflow } from './workflow';

// The engine reads the same cases before a run.
const shared = JSON.parse(readFileSync('src/test/picked-names.json', 'utf8')) as {
  keeps: { path: string; ok: boolean; says?: string }[];
  rules: { path: string; sign: string | null; at?: string }[];
};

it.each(shared.keeps)('knows whether $path stays the same as text', (one) => {
  expect(pickedNameProblem(one.path)).toBe(one.ok ? null : one.says);
});

it.each(shared.rules)('knows whether a rule can name $path alone', (one) => {
  expect(ruleSign(one.path)).toEqual(
    one.sign === null ? null : { at: one.at, sign: one.sign },
  );
});

it('takes a backslash for a folder only on Windows', () => {
  expect(ruleSign('C:\\Users\\me\\a.txt')).toBeNull();
  expect(ruleSign('\\\\server\\share\\[a].txt')).toEqual({ at: '[a].txt', sign: '[' });
});

it('refuses such a name only for an AI that needs a rule for it', () => {
  const claude = createDefaultProfile('claude');
  const flow = (agentProfileId: string, workingDir?: string): Workflow => {
    const workflow = createEmptyWorkflow('Read');
    workflow.nodes.push({
      id: 'think',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId, ...(workingDir !== undefined && { workingDir }) },
    });
    return workflow;
  };
  const path = '/home/me/shop/[id].tsx';
  const said =
    'The name “[id].tsx” has “[” in it, so this AI cannot be allowed to read it and nothing else. Rename it, then choose it again.';
  const codex = createDefaultProfile('codex');
  const free = { ...claude, id: 'free', permissionLevel: 'fullAccess' as const };
  const own = { ...claude, id: 'own', extraArgs: ['--permission-mode', 'plan'] };
  const all = [claude, codex, free, own];
  expect(chosenFileProblem(path, flow(claude.id), all, null)).toBe(said);
  expect(chosenFileProblem(path, flow(claude.id), all, 'cliSettings')).toBe(said);
  expect(chosenFileProblem(path, flow(claude.id, '/home/me/sho'), all, null)).toBe(said);
  expect(chosenFileProblem('/home/me/a.txt', flow(claude.id), all, null)).toBeNull();
  // It is in the folder where the AI works, or the AI may read everything.
  expect(
    chosenFileProblem(path, flow(claude.id, '/home/me/shop/'), all, null),
  ).toBeNull();
  expect(chosenFileProblem(path, flow(claude.id), all, 'fullAccess')).toBeNull();
  for (const { id } of [codex, free, own])
    expect(chosenFileProblem(path, flow(id), all, null), id).toBeNull();
  expect(all.map((one) => asksFirst(one, null))).toEqual([true, false, false, false]);
});
