import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { rememberPast } from '../test/what-if-past';
import { WhatIf } from './WhatIf';
import { WorkflowsView } from './WorkflowsView';

vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));

const onUse = vi.fn((_: Workflow) => Promise.resolve(true));
const onLessAi = vi.fn();
const onClose = vi.fn();

async function open(id: string, change?: (workflow: Workflow) => void): Promise<void> {
  const stored = (await getBackend().listWorkflows()).find((one) => one.id === id);
  const workflow = structuredClone(stored?.definition) as Workflow;
  change?.(workflow);
  render(
    <WhatIf workflow={workflow} onUse={onUse} onLessAi={onLessAi} onClose={onClose} />,
  );
  await screen.findByRole('heading', { name: 'Where work waits' });
}
const choose = (label: string, option: string): void => {
  const select = screen.getByLabelText<HTMLSelectElement>(label);
  const found = within(select).getByRole<HTMLOptionElement>('option', { name: option });
  fireEvent.change(select, { target: { value: found.value } });
};
const press = (name: string | RegExp): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  rememberPast();
  __setMockBackendForTests();
  const profiles = await getBackend().listAgentProfiles();
  act(() => useAppStore.setState({ profiles, pendingIntent: null }));
});

describe('"What if"', () => {
  it('shows a process as its real runs show it, and saves nothing', async () => {
    const before = localStorage.getItem('orchevia.mock-backend.v1');
    await open('main');
    expect(
      screen.getByText(
        /^One piece of work usually takes .* Most of that time it waits for a person at “May it be paid\?”\.$/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/^From \d+ real runs since/)).toHaveTextContent(
      'Rehearsals, dry runs and tests do not count.',
    );
    expect(
      screen.getByText(/Nearly every piece of work needs a person at/),
    ).toBeInTheDocument();
    expect(
      screen.getByText('What a mistake would cost you is not known to Orchevia.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Use this change' }),
    ).not.toBeInTheDocument();
    expect(localStorage.getItem('orchevia.mock-backend.v1')).toBe(before);
    await expectNoAxeViolations(screen.getByRole('dialog'));
  });

  it('tries changes, shows both sides, and hands them over only on a click', async () => {
    await open('main');
    choose('What do you want to try?', 'One approval less');
    press('Try it');
    expect(
      await screen.findByText(
        /^With this change a piece of work is usually done .* sooner/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Before and after' })).toBeVisible();
    expect(
      screen.getByText(/“Tell the supplier” would send or change something outside/),
    ).toBeInTheDocument();
    choose('What do you want to try?', 'Another AI for a step');
    expect(screen.getByText(/This AI did this step \d+ times/)).toBeInTheDocument();
    press('Try it');
    expect(
      await screen.findByText('“Read the invoice” works with “Quick AI”.'),
    ).toBeInTheDocument();
    expect(onUse).not.toHaveBeenCalled();
    press('Take back: “Read the invoice” works with “Quick AI”.');
    await waitFor(() =>
      expect(
        screen.queryByText('“Read the invoice” works with “Quick AI”.'),
      ).not.toBeInTheDocument(),
    );
    press('Use this change');
    expect(await screen.findByText(/The change is in your workflow now/)).toBeVisible();
    const next = onUse.mock.calls[0]?.[0];
    expect(next?.nodes.some(({ id }) => id === 'ok')).toBe(false);
    expect(next?.nodes[1]?.config.agentProfileId).toBe('big');
  });

  it('says nothing about a saving when not every price is known', async () => {
    await open('main');
    const costs = (): HTMLElement | null =>
      screen.getByText('What the AIs report for each piece').closest('li');
    expect(costs()).toHaveTextContent('from the prices that are known');
    choose('What do you want to try?', 'Another AI for a step');
    press('Try it');
    await screen.findByText('“Read the invoice” works with “Quick AI”.');
    expect(costs()).toHaveTextContent(
      'Not every price is known, so nobody can say which one costs less',
    );
    expect(costs()).not.toHaveTextContent(/Less by|At least/);
    press('Take back: “Read the invoice” works with “Quick AI”.');
  });

  it('says what it does not know, and marks what the person typed', async () => {
    await open('new');
    expect(screen.getByText(/Nobody knows yet how long/)).toBeInTheDocument();
    expect(
      screen.getByText('There is no real run of this workflow yet.', { exact: false }),
    ).toBeInTheDocument();
    press(/^Type what you think: How long “a” takes/);
    const field = screen.getByRole('spinbutton', {
      name: 'How long does its work take?',
    });
    fireEvent.change(field, { target: { value: '4' } });
    press('Use my number');
    expect(await screen.findByText(/Your assumption/)).toBeInTheDocument();
    expect(
      screen.getByText('One piece of work usually takes 4 minutes from start to end.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/1 number is your own assumption/)).toBeInTheDocument();
    press(/^Take back your assumption/);
    expect(await screen.findByText(/Nobody knows yet how long/)).toBeInTheDocument();
  });

  it('looks at what is in the editor before it is saved', async () => {
    await open('main', (workflow) => {
      workflow.nodes = workflow.nodes.filter(({ id }) => id !== 'file');
      workflow.edges = workflow.edges.filter(
        ({ source, target }) => source !== 'file' && target !== 'file',
      );
    }).catch(() => undefined);
    expect(
      await screen.findByRole('heading', { name: 'Before and after' }),
    ).toBeInTheDocument();
    // It is in the editor already, so there is nothing to take over.
    expect(
      screen.queryByRole('button', { name: 'Use this change' }),
    ).not.toBeInTheDocument();
  });

  // The window remembers what was tried until it is used, so this comes first.
  it('saves a used change as a new version, and keeps the one before', async () => {
    const workflows = await getBackend().listWorkflows();
    act(() =>
      useAppStore.setState({
        workflows,
        activeWorkflowId: 'main',
        pendingIntent: { kind: 'whatIf' },
      }),
    );
    render(<WorkflowsView />);
    await screen.findByRole('heading', { name: 'Where work waits' });
    choose('What do you want to try?', 'One approval less');
    choose('Which approval?', 'May it be paid?');
    press('Try it');
    await screen.findByRole('heading', { name: 'Before and after' });
    expect(await getBackend().listWorkflowVersions('main')).toEqual([]);
    press('Use this change');
    await screen.findByText(/The change is in your workflow now/);
    const now = (await getBackend().listWorkflows()).find(({ id }) => id === 'main');
    expect(now?.definition.nodes.some(({ id }) => id === 'ok')).toBe(false);
    const [before] = await getBackend().listWorkflowVersions('main');
    expect(before?.reason).toBe('whatIf');
    const kept = await getBackend().getWorkflowVersion('main', before?.id ?? 0);
    expect(kept?.definition.nodes.some(({ id }) => id === 'ok')).toBe(true);
  });

  it('leads to the rule for a step without an AI', async () => {
    await open('main');
    choose('What do you want to try?', 'A step without an AI');
    press('Try it');
    expect(
      await screen.findByText(/Whether a fixed rule can do “Read the invoice”/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Use this change' }),
    ).not.toBeInTheDocument();
    press('Find the rule for the step without an AI');
    expect(onLessAi).toHaveBeenCalledWith('read');
    expect(onClose).toHaveBeenCalled();
  });
});
