/**
 * What the import makes of each sample file, kept for the tests of the engine:
 * `crates/core/src/unfinished_tests.rs` reads it, checks it and runs it. After a
 * change of the import, write it anew with `npx vitest run n8n-engine -u`.
 */
import { expect, it } from 'vitest';
import code from '../test/n8n/code.json';
import last from '../test/n8n/edit-fields-last.json';
import lastOther from '../test/n8n/edit-fields-last-other-run.json';
import lastRun from '../test/n8n/edit-fields-last-run.json';
import limited from '../test/n8n/edit-fields-limit.json';
import limitedRun from '../test/n8n/edit-fields-limit-run.json';
import execution from '../test/n8n/execution.json';
import mail from '../test/n8n/mail-ai-draft.json';
import merge from '../test/n8n/merge-batches.json';
import odds from '../test/n8n/disabled-unknown.json';
import pinned from '../test/n8n/pinned.json';
import schedule from '../test/n8n/schedule-http-sheets.json';
import sub from '../test/n8n/sub-workflow.json';
import webhook from '../test/n8n/webhook-if-slack.json';
import type { ImportReport } from './import-report';
import { fromN8n } from './n8n-import';
import { asExample, readSamples } from './n8n-sample';
import { finished, missingIn } from './unfinished';
import type { Workflow } from './workflow';
import { decodeDocument } from './workflow-document';

const NOW = new Date('2026-12-24T09:00:00Z');

function imported(
  id: string,
  file: unknown,
): { workflow: Workflow; report: ImportReport } {
  const { document, report } = fromN8n(file, NOW);
  const made = decodeDocument(JSON.stringify(document), [], { implementation: 'p1' });
  return {
    // Ids that nobody chose are new each time.
    workflow: {
      ...made,
      id,
      edges: made.edges.map((edge, at) => ({ ...edge, id: `e${String(at)}` })),
    },
    report,
  };
}

it('gives the engine what it can read', async () => {
  const files = { code, mail, merge, odds, pinned, schedule, sub, webhook };
  const imports = Object.entries(files).map(([id, file]) => imported(id, file));
  const beside = (id: string, file: unknown, run: unknown): unknown => {
    const { workflow, report } = imported(id, file);
    const [sample] = readSamples(JSON.stringify(run), report, workflow, NOW).samples;
    return {
      workflow: {
        ...workflow,
        nodes: workflow.nodes.map((node) =>
          missingIn(node) === undefined ? node : finished(node),
        ),
      },
      example: sample && asExample(sample, id),
    };
  };
  const compare = beside('pinned', pinned, execution);
  const fields = [
    beside('last', last, lastRun),
    beside('last', last, lastOther),
    beside('limited', limited, limitedRun),
  ];
  await expect(
    `${JSON.stringify({ imports, compare, fields }, null, 1)}\n`,
  ).toMatchFileSnapshot('../test/n8n/imported.snap');
});
