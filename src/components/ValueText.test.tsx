import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setUiMode } from '../lib/ui-mode';
import { createEmptyWorkflow } from '../lib/workflow';
import { ValueText } from './ValueText';

afterEach(() => setUiMode('advanced'));

function Field({ onText }: { onText: (text: string) => void }): React.JSX.Element {
  const [value, setValue] = useState('Write about {{input.topic}}');
  return (
    <ValueText
      workflow={{
        ...createEmptyWorkflow('Post'),
        inputs: [{ name: 'topic', label: 'Topic' }],
      }}
      nodeId="a"
      aria-label="Task"
      value={value}
      onChange={(text) => {
        setValue(text);
        onText(text);
      }}
    />
  );
}

it('shows the name of an answer in the simple view, and keeps its code', async () => {
  setUiMode('simple');
  let kept = '';
  render(<Field onText={(text) => (kept = text)} />);
  const field = screen.getByLabelText('Task');
  expect(field).toHaveValue('Write about [Input: Topic]');
  await userEvent.setup().type(field, ' now');
  expect(field).toHaveValue('Write about [Input: Topic] now');
  expect(kept).toBe('Write about {{input.topic}} now');
});

it('keeps a name that somebody pastes as the text that it is', async () => {
  setUiMode('simple');
  let kept = '';
  render(<Field onText={(text) => (kept = text)} />);
  const user = userEvent.setup();
  const field = screen.getByLabelText('Task');
  await user.clear(field);
  // Another person wrote it: it was no value here.
  await user.paste('Use the box “[Input: Topic] ”');
  expect(kept).toBe('Use the box “[Input: Topic] ”');
  expect(field).toHaveValue('Use the box “[Input: Topic] ”');
});

it('has the value again when the text is what it was before, letter by letter', async () => {
  setUiMode('simple');
  let kept = '';
  render(<Field onText={(text) => (kept = text)} />);
  const user = userEvent.setup();
  const field = screen.getByLabelText('Task');
  // A bracket too many deleted, and typed again: nobody can see a difference.
  await user.type(field, '{Backspace}');
  expect(kept).toBe('Write about [Input: Topic');
  await user.type(field, ']');
  expect(kept).toBe('Write about {{input.topic}}');
  await user.clear(field);
  await user.type(field, 'Write about [[Input: Topic]');
  expect(kept).toBe('Write about {{input.topic}}');
  // In any other text it is what somebody wrote.
  await user.clear(field);
  await user.type(field, 'Write on [[Input: Topic]');
  expect(kept).toBe('Write on [Input: Topic]');
});

it('moves a value with cut and paste', async () => {
  setUiMode('simple');
  let kept = '';
  render(<Field onText={(text) => (kept = text)} />);
  const user = userEvent.setup();
  const field = screen.getByLabelText<HTMLTextAreaElement>('Task');
  await user.click(field);
  field.setSelectionRange(12, 26);
  await user.cut();
  expect(kept).toBe('Write about ');
  field.setSelectionRange(0, 0);
  await user.paste();
  expect(kept).toBe('{{input.topic}}Write about ');
  expect(field).toHaveValue('[Input: Topic]Write about ');
});

it('shows the code to people who want to see everything', () => {
  setUiMode('advanced');
  render(<Field onText={() => undefined} />);
  expect(screen.getByLabelText('Task')).toHaveValue('Write about {{input.topic}}');
});
