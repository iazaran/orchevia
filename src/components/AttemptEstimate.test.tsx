import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { emptyUsageSummary, type UsageSummary } from '../lib/usage';
import { createEmptyWorkflow, type StoredWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AttemptEstimate } from './AttemptEstimate';

const profile = { ...createDefaultProfile('claude'), id: 'c', model: 'opus' };

const looping = (): Workflow => {
  const workflow = createEmptyWorkflow('Loop');
  workflow.nodes.push({
    id: 'fix',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'c', maxVisits: 4 },
  });
  return workflow;
};

const usage = (samples: number[], model = 'opus'): UsageSummary => ({
  ...emptyUsageSummary(),
  recentAttemptUsd: samples,
  byModel: [{ adapter: 'claude', model } as UsageSummary['byModel'][number]],
});

beforeEach(() => {
  useAppStore.setState({ profiles: [profile], workflows: [] });
});
afterEach(() => vi.restoreAllMocks());

it('shows nothing for a workflow without AI steps', () => {
  __setMockBackendForTests();
  const { container } = render(
    <AttemptEstimate workflow={createEmptyWorkflow('No AI')} />,
  );
  expect(container).toBeEmptyDOMElement();
});

it('shows the limit and a cost range from earlier attempts on the same model', async () => {
  const backend = __setMockBackendForTests();
  const read = vi.spyOn(backend, 'usageSummary').mockResolvedValue(usage([1, 1, 2, 2]));
  const workflow = looping();
  const { rerender } = render(<AttemptEstimate workflow={workflow} />);
  expect(screen.getByText('Up to 4 AI attempts')).toBeInTheDocument();
  expect(await screen.findByText(/USD 4\.00 to USD 8\.00/)).toBeInTheDocument();
  expect(read).toHaveBeenCalledExactlyOnceWith({
    workflowIds: [workflow.id],
    adapters: ['claude'],
    models: ['opus'],
  });
  rerender(<AttemptEstimate workflow={workflow} limit={2} />);
  expect(screen.getByText(/pauses the run after 2/)).toBeInTheDocument();
  expect(screen.getByText(/USD 2\.00 to USD 4\.00/)).toBeInTheDocument();
  rerender(<AttemptEstimate workflow={workflow} limit={50} />);
  expect(screen.queryByText(/pauses the run/)).toBeNull();
  expect(read).toHaveBeenCalledOnce();
});

it('asks for no costs while a profile names no model', () => {
  useAppStore.setState({ profiles: [{ ...profile, model: '' }] });
  const read = vi.spyOn(__setMockBackendForTests(), 'usageSummary');
  render(<AttemptEstimate workflow={looping()} />);
  expect(screen.getByText(/names its model/)).toBeInTheDocument();
  expect(read).not.toHaveBeenCalled();
});

it.each([
  ['too few attempts', usage([1, 2])],
  ['another model', usage([1, 1, 1], 'sonnet')],
])('gives no range from %s', async (_, summary) => {
  const backend = __setMockBackendForTests();
  const read = vi.spyOn(backend, 'usageSummary').mockResolvedValue(summary);
  render(<AttemptEstimate workflow={looping()} />);
  await waitFor(() => {
    expect(read).toHaveBeenCalled();
  });
  expect(await screen.findByText(/A cost range appears after 3/)).toBeInTheDocument();
  expect(screen.queryByText(/USD/)).toBeNull();
});

it('counts the workflows a step runs, and says when a list has no known length', async () => {
  const backend = __setMockBackendForTests();
  const read = vi.spyOn(backend, 'usageSummary').mockResolvedValue(usage([1, 1, 1]));
  const child = looping();
  const top = createEmptyWorkflow('Top');
  top.inputs = [{ name: 'tickets' }];
  top.nodes.push({
    id: 'each',
    type: 'workflow',
    position: { x: 0, y: 0 },
    config: { workflowId: child.id, forEach: '{{input.tickets}}' },
  });
  useAppStore.setState({
    workflows: [{ id: child.id, definition: child } as StoredWorkflow],
  });
  const { rerender } = render(<AttemptEstimate workflow={top} limit={30} />);
  expect(
    screen.getByText('Up to 4 AI attempts with one item in each list'),
  ).toBeInTheDocument();
  expect(screen.getByText(/for up to 50 items/)).toBeInTheDocument();
  expect(screen.getByText(/pauses the run after 30/)).toBeInTheDocument();
  expect(await screen.findByText(/USD 4\.00/)).toBeInTheDocument();
  // The costs come from the runs of the workflow that has the AI step.
  expect(read).toHaveBeenCalledExactlyOnceWith({
    workflowIds: [child.id],
    adapters: ['claude'],
    models: ['opus'],
  });
  const inputs = { tickets: 'A-1\nA-2\nA-3' };
  rerender(<AttemptEstimate workflow={top} inputs={inputs} limit={30} />);
  expect(screen.getByText('Up to 12 AI attempts')).toBeInTheDocument();
  expect(screen.getByText(/round of questions and workflow it runs/)).toBeInTheDocument();
  expect(screen.queryByText(/pauses the run/)).toBeNull();
  expect(screen.getByText(/USD 12\.00/)).toBeInTheDocument();
  expect(read).toHaveBeenCalledOnce();
});

it('counts the second choice of an AI, but not in a test of one AI', () => {
  __setMockBackendForTests();
  const second = { ...profile, id: 'other', name: 'Other' };
  useAppStore.setState({ profiles: [{ ...profile, secondChoice: 'other' }, second] });
  const { rerender } = render(<AttemptEstimate workflow={looping()} />);
  expect(screen.getByText('Up to 8 AI attempts')).toBeInTheDocument();
  expect(
    screen.getByText(/second choice of an AI is counted too, for when the first one/),
  ).toBeInTheDocument();
  rerender(<AttemptEstimate workflow={looping()} test />);
  expect(screen.getByText('Up to 4 AI attempts')).toBeInTheDocument();
  expect(screen.queryByText(/second choice/)).toBeNull();
});
