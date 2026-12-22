import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { emptyUsageSummary, type UsageSummary } from '../lib/usage';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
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
  useAppStore.setState({ profiles: [profile] });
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
  expect(screen.getByText(/needs a named model/)).toBeInTheDocument();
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
