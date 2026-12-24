/** The made-up examples of the templates in the browser copy. The desktop app
 * tests the same file in `crates/core/src/templates/samples_tests.rs`. */
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests } from './backend';
import type { Trial } from './examples';
import templateSamples from './template-samples.json';
import { builtinTemplates } from './templates';

/** A busy computer needs longer than the second that is usual. */
const WAIT = { timeout: 10_000 };
vi.setConfig({ testTimeout: 30_000 });

let backend: ReturnType<typeof __setMockBackendForTests>;

beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});

/** A workflow of a template, as somebody makes it. */
async function made(templateId: string): Promise<string> {
  const template = builtinTemplates().find(({ id }) => id === templateId);
  if (template === undefined) throw new Error(templateId);
  const writer = await backend.saveAgentProfile(createDefaultProfile('claude'));
  const roles = template.workflow.nodes.flatMap(({ config }) => config.agentRole ?? []);
  const { workflow } = await backend.instantiateTemplate(
    templateId,
    true,
    Object.fromEntries(roles.map((role) => [role, writer.id])),
  );
  return (await backend.saveWorkflow(workflow)).id;
}

it.each(Object.keys(templateSamples))(
  'tests a new workflow of %s with its examples, for free',
  async (templateId) => {
    const id = await made(templateId);
    const all = (templateSamples as Record<string, { name: string }[]>)[templateId] ?? [];
    expect(await backend.addTemplateSamples(id, templateId)).toBe(all.length);
    const examples = await backend.listExamples(id);
    expect(examples.map(({ name }) => name).sort()).toEqual(
      all.map(({ name }) => name).sort(),
    );
    expect(examples.every(({ invented }) => invented)).toBe(true);
    const workflow = (await backend.getWorkflow(id))?.definition;
    if (workflow === undefined) throw new Error('gone');

    const free = { ask: false, read: false };
    const { id: trialId } = await backend.startTrial(workflow, null, [], free);
    const trial = await vi.waitFor(async (): Promise<Trial> => {
      const now = await backend.getTrial(trialId);
      if (now?.state !== 'done') throw new Error('not yet');
      return now;
    }, WAIT);
    const found = trial.cases.map(({ name, verdict, now }) => [
      name,
      verdict,
      now?.untested ?? [],
    ]);
    expect(found).toEqual(trial.cases.map(({ name }) => [name, 'same', []]));
    expect(trial.cases.every(({ asked, costUsd }) => asked.length + costUsd === 0)).toBe(
      true,
    );
  },
);

it('refuses a workflow that the template did not make', async () => {
  const id = await made('mail-replies');
  await expect(backend.addTemplateSamples(id, 'mail-invoices')).rejects.toThrow(
    'This workflow is not the one that the template made any more.',
  );
  expect(await backend.addTemplateSamples(id, 'first-workflow')).toBe(0);
  expect(await backend.listExamples(id)).toEqual([]);
});
