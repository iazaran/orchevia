import { describe, expect, it } from 'vitest';
import { createDefaultProfile } from './agents';
import { NO_ABILITIES } from './abilities';
import type { ConditionClause } from './conditions';
import { createEmptyWorkflow, type Workflow, type WorkflowNode } from './workflow';
import { reviewAssignments, type GenerationPreview } from './generation';
import { reviewDraft } from './draft-review';
import { withPrivacy, type Privacy } from './private-mode';
import type { ExampleRoute } from './example-routes';
import { codexTool, claudeTool } from '../test/cli-models';
import { largeDraft } from '../test/large-draft';

const codex = createDefaultProfile('codex'),
  claude = createDefaultProfile('claude');
const profiles = [codex, claude];
const step = (
  id: string,
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
): WorkflowNode => ({ id, type, label: id, config, position: { x: 0, y: 0 } });
const edge = (
  source: string,
  target: string,
  label = 'success',
): { source: string; target: string; label: string; id: string } => ({
  source,
  target,
  label,
  id: source + '-' + target,
});
function fixture(): GenerationPreview {
  const workflow = createEmptyWorkflow('Export report');
  workflow.nodes = [
    step('start', 'start'),
    step('setup', 'command', {
      executable: 'bash',
      args: ['-c', 'command -v codex && test -f old-export.json'],
    }),
    step('draft', 'agent', { agentProfileId: codex.id, prompt: 'Write report.md' }),
    step('publish', 'command', {
      executable: 'bash',
      args: ['-c', 'cat report.md && git push'],
    }),
    step('end', 'end'),
  ];
  workflow.edges = [
    edge('start', 'setup'),
    edge('setup', 'draft'),
    edge('draft', 'publish'),
    edge('publish', 'end'),
  ];
  return {
    workflow,
    generationId: 'gen',
    proposalName: 'name',
    explanation: '',
    blocking: [],
    setupNeeded: [],
    unavailable: [],
    issues: [],
    riskLabels: [],
    riskyNodes: [],
    repairs: [],
    unmappedRoles: [],
  };
}
const review = (p: GenerationPreview): ReturnType<typeof reviewDraft> =>
  reviewDraft(p, profiles, [codexTool, claudeTool], [], null, NO_ABILITIES);
it('separates local exports from earlier writes, checks the assigned CLI, and tests first-agent failure', () => {
  const proposal = fixture();
  const first = review(proposal);
  expect(first.resources).toContainEqual(
    expect.objectContaining({ name: 'old-export.json', step: 'setup' }),
  );
  expect(first.resources.some((r) => r.name === 'report.md')).toBe(false);
  expect(first.details).toContain('publish reads report.md from draft.');
  expect(first.risks).toContain(
    'When “draft” fails, the run stops. Another AI can do the step when its AI does not answer: choose one in the settings of the AI, under “If it does not answer, ask”. You can also add a step for “If the step fails”.',
  );
  expect(first.details).toContain(
    'When an AI step before “publish” fails, it does not start.',
  );
  expect(first.risks.join(' ')).not.toContain('checks codex');
  const changed = reviewAssignments(
    proposal,
    new Map([['draft', claude.id]]),
    codex,
    profiles,
    [],
    null,
  );
  expect(review(changed).risks.join(' ')).toContain(
    'setup checks codex but draft uses claude',
  );
  expect(review(proposal).risks.join(' ')).not.toContain('checks codex');
});
it('distinguishes recovery from a failure path that still publishes or bypasses its producer', () => {
  const p = fixture();
  p.workflow.nodes.push(
    step('recover', 'command', { executable: 'echo', args: ['report failure'] }),
  );
  p.workflow.edges.push(edge('draft', 'recover', 'on failure'), edge('recover', 'end'));
  expect(review(p).details).toContain('When “draft” fails, it goes on with “recover”.');
  p.workflow.edges.push(edge('recover', 'publish'));
  expect(review(p).risks).toContain(
    '“publish” can still send something when “draft” fails.',
  );
  p.workflow.edges.push(edge('start', 'publish'));
  expect(review(p).risks.join(' ')).toContain('before another step has made it');
});
it('halts unhandled failures before a join and separates parallel publication', () => {
  const p = fixture();
  p.workflow.nodes.push(step('sibling', 'command', { executable: 'echo' }));
  p.workflow.edges.push(edge('start', 'sibling'), edge('sibling', 'publish'));
  expect(review(p).risks.join(' ')).not.toMatch(/send something|sent something/);
  expect(review(p).details).toContain(
    'When an AI step before “publish” fails, it does not start.',
  );
  p.workflow.edges = p.workflow.edges.filter((e) => e.source !== 'draft');
  expect(review(p).risks).toContain(
    '“publish” may have sent something already when “setup” or “draft” fails at the same time.',
  );
});
describe('a larger draft', () => {
  const large = largeDraft(claude.id, codex.id);
  const said = (
    change: (p: GenerationPreview) => void = () => {},
    all = profiles,
  ): ReturnType<typeof reviewDraft> => {
    const p = structuredClone(large);
    change(p);
    return reviewDraft(p, all, [codexTool, claudeTool], [], null, NO_ABILITIES);
  };
  const needs = (r: ReturnType<typeof reviewDraft>, kind: string): string[] => [
    ...new Set(r.resources.filter((one) => one.kind === kind).map(({ name }) => name)),
  ];
  const config = (p: GenerationPreview, id: string): WorkflowNode['config'] =>
    p.workflow.nodes.find((node) => node.id === id)!.config;

  it('needs the programs that it starts, and nothing else', () => {
    expect(needs(said(), 'tool').sort()).toEqual(
      ['bash', 'claude', 'codex', 'curl', 'docker', 'gh', 'git', 'jq', 'npm'].sort(),
    );
    // What the draft says itself counts more than the script.
    const own = said().resources.filter(({ step }) => step === 'Run the tests');
    expect(own.map(({ name, inferred }) => [name, inferred])).toEqual([
      ['npm', false],
      ['docker', false],
      ['bash', false],
    ]);
  });

  it('needs only the files that it reads and does not make', () => {
    expect(needs(said(), 'file')).toEqual(['AGENTS.md']);
    // Without a step that makes it before, the plan has to be there.
    const late = said((p) => {
      config(p, 'plan').prompt = 'Read the ticket.';
      p.dependencies = {};
    });
    expect(needs(late, 'file')).toEqual(['plan.md']);
  });

  it('reads the line above a list of files', () => {
    const of = (prompt: string): string[] =>
      needs(
        said((p) => {
          config(p, 'plan').prompt = prompt;
        }),
        'file',
      ).filter((name) => name !== 'AGENTS.md');
    const list = '\n- title.txt: one line\n- notes.txt: what changed';
    expect(of(`Then write these files in ./work:\n${list}`)).toEqual([]);
    expect(of(`Do not change these files:${list}`)).toEqual([]);
    expect(of(`Read these files:${list}`)).toEqual(['title.txt', 'notes.txt']);
    expect(of(`Write a plan.\nIt is based on:${list}`)).toEqual([
      'title.txt',
      'notes.txt',
    ]);
  });

  it('says in one line which steps stop the run, and what can be done', () => {
    const lines = said().risks.filter((line) => line.includes('fails'));
    expect(lines).toEqual([
      'When “Plan the work”, “Review the plan”, “Improve the plan”, “Write the code”, “Review the code”, “Fix the findings”, “Fix the comments” or “Write the report” fails, the run stops. Another AI can do the step when its AI does not answer: choose one in the settings of the AI, under “If it does not answer, ask”. You can also add a step for “If the step fails”.',
    ]);
    // Only for the AIs that have no second choice yet.
    const second = said(undefined, [{ ...claude, secondChoice: codex.id }, codex]);
    expect(second.risks.join(' ')).toContain(
      'When “Review the plan”, “Review the code” or “Write the report” fails, the run stops.',
    );
    expect(second.risks.join(' ')).not.toContain('“Plan the work”');
    expect(second.details).toContain(
      'When the AI of “Plan the work”, “Improve the plan”, “Write the code”, “Fix the findings” or “Fix the comments” does not answer, another AI does the step. When the step fails in another way, the run stops.',
    );
    expect(said().details.filter((line) => line.includes('fails'))).toEqual([
      'When an AI step fails, these later steps do not start: “Push and open the pull requests”, “Push the fixes”, “Ask the reviewers”, “Move the ticket to In review”.',
    ]);
  });

  it('warns about steps at the same time only when both can run', () => {
    // A note to the team beside the whole review of the code.
    const beside = said((p) => {
      p.workflow.nodes.push(step('note', 'command', { executable: 'echo' }));
      p.workflow.nodes[p.workflow.nodes.length - 1]!.config.publishes = true;
      p.workflow.edges.push(edge('tests', 'note'), edge('note', 'end'));
    });
    expect(beside.risks.filter((line) => line.includes('at the same time'))).toEqual([
      '“note” may have sent something already when “Review the code”, “Fix the findings”, “Push and open the pull requests”, “Wait for the review bot”, “Comments left and rounds left?”, “Fix the comments”, “Push the fixes”, “Ask the reviewers”, “Move the ticket to In review” or “Write the report” fails at the same time.',
      '“Push and open the pull requests”, “Push the fixes”, “Ask the reviewers” or “Move the ticket to In review” may have sent something already when “note” fails at the same time.',
    ]);
  });
});
it.each([
  ['Read notes.md.', ['notes.md']],
  [
    'Read notes.md, then save the result as list.md. Compare list.md again.',
    ['notes.md'],
  ],
  ['Do not change notes.md. Leave a.json and b.json alone.', []],
  ['Work without reading notes.md.', []],
  ['notes.md must not change; a.json stays as it is.', []],
  ['If notes.md exists, read it. Look whether a.json is there.', []],
  ['Write the answer into notes.md, and store the rows in rows.csv.', []],
  ['Open https://shop.example/list.json.', []],
])('finds the files that a task needs: %s', (prompt, files) => {
  const p = fixture();
  p.workflow.nodes.find(({ id }) => id === 'draft')!.config.prompt = prompt;
  delete p.dependencies;
  expect(
    review(p)
      .resources.filter(({ kind, step }) => kind === 'file' && step === 'draft')
      .map(({ name }) => name),
  ).toEqual(files);
});
it('does not treat do-not-push instructions or a CLI without catalog support as blockers', () => {
  const p = fixture();
  const gemini = createDefaultProfile('gemini');
  p.workflow.nodes.push(
    step('fix', 'agent', {
      agentProfileId: gemini.id,
      prompt: 'Recover the report. Do not push or publish.',
    }),
  );
  p.workflow.edges.push(edge('draft', 'fix', 'failure'), edge('fix', 'end'));
  const run = (): ReturnType<typeof reviewDraft> =>
    reviewDraft(p, [...profiles, gemini], [codexTool], [], null, NO_ABILITIES);
  expect(run().publishes).toEqual(['publish']);
  expect(run().details).toContain('When “draft” fails, it goes on with “fix”.');
  expect(run().risks.join(' ')).not.toContain('The program did not list its models');
  gemini.model = 'unknown-version';
  expect(run().risks.join(' ')).toContain('The program did not list its models');
});
it('walks example routes: a failed step, an unclear verdict and a loop', () => {
  const draft = fixture();
  const gate = step('decision', 'condition', {
    maxVisits: 2,
    condition: {
      logic: 'and',
      clauses: [{ left: 'node.draft.output', op: 'equals', strict: true, right: 'PASS' }],
    },
  });
  draft.workflow.nodes.push(gate);
  draft.workflow.nodes.find((n) => n.id === 'draft')!.config.maxVisits = 2;
  draft.workflow.edges = draft.workflow.edges.filter((e) => e.source !== 'draft');
  draft.workflow.edges.push(
    edge('draft', 'decision'),
    edge('decision', 'publish', 'true'),
    edge('decision', 'draft', 'false'),
  );
  const { routes, risks } = review(draft);
  expect(
    routes.map((r) => [
      r.when,
      r.steps.map((s) => s.label + (s.times > 1 ? `×${String(s.times)}` : '')).join(' '),
      r.outcome,
      r.published.join(' '),
    ]),
  ).toEqual([
    [
      'Every step works',
      'setup draft decision publish end',
      'The run reaches End.',
      'publish',
    ],
    ['“draft” fails', 'setup draft', 'The run stops there as failed.', ''],
    [
      'A review replies something other than PASS or FAIL',
      'setup draft decision',
      'The run stops there as failed.',
      '',
    ],
    [
      'A loop never ends',
      'setup draft×2 decision×2',
      'The run stops at its visit limit.',
      '',
    ],
  ]);
  expect(risks.join(' ')).not.toContain('looks for');
  expect(risks.join(' ')).not.toMatch(/reach the end/);

  draft.workflow.edges.push(edge('decision', 'end', 'failure'));
  expect(review(draft).risks.join(' ')).toContain(
    'although a check said neither PASS nor FAIL',
  );
  gate.config.condition!.clauses = [
    { left: 'node.draft.output', op: 'contains', right: 'PASS' },
  ];
  const loose = review(draft);
  expect(loose.risks.join(' ')).toContain('decision looks for PASS in free text');
  expect(loose.routes.map((r) => r.kind)).toEqual(['works', 'fails', 'repeats']);
});
it('lets a condition in an example route read what the example did', () => {
  const draft = fixture();
  const gate = step('gate', 'condition');
  draft.workflow.nodes.push(gate);
  draft.workflow.edges = draft.workflow.edges.filter((e) => e.source !== 'draft');
  draft.workflow.edges.push(
    edge('draft', 'end', 'success'),
    edge('draft', 'gate', 'failure'),
    edge('gate', 'publish', 'true'),
    edge('gate', 'end', 'false'),
  );
  const failed = (...clauses: ConditionClause[]): ExampleRoute => {
    gate.config.condition = { logic: 'and', clauses };
    return review(draft).routes.find((r) => r.kind === 'fails')!;
  };
  for (const clause of [
    { left: 'node.draft.status', op: 'equals', right: 'failed' },
    { left: 'node.draft.exitCode', op: 'notEquals', right: '0' },
  ] as const) {
    const route = failed(clause);
    expect(route.steps.map((s) => s.label)).toEqual([
      'setup',
      'draft',
      'gate',
      'publish',
      'end',
    ]);
    expect(route.published).toEqual(['publish']);
  }
  const quiet = failed({ left: 'node.draft.status', op: 'equals', right: 'succeeded' });
  expect(quiet.reachesEnd).toBe(true);
  expect([...quiet.published, ...quiet.mayPublish]).toEqual([]);

  // Only a real run knows what a step says, so the example stops there.
  const says = { left: 'node.draft.output', op: 'contains', right: 'x' } as const;
  const open = failed(says);
  expect(open.outcome).toContain('depends on “gate”');
  expect(open.reachesEnd).toBe(false);
  expect(open.published).toEqual([]);
  expect(open.mayPublish).toEqual(['publish']);
  // Which code a failed step ends with is not known either, only that it is not 0.
  const code = failed({ left: 'node.draft.exitCode', op: 'equals', right: '2' });
  expect([code.reachesEnd, code.mayPublish]).toEqual([false, ['publish']]);
  // Unless another part of the condition settles it.
  const settled = failed(says, { left: 'node.setup.status', op: 'equals', right: 'no' });
  expect(settled.reachesEnd).toBe(true);
  // That alone is no reason to call the draft broken.
  draft.workflow.edges.push({ ...edge('draft', 'gate'), id: 'draft-worked' });
  draft.workflow.edges = draft.workflow.edges.filter(
    (e) => !(e.source === 'draft' && e.target === 'end'),
  );
  failed(says);
  expect(review(draft).routes[0]?.outcome).toContain('depends on “gate”');
  expect(review(draft).risks.join(' ')).not.toMatch(/reach the end/);
});
it('repeats a loop for a step that keeps failing', () => {
  const draft = fixture();
  const check = step('check', 'command', { executable: 'make', maxVisits: 2 });
  const passed = step('passed', 'condition', {
    maxVisits: 2,
    condition: {
      logic: 'and',
      clauses: [{ left: 'node.check.status', op: 'equals', right: 'succeeded' }],
    },
  });
  const fix = step('fix', 'command', { executable: 'make', maxVisits: 2 });
  draft.workflow.nodes = [step('start', 'start'), check, passed, fix, step('end', 'end')];
  draft.workflow.edges = [
    edge('start', 'check'),
    edge('check', 'passed', 'success'),
    { ...edge('check', 'passed', 'failure'), id: 'check-failed' },
    edge('passed', 'end', 'true'),
    edge('passed', 'fix', 'false'),
    edge('fix', 'check'),
  ];
  const { routes } = review(draft);
  expect(
    routes.map((r) => [r.steps.map((s) => `${s.label}${String(s.times)}`), r.outcome]),
  ).toEqual([
    [['check1', 'passed1', 'end1'], 'The run reaches End.'],
    [['check2', 'passed2', 'fix2'], 'The run stops at its visit limit.'],
    [['check2', 'passed2', 'fix2'], 'The run stops at its visit limit.'],
  ]);
});
it('skips example routes for a draft that cannot run or is very large', () => {
  const draft = fixture();
  expect(review(draft).routes).toHaveLength(2);
  expect(review({ ...draft, blocking: ['Nope'] }).routes).toEqual([]);
  for (let i = 0; i < 60; i += 1) draft.workflow.nodes.push(step(`n${String(i)}`, 'end'));
  expect(review(draft).routes).toEqual([]);
});
it('recognizes publication verbs in MCP tool names without treating prose as an action', () => {
  const p = fixture();
  for (const name of [
    'pages.deploy',
    'create-pr',
    'mail_send_message',
    'repo.createPr',
  ]) {
    const app = step('external', 'mcp', { mcpTool: name });
    const check = review({
      ...p,
      workflow: { ...p.workflow, nodes: [...p.workflow.nodes, app] },
    });
    expect(check.publishes).toContain('external');
  }
});
it('retains explicit dependencies, approval and permission risks without executing a step', () => {
  const p = fixture();
  p.dependencies = {
    draft: {
      requiresCommands: ['missing-cli'],
      requiresFiles: ['input.dat'],
      requiredTools: ['Bash(git *)'],
      createsFiles: ['note.docx'],
    },
  };
  p.workflow.nodes.push(step('review', 'approval', { message: 'Confirm' }));
  const check = review(p);
  expect(check.resources.map((r) => r.name)).toEqual(
    expect.arrayContaining(['input.dat', 'missing-cli']),
  );
  expect(check.details).toContain('draft creates note.docx');
  expect(check.risks.join(' ')).toContain('maybe not allowed yet');
  expect(check.risks.join(' ')).toContain('waits for a person');
});
it('says that a step running a workflow still needs one, and what is not checked', () => {
  const p = fixture();
  const nested = step('each', 'workflow');
  p.workflow.nodes.push(nested);
  p.workflow.edges.push(edge('publish', 'each'), edge('each', 'end'));
  expect(review(p).risks).toContain('each runs a workflow that you choose in the step.');
  nested.config.workflowId = 'leaf';
  expect(review(p).risks).toContain('each runs a workflow that is not saved here.');

  // What the other workflow does counts, also one level further down.
  const flow = (id: string, nodes: WorkflowNode[]): Workflow => ({
    ...createEmptyWorkflow(id),
    id,
    nodes,
  });
  const saved = [
    flow('leaf', [step('deep', 'workflow', { workflowId: 'deep' })]),
    flow('deep', [step('look', 'command', { executable: 'ls' })]),
  ];
  const check = (): ReturnType<typeof reviewDraft> =>
    reviewDraft(p, profiles, [codexTool, claudeTool], [], null, NO_ABILITIES, [], (id) =>
      saved.find((w) => w.id === id),
    );
  expect(check().risks).toContain(
    'each runs “leaf”. The files and tools it needs are not checked here.',
  );
  expect(check().publishes).toEqual(['publish']);
  saved[1] = flow('deep', [
    step('gate', 'approval'),
    step('send', 'command', { executable: 'git', args: ['push'] }),
    // Never saved like this, but a file could say so.
    step('round', 'workflow', { workflowId: 'leaf' }),
  ]);
  const found = check();
  expect(found.publishes).toEqual(['publish', 'each']);
  expect(found.risks).toContain('each runs “leaf”, which waits for a person.');
  expect(found.routes.find((r) => r.kind === 'works')?.published).toEqual([
    'publish',
    'each',
  ]);
});

it('reads PASS or FAIL from one run of another workflow, not from a list', () => {
  const p = fixture();
  const nested = step('review', 'workflow', { workflowId: 'leaf' });
  const clause: ConditionClause = {
    left: 'node.review.output',
    op: 'equals',
    right: 'PASS',
  };
  p.workflow.nodes.push(
    nested,
    step('gate', 'condition', { condition: { logic: 'and', clauses: [clause] } }),
  );
  p.workflow.edges = [
    edge('start', 'review'),
    edge('review', 'gate'),
    edge('gate', 'publish', 'true'),
    edge('gate', 'end', 'false'),
    edge('publish', 'end'),
  ];
  const free = 'gate looks for PASS in free text.';
  const list = 'gate expects PASS or FAIL, but review gives a list of results.';
  expect(review(p).risks.join(' ')).toContain(free);
  clause.strict = true;
  expect(review(p).risks.join(' ')).not.toMatch(/free text|list of results/);
  expect(review(p).routes.map((r) => r.kind)).toEqual(['works', 'fails', 'unclear']);
  nested.config.forEach = 'a';
  expect(review(p).risks.join(' ')).toContain(list);
});

it('tells what may leave this computer, and which steps do not fit it', () => {
  const review = (own?: Privacy, forAll?: Privacy): ReturnType<typeof reviewDraft> => {
    const preview = fixture();
    preview.workflow = withPrivacy(preview.workflow, own);
    return reviewDraft(
      preview,
      profiles,
      [],
      [],
      null,
      NO_ABILITIES,
      [],
      () => undefined,
      forAll,
    );
  };
  const line = 'What may leave this computer: ';
  expect(review().details).toContain(`${line}Everything the step needs.`);
  const strict = review(undefined, { mayLeave: 'local' });
  expect(strict.details).toContain(`${line}Nothing leaves this computer.`);
  expect(strict.risks.join('\n')).toMatch(/draft: The AI .* outside this computer/);
  expect(review({ mayLeave: 'hide' }).risks.join('\n')).toMatch(
    /draft: .* opens files by itself/,
  );
  expect(review({ mayLeave: 'everything' }).risks.join('\n')).not.toMatch(
    /draft: The AI/,
  );
});

it('names the AIs that check an answer, and says when it asks the person', () => {
  const risks = (whenOpen?: 'goOn'): string => {
    const preview = fixture();
    const draft = preview.workflow.nodes.find(({ id }) => id === 'draft');
    if (draft === undefined) throw new Error('no draft');
    draft.config.secondOpinion = { by: [claude.id], ...(whenOpen && { whenOpen }) };
    return review(preview).risks.join('\n');
  };
  expect(risks()).toContain(
    `lets ${claude.name} check its answer, and asks you when they do not agree.`,
  );
  expect(risks('goOn')).toContain(`lets ${claude.name} check its answer.`);
});
