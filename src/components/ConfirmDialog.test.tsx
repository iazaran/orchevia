import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { confirmDialog, ConfirmHost } from './ConfirmDialog';

const ask = (): Promise<boolean> => {
  let answer: Promise<boolean> = Promise.resolve(true);
  act(() => {
    answer = confirmDialog({ title: 'Delete it?', message: 'It is gone then.' });
  });
  return answer;
};

it('takes Escape for a no', async () => {
  render(<ConfirmHost />);
  let answer = ask();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(await answer).toBe(false);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  answer = ask();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await answer).toBe(true);
});
