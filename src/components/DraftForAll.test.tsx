import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createEmptyWorkflow, type WorkflowDefaults } from '../lib/workflow';
import { DraftForAll } from './DraftForAll';

const show = (defaults: WorkflowDefaults): void => {
  render(<DraftForAll draft={{ ...createEmptyWorkflow('Add a button'), defaults }} />);
};

it('shows the rules of a draft as they are, and that each run gets a copy', () => {
  show({ worktree: true, aiRules: 'Change little.\nNever touch the prices.' });
  const section = screen.getByRole('region', { name: 'For all steps' });
  expect(section).toHaveTextContent('Each run works in its own copy of the project');
  expect(section).toHaveTextContent('Rules that every AI step reads before its task');
  expect(screen.getByText(/^Change little/).textContent).toBe(
    'Change little.\nNever touch the prices.',
  );
});

it('says nothing about a draft without them', () => {
  show({ repoDir: '/work/shop', aiRules: ' ' });
  expect(screen.queryByRole('region')).toBeNull();
});
