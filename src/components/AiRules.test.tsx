import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { setUiMode } from '../lib/ui-mode';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { NodeInspector } from './NodeInspector';

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});

async function open(
  selected: string | null,
  rules = '',
  withAi = true,
  mode: 'simple' | 'advanced' = 'simple',
): Promise<string> {
  const made = createEmptyWorkflow('Replies');
  const writer = await backend.saveAgentProfile(createDefaultProfile('claude'));
  if (withAi)
    made.nodes.push({
      id: 'write',
      type: 'agent',
      label: 'Write a reply',
      position: { x: 0, y: 0 },
      config: { agentProfileId: writer.id, prompt: 'Reply to {{input.mail}}' },
    });
  const stored = await backend.saveWorkflow({
    ...made,
    inputs: [{ name: 'mail', label: 'The mail' }],
    defaults: { language: 'automatic', ...(rules !== '' && { aiRules: rules }) },
  });
  useAppStore.setState({
    workflows: [stored],
    profiles: [writer],
    activeWorkflowId: stored.id,
    selectedNodeId: selected,
    selectedEdgeId: null,
    overlayRunId: null,
  });
  setUiMode(mode);
  render(
    <main>
      <NodeInspector />
    </main>,
  );
  return stored.id;
}
const saved = async (id: string): Promise<Workflow | undefined> =>
  (await backend.getWorkflow(id))?.definition;

it('has one text for all AI steps in the settings of the workflow', async () => {
  const user = userEvent.setup();
  const id = await open(null);
  const field = screen.getByRole('textbox', {
    name: 'Rules for every AI step (optional)',
  });
  expect(field).toHaveAccessibleDescription(
    'Each AI of this workflow reads them before its task, so you write them only once. A step can do without them.',
  );
  await user.type(field, 'Write short sentences.');
  const insert = screen.getByRole('combobox', { name: 'Insert an answer or the date…' });
  // Only what is there before the first step.
  expect(
    within(insert)
      .getAllByRole('option')
      .map((one) => one.textContent),
  ).toEqual([
    'Insert an answer or the date…',
    'Input: The mail',
    'Date of the run',
    'Time of the run',
    'Weekday of the run',
    'Name of the workflow',
  ]);
  await user.selectOptions(insert, 'Date of the run');
  await waitFor(async () =>
    expect((await saved(id))?.defaults?.aiRules).toBe(
      'Write short sentences. {{run.date}}',
    ),
  );
  await user.clear(field);
  await waitFor(async () =>
    expect((await saved(id))?.defaults).toEqual({ language: 'automatic' }),
  );
  await expectNoAxeViolations(document.body);
});

it('says at once what the rules cannot use', async () => {
  await open(null, 'Keep to {{node.write.output}}.');
  expect(
    screen.getByText(/^The rules for every AI step use \{\{node\.write\.output\}\}\./),
  ).toBeVisible();
});

it('does not ask for rules that nobody would read', async () => {
  await open(null, '', false);
  expect(screen.queryByText('Rules for every AI step (optional)')).toBeNull();
});

it('shows them in an AI step, which can leave them out', async () => {
  const user = userEvent.setup();
  const id = await open('write', 'Write short sentences.');
  await user.click(screen.getByText('The rules of this workflow come first.'));
  expect(screen.getByText('Write short sentences.')).toBeVisible();
  await user.click(
    screen.getByRole('checkbox', { name: 'Leave the rules out in this step' }),
  );
  expect(
    screen.getByText('This step does without the rules of this workflow.'),
  ).toBeVisible();
  const skips = async (): Promise<boolean | undefined> =>
    (await saved(id))?.nodes.find((node) => node.id === 'write')?.config.skipAiRules;
  await waitFor(async () => expect(await skips()).toBe(true));
  await expectNoAxeViolations(document.body);
  await user.click(
    screen.getByRole('button', { name: 'Change the rules for all AI steps' }),
  );
  expect(
    screen.getByRole('textbox', { name: 'Rules for every AI step (optional)' }),
  ).toHaveValue('Write short sentences.');
});

it('says nothing in the steps of a workflow without rules', async () => {
  await open('write');
  expect(screen.queryByText('The rules of this workflow come first.')).toBeNull();
});

it('are in what the AI gets and in the exact command', async () => {
  const user = userEvent.setup();
  const id = await open('write', 'Write short sentences.', true, 'advanced');
  const asked = vi.spyOn(backend, 'previewAgentCommand');
  await user.click(screen.getByRole('button', { name: 'Show the exact command' }));
  const whole =
    '## Rules for every AI step of this workflow\n\nWrite short sentences.\n\n## The task of this step\n\nReply to {{input.mail}}';
  expect(asked.mock.calls[0]?.[1]).toBe(whole);
  const workflow = await saved(id);
  if (workflow === undefined) throw new Error('Not saved.');
  const preview = await backend.previewAiText(workflow, 'write', { mail: 'Hello' });
  expect(preview.text).toContain(whole.replace('{{input.mail}}', 'Hello'));
});
