import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it } from 'vitest';
import type { Picks } from '../lib/pick';
import { expectNoAxeViolations } from '../test/axe';
import { PickEditor } from './PickEditor';

function open(first: Picks): { now: Picks } {
  const stored = { now: first };
  function Host(): React.JSX.Element {
    const [op, setOp] = useState(first);
    return (
      <main>
        <PickEditor
          op={op}
          onChange={(next) => {
            stored.now = next;
            setOp(next);
          }}
        />
      </main>
    );
  }
  render(<Host />);
  return stored;
}

it('says where a value stands and what it is', async () => {
  const stored = open({ values: [{ name: '', from: { place: 'after', text: '' } }] });
  await userEvent.type(screen.getByLabelText('Name of value 1'), 'guest');
  await userEvent.type(screen.getByLabelText('Word in front of it: guest'), 'Name:');
  await userEvent.click(screen.getByRole('button', { name: 'Add a value' }));
  await userEvent.type(screen.getByLabelText('Name of value 2'), 'day');
  await userEvent.selectOptions(screen.getByLabelText('Where it stands: day'), 'part');
  await userEvent.selectOptions(screen.getByLabelText('Which part: day'), '3');
  await userEvent.selectOptions(screen.getByLabelText('What it is: day'), 'date');
  await userEvent.selectOptions(screen.getByLabelText('How to write it: day'), 'plain');
  await expectNoAxeViolations(document.body);
  expect(stored.now.values).toEqual([
    { name: 'guest', from: { place: 'after', text: 'Name:' } },
    { name: 'day', from: { place: 'part', number: 3 }, shape: 'date', write: 'plain' },
  ]);
  // A plain form belongs to a date. It goes when the value is only a text.
  await userEvent.selectOptions(screen.getByLabelText('What it is: day'), 'text');
  expect(stored.now.values[1]).toEqual({
    name: 'day',
    from: { place: 'part', number: 3 },
  });
  await userEvent.click(screen.getByRole('button', { name: 'Remove guest' }));
  expect(stored.now.values).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Remove day' })).toBeDisabled();
});

it('keeps lists of right values and usual words', async () => {
  const stored = open({
    values: [{ name: 'status', from: { place: 'part', number: 1 } }],
  });
  const known = screen.getByLabelText(/Only these are right/);
  await userEvent.type(known, 'Confirmed, , Cancelled ');
  await userEvent.tab();
  expect(stored.now.values[0]?.known).toEqual(['Confirmed', 'Cancelled']);
  await userEvent.clear(screen.getByLabelText(/Only these are right/));
  await userEvent.tab();
  expect(stored.now.values[0]).not.toHaveProperty('known');
  await userEvent.click(
    screen.getByLabelText('Tell me when the text says more than these values'),
  );
  await userEvent.type(screen.getByLabelText(/Words that are always fine/), 'Room');
  await userEvent.tab();
  expect(stored.now.usual).toEqual(['Room']);
});
