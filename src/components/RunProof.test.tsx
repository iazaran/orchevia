import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import example from '../test/evidence.json';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import * as backendModule from '../lib/backend';
import { proofGroups, type Evidence } from '../lib/evidence';
import type { RunStatus, StoredRun } from '../lib/workflow';
import { ConfirmHost } from './ConfirmDialog';
import { RunProof } from './RunProof';

const evidence = example as unknown as Evidence;
const EMPTY: Evidence = {
  ...evidence,
  counts: { ran: 0, failed: 0, skipped: 0, repaired: 0, outdated: 0, open: 0 },
  about: [],
  checks: [],
  statements: [],
  disagreements: [],
  languages: [],
  instead: [],
  decisions: [],
  outside: [],
  open: [],
  canAsk: false,
};
const run = (status: RunStatus = 'succeeded'): StoredRun => ({
  id: 'run-1',
  workflowId: 'w',
  status,
  startedAt: evidence.startedAt,
});

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function open(
  found: Evidence,
  status?: RunStatus,
): MockInstance<(runId: string) => Promise<Evidence>> {
  const look = vi.spyOn(getBackend(), 'runEvidence').mockResolvedValue(found);
  render(
    <>
      <ConfirmHost />
      <RunProof run={run(status)} workflow={null} version="1" />
    </>,
  );
  return look;
}
const group = (name: RegExp): HTMLElement => {
  const found = screen.getByText(name).closest('details');
  if (found === null) throw new Error(`No group ${String(name)}`);
  return found;
};

const SAYS: Evidence['statements'] = [
  { nodeId: 's', step: 'Write it', findings: 0, words: 'The message is written.' },
];
const card = (): HTMLElement =>
  screen.getByRole('region', { name: 'Checks in this run' });

it('is one closed line when there was no check, with everything still inside', async () => {
  const user = userEvent.setup();
  open({ ...EMPTY, statements: SAYS, languages: evidence.languages ?? [] });
  const line = await screen.findByText('Checks in this run: none');
  const part = line.closest('details');
  expect(part).not.toHaveAttribute('open');
  expect(screen.getByText(/^No test or check ran/)).not.toBeVisible();
  await user.click(line);
  expect(
    screen.getByText('No test or check ran. Read the answer yourself before you use it.'),
  ).toBeVisible();
  expect(group(/^What an AI says$/)).toHaveTextContent('The message is written.');
  const languages = group(/^In which language an AI was asked/);
  expect(languages).not.toHaveAttribute('open');
  expect(languages).toHaveTextContent(
    'Orchevia did not test the language of the answers',
  );
  expect(languages).toHaveTextContent(
    'The text is in French, so the AI was asked to reply in this language.',
  );
  expect(languages).toHaveTextContent('Second reviewer');
  // Nothing of it can change, so there is nothing to compare.
  expect(screen.queryByRole('button', { name: /Compare/ })).toBeNull();
  expect(card()).not.toHaveTextContent(/Compared with|Nothing is open/);
  await user.click(screen.getByRole('button', { name: 'Share these checks…' }));
  expect(await screen.findByRole('dialog', { name: 'Share these checks' })).toBeVisible();
});

it.each<[string, Partial<Evidence>]>([
  ['a check that ran', { counts: { ...EMPTY.counts, ran: 1 }, checks: evidence.checks }],
  ['a check that was skipped', { counts: { ...EMPTY.counts, skipped: 1 } }],
  ['something open', { counts: { ...EMPTY.counts, open: 1 }, open: evidence.open }],
  ['something that was sent', { outside: evidence.outside }],
  ['a decision of a person', { decisions: evidence.decisions }],
  [
    'the opinion of another AI',
    {
      opinions: [{ nodeId: 's', step: 'Write it', writer: 'Claude', by: [], points: [] }],
    },
  ],
  ['reviewers that disagree', { disagreements: evidence.disagreements }],
  ['another AI that did the step', { instead: evidence.instead ?? [] }],
  ['a file', { about: evidence.about }],
  ['files that this browser may not see', { hidden: 1 }],
  ['a rehearsal', { practice: 'rehearsal' }],
  ['a dry run', { practice: 'dryRun' }],
  ['a test on past work', { practice: 'pastWork' }],
])('stays open for %s', async (_name, some) => {
  const found = { ...EMPTY, statements: SAYS, ...some };
  open(found);
  expect(await screen.findByText(/^An AI can say that something works\./)).toBeVisible();
  expect(screen.queryByText('Checks in this run: none')).toBeNull();
  const titles = [...card().querySelectorAll('summary > span:first-child')];
  expect(titles.map((one) => one.textContent)).toEqual(
    proofGroups(found).map(({ title }) => title),
  );
  // Only what can be another one by now is compared.
  const compares = 'checks' in some || 'about' in some || 'hidden' in some;
  expect(
    screen.queryAllByRole('button', { name: 'Compare with the files now' }),
  ).toHaveLength(compares ? 1 : 0);
  expect(screen.queryAllByText(/^Compared with the files/)).toHaveLength(
    compares ? 1 : 0,
  );
});

it('says that all is fine when it is', async () => {
  const [, passed] = evidence.checks;
  if (passed === undefined) throw new Error('No check');
  const { changed: _, ...fine } = passed;
  open({ ...EMPTY, counts: { ...EMPTY.counts, ran: 1 }, checks: [fine] });
  expect(await screen.findByText('1 check ran. Nothing is open.')).toBeVisible();
  expect(screen.queryByText('What is still open')).toBeNull();
  const checks = group(/^What was checked$/);
  expect(checks).not.toHaveAttribute('open');
  await userEvent.click(screen.getByText('What was checked'));
  expect(within(checks).getByText('Passed')).toBeVisible();
  expect(within(checks).getByText('pytest tests/test_shipping.py')).toBeVisible();
});

it('shows open things, a disagreement and what changed since', async () => {
  open(evidence);
  expect(
    await screen.findByText(
      '4 checks ran, 2 were skipped. The list also has 1 earlier try of one of these checks. 1 result in the list comes from an earlier run. 1 check failed. 1 check failed at first and passed later. 4 things changed since. 7 things are open.',
    ),
  ).toBeVisible();
  const names = [...document.querySelectorAll('summary')].map((one) => one.textContent);
  expect(names[0]).toBe('What is still open 7');
  expect(names[1]).toBe('What was checked 8');
  expect(screen.getByText(/^An AI can say that something works/)).toBeVisible();
  const differ = group(/^Where reviewers disagree$/);
  expect(within(differ).getByText('Not the same')).toBeInTheDocument();
  expect(differ).toHaveTextContent('A proposed test. It was not run:');
  const about = group(/^What this is about$/);
  expect(within(about).getAllByText('Changed since')).toHaveLength(2);
  expect(group(/^What an AI says$/)).toHaveTextContent('They are not results');
});

it('labels a rehearsal so that it never looks real', async () => {
  open({ ...EMPTY, practice: 'rehearsal' });
  expect(await screen.findByText('Rehearsal')).toHaveClass('status-pill');
  expect(screen.getByText(/nothing here proves/)).toBeVisible();
});

it('asks GitHub only on the button', async () => {
  const user = userEvent.setup();
  const look = open(evidence);
  const ask = vi.spyOn(getBackend(), 'lookAtEvidenceAgain').mockResolvedValue({
    ...evidence,
    askProblem: 'GitHub cannot be reached.',
  });
  await screen.findByText(/“Compare with the files now” asks GitHub too/);
  expect(look).toHaveBeenCalledTimes(1);
  expect(ask).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Compare with the files now' }));
  expect(
    await screen.findByText(/GitHub did not answer the last time: GitHub cannot/),
  ).toBeVisible();
  expect(ask).toHaveBeenCalledTimes(1);
});

it('never asks GitHub from a browser that may only look', async () => {
  vi.spyOn(backendModule, 'mayRun').mockReturnValue(false);
  const user = userEvent.setup();
  const look = open({ ...evidence, hidden: 2 });
  const ask = vi.spyOn(getBackend(), 'lookAtEvidenceAgain');
  await screen.findByText(/This browser may only look, so it cannot ask GitHub/);
  expect(screen.getByText(/2 more files changed/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Compare with the files now' }));
  await waitFor(() => expect(look).toHaveBeenCalledTimes(2));
  expect(ask).not.toHaveBeenCalled();
});

it('does not look while the run still works', () => {
  const look = open(evidence, 'running');
  expect(document.querySelector('.run-proof')).toBeNull();
  expect(look).not.toHaveBeenCalled();
});

it('says when an older computer does not know this, and can try again', async () => {
  const look = vi
    .spyOn(getBackend(), 'runEvidence')
    .mockRejectedValueOnce('Unknown command');
  render(<RunProof run={run()} workflow={null} version="1" />);
  expect(await screen.findByText(/cannot be shown now: Unknown command/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Share/ })).toBeNull();
  look.mockResolvedValue(evidence);
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/^4 checks ran/)).toBeVisible();
  expect(screen.queryByText(/cannot be shown now/)).toBeNull();
});

it('prepares a copy, and looks at the words of the person before it saves', async () => {
  const user = userEvent.setup();
  open(evidence);
  const save = vi
    .spyOn(getBackend(), 'saveTextAs')
    .mockResolvedValue('/home/x/copy-to-share.html');
  await user.click(await screen.findByRole('button', { name: 'Share these checks…' }));
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Share these checks' }),
  );
  const box = await dialog.findByRole<HTMLTextAreaElement>('textbox', {
    name: /Text of the copy/,
  });
  expect(box.value).toContain('Mail address 1');
  expect(box.value).not.toMatch(/noor\.haddad@example\.com|\/home\/noor|Phone of Noor/);
  expect(dialog.getByText(/^This is a copy to share, with private/)).toBeVisible();

  // Off and on again.
  const mail = dialog.getByRole('checkbox', { name: /noor\.haddad@example\.com/ });
  await user.click(mail);
  expect(box.value).toContain('noor.haddad@example.com');
  await user.click(mail);
  expect(box.value).not.toContain('noor.haddad@example.com');

  // Something that no rule knows.
  const own = dialog.getByRole('textbox', { name: 'Something else to replace' });
  await user.type(own, 'nowhere{Enter}');
  expect(dialog.getByText('These words are not in the text.')).toBeVisible();
  await user.clear(own);
  await user.type(own, 'guests.csv{Enter}');
  expect(box.value).toContain('Hidden 1');
  expect(box.value).not.toContain('guests.csv');

  // A new mail address in the words of the person.
  await user.type(box, 'Ask sam@example.com');
  const web = dialog.getByRole('button', { name: 'Save as a web page…' });
  await user.click(web);
  expect(await dialog.findByText(/There were more private details/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  expect(box.value).toContain('Ask Mail address 2');
  await user.click(web);
  expect(
    await dialog.findByText('Saved the copy to /home/x/copy-to-share.html.'),
  ).toBeVisible();
  const [name, page] = save.mock.calls[0] ?? [];
  expect(name).toBe('copy-to-share.html');
  expect(page).toContain('This is a copy to share, with private details replaced');
  expect(page).not.toMatch(/example\.com|guests\.csv/);
  // Nothing of the original changed.
  expect(group(/^What this run sent or changed outside Orchevia$/)).toHaveTextContent(
    'noor.haddad@example.com',
  );
});

it('copies with the check mark, but never what nobody looked at', async () => {
  // This also gives the page a clipboard that can be read.
  const user = userEvent.setup();
  open(evidence);
  await user.click(await screen.findByRole('button', { name: 'Share these checks…' }));
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Share these checks' }),
  );
  const box = await dialog.findByRole('textbox', { name: /Text of the copy/ });
  await user.type(box, 'Ask sam@example.com');
  await user.click(dialog.getByRole('button', { name: 'Copy' }));
  expect(await dialog.findByText(/There were more private details/)).toBeVisible();
  expect(await navigator.clipboard.readText()).toBe('');
  await user.click(dialog.getByRole('button', { name: 'Copy' }));
  expect(await dialog.findByRole('button', { name: 'Copied ✓' })).toBeVisible();
  const text = await navigator.clipboard.readText();
  expect(text).toContain('This is a copy to share, with private details replaced');
  expect(text).not.toContain('sam@example.com');
  // The mark on the button says it, and no message besides.
  expect(dialog.queryByText('Copied.')).toBeNull();
  // What was copied is not lost, so nothing asks.
  await user.click(dialog.getByRole('button', { name: /^Close/ }));
  expect(screen.queryByText('Close without a copy?')).toBeNull();

  // The window opens again, and the check of the words does not work.
  await user.click(await screen.findByRole('button', { name: 'Share these checks…' }));
  await screen.findByRole('textbox', { name: /Text of the copy/ });
  vi.spyOn(getBackend(), 'findPrivateText').mockRejectedValue('No answer');
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  expect(await screen.findByText('No answer')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Copy' })).toBeEnabled();
});

it('asks before it throws away what the person wrote', async () => {
  const user = userEvent.setup();
  open(evidence);
  await user.click(await screen.findByRole('button', { name: 'Share these checks…' }));
  const box = await screen.findByRole('textbox', { name: /Text of the copy/ });
  await user.type(box, 'x');
  await user.click(screen.getByRole('button', { name: /^Close/ }));
  expect(await screen.findByText('Close without a copy?')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Go on' }));
  expect(box).toBeInTheDocument();
});
