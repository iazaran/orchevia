import { beforeEach, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ConditionClause } from '../lib/conditions';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ConditionEditor } from './ConditionEditor';

const saved = (): Workflow | undefined => useAppStore.getState().workflows[0]?.definition;

async function open(clause: ConditionClause): Promise<void> {
  const workflow = createEmptyWorkflow('Hours');
  workflow.inputs = [{ name: 'closes', label: 'Open until' }];
  workflow.nodes.push({
    id: 'late',
    type: 'condition',
    position: { x: 0, y: 0 },
    config: { condition: { logic: 'and', clauses: [clause] } },
  });
  const stored = await getBackend().saveWorkflow(workflow);
  useAppStore.setState({ workflows: [stored], activeWorkflowId: stored.id });
  const Form = (): React.JSX.Element => {
    const now = useAppStore((s) => s.workflows[0]?.definition);
    return now === undefined ? <></> : <ConditionEditor workflow={now} nodeId="late" />;
  };
  render(<Form />);
}
const clause = (): ConditionClause | undefined =>
  saved()?.nodes.find(({ id }) => id === 'late')?.config.condition?.clauses[0];
const CHECK = 'Take the value of “Open until” here, not these words';

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
});

it('keeps a saved text and offers to take the value instead', async () => {
  const user = userEvent.setup();
  const before = { left: 'run.time', op: 'less', right: '{{input.closes}}' } as const;
  await open(before);
  const box = screen.getByRole('checkbox', { name: CHECK });
  expect(box).not.toBeChecked();
  await user.click(box);
  expect(clause()).toEqual({ ...before, variable: true });
  await user.click(box);
  expect(clause()).toEqual(before);
});

it('takes the value of an answer that a person names, and forgets it with the name', async () => {
  const user = userEvent.setup();
  await open({ left: 'run.time', op: 'less', right: '18:00' });
  expect(screen.queryByRole('checkbox')).toBeNull();
  const field = screen.getByDisplayValue('18:00');
  await user.clear(field);
  await user.type(field, '{{{{input.closes}}');
  expect(clause()).toMatchObject({ right: '{{input.closes}}', variable: true });
  expect(screen.getByRole('checkbox', { name: CHECK })).toBeChecked();
  await user.type(field, '!');
  expect(clause()).toEqual({ left: 'run.time', op: 'less', right: '{{input.closes}}!' });
  expect(screen.queryByRole('checkbox')).toBeNull();
});
