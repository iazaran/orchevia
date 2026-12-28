import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccessLevel } from '../lib/access';
import * as backendModule from '../lib/backend';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { rememberPast } from '../test/what-if-past';
import { ConfirmHost } from './ConfirmDialog';
import { WhatItBrought } from './WhatItBrought';

const day = (before: number): string =>
  new Date(Date.now() - before * 86_400_000).toISOString().slice(0, 10);
const openRun = vi.fn(() => Promise.resolve(true));

async function open(level: AccessLevel = 'full'): Promise<void> {
  vi.spyOn(backendModule, 'mayEdit').mockReturnValue(level === 'full');
  render(
    <>
      <ConfirmHost />
      <WhatItBrought from={day(80)} to={day(0)} workflowId="" asked={0} />
    </>,
  );
  await screen.findByText(/^23 pieces of work were finished\./);
  await screen.findByRole('heading', { name: 'Find out with a pilot' });
}
const press = (name: string | RegExp, inside: HTMLElement = document.body): void => {
  fireEvent.click(within(inside).getByRole('button', { name }));
};
const type = (label: string | RegExp, value: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const line = (label: string): HTMLElement => {
  const found = screen.getByText(label).closest<HTMLElement>('.benefit-line');
  if (found === null) throw new Error(`no line for ${label}`);
  return found;
};

beforeEach(async () => {
  localStorage.clear();
  rememberPast(['main', 'child', 'new']);
  __setMockBackendForTests();
  const workflows = await getBackend().listWorkflows();
  act(() => useAppStore.setState({ workflows, openRunInRuns: openRun }));
});
afterEach(() => {
  vi.restoreAllMocks();
  openRun.mockClear();
});

it('counts the real runs, and opens the runs behind a number', async () => {
  await open();
  expect(
    screen.getByText(
      '23 pieces of work were finished. How much time that saved is not known, because nobody typed how long it takes by hand.',
    ),
  ).toBeInTheDocument();
  expect(line('Finished pieces of work')).toHaveTextContent('23');
  const failed = line('Failed');
  expect(failed).toHaveTextContent('3');
  // No line says 0 of something that never happened, but for the two that matter.
  expect(screen.queryByText('Stopped by a person')).not.toBeInTheDocument();
  const behind = failed.closest('details');
  if (behind === null) throw new Error('the number does not open');
  const runs = within(behind).getAllByRole('button', { hidden: true });
  expect(runs).toHaveLength(3);
  fireEvent.click(runs[0] as HTMLElement);
  expect(openRun).toHaveBeenCalledTimes(1);
  await expectNoAxeViolations();
});

it('keeps what a person typed apart from what was counted', async () => {
  await open();
  press('Your numbers');
  type('Invoices', '12');
  type(/^Minutes for one look/, '2');
  type(/^Your currency/, 'euro');
  type('What an hour of this work costs', '40');
  type(/^What one US dollar costs/, '0.9');
  await expectNoAxeViolations();
  press('Save');
  // Nothing is saved before everything is right.
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(await getBackend().getSetting('time.byHand')).toBeNull();
  type(/^Your currency/, 'eur');
  press('Save');
  // 23 × 12 minutes, without 30 looks of 2 minutes each.
  await screen.findByText(
    '23 pieces of work were finished. By your estimates that saved about 3.6 hours.',
  );
  const estimates = screen.getByRole('region', {
    name: 'Estimates from your numbers',
    hidden: true,
  });
  expect(within(estimates).getByText('Worth at EUR 40 for an hour')).toBeInTheDocument();
  expect(line('Worth at EUR 40 for an hour')).toHaveTextContent('EUR 140');
  expect(within(estimates).getByText('EUR 2.28')).toBeInTheDocument();
  const counted = screen.getByRole('region', {
    name: 'Counted from the runs',
    hidden: true,
  });
  expect(within(counted).queryByText(/hour|EUR/)).not.toBeInTheDocument();
  expect(await getBackend().getSetting('time.byHand')).toBe('{"main":12}');
});

it('counts everything without days, and again when the person asks', async () => {
  const look = vi.spyOn(getBackend(), 'whatItBrought');
  const { rerender } = render(
    <WhatItBrought from="" to="" workflowId="main" asked={0} />,
  );
  await screen.findByText(/^23 pieces of work were finished\./);
  expect(look).toHaveBeenLastCalledWith({
    from: '1970-01-01T00:00:00.000Z',
    to: `${day(-1)}T00:00:00.000Z`,
    workflowIds: ['main'],
  });
  rerender(<WhatItBrought from="" to="" workflowId="main" asked={1} />);
  await waitFor(() => expect(look).toHaveBeenCalledTimes(2));
  look.mockRejectedValueOnce(new Error('The computer did not answer.'));
  rerender(<WhatItBrought from="" to="" workflowId="" asked={1} />);
  expect(await screen.findByText('The computer did not answer.')).toBeInTheDocument();
});

it('shows a browser that may only look the numbers, and nothing to change', async () => {
  await open('view');
  expect(line('Finished pieces of work')).toHaveTextContent('23');
  expect(screen.queryByRole('button', { name: 'Your numbers' })).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Set up a pilot' }),
  ).not.toBeInTheDocument();
});

it('gives a report and a table that belong together, without the name', async () => {
  const saved = vi.spyOn(getBackend(), 'saveTextAs').mockResolvedValue('/tmp/copy');
  await open();
  press('Report for others…');
  const dialog = screen.getByRole('dialog', { name: 'Report for others' });
  await within(dialog).findByRole('heading', { name: 'The table' });
  await expectNoAxeViolations();
  press('Save table…', dialog);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  await screen.findByText('Saved to /tmp/copy.');
  press('Save report as Markdown…', dialog);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
  const [[tableName, table], [reportName, report]] = saved.mock.calls as [
    [string, string],
    [string, string],
  ];
  expect([tableName, reportName]).toEqual(['what-it-brought.csv', 'what-it-brought.md']);
  expect(report).toContain(createHash('sha256').update(table).digest('hex'));
  expect(table + report).not.toContain('Invoices');
  const lines = table.trimEnd().split('\n');
  expect(lines).toHaveLength(27);
  expect(lines.filter((one) => one.split(',')[4] === 'finished')).toHaveLength(23);
  // Somebody else can add up the costs again.
  const costs = lines.slice(1).reduce((sum, one) => sum + Number(one.split(',')[6]), 0);
  expect(report).toContain(`USD ${costs.toFixed(2)}`);

  fireEvent.click(within(dialog).getByRole('checkbox'));
  await waitFor(() => expect(dialog).toHaveTextContent('Workflow: Invoices.'));
});

/** Set up a pilot with these minutes by hand, and begin it. */
async function beginPilot(byHand: readonly string[]): Promise<HTMLElement> {
  press('Set up a pilot');
  const form = screen.getByRole('dialog', { name: 'Set up a pilot' });
  fireEvent.change(within(form).getByLabelText('Workflow'), {
    target: { value: 'main' },
  });
  type(/^How is this work done/, 'Ask Eva Novak, eva@example.com, and type it.');
  type('Finished pieces of work, at least', '3');
  await expectNoAxeViolations();
  press('Set it up', form);
  const card = await screen.findByRole('article', { name: 'Invoices' });
  expect(within(card).getByRole('button', { name: 'Begin the pilot' })).toBeDisabled();
  for (const minutes of byHand) {
    fireEvent.change(within(card).getByLabelText('or type the minutes'), {
      target: { value: minutes },
    });
    press('Note it down', card);
    await within(card).findByText(`${minutes} minutes`);
  }
  press('Begin the pilot', card);
  await within(card).findByText('Day 1 of 30');
  return card;
}

it('takes a pilot from the plan to a plain result', async () => {
  await open();
  const card = await beginPilot(['10', '12', '11']);
  // A change after the beginning needs a reason, and stays visible.
  press('Change the plan', card);
  const form = screen.getByRole('dialog', { name: 'Change the plan' });
  type('Less time of people for one piece, in percent', '20');
  press('Save the plan', form);
  expect(await within(form).findByRole('alert')).toBeInTheDocument();
  type('Why do you change the plan?', 'We typed the wrong number.');
  press('Save the plan', form);
  await waitFor(() => expect(form).not.toBeInTheDocument());
  await within(card).findByText('We typed the wrong number.');

  press('End the pilot', card);
  press('End the pilot', await screen.findByRole('alertdialog'));
  expect(
    await within(card).findByText(
      'This pilot does not say whether it helped, because the time that people still need was not measured.',
    ),
  ).toBeInTheDocument();
  expect(
    within(card).queryByRole('button', { name: 'Change the plan' }),
  ).not.toBeInTheDocument();
  await expectNoAxeViolations();

  const saved = vi.spyOn(getBackend(), 'saveTextAs').mockResolvedValue(null);
  press('Report for others…', card);
  const dialog = screen.getByRole('dialog', { name: 'Report of the pilot' });
  await within(dialog).findByRole('heading', { name: 'The table' });
  press('Save report as Markdown…', dialog);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  const report = saved.mock.calls[0]?.[1] ?? '';
  expect(report).toContain('We typed the wrong number.');
  expect(report).toContain('With Orchevia: not measured.');
  // The words of the person go out without what the rules find in them.
  expect(report).not.toContain('eva@example.com');
  expect(dialog).toHaveTextContent('“eva@example.com” is “');
});

it('times a piece of work with the stopwatch, and can leave it out', async () => {
  await open();
  const card = await beginPilot(['10', '12', '11']);
  press('Start the stopwatch', card);
  const clock = await within(card).findByRole('timer');
  expect(clock).toHaveTextContent('0:00');
  press('Do not count it', card);
  await within(card).findByRole('button', { name: 'Start the stopwatch' });
  expect(within(card).queryByText('stopwatch', { exact: false, selector: 'li *' })).toBe(
    null,
  );
});

it('says whether workflows last, and copies numbers without names', async () => {
  const copied = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: copied },
  });
  await open();
  const box = screen.getByText('Do your workflows last?').closest('details');
  if (box === null) throw new Error('there is nothing to open');
  box.open = true;
  fireEvent(box, new Event('toggle'));
  const [first] = await within(box).findAllByText(/^First result on /);
  const row = first?.closest('li');
  if (row === null || row === undefined) throw new Error('there is no workflow');
  press('Yes', row);
  await waitFor(() =>
    expect(within(row).getByRole('button', { name: 'Yes' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  const stored = JSON.parse(
    (await getBackend().getSetting('work.again')) ?? '',
  ) as object;
  expect(Object.values(stored)).toEqual([true]);
  press('Copy the numbers', box);
  const names = (await getBackend().listWorkflows()).map(({ name }) => name);
  const text = (copied.mock.calls as unknown as string[][])[0]?.[0] ?? '';
  expect(text).toContain('Would be used for the next one: 1 of 1');
  for (const name of names) expect(text).not.toContain(name);
  await expectNoAxeViolations();
  // Another click takes the answer back.
  press('Yes', row);
  await waitFor(async () =>
    expect(await getBackend().getSetting('work.again')).toBe('{}'),
  );
  Reflect.deleteProperty(navigator, 'clipboard');
});

it('never shows the numbers of other days, also when the new ones do not come', async () => {
  const dates = (from: number): React.JSX.Element => (
    <WhatItBrought from={day(from)} to={day(0)} workflowId="" asked={0} />
  );
  const { rerender } = render(dates(80));
  await screen.findByText(/^23 pieces of work were finished\./);
  let fail: (reason: Error) => void = () => {};
  vi.spyOn(getBackend(), 'whatItBrought').mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  rerender(dates(3));
  expect(screen.queryByText(/^23 pieces of work were finished\./)).toBeNull();
  expect(screen.getByText('Counting the work of these days…')).toBeVisible();
  await act(async () => {
    fail(new Error('The computer is away.'));
    await Promise.resolve();
  });
  expect(screen.getByText('The computer is away.')).toBeVisible();
  expect(screen.queryByText(/pieces of work were finished/)).toBeNull();
  // The earlier choice again: its own numbers, without the error of the other.
  rerender(dates(80));
  expect(await screen.findByText(/^23 pieces of work were finished\./)).toBeVisible();
  expect(screen.queryByText('The computer is away.')).toBeNull();
});
