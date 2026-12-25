import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { setLanguage, setWordsForTests } from '../lib/language';
import { RunTimeline } from './RunTimeline';
import type { StoredNodeResult, StoredRun, Workflow } from '../lib/workflow';
import { NODE_KIND_META } from '../lib/workflow';

it('shows overlapping execution separately from wall time and unknown cost coverage', () => {
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'w',
    name: 'W',
    edges: [],
    nodes: ['a', 'b'].map((id) => ({
      id,
      type: 'agent',
      label: id,
      position: { x: 0, y: 0 },
      config: {},
    })),
  };
  const run: StoredRun = {
    id: 'r',
    workflowId: 'w',
    status: 'succeeded',
    startedAt: '2026-10-08T00:00:00Z',
    finishedAt: '2026-10-08T00:00:05Z',
  };
  const results: StoredNodeResult[] = ['a', 'b'].map((nodeId, index) => ({
    id: index + 1,
    runId: 'r',
    nodeId,
    status: 'succeeded',
    stdout: '',
    stderr: '',
    startedAt: run.startedAt,
    finishedAt: run.finishedAt!,
    durationMs: 5000,
    ...(index === 0 ? { structuredJson: '{"agentUsage":{"reported_cost_usd":2}}' } : {}),
  }));
  render(<RunTimeline run={run} workflow={workflow} results={results} />);
  expect(screen.getByLabelText('Run timeline')).toHaveTextContent('Elapsed: 5s');
  expect(screen.getByLabelText('Run timeline')).toHaveTextContent('Bars that overlap');
  const details = screen.getByText('What the AI used').closest('details');
  expect(details).not.toHaveAttribute('open');
  fireEvent.click(screen.getByText('What the AI used'));
  expect(details).toHaveTextContent('API value: USD 2.0000');
  expect(details).toHaveTextContent('On a monthly plan you pay the plan fee instead');
  expect(details).toHaveTextContent("Remaining quota is on your provider's usage page");
  expect(screen.getByLabelText('Run timeline')).toHaveTextContent(
    '1 attempt without a USD report',
  );
  expect(screen.getAllByRole('link')).toHaveLength(2);
});

it('hides empty dollar summaries while preserving the timeline', () => {
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'w',
    name: 'W',
    nodes: [],
    edges: [],
  };
  const run: StoredRun = {
    id: 'r',
    workflowId: 'w',
    status: 'running',
    startedAt: '2026-10-09T00:00:00Z',
  };
  render(
    <RunTimeline
      run={run}
      workflow={workflow}
      results={[]}
      now={Date.parse(run.startedAt)}
    />,
  );
  expect(screen.getByLabelText('Run timeline')).toHaveTextContent('No step timing yet');
  expect(screen.getByLabelText('Run timeline')).not.toHaveTextContent(
    'Bars that overlap',
  );
  expect(screen.queryByText('What the AI used')).toBeNull();
  expect(screen.getByLabelText('Run timeline')).not.toHaveTextContent('USD unknown');
});

it('leads with parallel work and retains skipped steps and previous tries in Timing', () => {
  const run: StoredRun = {
    id: 'r',
    workflowId: 'w',
    status: 'running',
    startedAt: '2026-12-12T01:00:00Z',
  };
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'w',
    name: 'Report',
    edges: [],
    nodes: [
      { id: 'collect', type: 'command', position: { x: 0, y: 0 }, config: {} },
      { id: 'review', type: 'agent', position: { x: 0, y: 0 }, config: {} },
    ],
  };
  const results: StoredNodeResult[] = ['failed', 'skipped', 'running', 'running'].map(
    (status, i) => ({
      id: i + 1,
      nodeId: ['collect', 'skip', 'collect', 'review'][i] ?? '',
      runId: 'r',
      stdout: '',
      stderr: '',
      status,
      startedAt: run.startedAt,
      attempt: i === 2 ? 2 : 1,
    }),
  );
  const { container, rerender } = render(
    <RunTimeline
      run={run}
      workflow={workflow}
      results={results}
      now={Date.parse(run.startedAt) + 3000}
    />,
  );
  expect(screen.queryByRole('radiogroup')).toBeNull();
  expect(screen.getByText('Timing')).toBeVisible();
  expect(container.querySelectorAll('.timeline-track')).toHaveLength(4);
  expect(screen.getByText(/2 running/)).toBeVisible();
  expect(screen.getByRole('link', { name: /Step 2: skip/ })).toBeVisible();
  const active = screen.getByRole('link', {
    name: /Step 1: Command · attempt 2/,
  });
  expect(active).toHaveAccessibleDescription(
    NODE_KIND_META.command.label + ' · ' + run.startedAt,
  );
  const colors = (selector: string): string[] =>
    Array.from(container.querySelectorAll<HTMLElement>(selector), (row) =>
      row.style.getPropertyValue('--node-accent'),
    );
  active.focus();
  rerender(
    <RunTimeline
      run={run}
      workflow={workflow}
      results={results}
      now={Date.parse(run.startedAt) + 4000}
    />,
  );
  expect(active).toHaveFocus();
  expect(container.querySelectorAll('.timeline-track')).toHaveLength(4);
  expect(colors('.timeline-row')).toEqual([
    NODE_KIND_META.command.accent,
    '',
    NODE_KIND_META.command.accent,
    NODE_KIND_META.agent.accent,
  ]);
  expect(screen.getByRole('link', { name: /Step 1: Command$/ })).toHaveAttribute(
    'href',
    '#run-result-1',
  );
  rerender(
    <RunTimeline
      run={{ ...run, status: 'paused' }}
      workflow={workflow}
      results={results}
    />,
  );
  expect(screen.getByRole('link', { name: /Review approval/ })).toHaveAttribute(
    'href',
    '#run-actions',
  );
});

it('says that a question is old once its steps are checked again', () => {
  const run: StoredRun = {
    id: 'r',
    workflowId: 'w',
    status: 'running',
    startedAt: '2026-12-12T01:00:00Z',
  };
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'w',
    name: 'W',
    edges: [],
    nodes: [],
  };
  const row = (
    id: number,
    nodeId: string,
    status: string,
    about = '{}',
  ): StoredNodeResult => ({
    id,
    nodeId,
    runId: 'r',
    stdout: '',
    stderr: '',
    status,
    startedAt: run.startedAt,
    attempt: 1,
    structuredJson: about,
  });
  const round = { round: 0, roots: ['read'], affected: ['ask'], reason: 'newVersion' };
  render(
    <RunTimeline
      run={run}
      workflow={workflow}
      results={[
        row(1, 'ask', 'paused'),
        row(2, '__feedback', 'correcting', JSON.stringify({ feedbackRound: round })),
        row(3, 'read', 'running'),
      ]}
    />,
  );
  expect(screen.getByText('waited')).toBeInTheDocument();
  expect(screen.getByText('Check of the new version')).toBeInTheDocument();
  expect(screen.getByText('started')).toBeInTheDocument();
});

it('translates what the app calls a step, and never a name that a person gave', async () => {
  await setLanguage('de');
  setWordsForTests('de', {
    Saved: 'Gespeichert',
    'AI step': 'KI-Schritt',
    'Usage guard': 'Nutzungswächter',
  });
  try {
    const position = { x: 0, y: 0 };
    const startedAt = '2026-12-24T10:00:00Z';
    render(
      <RunTimeline
        run={{ id: 'r', workflowId: 'w', status: 'running', startedAt }}
        workflow={{
          schemaVersion: 6,
          id: 'w',
          name: 'W',
          edges: [{ id: 'e', source: 'a', target: 'b' }],
          nodes: [
            { id: 'a', type: 'agent', label: 'Saved', position, config: {} },
            { id: 'b', type: 'agent', position, config: {} },
          ],
        }}
        results={['a', '__usage_guard', 'b'].map((nodeId, id) => ({
          id,
          runId: 'r',
          nodeId,
          status: 'succeeded',
          stdout: '',
          stderr: '',
          startedAt,
        }))}
      />,
    );
    const [own, guard, unnamed] = screen.getAllByRole('link');
    expect(own).toHaveTextContent(/Saved$/);
    expect(own?.title).toMatch(/^Saved · KI-Schritt · /);
    // The engine wrote it: a name, and no number of the plan.
    expect(guard).toHaveTextContent('· Nutzungswächter');
    expect(unnamed).toHaveTextContent(/^2.*KI-Schritt$/);
  } finally {
    setWordsForTests('de', null);
    await setLanguage('en');
  }
});
