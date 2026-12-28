import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile, type AgentProfile } from '../lib/agents';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { ExactCommand } from './ExactCommand';

const pristine = useAppStore.getState();
let ai: AgentProfile;

beforeEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  useAppStore.setState(pristine, true);
  const backend = __setMockBackendForTests();
  ai = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Writer',
    model: 'first-model',
  });
  await act(() => useAppStore.getState().refreshAll());
});

const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const command = (): string | null | undefined =>
  document.querySelector('.log-block')?.textContent;

it('opens and closes, and each option stays in one piece', async () => {
  const user = userEvent.setup();
  const { container } = render(
    <ExactCommand profileId={ai.id} prompt="Say hello" workingDir={undefined} />,
  );
  expect(button('Show the exact command')).toHaveAttribute('aria-expanded', 'false');
  await user.click(button('Show the exact command'));
  await waitFor(() => expect(command()).toContain('--model first-model'));
  expect(button('Hide the exact command')).toHaveAttribute('aria-expanded', 'true');
  const options = [...document.querySelectorAll('.command-option')];
  expect(options.map((one) => one.textContent)).toContain('--output-format');
  await expectNoAxeViolations(container);
  await user.click(button('Copy'));
  expect(await navigator.clipboard.readText()).toBe(command());
  await user.click(button('Hide the exact command'));
  expect(command()).toBeUndefined();
  expect(button('Show the exact command')).toBeVisible();
});

it('is made again while it is open, when the AI or the task changes', async () => {
  const user = userEvent.setup();
  const show = (prompt: string): React.JSX.Element => (
    <ExactCommand profileId={ai.id} prompt={prompt} workingDir={undefined} />
  );
  const { rerender } = render(show('Say hello'));
  await user.click(button('Show the exact command'));
  await waitFor(() => expect(command()).toContain('9 chars'));
  rerender(show('Say hello again'));
  await waitFor(() => expect(command()).toContain('15 chars'));
  await getBackend().saveAgentProfile({ ...ai, model: 'second-model' });
  await act(() => useAppStore.getState().refreshAll());
  await waitFor(() => expect(command()).toContain('--model second-model'));

  // What does not work is told here too, and goes when it is fixed.
  vi.spyOn(getBackend(), 'previewAgentCommand').mockRejectedValueOnce('No such folder');
  rerender(show('Say'));
  expect(await screen.findByText('No such folder')).toBeVisible();
  expect(command()).toBeUndefined();
  rerender(show('Say hello'));
  await waitFor(() => expect(command()).toContain('9 chars'));
});

it('only asks for an AI when none is chosen', async () => {
  const look = vi.spyOn(getBackend(), 'previewAgentCommand');
  render(<ExactCommand profileId="" prompt="" workingDir={undefined} />);
  await userEvent.click(button('Show the exact command'));
  expect(screen.getByText('Choose an AI agent first.')).toBeVisible();
  expect(screen.queryByText(/For the first try/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  expect(look).not.toHaveBeenCalled();
});
