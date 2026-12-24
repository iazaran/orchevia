import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { NodeConfig, NodeKind, WorkflowNode } from '../lib/workflow';
import { UnfinishedStep } from './UnfinishedStep';

const step = (type: NodeKind, config: NodeConfig): WorkflowNode => ({
  id: 'a',
  type,
  position: { x: 0, y: 0 },
  config,
});

it('says what is missing and takes the words away when the person is done', () => {
  const change = vi.fn();
  render(
    <UnfinishedStep
      node={step('message', { message: 'Hi', unfinished: 'Choose who gets it.' })}
      onChange={change}
    />,
  );
  expect(screen.getByText('Choose who gets it.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'It is ready' }));
  expect(change).toHaveBeenCalledWith({ message: 'Hi' });
});

it('shows a command as it would run, and only the person takes it over', () => {
  const change = vi.fn();
  render(
    <UnfinishedStep
      node={step('command', {
        unfinished: 'Read it first.',
        args: ['sh', '-c', 'rm -rf "$1"', 'x y'],
        workingDir: '/work',
      })}
      onChange={change}
    />,
  );
  expect(screen.getByText(/sh -c 'rm -rf "\$1"' 'x y'/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'It is ready' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Use this command' }));
  expect(change).toHaveBeenLastCalledWith({
    executable: 'sh',
    args: ['-c', 'rm -rf "$1"', 'x y'],
    workingDir: '/work',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Write another command' }));
  expect(change).toHaveBeenLastCalledWith({ workingDir: '/work' });
});

it('is not there for any other step, and offers no command where there is none', () => {
  const { container, rerender } = render(
    <UnfinishedStep node={step('command', { executable: 'ls' })} onChange={vi.fn()} />,
  );
  expect(container).toBeEmptyDOMElement();
  rerender(
    <UnfinishedStep
      node={step('command', { unfinished: 'The code does not run here.' })}
      onChange={vi.fn()}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Use this command' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Write a command here' })).toBeEnabled();
});
