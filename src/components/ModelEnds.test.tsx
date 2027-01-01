import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createDefaultProfile, type AgentProfile } from '../lib/agents';
import * as access from '../lib/backend';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { AgentsView } from './AgentsView';
import { ModelEndHelp, ModelEndsOnHome } from './ModelEnds';

const at = (day: string): number => new Date(`${day}T12:00:00`).getTime();
const TODAY = at('2027-01-01');
const ai = (name: string, model: string): AgentProfile => ({
  ...createDefaultProfile('claude'),
  id: `id-${name}`,
  name,
  model,
});

let backend: Backend;
async function have(...profiles: AgentProfile[]): Promise<void> {
  for (const profile of profiles) await backend.saveAgentProfile(profile);
  act(() => {
    useAppStore.setState({ profiles, view: 'home', pendingSettingsSection: null });
  });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: TODAY });
  localStorage.clear();
  backend = __setMockBackendForTests();
  Element.prototype.scrollIntoView = vi.fn();
  act(() => {
    useAppStore.setState({ tools: [], workflows: [], uiNotices: [] });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('tells on Home which model stops, and opens the AI that uses it', async () => {
  await have(ai('Writer', 'claude-opus-4-5'), ai('Checker', 'claude-opus-4-5'));
  const { container } = render(<ModelEndsOnHome now={TODAY} />);
  const note = screen.getByRole('status');
  expect(note).toHaveTextContent(
    'Claude Opus 4.5 stops on January 22, 2027. 2 of your AIs use it.',
  );
  await expectNoAxeViolations(container);
  await userEvent.click(within(note).getByRole('button', { name: /another model/ }));
  expect(useAppStore.getState()).toMatchObject({
    view: 'agents',
    pendingSettingsSection: 'ai-id-Writer',
  });
});

it('stays closed until the day is over, and says nothing when no model stops', async () => {
  await have(ai('Writer', 'claude-opus-4-5'));
  const { rerender } = render(<ModelEndsOnHome now={TODAY} />);
  expect(screen.getByRole('status')).toHaveTextContent('Your AI “Writer” uses it.');
  await userEvent.click(
    screen.getByRole('button', { name: 'Close the note about Claude Opus 4.5' }),
  );
  rerender(<ModelEndsOnHome now={at('2027-01-22')} />);
  expect(screen.queryByRole('status')).toBeNull();
  rerender(<ModelEndsOnHome now={at('2027-01-23')} />);
  expect(screen.getByRole('status')).toHaveTextContent('stopped on January 22, 2027');
  await userEvent.click(screen.getByRole('button', { name: /^Close/ }));
  rerender(<ModelEndsOnHome now={at('2027-03-01')} />);
  expect(screen.queryByRole('status')).toBeNull();
});

it('shows a few at once, and no button to somebody who may only look', async () => {
  vi.spyOn(access, 'mayEdit').mockReturnValue(false);
  const direct = (model: string): AgentProfile => ({
    ...createDefaultProfile('direct'),
    name: model,
    model,
    connection: { service: 'openai', key: 'mine' },
  });
  await have(
    ai('Writer', 'claude-opus-4-5'),
    ...['gpt-4o', 'gpt-4.1', 'gpt-5', 'o3'].map(direct),
  );
  render(<ModelEndsOnHome now={TODAY} />);
  expect(screen.getAllByRole('status')).toHaveLength(3);
  expect(screen.getByText('2 more models of your AIs stop too.')).toBeVisible();
  expect(screen.queryByRole('button', { name: /another model/ })).toBeNull();
});

it('switches only the model of the AI that was opened from Home', async () => {
  const other: AgentProfile = { ...createDefaultProfile('codex'), name: 'Other' };
  const writer: AgentProfile = {
    ...ai('Writer', 'claude-opus-4-5-20251101'),
    effort: 'high',
    extraArgs: ['--verbose'],
    role: 'writer',
    bestFor: 'Long letters',
    defaultTimeoutSecs: 1234,
    secondChoice: other.id,
  };
  await have(other, writer, ai('Reader', 'opus'));
  useAppStore.setState({ view: 'agents', pendingSettingsSection: 'ai-id-Writer' });
  // Something that another device saved meanwhile stays too.
  await backend.saveAgentProfile({ ...writer, bestFor: 'Short letters' });
  render(<AgentsView />);
  const card = screen.getByRole('region', { name: 'Writer' });
  expect(card).toHaveFocus();
  expect(within(card).getByText('Stops on January 22, 2027')).toBeVisible();
  expect(
    within(screen.getByRole('region', { name: 'Reader' })).queryByText(/^Stops on/),
  ).toBeNull();
  await userEvent.click(
    within(card).getByRole('button', { name: 'Switch to claude-opus-5-6' }),
  );
  await waitFor(() => expect(within(card).queryByText(/^Stops on/)).toBeNull());
  expect((await backend.listAgentProfiles()).find(({ id }) => id === writer.id)).toEqual({
    ...writer,
    bestFor: 'Short letters',
    model: 'claude-opus-5-6',
  });
  expect(useAppStore.getState().uiNotices.at(-1)?.text).toBe(
    '“Writer” now uses claude-opus-5-6 instead of claude-opus-4-5-20251101. Everything else stays as it was.',
  );
});

it('leaves an AI alone that goes to another company by now, with the same name of a model', async () => {
  const mail: AgentProfile = {
    ...createDefaultProfile('direct'),
    name: 'Mail',
    model: 'gpt-4o',
    connection: { service: 'openai', key: 'mine' },
  };
  await have(mail);
  const now = { ...mail, connection: { service: 'openrouter', key: 'mine' } };
  await backend.saveAgentProfile(now);
  const done = vi.fn();
  render(<ModelEndHelp profile={mail} onDone={done} />);
  await userEvent.click(screen.getByRole('button', { name: /^Switch to/ }));
  await waitFor(() =>
    expect(done).toHaveBeenCalledWith(
      'This AI was changed meanwhile. Look at it again.',
      'error',
    ),
  );
  const saved = await backend.listAgentProfiles();
  expect(saved.find(({ id }) => id === mail.id)?.model).toBe('gpt-4o');
});

it('replaces no model that somebody chose meanwhile, and offers none it does not know', async () => {
  const writer = ai('Writer', 'claude-opus-4-5');
  const spark: AgentProfile = {
    ...createDefaultProfile('codex'),
    name: 'Spark',
    model: 'gpt-5.3-codex-spark',
  };
  await have(writer, spark);
  await backend.saveAgentProfile({ ...writer, model: 'sonnet' });
  render(<AgentsView />);
  await userEvent.click(screen.getByRole('button', { name: /^Switch to/ }));
  await waitFor(() =>
    expect(useAppStore.getState().uiNotices.at(-1)?.text).toBe(
      'This AI was changed meanwhile. Look at it again.',
    ),
  );
  const saved = await backend.listAgentProfiles();
  expect(saved.find(({ id }) => id === writer.id)?.model).toBe('sonnet');
  await userEvent.click(screen.getByRole('button', { name: /^Codex/ }));
  const card = screen.getByRole('region', { name: 'Spark' });
  expect(within(card).getByText('Stopped on September 14, 2026')).toBeVisible();
  expect(card).toHaveTextContent('Choose Edit and take another model.');
  expect(within(card).queryByRole('button', { name: /^Switch to/ })).toBeNull();
});
