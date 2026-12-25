import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import type { DataOp } from '../lib/data-change';
import { setWordsForTests } from '../lib/language';
import {
  createEmptyWorkflow,
  type Workflow,
  type WorkflowDefaults,
} from '../lib/workflow';
import { setUiMode } from '../lib/ui-mode';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { LocalFields } from './AnswerLanguage';
import { NodeInspector } from './NodeInspector';

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});
afterEach(() => {
  setWordsForTests('en', null);
  vi.restoreAllMocks();
});

async function open(
  selected: string | null,
  defaults?: WorkflowDefaults,
): Promise<string> {
  const { defaults: _own, ...workflow }: Workflow = createEmptyWorkflow('Replies');
  const writer = await backend.saveAgentProfile(createDefaultProfile('claude'));
  workflow.nodes.push({
    id: 'write',
    type: 'agent',
    label: 'Write a reply',
    position: { x: 0, y: 0 },
    config: { agentProfileId: writer.id, prompt: 'Reply to {{input.mail}}' },
  });
  const stored = await backend.saveWorkflow({
    ...workflow,
    ...(defaults !== undefined && { defaults }),
  });
  useAppStore.setState({
    workflows: [stored],
    profiles: [writer],
    activeWorkflowId: stored.id,
    selectedNodeId: selected,
    selectedEdgeId: null,
    overlayRunId: null,
  });
  setUiMode('simple');
  render(
    <main>
      <NodeInspector />
    </main>,
  );
  return stored.id;
}
const saved = async (id: string): Promise<Workflow | undefined> =>
  (await backend.getWorkflow(id))?.definition;

it('has one setting for a workflow, also in the Simple view', async () => {
  const user = userEvent.setup();
  const id = await open(null, { language: 'automatic' });
  const choice = screen.getByRole('combobox', { name: 'Language of the results' });
  expect(choice).toHaveValue('automatic');
  expect(choice).toHaveAccessibleDescription(
    'A reply is in the language of the message that it answers. What is for you is in the language of the app: English. When you write a task in another language, its answer is in the language of the task.',
  );
  expect(
    within(choice)
      .getAllByRole('option')
      .map((one) => one.textContent),
  ).toEqual(['Automatic', 'English', 'Français', 'Nederlands', 'Deutsch', 'Español']);
  await user.selectOptions(choice, 'nl');
  expect(choice).toHaveAccessibleDescription(
    'Everything that people read is in Nederlands, also a reply to a message in another language.',
  );
  await waitFor(async () => expect((await saved(id))?.defaults?.language).toBe('nl'));
  await expectNoAxeViolations(document.body);
});

it('says the same about a task in another language in every app', async () => {
  setWordsForTests('nl', {});
  await open(null, { language: 'automatic' });
  expect(
    screen.getByRole('combobox', { name: 'Language of the results' }),
  ).toHaveAccessibleDescription(
    'A reply is in the language of the message that it answers. What is for you is in the language of the app: Nederlands. When you write a task in another language than this one or English, its answer is in the language of the task.',
  );
});

it('says that a workflow from before has no choice, and leaves it so', async () => {
  const user = userEvent.setup();
  const id = await open(null);
  const choice = screen.getByRole('combobox', { name: 'Language of the results' });
  expect(choice).toHaveValue('');
  expect(choice).toHaveAccessibleDescription(
    'Each AI decides by itself, and Orchevia writes in English, as before.',
  );
  expect((await saved(id))?.defaults).toBeUndefined();
  await user.selectOptions(choice, 'automatic');
  await waitFor(async () =>
    expect((await saved(id))?.defaults?.language).toBe('automatic'),
  );
  expect(within(choice).queryByRole('option', { name: 'Not chosen' })).toBeNull();
});

it('lets one AI step differ from its workflow, under More settings', async () => {
  const user = userEvent.setup();
  const id = await open('write', { language: 'fr' });
  await user.click(screen.getByText('More settings'));
  const choice = screen.getByRole('combobox', { name: 'Language of its answer' });
  expect(choice).toHaveValue('');
  expect(choice).toHaveAccessibleDescription(
    /^Everything that people read is in Français/,
  );
  const language = async (): Promise<string | undefined> =>
    (await saved(id))?.nodes.find((node) => node.id === 'write')?.config.language;
  await user.selectOptions(choice, 'de');
  await waitFor(async () => expect(await language()).toBe('de'));
  expect(screen.getByText('More settings')).toHaveTextContent('· set: language');
  await user.selectOptions(choice, 'Like the workflow');
  await waitFor(async () => expect(await language()).toBeUndefined());
});

it('writes chosen fields of a text as people do', async () => {
  const user = userEvent.setup();
  type TextOp = Extract<DataOp, { op: 'text' }>;
  const now: { op: DataOp } = {
    op: {
      op: 'text',
      template: '{{itemIndex}}. {{item.invoice}}: {{item.amount}}, {{item.due}}',
    },
  };
  function Host(): React.JSX.Element {
    const [op, setOp] = useState(now.op as TextOp);
    return (
      <LocalFields
        op={op}
        onChange={(next) => {
          now.op = next;
          setOp(next as TextOp);
        }}
      />
    );
  }
  render(
    <main>
      <Host />
    </main>,
  );
  const group = screen.getByRole('group', { name: 'Dates and numbers for people' });
  expect(within(group).getAllByRole('checkbox')).toHaveLength(3);
  await user.click(within(group).getByRole('checkbox', { name: 'due' }));
  await user.click(within(group).getByRole('checkbox', { name: 'amount' }));
  expect(now.op).toMatchObject({ local: ['amount', 'due'] });
  await user.click(within(group).getByRole('checkbox', { name: 'due' }));
  await user.click(within(group).getByRole('checkbox', { name: 'amount' }));
  expect(now.op).not.toHaveProperty('local');
  await expectNoAxeViolations(document.body);
});
