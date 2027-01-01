import { describe, expect, it } from 'vitest';
import fixture from '../test/final-result.json';
import { WELCOME_REPLY } from '../test/welcome-reply';
import {
  answersSentText,
  DRY_RUN_NOTE,
  endOf,
  REHEARSAL_NOTE,
  FINAL_RESULT_SECTION,
  outcomePlace,
  reportFields,
  reportPreview,
  reportMarkdown,
  reportResult,
  resultSection,
  SHORT_TEXT,
  shortResult,
  resultStepIds,
  runProgress,
  stepCounts,
  stepLabel,
  stepNumbers,
  runReport,
  sharedReportText,
  stepOutcomeReport,
  timelineBarStatus,
  waitsBelow,
} from './run-report';
import { createEmptyWorkflow, type StoredNodeResult, type Workflow } from './workflow';

function row(
  id: number,
  nodeId: string,
  stdout: string,
  status = 'succeeded',
): StoredNodeResult {
  return {
    id,
    runId: 'r',
    nodeId,
    status,
    stdout,
    stderr: '',
    startedAt: '2026-10-23T19:44:26Z',
  };
}

function ticketWorkflow(): Workflow {
  const workflow = createEmptyWorkflow('Ticket');
  const end = workflow.nodes.find((node) => node.type === 'end')?.id ?? 'end';
  workflow.nodes.push(
    { id: 'review', type: 'agent', position: { x: 0, y: 0 }, config: {} },
    { id: 'coderabbit', type: 'agent', position: { x: 0, y: 0 }, config: {} },
    { id: 'summary', type: 'command', position: { x: 0, y: 0 }, config: {} },
  );
  workflow.edges = [
    { id: 'e1', source: 'review', target: 'coderabbit' },
    { id: 'e2', source: 'coderabbit', target: 'summary' },
    { id: 'e3', source: 'summary', target: end },
  ];
  return workflow;
}

describe('step outcomes', () => {
  const workflow = ticketWorkflow();
  const review = row(1, 'review', 'Ready to publish');
  const quiet = row(2, 'summary', '');
  const tests = row(3, 'summary', 'Tests  1 failed | 12 passed | 2 skipped (15)');

  it('come first after a quiet final action, alone without readable text', () => {
    expect(outcomePlace(review, workflow, [review])).toBe('hide');
    expect(outcomePlace(review, workflow, [review, quiet])).toBe('first');
    expect(
      outcomePlace(review, workflow, [review, row(2, 'summary', '', 'skipped')]),
    ).toBe('hide');
    expect(outcomePlace(undefined, workflow, [quiet])).toBe('only');
    expect(outcomePlace(tests, workflow, [review, tests])).toBe('only');
    for (const text of ['PASS', '{"ok":true}'])
      expect(outcomePlace(row(4, 'review', text), workflow, [])).toBe('only');
  });

  it('list the last recorded result of each step, and nothing else', () => {
    const rows = [row(0, 'review', '', 'failed'), review, quiet, tests];
    expect(stepOutcomeReport(workflow, rows, null)).toBe(
      [
        '**How each step ended, from the run’s own records**',
        '',
        '| Step | Outcome |',
        '| --- | --- |',
        '| `AI step` | succeeded |',
        '| `Command` | succeeded · 12 passed, 1 failed, 2 skipped |',
      ].join('\n'),
    );
    const dry = stepOutcomeReport(workflow, rows, DRY_RUN_NOTE);
    expect(dry).toContain('simulated');
    expect(dry).not.toContain('12 passed');
    expect(stepOutcomeReport(workflow, [row(4, 'review', 'FAIL\n')], null)).toContain(
      'succeeded · FAIL',
    );
    expect(stepOutcomeReport(workflow, [row(5, '__spend_guard', '')], null)).toBeNull();
  });

  it('give one text for the page, Copy and Save, with the log a runner wrote to stderr', () => {
    const real = { succeeded: true, note: null as string | null };
    const markdown = (rows: StoredNodeResult[], run = real): string => {
      const report = runReport(workflow, rows, run);
      return report === null ? '' : reportMarkdown(report);
    };
    const log = 'FAIL a.test.js\nTests: 1 failed, 2 passed, 3 total';
    const jest = { ...row(3, 'summary', '> jest', 'succeeded'), stderr: log };
    expect(markdown([review, jest])).toMatch(
      /^\*\*How each .*2 passed, 1 failed.*\n\n## Command\n\n> jest\n\n## Command · stderr\n\nFAIL a\.test/s,
    );
    // Also when nothing went to stdout, and when the tests failed the run.
    const silent = { ...jest, stdout: '', status: 'failed' };
    expect(runReport(workflow, [review, silent], real)?.row?.id).toBe(3);
    expect(markdown([review, silent], { ...real, succeeded: false })).toBe(
      `## Command · stderr\n\n${log}`,
    );
    // Other messages of a command are not a report.
    const warned = { ...quiet, stderr: 'warning: old option' };
    expect(markdown([review, warned])).not.toContain('old option');
    expect(markdown([warned], { ...real, succeeded: false })).toBe('');
  });

  it('mark every report of a dry run once', () => {
    const published = row(3, 'summary', 'Published. All done.');
    for (const [rows, succeeded] of [
      [[review, published], true],
      [[review, quiet], true],
      [[published], false],
    ] as const) {
      const report = runReport(workflow, [...rows], { succeeded, note: DRY_RUN_NOTE });
      const text = report === null ? '' : reportMarkdown(report);
      expect(text.split(DRY_RUN_NOTE)).toHaveLength(2);
      expect(text.startsWith(DRY_RUN_NOTE)).toBe(true);
    }
    expect(runReport(workflow, [], { succeeded: false, note: DRY_RUN_NOTE })).toBeNull();
    expect(sharedReportText('Done.', DRY_RUN_NOTE)).toBe(`${DRY_RUN_NOTE}\n\nDone.`);
    expect(sharedReportText('Done.', null)).toBe('Done.');
  });

  it('count the items of a step that runs a workflow for each', () => {
    const nested = ticketWorkflow();
    nested.nodes.push({
      id: 'each',
      type: 'workflow',
      position: { x: 0, y: 0 },
      config: {},
    });
    const report = (statuses: string[], items?: string[], stdout = '[]'): string | null =>
      stepOutcomeReport(nested, [listRow(statuses, items, stdout)], null);
    expect(report(['succeeded', 'failed'], ['a', 'b', 'c'])).toContain(
      '| `Run a workflow` | succeeded · 1 of 3 items succeeded, 1 failed, 1 not run |',
    );
    expect(report(['succeeded'], ['a'])).toContain('· 1 of 1 item succeeded |');
    // One run without a list says what its result says.
    expect(report(['succeeded'], undefined, 'PASS')).toContain('succeeded · PASS |');
    expect(report(['succeeded'], undefined, 'Done.')).toContain('| succeeded |');
  });
});

/** The row of a step that runs a workflow, with how each run went. */
function listRow(
  statuses: string[],
  items: string[] | undefined,
  stdout = '',
  status = 'succeeded',
): StoredNodeResult {
  const nested = {
    workflowId: 'leaf',
    workflowName: 'Leaf',
    ...(items === undefined ? {} : { items }),
    results: statuses.map((s, i) => ({ runId: `r${String(i)}`, status: s })),
  };
  return {
    ...row(9, 'each', stdout, status),
    structuredJson: JSON.stringify({ nested }),
  };
}

it('a step waits with the run below it, or between two items with its own run', () => {
  const items = ['a', 'b'];
  const between = listRow(['succeeded'], items, '', 'running');
  expect(waitsBelow(between, false)).toBe(false);
  expect(waitsBelow(between, true)).toBe(true);
  expect(waitsBelow(listRow(['paused'], items, '', 'running'), false)).toBe(true);
  expect(waitsBelow(listRow(['succeeded'], items), true)).toBe(false);
  // Another step that still works next to a waiting one is not waiting.
  expect(waitsBelow(row(1, 'review', '', 'running'), true)).toBe(false);

  const workflow = ticketWorkflow();
  workflow.nodes.push({
    id: 'each',
    type: 'workflow',
    position: { x: 0, y: 0 },
    config: {},
  });
  expect(runProgress(workflow, [between], true)).toMatchObject({
    running: [],
    waiting: ['Run a workflow'],
  });
  expect(runProgress(workflow, [between])).toMatchObject({
    running: ['Run a workflow'],
    waiting: [],
  });
});

describe('run report', () => {
  it('reports the step that leads to End, not the last agent check', () => {
    const results = [
      row(1, 'review', 'Review text'),
      row(2, 'coderabbit', 'No new review arrived.'),
      row(3, 'summary', 'Ticket: DEV-6195\nPR: https://example.test/pull/3081'),
    ];
    expect(reportResult(ticketWorkflow(), results)?.id).toBe(3);
  });

  it('falls back to the last agent output, then to any output', () => {
    const workflow = ticketWorkflow();
    const quietSummary = [row(1, 'review', 'Review text'), row(2, 'summary', '  \n')];
    expect(reportResult(workflow, quietSummary)?.nodeId).toBe('review');
    expect(reportResult(null, [row(1, 'x', 'only output'), row(2, 'y', '')])?.id).toBe(1);
    expect(reportResult(workflow, [row(1, 'summary', 'skipped', 'skipped')])).toBe(
      undefined,
    );
  });

  it('looks past a condition before End to the step that did the work', () => {
    // Address Review Feedback ends "Re-review → P0/P1 found? → End (false)".
    const workflow = createEmptyWorkflow('Feedback');
    const end = workflow.nodes.find((node) => node.type === 'end')?.id ?? 'end';
    workflow.nodes.push(
      { id: 'fix', type: 'agent', position: { x: 0, y: 0 }, config: {} },
      { id: 'rereview', type: 'agent', position: { x: 0, y: 0 }, config: {} },
      { id: 'gate', type: 'condition', position: { x: 0, y: 0 }, config: {} },
    );
    workflow.edges = [
      { id: 'a', source: 'fix', target: 'rereview' },
      { id: 'b', source: 'rereview', target: 'gate' },
      { id: 'c', source: 'gate', target: end, label: 'false' },
      { id: 'd', source: 'gate', target: 'fix', label: 'true' },
    ];
    const results = [
      row(1, 'fix', 'Fixed P1.'),
      row(2, 'rereview', 'No blocking findings.'),
      row(3, 'gate', 'false'),
    ];
    expect(reportResult(workflow, results)?.id).toBe(2);
    // A branch decision is never the report, even as the last output.
    expect(
      reportResult(workflow, [row(1, 'other', 'Real output'), row(2, 'gate', 'true')])
        ?.id,
    ).toBe(1);
  });

  it('turns leading key-value lines into fields and keeps the rest as text', () => {
    const text = [
      'Ticket:     DEV-6195',
      'PR:         https://github.com/o/r/pull/3081',
      'Jira start: JIRA_STARTED=yes STATUS=In Progress',
      'Commits:',
      '  9ab46e8cf Test the import',
      '  b8d4a7ded Skip hotels without an id',
      '',
      'Review findings and what was done:',
      '| # | From |',
      '|---|---|',
    ].join('\n');
    const { fields, rest } = reportFields(text);
    expect(fields).toEqual([
      { key: 'Ticket', value: 'DEV-6195' },
      { key: 'PR', value: 'https://github.com/o/r/pull/3081' },
      { key: 'Jira start', value: 'JIRA_STARTED=yes STATUS=In Progress' },
      {
        key: 'Commits',
        value: '9ab46e8cf Test the import\nb8d4a7ded Skip hotels without an id',
      },
    ]);
    expect(rest).toBe('Review findings and what was done:\n| # | From |\n|---|---|');
  });

  it('reads KEY=value status lines and leaves prose alone', () => {
    expect(reportFields('TICKET_STATUS=selected\nJIRA_KEY=DEV-6195').fields).toEqual([
      { key: 'TICKET_STATUS', value: 'selected' },
      { key: 'JIRA_KEY', value: 'DEV-6195' },
    ]);
    const prose = 'Note: one remark only.\nThe rest is a paragraph.';
    expect(reportFields(prose)).toEqual({ fields: [], rest: prose });
    const link = 'https://example.test/a\nhttps://example.test/b';
    expect(reportFields(link).fields).toEqual([]);
    expect(reportFields('## Heading\nA: b\nC: d').fields).toEqual([]);
  });

  it('counts each recorded step once, without the ones left out', () => {
    const counts = stepCounts(
      [
        row(1, 'start', ''),
        row(2, 'tests', '', 'failed'),
        row(3, 'tests', ''),
        row(4, 'end', ''),
      ],
      new Set(['start', 'end']),
    );
    expect(counts).toMatchObject({ total: 1, failed: 0 });
  });

  it('counts skipped and failed steps', () => {
    expect(
      stepCounts([
        row(1, 'a', ''),
        row(2, 'b', '', 'skipped'),
        row(3, 'c', '', 'failed'),
        row(4, 'd', '', 'rejected'),
      ]),
    ).toEqual({ total: 4, skipped: 1, failed: 1, rejected: 1, cancelled: 0 });
  });
});

it('gives every row the number of its step in the plan', () => {
  const wf = createEmptyWorkflow('Letter');
  const place = { x: 0, y: 0 };
  wf.nodes.push(
    { id: 'ask', type: 'agent', position: place, config: {} },
    { id: 'send', type: 'message', position: place, config: {} },
  );
  const start = wf.nodes.find(({ type }) => type === 'start')!.id;
  const results = [
    row(1, start, ''),
    row(2, 'ask', '', 'asking'),
    row(3, 'ask', ''),
    row(4, 'gone', ''),
    row(5, 'send', ''),
    row(6, 'ask', ''),
  ];
  const planned = new Map([
    ['ask', 1],
    ['send', 2],
  ]);
  expect([...stepNumbers(results, wf, planned)]).toEqual([
    [2, 1],
    [3, 1],
    [4, 3],
    [5, 2],
    [6, 1],
  ]);
  // Without its workflow a run still has an order.
  expect([...stepNumbers(results, null).values()]).toEqual([1, 2, 2, 3, 4, 2]);
  // What the engine writes itself is no step of the plan.
  const own = ['__usage_guard', '__spend_guard', '__feedback', '__feedback_guard', 'run'];
  const more = own.map((nodeId, at) => row(10 + at, nodeId, ''));
  for (const known of [wf, null])
    expect([
      ...stepNumbers([...more, ...results, ...more], known, planned).keys(),
    ]).toEqual(known === null ? [1, 2, 3, 4, 5, 6] : [2, 3, 4, 5, 6]);
  // A step of the person can have such an id.
  wf.nodes.push({ id: 'run', type: 'agent', position: place, config: {} });
  expect(stepNumbers([row(1, 'run', '')], wf, new Map([['run', 3]])).get(1)).toBe(3);
});

describe('step names and timeline colours', () => {
  it("names the engine's guard rows", () => {
    expect(stepLabel('__usage_guard', undefined)).toBe('Usage guard');
    expect(stepLabel('__spend_guard', undefined)).toBe('Spend guard');
    expect(stepLabel('build', 'Build')).toBe('Build');
    expect(stepLabel('build', undefined)).toBe('build');
  });

  it('colours every finished status like its outcome', () => {
    expect(timelineBarStatus('rejected')).toBe('failed');
    expect(timelineBarStatus('approved')).toBe('succeeded');
    expect(timelineBarStatus('retrying')).toBe('paused');
    expect(timelineBarStatus('skipped')).toBe('cancelled');
    expect(timelineBarStatus('running')).toBe('running');
  });
});

describe('feedback rows and run progress', () => {
  it('never takes a feedback check or round as the report or a step', () => {
    const workflow = ticketWorkflow();
    const results = [
      row(1, 'summary', 'Report text'),
      row(2, 'summary', 'DECISION satisfied', 'checked'),
      row(3, '__feedback', 'Correcting review', 'correcting'),
    ];
    expect(reportResult(workflow, results)?.id).toBe(1);
    expect(stepCounts(results).total).toBe(1);
    expect(stepLabel('__feedback', undefined)).toBe('Feedback round');
    expect(stepLabel('__feedback_guard', undefined)).toBe('Feedback pause');
    expect(timelineBarStatus('checked')).toBe('cancelled');
    expect(timelineBarStatus('correcting')).toBe('paused');
  });

  it('counts each step by its latest result and lists parallel work', () => {
    const workflow = ticketWorkflow();
    workflow.nodes.push({
      id: 'gate',
      type: 'approval',
      label: 'Approve',
      position: { x: 0, y: 0 },
      config: {},
    });
    const progress = runProgress(workflow, [
      row(1, 'review', 'x', 'failed'),
      row(2, 'review', 'x', 'succeeded'),
      row(3, 'coderabbit', '', 'running'),
      row(4, 'summary', '', 'running'),
      row(5, 'review', 'x', 'checked'),
      row(6, 'gate', '', 'paused'),
    ]);
    expect(progress).toEqual({
      total: 4,
      done: 1,
      failed: 0,
      rejected: 0,
      cancelled: 0,
      skipped: 0,
      running: ['AI step', 'Command'],
      waiting: ['Approve'],
      toGo: 0,
    });
    expect(runProgress(workflow, []).toGo).toBe(4);
  });

  it('keeps rejected apart from failed and finishes every step', () => {
    const workflow = ticketWorkflow();
    const progress = runProgress(workflow, [
      row(1, 'review', 'x', 'failed'),
      row(2, 'coderabbit', '', 'rejected'),
      row(3, 'summary', '', 'skipped'),
    ]);
    expect(progress).toMatchObject({ failed: 1, rejected: 1, skipped: 1, toGo: 0 });
    expect(progress.done + progress.failed + progress.rejected + progress.skipped).toBe(
      progress.total,
    );
  });

  it('counts a step stopped by a cancel as cancelled, not failed', () => {
    const progress = runProgress(ticketWorkflow(), [
      row(1, 'review', 'x'),
      row(2, 'coderabbit', '', 'cancelled'),
    ]);
    expect(progress).toMatchObject({ done: 1, failed: 0, cancelled: 1, toGo: 1 });
  });

  it('keeps a skip that a correction round leaves on its route', () => {
    // The engine keeps a skipped step skipped when the corrected work does not
    // change its route, and writes no new row for it.
    const workflow = ticketWorkflow();
    const marker = row(4, '__feedback', 'Correction round 1', 'correcting');
    marker.structuredJson = JSON.stringify({
      feedbackRound: { roots: ['review'], affected: ['coderabbit', 'summary'] },
    });
    const progress = runProgress(workflow, [
      row(1, 'review', 'x'),
      row(2, 'coderabbit', 'x'),
      row(3, 'summary', '', 'skipped'),
      marker,
      row(5, 'review', 'y'),
      row(6, 'coderabbit', 'y'),
    ]);
    expect(progress).toMatchObject({ done: 2, skipped: 1, toGo: 0 });
  });

  it('counts steps a correction round reruns as still to run', () => {
    const workflow = ticketWorkflow();
    const marker = row(4, '__feedback', 'Correction round 1', 'correcting');
    marker.structuredJson = JSON.stringify({
      feedbackRound: { roots: ['review'], affected: ['coderabbit', 'summary'] },
    });
    const progress = runProgress(workflow, [
      row(1, 'review', 'x'),
      row(2, 'coderabbit', 'x'),
      row(3, 'summary', 'x'),
      marker,
      row(5, 'review', 'x', 'running'),
    ]);
    expect(progress).toMatchObject({ done: 0, running: ['AI step'], toGo: 2 });
  });
});

describe('answers sent', () => {
  it('say the step goes on, or waits while the run is paused for something else', () => {
    expect(answersSentText({ status: 'running' }, 'Draft')).toBe(
      'Answers sent. Draft continues with them.',
    );
    expect(
      answersSentText(
        {
          status: 'paused',
          execution: { options: {}, questionsPause: { since: 'now' } },
        },
        'Draft',
      ),
    ).toBe('Answers sent. Draft continues with them.');
    expect(
      answersSentText({ status: 'paused', execution: { options: {} } }, 'Draft'),
    ).toBe('Answers saved. Draft uses them once the run continues.');
  });
});

describe('short results (v0.6.0)', () => {
  it('matches the engine: the instruction and which steps get it', () => {
    expect(FINAL_RESULT_SECTION).toBe(fixture.section);
    expect(DRY_RUN_NOTE).toBe(fixture.dryRunNote);
    expect(REHEARSAL_NOTE).toBe(fixture.rehearsalNote);
    const ids = [...resultStepIds(fixture.workflow as Workflow)].sort();
    expect(ids).toEqual(fixture.resultSteps);
  });

  it.each(fixture.ends.map((one) => [one.name, one] as const))('%s', (_name, one) => {
    const rows = one.rows as StoredNodeResult[];
    const end = endOf(fixture.workflow as Workflow, rows);
    expect(end === undefined ? null : rows.indexOf(end)).toBe(one.end);
  });

  it('finds the text under the last Result heading', () => {
    for (const reply of fixture.replies)
      expect(resultSection(reply.text)).toBe(reply.result);
  });

  it('stands alone only when the text above it is long', () => {
    const result = '**Booked.**';
    const after = (above: string): string => `${above}\n\n## Result\n\n${result}`;
    expect(shortResult(after('x'.repeat(SHORT_TEXT + 1)))).toBe(result);
    expect(shortResult(after('x'.repeat(SHORT_TEXT)))).toBeNull();
    // Nothing but the result: its heading says nothing new.
    expect(shortResult(after(''))).toBe(result);
    expect(shortResult(WELCOME_REPLY)).toBeNull();
    expect(shortResult('Only an answer.')).toBeNull();
  });
});

it('keeps outcomes and removes duplicate standalone links and working paths only in the preview', () => {
  const body =
    'One review confirmed\nhttps://example.org/1\nhttps://example.org/1\nEvidence: /tmp/report/one.json\nTwo unconfirmed. Verify manually.';
  expect(reportPreview(body)).toBe(
    'One review confirmed\nhttps://example.org/1\nTwo unconfirmed. Verify manually.',
  );
  const raw = '[{"evidence":"https://example.org/1"}]';
  expect(reportPreview(raw)).toBe(raw);
  const code = '~~~\nEvidence: /tmp/x\n~~~';
  expect(reportPreview(code)).toBe(code);
  expect(reportPreview('Error: /etc/config missing')).toBe('Error: /etc/config missing');
});
