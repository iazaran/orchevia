import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import type { ToolStatus } from '../lib/workflow';
import { useAppStore } from '../store';
import { ConnectAiWindow } from './ConnectAiWindow';

const pristine = useAppStore.getState();
const tool = (id: string, signedIn: boolean): ToolStatus => ({
  id,
  displayName: id,
  installed: true,
  catalog: { signedIn, models: [] },
});

const setup = (
  found: ToolStatus[],
): { backend: ReturnType<typeof __setMockBackendForTests>; closed: () => void } => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'detectTools').mockResolvedValue(found);
  useAppStore.setState({ tools: found, toolsChecked: true });
  const closed = vi.fn();
  render(<ConnectAiWindow onClose={closed} />);
  return { backend, closed };
};
const card = (name: RegExp): HTMLElement =>
  within(screen.getByRole('group', { name: 'AI tools' })).getByRole('button', { name });

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState(pristine, true);
});

it('connects the one that is signed in here, and only that one', async () => {
  const { backend, closed } = setup([tool('claude', false), tool('codex', true)]);
  expect(card(/^ChatGPT/)).toHaveAttribute('aria-pressed', 'true');
  expect(card(/^Claude/)).toHaveAttribute('aria-pressed', 'false');
  await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(closed).toHaveBeenCalled());
  expect(await backend.listAgentProfiles()).toMatchObject([
    { adapter: 'codex', role: 'generalPurpose' },
  ]);
  expect(useAppStore.getState().profiles).toHaveLength(1);
  expect(useAppStore.getState().uiNotices.at(-1)?.content).toBe('Codex is connected.');
});

it('says what is missing, and stays until it is there', async () => {
  const { backend, closed } = setup([]);
  const user = userEvent.setup();
  const connect = screen.getByRole('button', { name: 'Connect' });
  await user.click(connect);
  expect(screen.getByRole('alert')).toHaveTextContent('Choose the AI that you have');
  await user.click(card(/^Claude/));
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(connect);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Claude Code is not on this computer yet.',
  );
  expect(closed).not.toHaveBeenCalled();
  expect(await backend.listAgentProfiles()).toEqual([]);
  // It was installed meanwhile: the same button looks again.
  vi.spyOn(backend, 'detectTools').mockResolvedValue([tool('claude', true)]);
  await user.click(connect);
  await waitFor(() => expect(closed).toHaveBeenCalled());
  expect(await backend.listAgentProfiles()).toHaveLength(1);
});

it('makes no second one of an AI that is connected', async () => {
  const mine = createDefaultProfile('claude');
  useAppStore.setState({ profiles: [mine] });
  const { backend, closed } = setup([tool('claude', true)]);
  await backend.saveAgentProfile(mine);
  expect(card(/^Claude/)).toHaveTextContent('Connected');
  expect(card(/^Claude/)).toHaveAttribute('aria-pressed', 'false');
  await userEvent.click(card(/^Claude/));
  await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(closed).toHaveBeenCalled());
  expect(await backend.listAgentProfiles()).toHaveLength(1);
});
