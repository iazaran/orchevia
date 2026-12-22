import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  createEmptyWorkflow,
  type StoredWorkflow,
  type WorkflowNode,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { StepWorkflowPicker } from './StepWorkflowPicker';

const stored = (id: string, name: string, repoDir?: string): StoredWorkflow => {
  const definition = createEmptyWorkflow(name);
  definition.id = id;
  if (repoDir !== undefined) definition.defaults = { repoDir };
  return { id, name, definition, createdAt: '', updatedAt: '' };
};

const show = (workflowId?: string, wanted?: string, suggested = false): void => {
  const node: WorkflowNode = {
    id: 'run',
    type: 'workflow',
    label: 'Run',
    position: { x: 0, y: 0 },
    config: workflowId === undefined ? {} : { workflowId },
  };
  render(
    <StepWorkflowPicker
      node={node}
      draft={{ ...createEmptyWorkflow('Draft'), nodes: [node] }}
      wanted={wanted}
      suggested={suggested}
      busy={false}
      onChange={() => undefined}
    />,
  );
};

it('tells two workflows with one name apart', () => {
  useAppStore.setState({
    workflows: [
      stored('wf-first', 'Report', '/srv/one'),
      stored('wf-second', ' report'),
      stored('wf-third', 'Other'),
    ],
  });
  show(undefined, 'REPORT');
  const names = screen.getAllByRole('option').map((o) => o.textContent);
  expect(names.filter((n) => n.includes('/srv/one'))).toHaveLength(1);
  expect(names).toContain('Other');
  expect(new Set(names).size).toBe(names.length);
  // It exists, only more than once.
  expect(screen.queryByText(/is not saved here/)).toBeNull();
});

it('says who chose the workflow and what is missing', () => {
  useAppStore.setState({ workflows: [stored('wf-first', 'Report')] });
  show('wf-first', 'Report', true);
  expect(screen.getByText('Chosen by the draft, by its name.')).toBeVisible();
  show(undefined, 'Invoices');
  expect(screen.getByText(/“Invoices”, which is not saved here/)).toBeVisible();
});
