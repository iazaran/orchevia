import { describe, expect, it } from 'vitest';
import {
  arrangeWorkflowPositions,
  parseWorkflowJson,
  createAgentDemoWorkflow,
  createCommitPrWorkflow,
  createEmptyWorkflow,
  createReviewLoopDemoWorkflow,
  createReviewWorkflow,
  createSampleWorkflow,
  CURRENT_SCHEMA_VERSION,
  bypassedEdgeIds,
  commandArgv,
  commandWorkingFolder,
  removeFromWorkflow,
  resolveScriptPath,
  gitPathFromPicked,
  scriptPathFromPicked,
  scriptPathIsRooted,
  scriptPathNeedsDrive,
  sparedAnchors,
  commandModeBlocker,
  toCommandMode,
  toScriptMode,
  nextBranchLabel,
  planExecutionOrder,
  setWorkflowDefaults,
  validateWorkflowLocal,
  type Workflow,
  type WorkflowNode,
} from './workflow';

describe('workflow domain', () => {
  it('stamps the current schema version (parity with Rust CURRENT_SCHEMA_VERSION)', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(6);
  });

  it('creates an empty workflow with start and end', () => {
    const wf = createEmptyWorkflow('Test');
    expect(wf.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(wf.nodes.filter((n) => n.type === 'start')).toHaveLength(1);
    expect(wf.nodes.filter((n) => n.type === 'end')).toHaveLength(1);
    expect(validateWorkflowLocal(wf)).toHaveLength(0);
  });

  it('sample workflow is valid and serializable', () => {
    const wf = createSampleWorkflow();
    expect(validateWorkflowLocal(wf)).toHaveLength(0);
    const parsed = JSON.parse(JSON.stringify(wf)) as Workflow;
    expect(parsed.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(parsed.nodes.length).toBeGreaterThanOrEqual(4);
  });

  it('plans execution order from start to end', () => {
    const wf = createSampleWorkflow();
    const order = planExecutionOrder(wf);
    expect(order[0]).toBe(wf.nodes.find((n) => n.type === 'start')?.id);
    expect(order[order.length - 1]).toBe(wf.nodes.find((n) => n.type === 'end')?.id);
    expect(order).toHaveLength(wf.nodes.length);
  });

  it('rejects workflows without a command executable', () => {
    const wf = createEmptyWorkflow('Test');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    wf.nodes.push({
      id: 'node-cmd',
      type: 'command',
      position: { x: 0, y: 0 },
      config: {},
    });
    wf.edges = [
      { id: 'e1', source: start.id, target: 'node-cmd' },
      { id: 'e2', source: 'node-cmd', target: end.id },
    ];
    const issues = validateWorkflowLocal(wf);
    expect(issues.some((i) => i.code === 'command-executable-required')).toBe(true);
  });

  it('demo workflows reference agent roles without profiles', () => {
    const demo = createAgentDemoWorkflow({
      plan: 'missing-claude-profile',
      implement: 'missing-claude-profile',
      review: 'missing-codex-profile',
    });
    expect(demo.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    const loop = createReviewLoopDemoWorkflow({
      implement: 'x',
      reviewA: 'y',
      reviewB: 'z',
    });
    expect(loop.nodes.length).toBeGreaterThan(demo.nodes.length);
  });

  it('labels condition branches true first, then false', () => {
    expect(nextBranchLabel([])).toBe('true');
    expect(nextBranchLabel(['true'])).toBe('false');
    expect(nextBranchLabel(['yes'])).toBe('false');
  });
});

describe('validation coverage', () => {
  it('rejects invalid session controls and ambiguous handoff references', () => {
    const wf = createEmptyWorkflow('Context validation');
    wf.nodes.push({
      id: 'agent',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: {
        agentProfileId: 'p',
        prompt: 'Do work',
        sessionGroup: '',
        sessionMaxTurns: 0,
        contextRefs: ['missing', 'missing', 'agent'],
        contextMaxChars: 0,
      },
    });
    const codes = validateWorkflowLocal(wf).map((i) => i.code);
    expect(codes).toContain('agent-session-group-invalid');
    expect(codes).toContain('agent-session-turns-invalid');
    expect(codes).toContain('agent-context-limit-invalid');
    expect(codes).toContain('agent-context-ref-invalid');
  });
  function linearWith(node: Partial<WorkflowNode> & { id: string }): Workflow {
    const wf = createEmptyWorkflow('Coverage flow');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    wf.nodes.push({
      type: 'command',
      position: { x: 0, y: 0 },
      config: { executable: 'echo', args: [] },
      ...node,
    });
    wf.edges = [
      { id: 'e1', source: start.id, target: 'node-x' },
      { id: 'e2', source: 'node-x', target: end.id },
    ];
    return wf;
  }

  it('requires agent profile and prompt', () => {
    const wf = linearWith({
      id: 'node-x',
      type: 'agent',
      config: {},
    });
    const codes = validateWorkflowLocal(wf).map((i) => i.code);
    expect(codes).toContain('agent-profile-required');
    expect(codes).toContain('agent-prompt-required');
  });

  it('requires condition expressions and labeled branches', () => {
    const wf = linearWith({
      id: 'node-x',
      type: 'condition',
      config: {},
    });
    const codes = validateWorkflowLocal(wf).map((i) => i.code);
    expect(codes).toContain('condition-required');
  });

  it('requires ticket key and server', () => {
    const wf = linearWith({
      id: 'node-x',
      type: 'ticket',
      config: {},
    });
    const codes = validateWorkflowLocal(wf).map((i) => i.code);
    expect(codes).toContain('ticket-key-required');
    expect(codes).toContain('ticket-server-required');
  });

  it('requires mcp server and tool', () => {
    const wf = linearWith({
      id: 'node-x',
      type: 'mcp',
      config: {},
    });
    const codes = validateWorkflowLocal(wf).map((i) => i.code);
    expect(codes).toContain('mcp-server-required');
    expect(codes).toContain('mcp-tool-required');
  });

  it('requires a single start and an end', () => {
    const wf = createEmptyWorkflow('Ends');
    wf.nodes = wf.nodes.filter((n) => n.type !== 'start');
    expect(
      validateWorkflowLocal(wf)
        .map((i) => i.code)
        .some((c) => c === 'single-start' || c === 'start-required'),
    ).toBe(true);
  });

  it('rejects edges to unknown nodes', () => {
    const wf = createEmptyWorkflow('Edges');
    wf.edges = [{ id: 'e9', source: 'nope', target: 'missing' }];
    const issues = validateWorkflowLocal(wf).filter((i) => i.edgeId === 'e9');
    expect(issues.map((i) => i.code)).toEqual([
      'edge-unknown-source',
      'edge-unknown-target',
    ]);
  });
});

describe('command executable guidance', () => {
  it('warns on bare compose', () => {
    const wf = createEmptyWorkflow('Compose flow');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    wf.nodes.push({
      id: 'node-cmd',
      type: 'command',
      position: { x: 0, y: 0 },
      config: { executable: 'compose', args: ['up', '-d'] },
    });
    wf.edges = [
      { id: 'e1', source: start.id, target: 'node-cmd' },
      { id: 'e2', source: 'node-cmd', target: end.id },
    ];
    expect(validateWorkflowLocal(wf).map((i) => i.code)).toContain(
      'command-executable-suspicious',
    );
  });
});

describe('workflow JSON', () => {
  it('round-trips a workflow', () => {
    const wf = createEmptyWorkflow('JSON flow');
    const parsed = parseWorkflowJson(JSON.stringify(wf));
    expect(parsed.name).toBe('JSON flow');
    expect(validateWorkflowLocal(parsed)).toHaveLength(0);
  });

  it('rejects bad JSON with clear messages', () => {
    expect(() => parseWorkflowJson('{nope')).toThrow(/valid JSON/);
    expect(() => parseWorkflowJson('42')).toThrow(/object/);
    expect(() =>
      parseWorkflowJson(
        '{"schemaVersion":999,"id":"a","name":"b","nodes":[],"edges":[]}',
      ),
    ).toThrow(/Unsupported schema/);
    expect(() => parseWorkflowJson('{"schemaVersion":6,"id":"a","name":"b"}')).toThrow(
      /nodes\[\]/,
    );
  });
});

describe('smart connect', () => {
  const e = (
    id: string,
    source: string,
    target: string,
    label?: string,
  ): Parameters<typeof bypassedEdgeIds>[0][number] => ({
    id,
    source,
    target,
    ...(label === undefined ? {} : { label }),
  });

  it('drops exact duplicates', () => {
    const r = bypassedEdgeIds([e('e1', 'a', 'b')], 'a', 'b');
    expect(r.dropNew).toBe(true);
    expect(r.removeIds).toHaveLength(0);
  });

  it('removes the bypassed direct line when inserting a node', () => {
    // a → b exists; user draws a → n then n → b.
    const afterFirst = bypassedEdgeIds([e('e1', 'a', 'b')], 'a', 'n');
    expect(afterFirst.dropNew).toBe(false);
    expect(afterFirst.removeIds).toHaveLength(0);
    const withNew = [e('e1', 'a', 'b'), e('e2', 'a', 'n')];
    const r = bypassedEdgeIds(withNew, 'n', 'b');
    expect(r.dropNew).toBe(false);
    expect(r.removeIds).toEqual(['e1']);
  });

  it('never touches labeled edges', () => {
    const withNew = [e('e1', 'a', 'b', 'true'), e('e2', 'a', 'n')];
    const r = bypassedEdgeIds(withNew, 'n', 'b');
    expect(r.removeIds).toHaveLength(0);
  });

  it('keeps unrelated edges into the same target', () => {
    // x → b exists but x cannot reach n: drawing n → b keeps it.
    const r = bypassedEdgeIds([e('e1', 'x', 'b')], 'n', 'b');
    expect(r.removeIds).toHaveLength(0);
  });

  it('keeps the way into a review when a loop-back closes the review loop', () => {
    // impl fans out to two reviews that join before a condition; drawing
    // fix → revA must not remove impl → revA (the path impl ⇝ fix runs
    // through the condition's "true" branch).
    const edges = [
      e('e1', 'impl', 'revB'),
      e('e2', 'impl', 'revA'),
      e('e3', 'revA', 'join'),
      e('e4', 'revB', 'join'),
      e('e5', 'join', 'cond'),
      e('e6', 'cond', 'fix', 'true'),
      e('e7', 'cond', 'end', 'false'),
    ];
    const r = bypassedEdgeIds(edges, 'fix', 'revA');
    expect(r).toEqual({ dropNew: false, removeIds: [] });
  });

  it('still removes the direct line when inserting a node inside a loop', () => {
    // a → b → cond → a (true); inserting n between a and b drops a → b.
    const edges = [
      e('e1', 'a', 'b'),
      e('e2', 'b', 'cond'),
      e('e3', 'cond', 'a', 'true'),
      e('e4', 'a', 'n'),
    ];
    expect(bypassedEdgeIds(edges, 'n', 'b').removeIds).toEqual(['e1']);
  });
});

describe('commit/PR quick flow', () => {
  it('builds a native commit/PR workflow with input templates', () => {
    const wf = createCommitPrWorkflow('/repo', 'feature/x');
    expect(wf.inputs?.map((i) => i.name)).toContain('commitMessage');
    expect(wf.inputs?.map((i) => i.name)).toContain('prTitle');
    const commit = wf.nodes.find((n) => n.label === 'Commit staged');
    expect(JSON.stringify(commit?.config.gitOp)).toContain('{{input.commitMessage}}');
    const pr = wf.nodes.find((n) => n.label === 'Open draft PR');
    expect(JSON.stringify(pr?.config.githubOp)).toContain('{{input.prTitle}}');
    expect(validateWorkflowLocal(wf)).toHaveLength(0);
  });

  it('falls back to a generic name and asks for the PR branch without one', () => {
    const wf = createCommitPrWorkflow('/repo', '');
    expect(wf.name).toContain('branch');
    // Like the backend: a blank head needs a workflow default branch.
    expect(validateWorkflowLocal(wf).map((i) => i.code)).toEqual([
      'github-branches-required',
    ]);
  });
});

describe('workflow defaults', () => {
  it('accepts workflow repo defaults for git/github nodes', () => {
    const wf = createEmptyWorkflow('Defaults flow');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    wf.nodes.push({
      id: 'node-git',
      type: 'git',
      position: { x: 0, y: 0 },
      config: { gitOp: { op: 'status' } },
    });
    wf.edges = [
      { id: 'e1', source: start.id, target: 'node-git' },
      { id: 'e2', source: 'node-git', target: end.id },
    ];
    expect(
      validateWorkflowLocal(wf).filter((i) => i.code === 'git-dir-required'),
    ).toHaveLength(1);
    wf.defaults = { repoDir: '/repo', branch: 'feature/x' };
    expect(
      validateWorkflowLocal(wf).filter((i) => i.code === 'git-dir-required'),
    ).toHaveLength(0);
  });

  it('sets and clears workflow defaults without empty blocks', () => {
    const { defaults, ...wf } = createEmptyWorkflow('Defaults helper');
    expect(defaults).toEqual({ language: 'automatic' });
    const kept = setWorkflowDefaults(
      { ...wf, defaults: { language: 'fr' } },
      '/repo',
      '',
    );
    expect(kept.defaults).toEqual({ repoDir: '/repo', language: 'fr' });
    const set = setWorkflowDefaults(wf, '  /repo ', 'feature/x');
    expect(set.defaults).toEqual({ repoDir: '/repo', branch: 'feature/x' });
    const cleared = setWorkflowDefaults(set, '', '');
    expect('defaults' in cleared).toBe(false);
    expect(JSON.stringify(cleared)).not.toContain('defaults');
  });
});

describe('auto arrange', () => {
  it('arranges nodes in layers following edges', () => {
    const positions = arrangeWorkflowPositions(
      [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
      [
        { source: 'a', target: 'b' },
        { source: 'a', target: 'c' },
        { source: 'b', target: 'd' },
        { source: 'c', target: 'd' },
      ],
      { direction: 'horizontal' },
    );
    expect(positions['a']?.x).toBeLessThan(positions['b']?.x ?? 0);
    expect(positions['b']?.x).toBe(positions['c']?.x);
    expect(positions['b']?.y).not.toBe(positions['c']?.y);
    expect(positions['d']?.x).toBeGreaterThan(positions['b']?.x ?? 0);
  });

  it('wraps tall columns into a compact grid', () => {
    const nodes = Array.from({ length: 7 }, (_, i) => ({ id: `n${String(i)}` }));
    const positions = arrangeWorkflowPositions(nodes, [], { direction: 'horizontal' });
    const xs = new Set(Object.values(positions).map((p) => p.x));
    // 7 unconnected nodes: 5 in the first column, 2 wrapped into a second.
    expect(xs.size).toBe(2);
    const keys = Object.values(positions).map((p) => `${String(p.x)},${String(p.y)}`);
    expect(new Set(keys).size).toBe(7);
  });

  it('orders parallel branches by their successors', () => {
    // Definition order crosses the branches (b listed before a); the sweep
    // should still place each branch near its own successor chain.
    const positions = arrangeWorkflowPositions(
      [{ id: 'start' }, { id: 'b' }, { id: 'a' }, { id: 'endB' }, { id: 'endA' }],
      [
        { source: 'start', target: 'b' },
        { source: 'start', target: 'a' },
        { source: 'b', target: 'endB' },
        { source: 'a', target: 'endA' },
      ],
    );
    const yb = positions['b']?.y ?? 0;
    const ya = positions['a']?.y ?? 0;
    const yEndB = positions['endB']?.y ?? 0;
    const yEndA = positions['endA']?.y ?? 0;
    // Each end sits on its own branch's row (no crossing).
    expect(Math.abs(yb - yEndB)).toBeLessThanOrEqual(Math.abs(yb - yEndA));
    expect(Math.abs(ya - yEndA)).toBeLessThanOrEqual(Math.abs(ya - yEndB));
  });

  it('arranges cycles and islands without overlap', () => {
    const positions = arrangeWorkflowPositions(
      [{ id: 'a' }, { id: 'b' }, { id: 'solo' }],
      [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' },
      ],
    );
    const values = Object.values(positions);
    expect(values).toHaveLength(3);
    const keys = values.map((p) => `${String(p.x)},${String(p.y)}`);
    expect(new Set(keys).size).toBe(3);
  });
});

describe('dependency layout', () => {
  it('arranges a long chain vertically and permits horizontal layout', () => {
    const nodes = Array.from({ length: 26 }, (_, i) => ({ id: `n${String(i)}` }));
    const edges = nodes
      .slice(1)
      .map((n, i) => ({ source: nodes[i]?.id ?? '', target: n.id }));
    const vertical = arrangeWorkflowPositions(nodes, edges);
    expect(vertical['n25']?.y).toBeGreaterThan(vertical['n0']?.y ?? 0);
    expect(vertical['n25']?.x).toBe(vertical['n0']?.x);
    const horizontal = arrangeWorkflowPositions(nodes, edges, {
      direction: 'horizontal',
    });
    expect(horizontal['n25']?.x).toBeGreaterThan(horizontal['n0']?.x ?? 0);
    expect(horizontal['n25']?.y).toBe(horizontal['n0']?.y);
  });
  it('separates large cyclic components, branches and islands deterministically', () => {
    const nodes = ['start', 'a', 'b', 'merge', 'island'].map((id) => ({ id }));
    const edges = [
      { source: 'start', target: 'a' },
      { source: 'start', target: 'b' },
      { source: 'a', target: 'b' },
      { source: 'b', target: 'a' },
      { source: 'b', target: 'merge' },
      { source: 'missing', target: 'merge' },
    ];
    const sizes = Object.fromEntries(
      nodes.map((n) => [n.id, { width: 400, height: 300 }]),
    );
    const positions = arrangeWorkflowPositions(nodes, edges, { sizes });
    expect(arrangeWorkflowPositions(nodes, edges, { sizes })).toEqual(positions);
    for (const [i, a] of nodes.entries())
      for (const b of nodes.slice(i + 1)) {
        const pa = positions[a.id]!;
        const pb = positions[b.id]!;
        expect(Math.abs(pa.x - pb.x) >= 400 || Math.abs(pa.y - pb.y) >= 300).toBe(true);
      }
    expect(positions['merge']?.y).toBeGreaterThan(positions['b']?.y ?? 0);
  });
});

it.each(['vertical', 'horizontal'] as const)(
  'centers branches and joins using measured bounds in %s layout',
  (direction) => {
    const nodes = ['fork', 'left', 'right', 'join'].map((id) => ({ id }));
    const edges = [
      { source: 'fork', target: 'left' },
      { source: 'fork', target: 'right' },
      { source: 'left', target: 'join' },
      { source: 'right', target: 'join' },
    ];
    const sizes = {
      fork: { width: 300, height: 110 },
      left: { width: 400, height: 220 },
      right: { width: 250, height: 140 },
      join: { width: 280, height: 120 },
    };
    const positions = arrangeWorkflowPositions(nodes, edges, { direction, sizes });
    const crossCenter = (id: keyof typeof sizes): number =>
      direction === 'vertical'
        ? positions[id]!.x + sizes[id].width / 2
        : positions[id]!.y + sizes[id].height / 2;
    const branches = (crossCenter('left') + crossCenter('right')) / 2;
    expect(crossCenter('fork')).toBeCloseTo(branches, 0);
    expect(crossCenter('join')).toBeCloseTo(branches, 0);
    expect(Math.abs(crossCenter('left') - crossCenter('right'))).toBeGreaterThan(
      direction === 'vertical' ? 325 : 180,
    );
  },
);

it('orders a review loop from its entry along dependencies instead of definition order', () => {
  const nodes = ['start', 'fix', 'condition', 'review', 'end'].map((id) => ({ id }));
  const edges = [
    { source: 'start', target: 'review' },
    { source: 'review', target: 'condition' },
    { source: 'condition', target: 'fix' },
    { source: 'fix', target: 'review' },
    { source: 'condition', target: 'end' },
  ];
  const positions = arrangeWorkflowPositions(nodes, edges);
  expect(positions['review']!.y).toBeLessThan(positions['condition']!.y);
  expect(positions['condition']!.y).toBeLessThan(positions['fix']!.y);
  expect(positions['fix']!.y).toBeLessThan(positions['end']!.y);
});

it('demo agents use bounded handoffs and reuse only implementation context', () => {
  const demo = createAgentDemoWorkflow({
    plan: 'plan',
    implement: 'impl',
    review: 'review',
  });
  const impl = demo.nodes.find((n) => n.label === 'Claude — Implement')!;
  expect(impl.config.contextRefs).toEqual([
    demo.nodes.find((n) => n.label === 'Claude — Plan')!.id,
  ]);
  expect(impl.config.prompt).not.toContain('.output}}');
  const loop = createReviewLoopDemoWorkflow({
    implement: 'impl',
    reviewA: 'review-a',
    reviewB: 'review-b',
  });
  const implement = loop.nodes.find((n) => n.label === 'Implement')!;
  const fix = loop.nodes.find((n) => n.label === 'Fix')!;
  expect(fix.config.sessionGroup).toBe(implement.config.sessionGroup);
  expect(fix.config.sessionGroup).toBeTruthy();
  expect(fix.config.contextRefs).toHaveLength(2);
  expect(
    loop.nodes
      .filter((n) => n.label?.endsWith('Review'))
      .every((n) => n.config.sessionGroup === undefined),
  ).toBe(true);
});

it('requires namespaced session variables and keeps escaped placeholders literal', () => {
  const wf = createEmptyWorkflow('Group variables');
  const id = wf.nodes[0]!.id;
  wf.nodes.push({
    id: 'a',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'p', prompt: 'Work', sessionGroup: `item-{{${id}}}` },
  });
  expect(
    validateWorkflowLocal(wf).some((i) => i.code === 'agent-session-variable-invalid'),
  ).toBe(true);
  wf.nodes[2]!.config.sessionGroup = `item-\\{{${id}}}`;
  expect(
    validateWorkflowLocal(wf).some((i) => i.code === 'agent-session-variable-invalid'),
  ).toBe(false);
});

it('validates workflow limits and node allowances with mirrored codes', () => {
  const wf = createEmptyWorkflow('Limits mirror');
  expect(validateWorkflowLocal(wf)).toHaveLength(0);
  wf.limits = { maxAgentAttempts: 0 };
  expect(
    validateWorkflowLocal(wf).some((i) => i.code === 'workflow-limits-invalid'),
  ).toBe(true);
  wf.limits = { maxAgentAttempts: 10_001 };
  expect(
    validateWorkflowLocal(wf).some((i) => i.code === 'workflow-limits-invalid'),
  ).toBe(true);
  wf.limits = { maxAgentAttempts: 5, spendLimitUsd: 2.5 };
  expect(validateWorkflowLocal(wf)).toHaveLength(0);
  // Allowances belong on agent nodes only.
  const command = wf.nodes.find((n) => n.type === 'start');
  if (!command) throw new Error('fixture');
  command.config.maxToolCalls = 10;
  expect(
    validateWorkflowLocal(wf).some((i) => i.code === 'agent-allowance-misplaced'),
  ).toBe(true);
  delete command.config.maxToolCalls;
  wf.nodes.push({
    id: 'agent-x',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'p', prompt: 'Work', maxToolCalls: 0, maxSubagents: 1001 },
  });
  const codes = validateWorkflowLocal(wf).map((i) => i.code);
  expect(codes).toContain('agent-tool-allowance-invalid');
  expect(codes).toContain('agent-subagent-allowance-invalid');
});

describe('declared agent tools', () => {
  it('mirrors the core validation codes', () => {
    const workflow = createEmptyWorkflow('Declared');
    workflow.nodes.push({
      id: 'agent',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId: 'p', prompt: 'Work', requiredTools: ['Edit', 'Edit'] },
    });
    const codes = (wf: typeof workflow): string[] =>
      validateWorkflowLocal(wf).map((issue) => issue.code);
    expect(codes(workflow)).toContain('agent-required-tools-invalid');
    const valid = structuredClone(workflow);
    const agent = valid.nodes.find((n) => n.id === 'agent');
    if (agent === undefined) throw new Error('fixture');
    agent.config.requiredTools = ['Edit'];
    expect(codes(valid)).not.toContain('agent-required-tools-invalid');
    const start = valid.nodes[0];
    if (start === undefined) throw new Error('fixture');
    start.config.requiredTools = ['Write'];
    expect(codes(valid)).toContain('agent-required-tools-misplaced');
  });
});

it('samples re-review with both reviewers and confirm before posting findings', () => {
  const loop = createReviewLoopDemoWorkflow({
    implement: 'impl',
    reviewA: 'review-a',
    reviewB: 'review-b',
  });
  const byLabel = (wf: Workflow, label: string): WorkflowNode =>
    wf.nodes.find((n) => n.label === label)!;
  const fix = byLabel(loop, 'Fix');
  const reviewers = [byLabel(loop, 'Claude Review').id, byLabel(loop, 'Codex Review').id];
  // A fix round re-runs both reviews, so neither keeps a stale finding.
  expect(loop.edges.filter((e) => e.source === fix.id).map((e) => e.target)).toEqual(
    reviewers,
  );
  const gate = byLabel(loop, 'P0/P1 found?').config.condition!;
  expect(gate.clauses.map((c) => `${c.left} ${c.right}`)).toEqual(
    reviewers.flatMap((id) => [`node.${id}.severity P0`, `node.${id}.severity P1`]),
  );

  const review = createReviewWorkflow({ fastReview: 'fast', deepReview: 'deep' });
  const post = byLabel(review, 'Post draft note');
  const approve = byLabel(review, 'Post findings?');
  expect(approve.type).toBe('approval');
  expect(review.edges.some((e) => e.source === approve.id && e.target === post.id)).toBe(
    true,
  );
  expect(review.edges.filter((e) => e.target === post.id)).toHaveLength(1);
  // Only the repository (picked when the sample is created) is missing.
  expect(
    validateWorkflowLocal(review)
      .filter((i) => i.severity === 'error')
      .map((i) => i.code),
  ).toEqual(['git-dir-required', 'git-dir-required', 'git-dir-required']);
});

describe('removeFromWorkflow', () => {
  const node = (id: string, config: WorkflowNode['config'] = {}): WorkflowNode => ({
    id,
    type: 'agent',
    position: { x: 0, y: 0 },
    config,
  });

  it('drops the steps, their edges and every reference to them', () => {
    const wf: Workflow = {
      ...createEmptyWorkflow('Refs'),
      nodes: [
        node('a'),
        node('b'),
        node('c', { contextRefs: ['a', 'b'], contextMaxChars: 2000, inputRefs: ['a'] }),
      ],
      edges: [
        { id: 'ab', source: 'a', target: 'b' },
        { id: 'bc', source: 'b', target: 'c' },
      ],
    };
    const next = removeFromWorkflow(wf, new Set(['a']), new Set(['bc']));
    expect(next.nodes.map((n) => n.id)).toEqual(['b', 'c']);
    expect(next.edges).toEqual([]);
    expect(next.nodes[1]?.config).toEqual({ contextRefs: ['b'], contextMaxChars: 2000 });
    const none = removeFromWorkflow(next, new Set(['b']), new Set());
    expect(none.nodes[0]?.config).toEqual({});
  });
});

describe('sparedAnchors', () => {
  it('keeps one End when every End is deleted at once', () => {
    const wf = createEmptyWorkflow('Two ends');
    const [start, end] = wf.nodes;
    if (start === undefined || end === undefined) throw new Error('empty workflow');
    wf.nodes.push({ ...end, id: 'end-2' });
    expect([...sparedAnchors(wf, new Set([end.id, 'end-2']))]).toEqual([end.id]);
    expect(sparedAnchors(wf, new Set(['end-2'])).size).toBe(0);
    expect([...sparedAnchors(wf, new Set([start.id]))]).toEqual([start.id]);
  });
});

describe('script-file Command steps', () => {
  it('runs the script with its interpreter, bash when none is named', () => {
    expect(commandArgv({ executable: 'make', args: ['test'] })).toEqual(['make', 'test']);
    expect(commandArgv({ scriptFile: 'scripts/ci.sh', args: ['--fast'] })).toEqual([
      'bash',
      'scripts/ci.sh',
      '--fast',
    ]);
    expect(
      commandArgv({ executable: 'python3', scriptFile: 'tools/x.py' }, '/repo/'),
    ).toEqual(['python3', '/repo/tools/x.py']);
    expect(commandArgv({ scriptFile: '~/bin/x.sh' }, '/repo')).toEqual([
      'bash',
      '~/bin/x.sh',
    ]);
    // PowerShell would read the arguments as commands, and `cmd` as options.
    const path = 'C:\\Windows\\PowerShell.EXE';
    for (const executable of ['powershell', 'pwsh', path])
      expect(
        commandArgv({ executable, scriptFile: 'ci.ps1', args: ['; calc'] }, '/repo'),
      ).toEqual([executable, '-File', '/repo/ci.ps1', '; calc']);
    expect(
      commandArgv({ executable: 'cmd.exe', scriptFile: 'C:\\ci.bat', args: ['/c calc'] }),
    ).toEqual(['C:\\ci.bat', '/c calc']);
    // Somebody's own program with that name keeps its script.
    expect(commandArgv({ executable: '/opt/cmd', scriptFile: '/repo/ci' })).toEqual([
      '/opt/cmd',
      '/repo/ci',
    ]);
  });

  it('knows a script path that Windows cannot place', () => {
    for (const path of ['/opt/x.sh', ' \\repo\\x.ps1', 'C:x.ps1'])
      expect(scriptPathNeedsDrive(path), path).toBe(true);
    for (const path of [
      'C:\\x.ps1',
      'c:/x.sh',
      '\\\\srv\\x',
      '//srv/x',
      'x.sh',
      '~/x',
      '',
    ])
      expect(scriptPathNeedsDrive(path), path).toBe(false);
  });

  it('resolves only relative paths against the working folder', () => {
    expect(commandWorkingFolder({ workingDir: ' ' }, { repoDir: '/repo' })).toBe('/repo');
    expect(commandWorkingFolder({ workingDir: '/own' }, { repoDir: '/repo' })).toBe(
      '/own',
    );
    expect(commandWorkingFolder({})).toBeUndefined();
    expect(resolveScriptPath('ci.sh', '/repo')).toBe('/repo/ci.sh');
    expect(resolveScriptPath('ci.sh')).toBe('ci.sh');
    expect(resolveScriptPath('ci.sh', 'C:\\work\\')).toBe('C:\\work\\ci.sh');
    for (const rooted of ['/opt/x.sh', ' ~/x.sh', 'C:\\x.ps1', 'd:/x.sh', '\\\\srv\\x']) {
      expect(scriptPathIsRooted(rooted), rooted).toBe(true);
      expect(resolveScriptPath(rooted, '/repo')).toBe(rooted.trim());
    }
    for (const relative of ['x.sh', './x.sh', '~x', '~', 'C:x', '\\x.ps1'])
      expect(scriptPathIsRooted(relative), relative).toBe(false);
  });

  it('stores picked scripts relative to the working folder when inside it', () => {
    expect(scriptPathFromPicked('/repo/scripts/ci.sh', '/repo')).toBe('scripts/ci.sh');
    expect(scriptPathFromPicked('/repo/scripts/ci.sh', '/repo/')).toBe('scripts/ci.sh');
    expect(scriptPathFromPicked('/repository/ci.sh', '/repo')).toBe('/repository/ci.sh');
    expect(scriptPathFromPicked('/elsewhere/ci.sh')).toBe('/elsewhere/ci.sh');
  });

  it('marks a picked name that Git would read as a pattern', () => {
    const own = (name: string): string => gitPathFromPicked(`/repo/${name}`, '/repo');
    expect(own('src/a (1).ts')).toBe('src/a (1).ts');
    expect(own(':(literal)notes.txt')).toBe(':(literal):(literal)notes.txt');
    expect(own('app/[id].tsx')).toBe(':(literal)app/[id].tsx');
    expect(own('what?.md')).toBe(':(literal)what?.md');
    expect(own('a\\*.md')).toBe(':(literal)a\\*.md');
    expect(gitPathFromPicked('C:\\shop\\src\\a.ts', 'C:\\shop')).toBe('src\\a.ts');
    expect(gitPathFromPicked('C:\\shop\\[id].ts', 'C:\\shop')).toBe(':(literal)[id].ts');
  });

  it('switches modes without dropping the command', () => {
    const bash = { executable: 'bash', args: ['scripts/ci.sh', '--fast'] };
    const script = toScriptMode(bash);
    expect(script).toEqual({
      executable: 'bash',
      scriptFile: 'scripts/ci.sh',
      args: ['--fast'],
    });
    expect(toCommandMode(script)).toEqual(bash);
    const powershell = { executable: 'pwsh', args: ['-File', 'ci.ps1', '-Fast'] };
    expect(toScriptMode(powershell)).toEqual({
      executable: 'pwsh',
      scriptFile: 'ci.ps1',
      args: ['-Fast'],
    });
    expect(toCommandMode(toScriptMode(powershell))).toEqual(powershell);
    expect(toCommandMode({ executable: 'cmd', scriptFile: 'C:\\ci.bat' })).toEqual({
      executable: 'C:\\ci.bat',
      args: [],
    });
    // `bash -c '…'` and other tools keep everything and wait for a path.
    const inline = { executable: 'bash', args: ['-c', 'make test'] };
    expect(toScriptMode(inline)).toEqual({ ...inline, scriptFile: '' });
    expect(toCommandMode({ ...inline, scriptFile: '' })).toEqual(inline);
    expect(toScriptMode({ executable: 'npm', args: ['test'] })).toEqual({
      executable: 'npm',
      args: ['test'],
      scriptFile: '',
    });
    // A blank interpreter means bash, so the file keeps running under bash.
    expect(toCommandMode({ scriptFile: 'ci.sh' })).toEqual({
      executable: 'bash',
      args: ['ci.sh'],
    });
    // Subcommands and bare words are not files.
    expect(
      toScriptMode({ executable: 'deno', args: ['run', 'scripts/check.ts'] }),
    ).toEqual({
      executable: 'deno',
      args: ['run', 'scripts/check.ts'],
      scriptFile: '',
    });
    expect(toScriptMode({ executable: 'bash', args: ['run'] })).toEqual({
      executable: 'bash',
      args: ['run'],
      scriptFile: '',
    });
    expect(toScriptMode({ executable: 'python3', args: ['tools/check'] })).toEqual({
      executable: 'python3',
      scriptFile: 'tools/check',
      args: [],
    });
    // A file named like an option stays a file.
    expect(toCommandMode({ scriptFile: '-check.sh', args: ['--fast'] })).toEqual({
      executable: 'bash',
      args: ['./-check.sh', '--fast'],
    });
    // A home-relative script would stop working as a plain argument.
    expect(commandModeBlocker({ scriptFile: ' ~/bin/check.sh' })).toContain('full path');
    expect(commandModeBlocker({ scriptFile: '/home/me/bin/check.sh' })).toBeNull();
    expect(commandModeBlocker({ scriptFile: 'scripts/ci.sh' })).toBeNull();
    expect(commandModeBlocker({ executable: 'npm' })).toBeNull();
    // `ci.bat` alone would run whatever has that name in the PATH.
    const batch = (scriptFile: string): string | null =>
      commandModeBlocker({ executable: 'cmd.exe', scriptFile });
    expect(batch('ci.bat')).toContain('full path');
    expect(batch('C:\\work\\ci.bat')).toBeNull();
  });
});
