import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests } from '../lib/backend';
import { createDefaultProfile, type SetupCheckReport } from '../lib/agents';
import { useSetupCheckStore } from '../lib/setup-checks';
import type { ToolStatus } from '../lib/workflow';
import { useAppStore } from '../store';
import { SetupCheckPanel } from './SetupCheck';

function report(id: string, status: SetupCheckReport['status']): SetupCheckReport {
  return {
    profileId: id,
    profileName: id,
    status,
    durationMs: 1,
    items: [{ id: 'installed', label: 'CLI installed', status, detail: `${id} detail` }],
  };
}

describe('SetupCheckPanel', () => {
  it('checks profiles one at a time and opens only those that need attention', async () => {
    const backend = __setMockBackendForTests();
    const order: string[] = [];
    let inFlight = 0;
    backend.checkAgentSetup = async (id) => {
      inFlight += 1;
      expect(inFlight).toBe(1);
      order.push(id);
      await Promise.resolve();
      inFlight -= 1;
      if (id === 'broken') throw new Error('Unknown Agent Profile');
      return report(id, id === 'ok' ? 'passed' : 'failed');
    };
    const profiles = ['ok', 'bad', 'broken'].map((id) => ({
      ...createDefaultProfile('claude'),
      id,
      name: id,
    }));
    const user = userEvent.setup();
    render(<SetupCheckPanel profiles={profiles} />);

    expect(order).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Check every profile' }));
    await screen.findByText('Check failed');
    expect(order).toEqual(['ok', 'bad', 'broken']);
    const rows = screen
      .getAllByRole('listitem')
      .filter((li) => li.querySelector('details'));
    expect(rows).toHaveLength(3);
    const [ok, bad] = rows;
    expect(within(ok!).getByText('Ready')).toBeInTheDocument();
    expect(ok!.querySelector('details')?.open).toBe(false);
    expect(within(bad!).getByText('Needs attention')).toBeInTheDocument();
    expect(bad!.querySelector('details')?.open).toBe(true);
    expect(screen.getByRole('button', { name: 'Check every profile' })).toBeEnabled();
  });

  it('looks for the CLI and the account again before it keeps a result', async () => {
    const backend = __setMockBackendForTests();
    const tool = (accountTag: string, path = '/bin/claude'): ToolStatus => ({
      id: 'claude',
      displayName: 'Claude Code',
      installed: true,
      path,
      version: '2.0.0',
      catalog: { signedIn: true, accountTag, models: [] },
    });
    useSetupCheckStore.setState({ busy: false, session: {}, last: {} });
    // Found when Orchevia started, before another account signed in.
    // Another profile, not checked here, has its own program.
    const other = tool('other', '/opt/other');
    const before = [tool('old', '/opt/claude'), other];
    useAppStore.setState({ tools: [tool('old')], checkedExecutables: before });
    vi.spyOn(backend, 'detectTools').mockResolvedValue([tool('new')]);
    vi.spyOn(backend, 'inspectAgentExecutable').mockResolvedValue(
      tool('own', '/opt/claude'),
    );
    backend.checkAgentSetup = (id) => Promise.resolve(report(id, 'passed'));
    const usual = { ...createDefaultProfile('claude'), id: 'usual', name: 'usual' };
    const profiles = [usual, { ...usual, id: 'own', executable: '/opt/claude' }];
    const user = userEvent.setup();
    render(<SetupCheckPanel profiles={profiles} />);
    await user.click(screen.getByRole('button', { name: 'Check every profile' }));
    expect(await screen.findAllByText('Ready')).toHaveLength(2);
    expect(screen.queryByText('Check again')).toBeNull();
    const found = useAppStore.getState().checkedExecutables;
    expect(found).toEqual([tool('own', '/opt/claude'), other]);
    // The old account is back: the result says nothing about it.
    act(() => useAppStore.setState({ tools: [tool('old')] }));
    expect(screen.getAllByText('Check again')).toHaveLength(1);
    expect(screen.getByText(/the signed-in account changed since/)).toBeInTheDocument();
  });

  it('points to Agents when there is nothing to check', () => {
    __setMockBackendForTests();
    render(<SetupCheckPanel profiles={[]} />);
    expect(
      screen.getByText(/Create a profile for an AI CLI on this page/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
