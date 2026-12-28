import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { usesArrival } from '../lib/watch-use';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { TeachWindow } from './TeachWindow';

let backend: ReturnType<typeof __setMockBackendForTests>;
const pristine = useAppStore.getState();

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  useAppStore.setState(pristine, true);
  backend = __setMockBackendForTests();
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });
const click = (name: string | RegExp): Promise<void> => userEvent.click(button(name));
function Host(): React.JSX.Element | null {
  return useAppStore((s) => s.teachOpen) ? <TeachWindow /> : null;
}
function open(): void {
  useAppStore.getState().setTeachOpen(true);
  render(<Host />);
}
const card = (name: string): HTMLElement => screen.getByRole('group', { name });
async function write(name: string, text: string, answer?: string): Promise<void> {
  const [input, output] = within(card(name)).getAllByRole('textbox');
  if (input) await userEvent.click(input);
  await userEvent.paste(text);
  if (answer === undefined || !output) return;
  await userEvent.click(output);
  await userEvent.paste(answer);
}

it('learns from two answers and a text that gets none', async () => {
  open();
  await expectNoAxeViolations(document.body);
  // It says what is missing, next to where it is missing.
  await click('Find the rule');
  expect(screen.getByText('Give it a name first.')).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText('What is it for?'), 'Greetings');
  await write('Example 1', 'Ada; 3 June; table 4', 'Hello Ada, see you on 3 June.');
  await write('Example 2', 'Bo; 5 June; table 2');
  await click('Find the rule');
  expect(screen.getByText('Write the answer that you would give.')).toBeInTheDocument();
  const second = within(card('Example 2')).getAllByRole('textbox')[1];
  if (second) await userEvent.click(second);
  await userEvent.paste('Hello Bo, see you on 5 June.');
  await write('Nothing to do', 'closed');
  await click('Find the rule');

  expect(screen.getByRole('heading', { name: 'What Orchevia learned' })).toHaveFocus();
  await expectNoAxeViolations(document.body);
  expect(screen.getByLabelText('Name of name')).toHaveValue('name');
  // Another name changes the answer too.
  await userEvent.clear(screen.getByLabelText('Name of name'));
  await userEvent.type(screen.getByLabelText('Name of name'), 'guest');
  await userEvent.tab();
  expect(document.querySelector('.teach-answer')?.textContent).toBe(
    'Hello guest, see you on date.',
  );

  const other = screen.getByRole('textbox', { name: 'Try it on a text it has not seen' });
  await userEvent.click(other);
  await userEvent.paste('Cy; 7 June; table 9');
  expect(screen.getByText('Hello Cy, see you on 7 June.')).toBeInTheDocument();
  await click('This is right');
  expect(screen.getByText('Kept as a test.')).toBeInTheDocument();

  await click('Make the workflow');
  await waitFor(() => expect(useAppStore.getState().teachOpen).toBe(false));
  const { view, activeWorkflowId } = useAppStore.getState();
  expect(view).toBe('workflows');
  const [made] = await backend.listWorkflows();
  expect(made).toMatchObject({ name: 'Greetings', id: activeWorkflowId });
  const examples = await backend.listExamples(made?.id ?? '');
  expect(examples.map(({ apart }) => apart === true)).toEqual([
    false,
    false,
    false,
    true,
  ]);
  // The next time starts empty.
  expect(useAppStore.getState().teachDraft.name).toBe('');
});

it('learns from an answer that was wrong', async () => {
  open();
  await click('Welcome notes for bookings');
  await click('Find the rule');
  await click('It should be different');
  await click('No answer belongs to it');
  // Now three texts look alike, and nothing says which gets no answer.
  await click('Back to the examples');
  expect(screen.getByRole('group', { name: 'Nothing to do 2' })).toBeInTheDocument();
  await click('Remove: Nothing to do 2');
  expect(screen.queryByRole('group', { name: 'Nothing to do 2' })).toBeNull();
});

it('keeps what was decided on the way back to the examples', async () => {
  open();
  await userEvent.type(screen.getByLabelText('What is it for?'), 'Shipping');
  await write('Example 1', 'Order A, total 120.00 EUR', 'Order A ships free.');
  await write('Example 2', 'Order B, total 250.00 EUR', 'Order B ships free.');
  await write('Nothing to do', 'Order C, total 80.00 EUR');
  await click('Find the rule');
  const limit = (): HTMLElement =>
    screen.getByRole('textbox', { name: /^From which total on/ });
  await userEvent.clear(limit());
  await userEvent.type(limit(), '100');
  const name = screen.getByLabelText('Name of total');
  await userEvent.clear(name);
  await userEvent.type(name, 'sum');
  await userEvent.tab();
  expect(screen.getByLabelText('Name of sum')).toBeInTheDocument();
  await click('Back to the examples');
  await click('Find the rule');
  expect(screen.getByLabelText('Name of sum')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: /^From which/ })).toHaveValue('100');
});

it('saves the limit that stands on the screen, or nothing', async () => {
  open();
  await userEvent.type(screen.getByLabelText('What is it for?'), 'Shipping');
  await write('Example 1', 'Order A, total 120.00 EUR', 'Order A ships free.');
  await write('Example 2', 'Order B, total 250.00 EUR', 'Order B ships free.');
  await write('Nothing to do', 'Order C, total 80.00 EUR');
  await click('Find the rule');
  const limit = screen.getByRole('textbox', { name: /^From which total on/ });
  expect(limit).toHaveValue('120');
  await userEvent.clear(limit);
  await userEvent.type(limit, '130');
  expect(limit).toHaveValue('130');
  expect(limit).toBeInvalid();
  expect(limit).toHaveAccessibleDescription(
    /130 does not fit your examples. Write a number above 80, and at most 120./,
  );
  expect(button('Make the workflow')).toBeDisabled();
  await userEvent.clear(limit);
  await userEvent.type(limit, '100');
  expect(limit).toBeValid();
  expect(screen.getByText('Nothing happens when “total” is below 100.')).toBeVisible();
  await click('Make the workflow');
  await waitFor(() => expect(useAppStore.getState().teachOpen).toBe(false));
  const [made] = await backend.listWorkflows();
  expect(JSON.stringify(made?.definition)).toContain('"100"');
});

it('names what the person called right and a new limit contradicts', async () => {
  open();
  await userEvent.type(screen.getByLabelText('What is it for?'), 'Shipping');
  await write('Example 1', 'Order A, total 120.00 EUR', 'Order A ships free.');
  await write('Example 2', 'Order B, total 250.00 EUR', 'Order B ships free.');
  await write('Nothing to do', 'Order C, total 80.00 EUR');
  await click('Find the rule');
  const other = screen.getByRole('textbox', { name: 'Try it on a text it has not seen' });
  await userEvent.click(other);
  await userEvent.paste('Order D, total 110.00 EUR');
  await click('This is right');
  expect(screen.getByText('Kept as a test.')).toBeVisible();

  // It fits what was taught, and not what the person called right since then.
  const limit = screen.getByRole('textbox', { name: /^From which total on/ });
  await userEvent.clear(limit);
  await userEvent.type(limit, '100');
  expect(limit).toBeValid();
  const named = screen.getByRole('region', { name: 'This does not fit any more' });
  expect(within(named).getByText('Order D, total 110.00 EUR')).toBeVisible();
  expect(named).toHaveTextContent(
    'You said that no answer belongs to it. Now it writes “Order D ships free.”.',
  );
  expect(screen.queryByText('Kept as a test.')).toBeNull();
  expect(button('Make the workflow')).toBeDisabled();
  await expectNoAxeViolations(document.body);

  // The old limit is right again.
  await userEvent.clear(limit);
  await userEvent.type(limit, '115');
  expect(screen.queryByRole('region', { name: 'This does not fit any more' })).toBeNull();
  expect(button('Make the workflow')).toBeEnabled();

  // Or the person changed their mind about the text.
  await userEvent.clear(limit);
  await userEvent.type(limit, '100');
  await click('The new result is right');
  expect(button('Make the workflow')).toBeEnabled();
  await click('Make the workflow');
  await waitFor(() => expect(useAppStore.getState().teachOpen).toBe(false));
  const [made] = await backend.listWorkflows();
  const examples = await backend.listExamples(made?.id ?? '');
  expect(examples.find(({ apart }) => apart === true)?.expected.text).toBe(
    'Order D ships free.',
  );
});

it('asks up to which number it writes when larger ones get no answer', async () => {
  open();
  await userEvent.type(screen.getByLabelText('What is it for?'), 'Small orders');
  await write('Example 1', 'Order A, total 120.00 EUR', 'Order A ships today.');
  await write('Example 2', 'Order B, total 90.00 EUR', 'Order B ships today.');
  await write('Nothing to do', 'Order C, total 300.00 EUR');
  await click('Find the rule');
  const limit = screen.getByRole('textbox', { name: /^Up to which total/ });
  expect(limit).toHaveValue('120');
  await userEvent.clear(limit);
  await userEvent.type(limit, '300');
  expect(limit).toHaveAccessibleDescription(/Write a number from 120 on, and below 300./);
});

it('shows the name that a value really has', async () => {
  open();
  await userEvent.type(screen.getByLabelText('What is it for?'), 'Greetings');
  await write('Example 1', 'Ada; 3 June; table 4', 'Hello Ada, see you on 3 June.');
  await write('Example 2', 'Bo; 5 June; table 2', 'Hello Bo, see you on 5 June.');
  await write('Nothing to do', 'closed');
  await click('Find the rule');
  // Another value has this name already.
  const date = screen.getByLabelText('Name of date');
  await userEvent.clear(date);
  await userEvent.type(date, 'name');
  await userEvent.tab();
  expect(screen.getByLabelText('Name of date')).toHaveValue('date');
});

it('offers an AI for what no rule can write', async () => {
  const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
  useAppStore.setState({ profiles: [profile] });
  useAppStore.getState().setTeachDraft({
    name: 'Answers',
    shown: [
      { input: 'Is the pool open?', output: 'Yes, until eight.', silent: false },
      { input: 'Do you have parking?', output: 'There is a garage.', silent: false },
    ],
  });
  open();
  await click('Find the rule');
  expect(screen.getByText(/A fixed rule cannot write/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Make the workflow' })).toBeNull();
  await expectNoAxeViolations(document.body);
  await click('Make it with an AI step');
  await waitFor(() => expect(useAppStore.getState().teachOpen).toBe(false));
  const [made] = await backend.listWorkflows();
  const agent = made?.definition.nodes.find(({ type }) => type === 'agent');
  expect(agent?.config.agentProfileId).toBe(profile.id);
  expect(agent?.config.prompt).toContain('Is the pool open?');
});

it('makes a workflow that new mails can start', async () => {
  open();
  await click('Welcome notes for bookings');
  await click('Find the rule');
  await userEvent.selectOptions(
    screen.getByLabelText('Where do new texts come from?'),
    'New mails',
  );
  await click('Make the workflow');
  await waitFor(() => expect(useAppStore.getState().teachOpen).toBe(false));
  const [made] = await backend.listWorkflows();
  expect(useAppStore.getState()).toMatchObject({
    view: 'automations',
    pendingAutomation: { workflowId: made?.id, preset: { kind: 'newMail' } },
  });
  if (made === undefined) throw new Error('nothing was made');
  expect(usesArrival(made.definition, 'newMail')).toBe(true);
  const examples = await backend.listExamples(made.id);
  expect(Object.keys(examples[0]?.inputs ?? {})).toEqual(['mailText']);
});

it('keeps what was written when the window closes', async () => {
  open();
  await userEvent.type(screen.getByLabelText('What is it for?'), 'Greetings');
  await click('Close');
  expect(useAppStore.getState().teachDraft.name).toBe('Greetings');
});
