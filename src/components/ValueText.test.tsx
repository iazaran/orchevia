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

it('shows the code to people who want to see everything', () => {
  setUiMode('advanced');
  render(<Field onText={() => undefined} />);
  expect(screen.getByLabelText('Task')).toHaveValue('Write about {{input.topic}}');
});
