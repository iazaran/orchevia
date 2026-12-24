import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PrivacySection, WorkflowPrivacy } from './PrivacyChoice';
import * as backendModule from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';

let backend: ReturnType<typeof __setMockBackendForTests>;
const before = useAppStore.getState();

beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});
afterEach(() => {
  vi.restoreAllMocks();
  useAppStore.setState(before, true);
});

/** As a browser that is paired with this computer. */
const paired = (level: 'view' | 'full'): void => {
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue({
    level,
  } as backendModule.PairedBrowser);
  vi.spyOn(backendModule, 'mayEdit').mockReturnValue(level === 'full');
};

it('sets the choice of a workflow, with the kinds that are hidden', async () => {
  const save = vi.fn();
  const workflow = createEmptyWorkflow('Guests');
  const { container } = render(<WorkflowPrivacy workflow={workflow} onSave={save} />);
  expect(
    screen.getByText('Like all workflows (Everything the step needs)'),
  ).toBeVisible();
  await userEvent.click(
    screen.getByRole('button', { name: 'Change What may leave this computer' }),
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'What may leave this computer',
  });
  const choices = within(dialog).getAllByRole('radio');
  expect(choices).toHaveLength(4);
  expect(choices[0]).toBeChecked();
  expect(within(dialog).queryByRole('group', { name: 'What is hidden' })).toBeNull();
  await userEvent.click(
    within(dialog).getByRole('radio', { name: /Hide personal data first/ }),
  );
  const kinds = within(dialog).getByRole('group', { name: 'What is hidden' });
  for (const box of within(kinds).getAllByRole('checkbox')) expect(box).toBeChecked();
  await userEvent.click(within(kinds).getByRole('checkbox', { name: 'IP addresses' }));
  await expectNoAxeViolations(container);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...workflow,
    limits: { privacy: { mayLeave: 'hide', shown: ['ipAddress'] } },
  });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('changes the choice for all workflows and the own words', async () => {
  render(<PrivacySection />);
  await userEvent.click(
    screen.getByRole('radio', { name: /Nothing leaves this computer/ }),
  );
  await waitFor(async () =>
    expect((await backend.privacySettings()).forAll).toEqual({ mayLeave: 'local' }),
  );
  const words = screen.getByRole('textbox', { name: 'Always hide these words' });
  await waitFor(() => expect(words).toBeEnabled());
  await userEvent.type(words, 'Blue Falcon{enter}blue  falcon{enter}Anna');
  await userEvent.click(screen.getByRole('button', { name: 'Save the words' }));
  expect(await screen.findByText('Saved the words.')).toBeVisible();
  expect(await backend.ownHiddenWords()).toEqual(['Blue Falcon', 'Anna']);
  expect(words).toHaveValue('Blue Falcon\nAnna');
});

it('says why words could not be saved and keeps them in the field', async () => {
  render(<PrivacySection />);
  const words = screen.getByRole('textbox', { name: 'Always hide these words' });
  await waitFor(() => expect(words).toBeEnabled());
  await userEvent.type(words, 'a');
  await userEvent.click(screen.getByRole('button', { name: 'Save the words' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('too short');
  expect(words).toHaveValue('a');
});

it('shows a view-only browser the choice, and neither buttons nor words', async () => {
  paired('view');
  const asked = vi.spyOn(backend, 'ownHiddenWords');
  render(
    <>
      <PrivacySection />
      <WorkflowPrivacy workflow={createEmptyWorkflow('Guests')} onSave={vi.fn()} />
    </>,
  );
  for (const choice of screen.getAllByRole('radio')) expect(choice).toBeDisabled();
  expect(screen.getByText('Only full control can change this.')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  await Promise.resolve();
  expect(asked).not.toHaveBeenCalled();
});

it('lets a browser with full control change the choice, but never see the words', () => {
  paired('full');
  render(<PrivacySection />);
  for (const choice of screen.getAllByRole('radio')) expect(choice).toBeEnabled();
  expect(screen.queryByRole('textbox')).toBeNull();
});
