import { expect, it } from 'vitest';
import { createDefaultProfile } from './agents';
import { NO_ABILITIES } from './abilities';
import { createEmptyWorkflow, type WorkflowNode } from './workflow';
import { reviewAssignments, type GenerationPreview } from './generation';
import { reviewDraft } from './draft-review';
import { codexTool, claudeTool } from '../test/cli-models';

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
  expect(first.risks).toContain('draft has no complete recovery route after failure.');
  expect(first.details).toContain('draft failure blocks publish.');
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
  expect(review(p).details).toContain('draft can recover via recover.');
  p.workflow.edges.push(edge('recover', 'publish'));
  expect(review(p).risks).toContain('publish can still publish when draft fails.');
  p.workflow.edges.push(edge('start', 'publish'));
  expect(review(p).risks.join(' ')).toContain('before a single producer');
});
it('halts unhandled failures before a join and separates parallel publication', () => {
  const p = fixture();
  p.workflow.nodes.push(step('sibling', 'command', { executable: 'echo' }));
  p.workflow.edges.push(edge('start', 'sibling'), edge('sibling', 'publish'));
  expect(review(p).risks.join(' ')).not.toContain('publish when draft fails');
  expect(review(p).details).toContain('draft failure blocks publish.');
  p.workflow.edges = p.workflow.edges.filter((e) => e.source !== 'draft');
  expect(review(p).risks).toContain(
    'publish may already be publishing in parallel when draft fails.',
  );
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
  expect(run().details).toContain('draft can recover via fix.');
  expect(run().risks.join(' ')).not.toContain('Model access unverified');
  gemini.model = 'unknown-version';
  expect(run().risks.join(' ')).toContain('Model access unverified');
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
  expect(risks.join(' ')).not.toContain('reach End');

  draft.workflow.edges.push(edge('decision', 'end', 'failure'));
  expect(review(draft).risks.join(' ')).toContain('after a review that is not PASS');
  gate.config.condition!.clauses = [
    { left: 'node.draft.output', op: 'contains', right: 'PASS' },
  ];
  const loose = review(draft);
  expect(loose.risks.join(' ')).toContain('decision looks for PASS in free text');
  expect(loose.routes.map((r) => r.kind)).toEqual(['works', 'fails', 'repeats']);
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
  expect(check.risks.join(' ')).toContain('permission unverified');
  expect(check.risks.join(' ')).toContain('needs a person');
});
it('says that a step running a workflow still needs one, and what is not checked', () => {
  const p = fixture();
  const nested = step('each', 'workflow');
  p.workflow.nodes.push(nested);
  p.workflow.edges.push(edge('publish', 'each'), edge('each', 'end'));
  expect(review(p).risks).toContain('each runs a workflow you choose on the canvas.');
  nested.config.workflowId = 'leaf';
  expect(review(p).risks.join(' ')).toContain('What that one needs is not checked here.');
});
