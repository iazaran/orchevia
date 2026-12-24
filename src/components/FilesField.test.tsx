import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkflowInput } from '../lib/workflow';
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
function Form(): React.JSX.Element {
  const [values, setValues] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Record<string, string>>({});
  return (
    <WorkflowInputFields
      fields={[FIELD]}
      inputs={values}
      setInput={(name, value) => {
        sent = value;
        setValues((all) => ({ ...all, [name]: value }));
      }}
      picked={picked}
      setPicked={setPicked}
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
