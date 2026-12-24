import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { createDefaultProfile, type AgentProfile } from '../lib/agents';
import { SecondChoiceField } from './SecondChoiceField';

const claude: AgentProfile = {
  ...createDefaultProfile('claude'),
  id: 'claude',
  name: 'Claude',
};
const local: AgentProfile = {
  ...createDefaultProfile('direct'),
  id: 'local',
  name: 'Ollama',
  model: 'tiny',
  connection: { service: 'ollama' },
};
const desk: AgentProfile = {
  ...createDefaultProfile('direct'),
  id: 'desk',
  name: 'Travel desk',
  connection: { service: 'a2a', address: 'https://agents.example.com' },
};
const all = [claude, local, desk];
const LABEL = 'If it does not answer, ask';

const show = (profile: AgentProfile): ReturnType<typeof vi.fn> => {
  const changed = vi.fn();
  render(
    <SecondChoiceField id="x" profile={profile} profiles={all} onChange={changed} />,
  );
  return changed;
};
const options = (): string[] =>
  screen.getAllByRole('option').map((one) => one.textContent);

it('asks nobody until the person chooses another AI', async () => {
  const changed = show(claude);
  const field = screen.getByLabelText(LABEL);
  expect(field).toHaveValue('');
  expect(field).toHaveAccessibleDescription(/when your plan reaches its limit/);
  // One that works in its own system cannot stand in.
  expect(options()).toEqual(['Nobody, the step fails', 'Ollama']);
  await userEvent.selectOptions(field, 'Ollama');
  expect(changed).toHaveBeenLastCalledWith('local');
  expect(screen.queryByRole('note')).toBeNull();
});

it('says when texts would leave this computer for it', async () => {
  const changed = show({ ...local, secondChoice: 'claude' });
  expect(screen.getByRole('note')).toHaveTextContent(
    'This AI works on this computer, and Claude does not. The texts of a step then go to Claude Code.',
  );
  await userEvent.selectOptions(screen.getByLabelText(LABEL), '');
  expect(changed).toHaveBeenLastCalledWith(undefined);
});

it('says that a choice is not asked any more', () => {
  show({ ...claude, secondChoice: 'gone' });
  expect(options()).toContain('An AI that is not there any more');
  expect(screen.getByRole('note')).toHaveTextContent('This one is not asked');
});

it('is not there for an agent that works in its own system', () => {
  show(desk);
  expect(screen.queryByLabelText(LABEL)).toBeNull();
});
