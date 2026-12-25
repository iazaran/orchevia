import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { cleanPathInputs, type NodeConfig, type WorkflowInput } from '../lib/workflow';
import { useAppStore } from '../store';
import { goToMissing } from './FormValidation';
import { WorkflowInputFields } from './WorkflowInputFields';

const pick = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pick }));

const FIELD: WorkflowInput = {
  name: 'letters',
  label: 'Letters',
  kind: 'files',
  required: true,
  description: 'The letters to translate.',
};

let sent = '';
function Form({
  usual,
  config = {},
}: {
  usual?: string;
  config?: NodeConfig;
}): React.JSX.Element {
  const [values, setValues] = useState<Record<string, string>>({});
  return (
    <WorkflowInputFields
      workflow={{
        nodes: [{ id: 'think', type: 'agent', position: { x: 0, y: 0 }, config }],
      }}
      fields={[usual === undefined ? FIELD : { ...FIELD, default: usual }]}
      inputs={values}
      setInput={(name, value) => {
        sent = value;
        setValues((all) => ({ ...all, [name]: value }));
      }}
    />
  );
}

afterEach(() => {
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  sent = '';
});

it('picks several files at once, adds more and removes one', async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  pick.mockResolvedValueOnce(['/home/me/a, b.docx', '/home/me/c.pdf']);
  render(<Form />);
  const choose = screen.getByRole('button', { name: 'Choose files for Letters' });
  expect(screen.getByLabelText('Letters (required)')).toBe(choose);
  fireEvent.click(choose);
  const list = await screen.findByRole('list', { name: 'Files for Letters' });
  expect(pick).toHaveBeenCalledWith(expect.objectContaining({ multiple: true }));
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  expect(sent).toBe('["/home/me/a, b.docx","/home/me/c.pdf"]');

  // One that is there already is not added again.
  pick.mockResolvedValueOnce(['/home/me/c.pdf', '/home/me/d.txt']);
  fireEvent.click(screen.getByRole('button', { name: 'Add files for Letters' }));
  await screen.findByText('d.txt');
  expect(within(list).getAllByRole('listitem')).toHaveLength(3);

  fireEvent.click(screen.getByRole('button', { name: 'Remove c.pdf' }));
  expect(sent).toBe('["/home/me/a, b.docx","/home/me/d.txt"]');
  // The button is gone with its file, and the keyboard is not lost.
  expect(screen.getByRole('button', { name: 'Add files for Letters' })).toHaveFocus();

  // Closing the picker changes nothing.
  pick.mockResolvedValueOnce(null);
  fireEvent.click(screen.getByRole('button', { name: 'Add files for Letters' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Add files for Letters' })).toBeEnabled(),
  );
  expect(sent).toBe('["/home/me/a, b.docx","/home/me/d.txt"]');
});

it('takes one path in each line where nothing can be picked', () => {
  render(<Form />);
  const box = screen.getByLabelText('Letters (required)');
  expect(box.tagName).toBe('TEXTAREA');
  expect(box).toHaveAccessibleDescription('The letters to translate.');
  fireEvent.change(box, {
    target: { value: '"/home/me/a.txt"\nfile:///home/me/b%20c.txt\n\n' },
  });
  fireEvent.blur(box);
  expect(sent).toBe('["/home/me/a.txt","/home/me/b c.txt"]');
  expect(box).toHaveValue('/home/me/a.txt\n/home/me/b c.txt');
});

it('is the first empty answer, with a list and with a button', () => {
  const { container, unmount } = render(<Form />);
  goToMissing(container);
  expect(screen.getByLabelText('Letters (required)')).toHaveFocus();
  unmount();
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  goToMissing(render(<Form />).container);
  expect(screen.getByRole('button', { name: 'Choose files for Letters' })).toHaveFocus();
});

it('goes from the list to the paths and back', async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  pick.mockResolvedValueOnce(['/home/me/a.txt']);
  render(<Form />);
  fireEvent.click(screen.getByRole('button', { name: 'Choose files for Letters' }));
  await screen.findByText('a.txt');
  fireEvent.click(screen.getByRole('button', { name: 'Write the paths' }));
  const box = screen.getByLabelText('Letters (required)');
  expect(box).toHaveValue('/home/me/a.txt');
  fireEvent.change(box, { target: { value: '/home/me/a.txt\n/home/me/b.txt' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show them as a list' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});

it('refuses a picked name that would become the name of another file', async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  pick.mockResolvedValueOnce([
    '/home/me/report.txt ',
    '/home/me/plan.txt',
    '/home/me/two\nlines.txt',
  ]);
  render(<Form />);
  fireEvent.click(screen.getByRole('button', { name: 'Choose files for Letters' }));
  const why = await screen.findByRole('alert');
  expect(why).toHaveTextContent(
    'The name “report.txt ” begins or ends with a space. Rename it, then choose it again.',
  );
  expect(why).toHaveTextContent('The name “two lines.txt” has a hidden character in it');
  // The other one is taken as it is.
  expect(sent).toBe('["/home/me/plan.txt"]');
  // The next choice starts anew.
  pick.mockResolvedValueOnce(['/home/me/last.txt']);
  fireEvent.click(screen.getByRole('button', { name: 'Add files for Letters' }));
  await screen.findByText('last.txt');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('refuses a picked name that its AI could not be allowed to read alone', async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  const claude = createDefaultProfile('claude');
  useAppStore.setState({ profiles: [claude], agentPermissionDefault: null });
  const think = { agentProfileId: claude.id };
  render(<Form config={think} />);
  pick.mockResolvedValueOnce(['/home/me/shop/[id].tsx']);
  fireEvent.click(screen.getByRole('button', { name: 'Choose files for Letters' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The name “[id].tsx” has “[” in it, so this AI cannot be allowed to read it',
  );
  expect(sent).toBe('');
  act(() => useAppStore.setState({ agentPermissionDefault: 'fullAccess' }));
  pick.mockResolvedValueOnce(['/home/me/shop/[id].tsx']);
  fireEvent.click(screen.getByRole('button', { name: 'Choose files for Letters' }));
  await screen.findByText('[id].tsx');
  expect(sent).toBe('["/home/me/shop/[id].tsx"]');
  useAppStore.setState({ profiles: [], agentPermissionDefault: null });
});

it('changes no name in an older list when another one is written below it', () => {
  // The run says that the first one cannot be used, and never takes its sibling.
  render(<Form usual={'["/home/me/report.txt "]'} />);
  const box = screen.getByLabelText('Letters (required)');
  fireEvent.change(box, {
    target: { value: '/home/me/report.txt \n "/home/me/b.txt" ' },
  });
  fireEvent.blur(box);
  expect(cleanPathInputs({ inputs: [FIELD] }, { letters: sent })['letters']).toBe(
    '["/home/me/report.txt ","/home/me/b.txt"]',
  );
});

it('changes nothing when the usual files are only looked at', () => {
  render(<Form usual={'/home/me/a.txt\n/home/me/b.txt'} />);
  const box = screen.getByLabelText('Letters (required)');
  fireEvent.focus(box);
  fireEvent.blur(box);
  expect(sent).toBe('');
  fireEvent.change(box, { target: { value: '/home/me/a.txt' } });
  fireEvent.blur(box);
  expect(sent).toBe('["/home/me/a.txt"]');
});
