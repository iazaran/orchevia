import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SentToAi, WhatTheAiGets } from './AiTexts';
import * as backendModule from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import type { AiPreview, Told } from '../lib/private-mode';
import { createEmptyWorkflow, type StoredNodeResult } from '../lib/workflow';
import { expectNoAxeViolations } from '../test/axe';

let backend: ReturnType<typeof __setMockBackendForTests>;
const workflow = createEmptyWorkflow('Guests');

beforeEach(() => {
  backend = __setMockBackendForTests();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const paired = (level: 'view' | 'full'): void => {
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue({
    level,
  } as backendModule.PairedBrowser);
  vi.spyOn(backendModule, 'mayEdit').mockReturnValue(level === 'full');
};

const preview = (more: Partial<AiPreview> = {}): AiPreview => ({
  mayLeave: 'hide',
  to: { name: 'Anthropic', here: false, opensFiles: false },
  text: 'Answer Person 1 about IBAN 1.',
  hidden: { person: 1, iban: 1 },
  lastRun: false,
  addsLimits: false,
  getsMore: false,
  refused: null,
  ...more,
});

const row = (told?: Told): StoredNodeResult => ({
  id: 7,
  runId: 'r',
  nodeId: 'write',
  status: 'succeeded',
  exitCode: 0,
  stdout: '',
  stderr: '',
  structuredJson: JSON.stringify(told === undefined ? {} : { privacy: told }),
  durationMs: 1,
  startedAt: '2026-12-24T10:00:00Z',
  finishedAt: '2026-12-24T10:00:01Z',
});

const told = (more: Partial<Told> = {}): Told => ({
  mayLeave: 'hide',
  to: 'Anthropic',
  here: false,
  ...more,
});

it('shows the exact text, who gets it and where, and the hidden words on demand', async () => {
  vi.spyOn(backend, 'previewAiText').mockResolvedValue(preview());
  const words = vi
    .spyOn(backend, 'previewHiddenValues')
    .mockResolvedValue([{ kind: 'person', label: 'Person 1', value: 'Jan Peeters' }]);
  const { container } = render(<WhatTheAiGets workflow={workflow} nodeId="write" />);
  await userEvent.click(screen.getByRole('button', { name: 'What the AI gets' }));
  const dialog = await screen.findByRole('dialog', { name: 'What the AI gets' });
  expect(await within(dialog).findByLabelText('The exact text')).toHaveTextContent(
    'Answer Person 1 about IBAN 1.',
  );
  expect(
    within(dialog).getByText('Anthropic works outside this computer.'),
  ).toBeVisible();
  expect(within(dialog).getByText('Hidden: Person: 1, IBAN: 1.')).toBeVisible();
  expect(within(dialog).getByText(/Nothing was sent/)).toBeVisible();
  expect(words).not.toHaveBeenCalled();
  expect(screen.queryByText('Jan Peeters')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show the hidden words' }));
  expect(await screen.findByText('Jan Peeters')).toBeVisible();
  await expectNoAxeViolations(container);
  // The same button takes them away again, and asks anew the next time.
  await userEvent.click(screen.getByRole('button', { name: 'Hide these words again' }));
  expect(screen.queryByText('Jan Peeters')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show the hidden words' }));
  expect(await screen.findByText('Jan Peeters')).toBeVisible();
  expect(words).toHaveBeenCalledTimes(2);
});

it('says that a step does not start instead of showing a text', async () => {
  vi.spyOn(backend, 'previewAiText').mockResolvedValue(
    preview({ mayLeave: 'local', text: '', hidden: {}, refused: 'Choose another AI.' }),
  );
  render(<WhatTheAiGets workflow={workflow} nodeId="write" />);
  await userEvent.click(screen.getByRole('button', { name: 'What the AI gets' }));
  expect(
    await screen.findByText('This step does not start. Choose another AI.'),
  ).toBeVisible();
  expect(screen.queryByLabelText('The exact text')).toBeNull();
});

it('says what a run hid and what the AI really got', async () => {
  vi.spyOn(backend, 'sentToAi').mockResolvedValue([
    { part: 'task', text: 'Answer Person 1.', cut: false },
    { part: 'Read', text: 'From: Person 1', cut: true },
  ]);
  render(
    <SentToAi
      runId="r"
      row={row(told({ hidden: { person: 1 }, leftOver: ['Person 1.5'] }))}
    />,
  );
  expect(
    screen.getByText('Sent to Anthropic, outside this computer. Hidden: Person: 1.'),
  ).toBeVisible();
  expect(screen.getByText(/could not replace for certain: Person 1\.5/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'See what it got' }));
  expect(await screen.findByLabelText('The question')).toHaveTextContent(
    'Answer Person 1.',
  );
  expect(screen.getByLabelText('The answer of the tool Read')).toBeVisible();
  expect(screen.getByText('Only the beginning of this text was kept.')).toBeVisible();
});

it('never calls files protected that a program opens by itself', () => {
  render(<SentToAi runId="r" row={row(told({ opensFiles: true }))} />);
  expect(
    screen.getByText('Anthropic could open files by itself. Nothing was hidden in them.'),
  ).toBeVisible();
});

it('says that nothing left for an AI on this computer, and nothing for other steps', () => {
  const { container, rerender } = render(
    <SentToAi runId="r" row={row(told({ to: 'Ollama', here: true }))} />,
  );
  expect(
    screen.getByText('Ollama worked on this computer. Nothing left it.'),
  ).toBeVisible();
  rerender(<SentToAi runId="r" row={row()} />);
  expect(container).toBeEmptyDOMElement();
});

it('gives a view-only browser the counts, and full control the text without the words', async () => {
  paired('view');
  const { unmount } = render(
    <SentToAi runId="r" row={row(told({ hidden: { person: 2 } }))} />,
  );
  expect(screen.getByText(/Hidden: Person: 2/)).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  unmount();
  paired('full');
  vi.spyOn(backend, 'previewAiText').mockResolvedValue(preview());
  render(<WhatTheAiGets workflow={workflow} nodeId="write" />);
  await userEvent.click(screen.getByRole('button', { name: 'What the AI gets' }));
  expect(
    await screen.findByText('The hidden words are only shown on the computer itself.'),
  ).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Show the hidden words' })).toBeNull();
});
