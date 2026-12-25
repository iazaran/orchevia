import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as backendModule from '../lib/backend';
import { createEmptyWorkflow, type NodeConfig, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { ConfirmHost } from './ConfirmDialog';
import { InboxView } from './InboxView';
import { OtherAisSection } from './OtherAis';
import { RunsView } from './RunsView';
import { WorkflowsView } from './WorkflowsView';

vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));
vi.mock('./NodeInspector', () => ({ NodeInspector: () => null }));

let backend: ReturnType<typeof backendModule.__setMockBackendForTests>;
let user: UserEvent;

beforeEach(() => {
  localStorage.clear();
  backend = backendModule.__setMockBackendForTests();
  user = userEvent.setup();
  useAppStore.setState({
    workflows: [],
    runs: [],
    notifications: [],
    activeRunId: null,
    overlayRunId: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function save(name: string, config?: NodeConfig): Promise<Workflow> {
  const workflow = createEmptyWorkflow(name);
  if (config !== undefined)
    workflow.nodes.push({
      id: 'tell',
      type: 'message',
      label: 'Tell',
      position: { x: 0, y: 0 },
      config,
    });
  await backend.saveWorkflow(workflow);
  await useAppStore.getState().refreshWorkflows();
  return workflow;
}

describe('the settings for other AIs', () => {
  it('has all workflows off, and switches one on', async () => {
    await save('Weekly report');
    await save('Tidy the photos');
    const { container } = render(<OtherAisSection />);
    const report = await screen.findByRole('switch', {
      name: 'Let other AIs use “Weekly report”',
    });
    for (const one of screen.getAllByRole('switch')) expect(one).not.toBeChecked();
    await user.click(report);
    await waitFor(() => {
      expect(report).toBeChecked();
    });
    expect(screen.getByText('weekly_report')).toBeVisible();
    // Nothing goes out, so nobody has to be warned.
    expect(screen.queryByText(/without asking you first/)).toBeNull();
    await expectNoAxeViolations(container);
    await user.click(report);
    await waitFor(() => {
      expect(report).not.toBeChecked();
    });
  });

  it('opens the second part when there is something to use', async () => {
    await save('Weekly report');
    render(<OtherAisSection />);
    const report = await screen.findByRole('switch', { name: /Weekly report/ });
    // Before that, it only says that it comes next.
    expect(screen.getByLabelText('App')).not.toBeVisible();
    expect(
      screen.getByText('When a workflow is on, this is the next step.'),
    ).toBeVisible();
    await user.click(report);
    await waitFor(() => expect(screen.getByLabelText('App')).toBeVisible());
    // Who closes it finds it closed after the next change too.
    await user.click(screen.getByText('2. Add Orchevia to another app'));
    await user.click(report);
    await waitFor(() => expect(report).not.toBeChecked());
    await user.click(report);
    await waitFor(() => expect(report).toBeChecked());
    expect(screen.getByLabelText('App')).not.toBeVisible();
  });

  it('shows what another device changed', async () => {
    const { id } = await save('Weekly report');
    render(<OtherAisSection />);
    const report = await screen.findByRole('switch', { name: /Weekly report/ });
    expect(report).not.toBeChecked();
    await backend.switchOtherAi(id, true);
    window.dispatchEvent(new Event('orchevia-refresh-view'));
    await waitFor(() => {
      expect(report).toBeChecked();
    });
  });

  it('takes the message of a failed look away when the next look works', async () => {
    await save('Weekly report');
    const looks = vi
      .spyOn(backend, 'otherAis')
      .mockRejectedValue(new Error('This action requires the desktop app.'));
    render(<OtherAisSection />);
    await screen.findByText(/The computer has an older version of Orchevia/);
    looks.mockRestore();
    window.dispatchEvent(new Event('orchevia-refresh-view'));
    await screen.findByRole('switch', { name: /Weekly report/ });
    expect(screen.queryByText(/The computer has an older version/)).toBeNull();
  });

  it('never shows an answer that is older than the last change', async () => {
    const { id } = await save('Weekly report');
    render(<OtherAisSection />);
    const report = await screen.findByRole('switch', { name: /Weekly report/ });
    // This look was asked first and answers last.
    const old = await backend.otherAis();
    let answer = (): void => undefined;
    const look = vi.spyOn(backend, 'otherAis').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(old);
        }),
    );
    window.dispatchEvent(new Event('orchevia-refresh-view'));
    await waitFor(() => expect(look).toHaveBeenCalled());
    await user.click(report);
    await waitFor(() => expect(report).toBeChecked());
    await act(async () => {
      answer();
      await Promise.resolve();
    });
    expect(report).toBeChecked();
    expect((await backend.otherAis()).tools.find((t) => t.workflowId === id)?.on).toBe(
      true,
    );
  });

  it('makes one change after the other, so the last answer knows both', async () => {
    const first = await save('Weekly report');
    await save('Tidy the photos');
    render(<OtherAisSection />);
    const change = backend.switchOtherAi.bind(backend);
    let answer = (): void => undefined;
    const slow = new Promise<void>((done) => (answer = done));
    const spy = vi.spyOn(backend, 'switchOtherAi').mockImplementation(async (id, on) => {
      const after = await change(id, on);
      if (id === first.id) await slow;
      return after;
    });
    const names = ['Weekly report', 'Tidy the photos'];
    const find = (name: string): Promise<HTMLElement> =>
      screen.findByRole('switch', { name: `Let other AIs use “${name}”` });
    for (const name of names) await user.click(await find(name));
    expect(spy).toHaveBeenCalledTimes(1);
    act(answer);
    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(2);
    });
    for (const name of names) expect(await find(name)).toBeChecked();
  });

  it('says when an AI can send something without a question', async () => {
    await save('Tell the team', { message: 'Hello', sendTo: 'team' });
    render(
      <>
        <OtherAisSection />
        <ConfirmHost />
      </>,
    );
    const one = await screen.findByRole('switch', { name: /Tell the team/ });
    const warning = /An AI can start this without asking you first/;
    // The list stays calm until somebody switches it on.
    expect(screen.queryByText(warning)).toBeNull();
    for (const [answer, on] of [
      ['Cancel', false],
      ['Switch it on', true],
    ] as const) {
      await user.click(one);
      const asked = within(await screen.findByRole('alertdialog'));
      expect(asked.getByText(warning)).toBeVisible();
      expect(asked.getByText(/Add an approval step/)).toBeVisible();
      await user.click(asked.getByRole('button', { name: answer }));
      await waitFor(() => {
        expect((one as HTMLInputElement).getAttribute('aria-checked') === 'true').toBe(
          on,
        );
      });
    }
    // While it is on, the warning stays there.
    expect(await screen.findByText(warning)).toBeVisible();
  });

  it('cannot switch on what has to stay here, and says why', async () => {
    const workflow = await save('Diary');
    await backend.saveWorkflow({
      ...workflow,
      limits: { privacy: { mayLeave: 'local' } },
    });
    render(<OtherAisSection />);
    expect(
      await screen.findByText(/Nothing of this workflow may leave this computer/),
    ).toBeVisible();
    expect(
      screen.getByRole('switch', { name: 'Let other AIs use “Diary”' }),
    ).toBeDisabled();
  });

  it('shows the first workflows, and all when asked', async () => {
    for (let i = 1; i <= 7; i += 1) await save(`Work ${String(i)}`);
    const all = useAppStore.getState().workflows.length;
    const last = useAppStore.getState().workflows.at(-1);
    await backend.switchOtherAi(last?.id ?? '', true);
    render(<OtherAisSection />);
    const more = await screen.findByRole('button', {
      name: `Show all ${String(all)} workflows`,
    });
    const shown = screen.getAllByRole('switch');
    expect(shown).toHaveLength(5);
    // What is on comes first.
    expect(shown[0]).toBeChecked();
    await user.click(more);
    expect(screen.getAllByRole('switch')).toHaveLength(all);
  });

  it('keeps the limit, and goes back when a number is not possible', async () => {
    await save('Weekly report');
    render(<OtherAisSection />);
    const limit = await screen.findByLabelText('Most starts by other AIs in a day');
    expect(limit).toHaveValue(20);
    await user.clear(limit);
    await user.type(limit, '5{Enter}');
    await waitFor(async () => {
      expect((await backend.otherAis()).perDay).toBe(5);
    });
    const now = await screen.findByLabelText('Most starts by other AIs in a day');
    await user.clear(now);
    await user.type(now, '0');
    await user.tab();
    expect(await screen.findByText('Enter a number from 1 to 500.')).toBeVisible();
    expect(screen.getByLabelText('Most starts by other AIs in a day')).toHaveValue(5);
  });

  it('shows the text for each app, and changes nothing there', async () => {
    await save('Weekly report');
    render(<OtherAisSection />);
    const app = await screen.findByLabelText('App');
    expect(
      screen.getByRole('region', { name: 'Text for Claude Desktop' }),
    ).toHaveTextContent(/"command": "\/usr\/bin\/orchevia"/);
    for (const name of ['Claude Code', 'Codex', 'Cursor', 'VS Code', 'Gemini CLI']) {
      await user.selectOptions(app, name);
      expect(screen.getByRole('region', { name: `Text for ${name}` })).toHaveTextContent(
        '/usr/bin/orchevia',
      );
    }
    await user.selectOptions(app, 'Another app');
    const written = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', { name: 'Copy the text' }));
    expect(written).toHaveBeenCalledWith('/usr/bin/orchevia mcp');
  });

  it('says when the app will be somewhere else, and when it has no path', async () => {
    await save('Weekly report');
    const real = await backend.otherAis();
    const moves = 'Orchevia runs from a temporary place.';
    const answer = vi
      .spyOn(backend, 'otherAis')
      .mockResolvedValue({ ...real, program: { ...real.program, moves } });
    const { unmount } = render(<OtherAisSection />);
    await user.click(await screen.findByText('2. Add Orchevia to another app'));
    expect(screen.getByText(moves)).toBeVisible();
    unmount();
    answer.mockResolvedValue({ ...real, program: { system: 'linux' } });
    render(<OtherAisSection />);
    await user.click(await screen.findByText('2. Add Orchevia to another app'));
    expect(screen.getByText(/cannot tell where it is installed/)).toBeVisible();
    expect(screen.queryByLabelText('App')).toBeNull();
  });
});

it('is in the menu of a workflow', async () => {
  const workflow = await save('Weekly report');
  useAppStore.setState({ activeWorkflowId: workflow.id, profiles: [], validation: [] });
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  const all = screen.queryByRole('menuitem', { name: 'Show all' });
  if (all !== null) await user.click(all);
  await user.click(screen.getByRole('menuitem', { name: 'Let other AIs use it' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Let other AIs use it' }));
  const one = await dialog.findByRole('switch');
  await user.click(one);
  await waitFor(() => {
    expect(one).toBeChecked();
  });
  await expectNoAxeViolations(screen.getByRole('dialog'));
  await user.click(dialog.getByRole('button', { name: 'Add Orchevia to another app' }));
  expect(useAppStore.getState().view).toBe('apps');
});

it('says in Runs which AI started a run, as a plain text', async () => {
  const workflow = await save('Weekly report');
  const { runId } = await backend.runWorkflow(workflow.id, {}, { dryRun: true });
  const [real] = (await backend.listRuns()).filter((run) => run.id === runId);
  if (real === undefined) throw new Error('no run');
  const run = {
    ...real,
    execution: {
      options: {},
      ...real.execution,
      startedBy: { app: '<b>Claude Desktop</b>', start: 's' },
    },
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  useAppStore.setState({ runs: [run], activeRunId: runId });
  render(<RunsView />);
  const label = await screen.findByText('Started by');
  expect(label.nextElementSibling).toHaveTextContent('<b>Claude Desktop</b>');
});

it('leads from the Inbox to the settings', async () => {
  useAppStore.setState({
    notifications: [
      {
        id: 1,
        kind: 'other-ais',
        title: 'Other AIs can no longer start “Weekly report”',
        body: 'The workflow changed.',
        read: false,
        createdAt: new Date().toISOString(),
      },
    ],
  });
  render(<InboxView />);
  expect(screen.getByText('Other AIs')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Open Apps' }));
  expect(useAppStore.getState().view).toBe('apps');
});
