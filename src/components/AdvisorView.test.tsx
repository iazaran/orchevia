import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AdvisorTask, Place } from '../lib/advisor';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { AdvisorCard } from './AdvisorCard';
import { AdvisorView } from './AdvisorView';
import { ConfirmHost } from './ConfirmDialog';

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(async () => {
  localStorage.clear();
  vi.restoreAllMocks();
  backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'My Claude',
  });
  useAppStore.setState({
    workflows: await backend.listWorkflows(),
    builtinTemplates: (await backend.listTemplates()).builtin,
    profiles: [profile],
    view: 'advisor',
    repeatsOpen: false,
    teachOpen: false,
    pendingIntent: null,
    templateQuery: '',
  });
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });
const work = async (name: string | RegExp): Promise<HTMLElement> =>
  screen.findByRole('article', { name });
const show = async (): Promise<ReturnType<typeof userEvent.setup>> => {
  render(
    <main>
      <AdvisorView />
      <ConfirmHost />
    </main>,
  );
  await screen.findByRole('heading', { name: 'What may I look at?' });
  return userEvent.setup();
};
const FOLDER: Place = { source: 'folder', path: '/home/demo/Documents' };
const MAIL: Place = {
  source: 'mail',
  mailbox: { host: 'imap.example.com', user: 'me@example.com', key: 'mail' },
  sent: 'Sent',
};
const named = async (title: string): Promise<AdvisorTask> => {
  const found = (await backend.getAdvice()).tasks.find((task) => task.title === title);
  if (!found) throw new Error(`${title} is not there`);
  return found;
};

it('opens nothing before the person says so', async () => {
  const look = vi.spyOn(backend, 'lookWithAdvisor');
  const user = await show();
  await user.click(button(/^A folder/));
  expect(screen.getByText(/It opens no file\./)).toBeVisible();
  await user.click(button('Read it only once, now'));
  expect(screen.getByRole('alert')).toHaveTextContent('Choose a folder first.');
  await user.click(button(/^A mailbox/));
  expect(screen.getByText(/every mail stays unread/)).toBeVisible();
  await user.click(button('Read it only once, now'));
  expect(screen.getByRole('alert')).toHaveTextContent('Enter your email address first.');
  await user.click(button('Do not look there'));
  expect(look).not.toHaveBeenCalled();
  await expectNoAxeViolations();
});

it('shows what it found, with the sum and the list behind it', async () => {
  const look = vi.spyOn(backend, 'lookWithAdvisor');
  const user = await show();
  await user.click(button(/^A folder/));
  await user.type(screen.getByLabelText('Folder'), '/home/demo/Documents');
  await user.click(button('Read it only once, now'));
  const invoices = await work('Invoice … Mill.pdf');
  expect(look).toHaveBeenCalledWith(FOLDER, false);
  expect(within(invoices).getByText(/12 files in 90 days/)).toBeVisible();
  expect(
    within(invoices).getByText(/It happens nearly every week on Monday/),
  ).toBeVisible();
  expect(
    within(invoices).getByText(/5 × \(3 min × 40 % − 2 min\) = −4 min/),
  ).toBeInTheDocument();
  expect(
    within(invoices).getByText('Money should only move when a person says so.'),
  ).toBeInTheDocument();
  // Something that ended is better left as it is, and that is said.
  const leave = screen.getByRole('region', { name: /^Leave this as it is/ });
  expect(within(leave).getByRole('article', { name: 'Stock ….xlsx' })).toHaveTextContent(
    'so it may be over',
  );
  await user.click(button('Show what was seen for Invoice … Mill.pdf'));
  const list = await screen.findByRole('dialog');
  expect(within(list).getAllByRole('listitem')).toHaveLength(12);
  expect(list).toHaveTextContent('Nothing of it was kept.');
  await expectNoAxeViolations();
  // Nobody asked to keep it.
  expect((await named('Invoice … Mill.pdf')).hasEvidence).toBe(false);
});

it('asks at most five questions, and takes “I do not know”', async () => {
  await backend.lookWithAdvisor(MAIL, false);
  const user = await show();
  const asked: string[] = [];
  for (let count = 0; count < 5; count++) {
    const region = await screen.findByRole('region', { name: 'Your numbers' });
    asked.push(within(region).getByRole('heading', { level: 3 }).textContent);
    if (count === 0) {
      await user.type(within(region).getByRole('spinbutton'), '8');
      await user.click(within(region).getByRole('button', { name: 'Use this' }));
    } else {
      await user.click(within(region).getByRole('button', { name: 'I do not know' }));
    }
    await waitFor(() => {
      expect(within(region).queryByRole('heading', { level: 3 })?.textContent).not.toBe(
        asked[count],
      );
    });
    // Whoever hears the page hears the next question at once.
    const next = within(region).queryByRole('heading', { level: 3 });
    if (next !== null) await waitFor(() => expect(next).toHaveFocus());
  }
  expect(new Set(asked).size).toBe(5);
  await waitFor(() =>
    expect(screen.getByText(/The result below has your answers in it/)).toHaveFocus(),
  );
  const answered = (await backend.getAdvice()).tasks.map(({ answers }) => answers);
  expect(answered.filter(({ minutes }) => minutes === 8)).toHaveLength(1);
  expect(answered.flatMap(({ unknown = [] }) => unknown)).toHaveLength(4);
  await user.click(button('Answer more questions'));
  const region = screen.getByRole('region', { name: 'Your numbers' });
  expect(within(region).getByRole('heading', { level: 3 })).toHaveFocus();
});

it('calculates again with other numbers and other assumptions', async () => {
  await backend.lookWithAdvisor(FOLDER, false);
  const user = await show();
  await user.click(button('Your numbers for Invoice … Mill.pdf'));
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent('Seen: 4 to 5 times a month');
  await user.type(within(dialog).getByLabelText(/How many minutes/), '1500');
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(await within(dialog).findByText(/whole minutes from 1 to 1440/)).toBeVisible();
  await user.clear(within(dialog).getByLabelText(/How many minutes/));
  await user.type(within(dialog).getByLabelText(/How many minutes/), '30');
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const before = (await named('Invoice … Mill.pdf')).opportunity.month;
  expect(before).toEqual({ low: 40, high: 100 });

  await user.click(screen.getByText('The assumptions'));
  const share = screen.getByRole('group', { name: 'Prepared with an AI' });
  await user.clear(within(share).getByLabelText('to'));
  await user.type(within(share).getByLabelText('to'), '95');
  await user.click(button('Calculate with these'));
  expect(await screen.findByText(/a share from 0 to 90 percent/)).toBeVisible();
  await user.clear(within(share).getByLabelText('to'));
  await user.type(within(share).getByLabelText('to'), '50');
  await user.click(button('Calculate with these'));
  await screen.findByRole('button', { name: 'Back to the careful ones' });
  expect((await named('Invoice … Mill.pdf')).opportunity.month).toEqual({
    low: 40,
    high: 70,
  });
  await expectNoAxeViolations();
});

it('takes a part of a minute with a comma, and asks for whole numbers elsewhere', async () => {
  await backend.lookWithAdvisor(FOLDER, false);
  const user = await show();
  const change = vi.spyOn(backend, 'changeAdvice');
  await user.click(screen.getByText('The assumptions'));
  const type = async (group: string, end: string, text: string): Promise<void> => {
    const field = within(screen.getByRole('group', { name: group })).getByLabelText(end);
    await user.clear(field);
    await user.type(field, text);
  };
  await type('Prepared with an AI', 'to', '62.5');
  await user.click(button('Calculate with these'));
  expect(await screen.findByText(/^Enter whole numbers/)).toBeVisible();
  expect(change).not.toHaveBeenCalled();
  await type('Prepared with an AI', 'to', '60');
  await type('Looking at one result', 'from', '1,5');
  await user.click(button('Calculate with these'));
  await screen.findByRole('button', { name: 'Back to the careful ones' });
  const { numbers } = await backend.getAdvice();
  expect(numbers.review).toEqual({ low: 150, high: 200 });
  expect(numbers.byAi).toEqual({ low: 40, high: 60 });
});

it('gives only the words of a person a direction of their own', async () => {
  await backend.lookWithAdvisor(FOLDER, false);
  await show();
  const invoices = await work('Invoice … Mill.pdf');
  expect(within(invoices).getByRole('heading')).toHaveAttribute('dir', 'auto');
  for (const line of within(invoices).getAllByRole('listitem'))
    expect(line).not.toHaveAttribute('dir');
  const question = screen.getByRole('heading', {
    name: /How many minutes does one of them take by hand/,
  });
  expect(question).not.toHaveAttribute('dir');
  expect(question.querySelector('bdi')?.textContent).toMatch(/^“.+”$/);
});

it('leaves work to the person when they want that', async () => {
  await backend.lookWithAdvisor(FOLDER, false);
  const user = await show();
  await user.click(button('More for Invoice … Mill.pdf'));
  await user.click(screen.getByRole('menuitem', { name: 'Leave this as it is' }));
  const leave = await screen.findByRole('region', { name: /^Leave this as it is/ });
  const invoices = await within(leave).findByRole('article', {
    name: 'Invoice … Mill.pdf',
  });
  expect(invoices).toHaveTextContent('You decided to leave this as it is.');
  expect(screen.getByText('Nothing is clearly worth trying yet.')).toBeVisible();
  await user.click(button('More for Invoice … Mill.pdf'));
  await user.click(screen.getByRole('menuitem', { name: 'Remove from the list' }));
  // The answers go with it, so it asks first.
  const asks = await screen.findByRole('alertdialog', {
    name: 'Remove “Invoice … Mill.pdf” from the list?',
  });
  await user.click(within(asks).getByRole('button', { name: 'Cancel' }));
  expect((await named('Invoice … Mill.pdf')).answers.leave).toBe(true);
  await user.click(button('More for Invoice … Mill.pdf'));
  await user.click(screen.getByRole('menuitem', { name: 'Remove from the list' }));
  await user.click(await screen.findByRole('button', { name: 'Remove from the list' }));
  await waitFor(() =>
    expect(screen.queryByRole('article', { name: 'Invoice … Mill.pdf' })).toBeNull(),
  );
});

it('opens the next step without starting anything', async () => {
  await backend.lookWithAdvisor(FOLDER, false);
  const user = await show();
  await user.click(button('Look at the ready-made workflow: Invoice … Mill.pdf'));
  await waitFor(() => expect(useAppStore.getState().view).toBe('templates'));
  expect(useAppStore.getState().templateQuery).not.toBe('');

  act(() => useAppStore.setState({ view: 'advisor' }));
  await user.click(button('More for Invoice … Mill.pdf'));
  await user.click(screen.getByRole('menuitem', { name: 'Set up an assistant for it' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('assistants'));
  expect(useAppStore.getState().assistantOpen).toBe('bookkeeping');

  act(() => useAppStore.setState({ view: 'advisor' }));
  await user.click(button('More for Invoice … Mill.pdf'));
  await user.click(
    screen.getByRole('menuitem', { name: 'Build a workflow for it with AI' }),
  );
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const intent = useAppStore.getState().pendingIntent;
  if (intent?.kind !== 'generate') throw new Error('No draft was asked for.');
  expect(intent.goal).toContain('“Invoice … Mill.pdf”');
  expect(intent.goal).toContain('stop before anything is sent, paid or changed');
  expect(await backend.listRuns()).toEqual([]);
});

it('compares the estimate with a workflow that was made for it', async () => {
  await backend.lookWithAdvisor(FOLDER, false);
  let user = await show();
  await user.click(button('Look at the ready-made workflow: Invoice … Mill.pdf'));
  await waitFor(() => expect(useAppStore.getState().view).toBe('templates'));
  // The app leaves the page, and reads it again when the person comes back.
  cleanup();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Invoices'));
  useAppStore.setState({ workflows: [stored], view: 'advisor' });
  user = await show();
  await waitFor(() =>
    expect(document.body).toHaveTextContent('You made “Invoices” since you looked'),
  );
  await user.click(button('Compare it with the estimate'));
  await user.click(button('Compare from now on'));
  const invoices = await work('Invoice … Mill.pdf');
  await waitFor(() => expect(invoices).toHaveTextContent('What became of it'));
  expect(invoices).toHaveTextContent('It is too early to compare.');
  expect(invoices).toHaveTextContent('The estimate was: It could save up to 16 minutes');
  await expectNoAxeViolations();
});

it('splits a process into steps that the person corrects', async () => {
  const look = vi.spyOn(backend, 'lookWithAdvisor');
  const user = await show();
  await user.click(button(/^A process/));
  await user.click(button('Split it into steps'));
  expect(screen.getByText(/Describe the process first/)).toBeVisible();
  await user.type(
    screen.getByLabelText('How do you do it today?'),
    'Orders:{Enter}1. Copy the order into the table{Enter}2. Pay the deposit{Enter}3. Hum',
  );
  await user.click(button('Split it into steps'));
  expect(await screen.findByLabelText('Step 3')).toHaveValue('Hum');
  expect(screen.getByLabelText('Who can do step 1')).toHaveValue('rule');
  expect(screen.getByLabelText('Who can do step 2')).toHaveValue('person');
  expect(screen.getByLabelText('Who can do step 3')).toHaveValue('unknown');
  await user.selectOptions(screen.getByLabelText('Who can do step 3'), 'ai');
  await user.type(screen.getByLabelText('Step 3'), ' a tune');
  await expectNoAxeViolations();
  await user.click(button('Use these steps'));
  await work('Orders');
  expect(look).toHaveBeenCalledWith(
    {
      source: 'process',
      title: 'Orders',
      steps: [
        { text: 'Copy the order into the table', by: 'rule' },
        { text: 'Pay the deposit', by: 'person', why: 'paying' },
        { text: 'Hum a tune', by: 'ai' },
      ],
    },
    false,
  );
});

it('gives a process to an AI only after a yes that names it', async () => {
  const ask = vi.spyOn(backend, 'splitProcessWithAi');
  const user = await show();
  await user.click(button(/^A process/));
  const text = screen.getByLabelText('How do you do it today?');
  await user.type(text, 'First I read it, then I pay it');
  await user.click(screen.getByText('Let an AI split it'));
  expect(button('Ask this AI')).toBeDisabled();
  await user.click(screen.getByRole('checkbox', { name: /Yes, send the text above to/ }));
  expect(button('Ask this AI')).toBeEnabled();
  // The yes was for another text.
  await user.type(text, ' today');
  expect(button('Ask this AI')).toBeDisabled();
  await user.click(screen.getByRole('checkbox', { name: /Yes, send the text above to/ }));
  await user.click(button('Ask this AI'));
  expect(await screen.findByLabelText('Step 2')).toBeVisible();
  expect(ask).toHaveBeenCalledTimes(1);
});

it('says what went wrong, and stops when the person says so', async () => {
  const user = await show();
  let fail: (reason: Error) => void = () => undefined;
  vi.spyOn(backend, 'lookWithAdvisor').mockReturnValue(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  const stop = vi.spyOn(backend, 'stopAdvisor').mockImplementation(() => {
    fail(new Error('The look was stopped. Nothing of it was kept.'));
    return Promise.resolve(true);
  });
  await user.click(button(/^Your workflows/));
  await user.click(button('Read it only once, now'));
  expect(screen.getByText(/You can go on working/)).toBeVisible();
  await user.click(button('Stop'));
  expect(stop).toHaveBeenCalled();
  expect(await screen.findByText(/Nothing of it was kept/)).toBeVisible();
  expect(button('Read it only once, now')).toBeEnabled();
});

it('makes a report without names, and with them only when asked', async () => {
  await backend.lookWithAdvisor(MAIL, true);
  const user = await show();
  await user.click(button('Report for others'));
  const report = await screen.findByRole('region', { name: 'Preview of the report' });
  expect(report).toHaveTextContent('Mails that get an answer, about bookings');
  expect(report).toHaveTextContent('It is no advice about law, tax or staff.');
  expect(report).not.toHaveTextContent('Question about booking');
  expect(report).not.toHaveTextContent('Application as cook');
  const saved = vi.spyOn(backend, 'saveTextAs').mockResolvedValue('/tmp/report.html');
  await user.click(button('Save as a web page…'));
  expect(await screen.findByText('Saved to /tmp/report.html.')).toBeVisible();
  expect(saved.mock.calls[0]?.[1]).not.toContain('Question about booking');
  await user.click(screen.getByRole('checkbox', { name: /Write the names of files/ }));
  expect(report).toHaveTextContent('Question about booking');
  // The list of evidence is never in it.
  expect(report).not.toHaveTextContent('Lina');
  await expectNoAxeViolations();
});

it('forgets everything after one more question', async () => {
  await backend.lookWithAdvisor(FOLDER, true);
  const task = await named('Invoice … Mill.pdf');
  const user = await show();
  await user.click(button('Forget all of it'));
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Forget all of it',
    }),
  );
  expect(await screen.findByText('Everything on this page was deleted.')).toBeVisible();
  const { tasks, looks } = await backend.getAdvice();
  expect([tasks, looks, await backend.advisorEvidence(task.id)]).toEqual([[], [], []]);
});

it('is offered on Home', async () => {
  const dismiss = vi.fn();
  render(<AdvisorCard onDismiss={dismiss} />);
  act(() => useAppStore.setState({ view: 'home' }));
  await userEvent.click(button('Find out'));
  expect(useAppStore.getState().view).toBe('advisor');
  // Without a program that keeps the questions there is nothing to look at.
  const again = 'What do I ask my AI again and again?';
  act(() => useAppStore.setState({ tools: [] }));
  expect(screen.queryByRole('button', { name: again })).toBeNull();
  act(() =>
    useAppStore.setState({
      tools: [{ id: 'codex', displayName: 'Codex', installed: true }],
    }),
  );
  await userEvent.click(button(again));
  expect(useAppStore.getState().repeatsOpen).toBe(true);
  await userEvent.click(button(/^Dismiss/));
  expect(dismiss).toHaveBeenCalled();
});
