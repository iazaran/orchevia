// A workflow that keeps invoices in a table. All data is invented.
import type { Backend } from '../lib/backend';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { vi } from 'vitest';

export const PLACE = '/work/Invoices.csv';

export function invoices(name = 'Invoices', path = PLACE): Workflow {
  const workflow = createEmptyWorkflow(name);
  const [start, end] = ['start', 'end'].map((type) =>
    workflow.nodes.find((node) => node.type === type),
  );
  if (!start || !end) throw new Error('A new workflow has both.');
  workflow.inputs = [{ name: 'list' }];
  workflow.nodes = [
    start,
    {
      id: 'keep',
      type: 'file',
      label: 'Keep the invoices',
      position: { x: 0, y: 0 },
      config: {
        file: {
          action: 'record',
          path,
          text: '{{input.list}}',
          records: {
            fields: [
              { name: 'Source', type: 'source' },
              { name: 'Supplier', type: 'text', key: true },
              { name: 'Number', type: 'text', key: true },
              { name: 'Amount', type: 'amount', required: true, max: '1000' },
            ],
          },
        },
      },
    },
    end,
  ];
  workflow.edges = workflow.nodes.slice(1).map((node, i) => ({
    id: `e${String(i)}`,
    source: workflow.nodes[i]?.id ?? '',
    target: node.id,
  }));
  return workflow;
}

/** Run it with these entries, and wait until the table is written. */
export async function keep(
  backend: Backend,
  workflowId: string,
  entries: Record<string, string>[],
): Promise<string> {
  const { runId } = await backend.runWorkflow(workflowId, {
    list: JSON.stringify(entries),
  });
  const ended = async (): Promise<void> => {
    const status = (await backend.getRun(runId))?.status;
    if (status !== 'succeeded') throw new Error(`The run is ${String(status)}.`);
  };
  await vi.waitFor(ended, { timeout: 10_000 });
  return runId;
}

export const bill = (
  Supplier: string,
  Number: string,
  Amount: string,
  Source = `${Supplier}.pdf`,
): Record<string, string> => ({ Source, Supplier, Number, Amount });
