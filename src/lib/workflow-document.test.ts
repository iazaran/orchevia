import { expect, it } from 'vitest';
import { createEmptyWorkflow } from './workflow';
import { encodeDocument, decodeDocument } from './workflow-document';
import { remapConfigReferences } from './workflow-document';

it('keeps cost controls portable and remaps their node references', () => {
  const config = {
    sessionGroup: 'item-{{ node.old.output }}',
    sessionMaxTurns: 3,
    contextRefs: ['old'],
    contextMaxChars: 1000,
  };
  expect(remapConfigReferences(config, { old: 'fresh' })).toEqual({
    ...config,
    sessionGroup: 'item-{{ node.fresh.output }}',
    contextRefs: ['fresh'],
  });
  const wf = createEmptyWorkflow('Context');
  wf.nodes[1]!.config = {
    ...config,
    contextRefs: [wf.nodes[0]!.id],
    sessionGroup: 'work',
  };
  const encoded = encodeDocument(wf, []);
  expect(decodeDocument(encoded.json, [], {}, wf, encoded.nodeIds)).toEqual(wf);
});

it('keeps condition right operands literal as required by the runtime evaluator', () => {
  const condition = {
    logic: 'and' as const,
    clauses: [
      { left: 'node.old.output', op: 'equals' as const, right: 'node.old.output' },
      {
        left: 'node.old.output',
        op: 'equals' as const,
        right: '{{ node.missing.output }}',
      },
    ],
  };
  const mapped = remapConfigReferences({ condition }, { old: 'fresh' });
  expect(mapped.condition?.clauses.map((c) => c.left)).toEqual([
    'node.fresh.output',
    'node.fresh.output',
  ]);
  expect(mapped.condition?.clauses.map((c) => c.right)).toEqual(
    condition.clauses.map((c) => c.right),
  );
});

it('remaps spaced references and overlapping IDs while preserving escapes and literals', () => {
  const config = {
    prompt:
      '{{ node.old.output }} {{node.old-long.output}} \\{{ node.old.output }} {{not-a-reference}}',
    condition: {
      logic: 'and' as const,
      clauses: [{ left: 'node.old.output', op: 'equals' as const, right: 'literal' }],
    },
  };
  const mapped = remapConfigReferences(config, { old: 'fresh', 'old-long': 'longer' });
  expect(mapped.prompt).toBe(
    '{{ node.fresh.output }} {{node.longer.output}} \\{{ node.old.output }} {{not-a-reference}}',
  );
  expect(mapped.condition?.clauses[0]?.left).toBe('node.fresh.output');
  expect(() =>
    remapConfigReferences({ prompt: '{{ node.missing.output }}' }, { old: 'fresh' }),
  ).toThrow('Unknown node reference');
});

it('preserves MCP keys resembling typed workflow fields on export and clone', () => {
  const config = {
    mcpArgs: {
      left: 'node.old.output',
      right: 'literal',
      inputRefs: 'literal',
      templated: '{{node.old.output}}',
    },
    inputRefs: ['old'],
  };
  expect(remapConfigReferences(config, { old: 'fresh' })).toEqual({
    ...config,
    inputRefs: ['fresh'],
    mcpArgs: { ...config.mcpArgs, templated: '{{node.fresh.output}}' },
  });
  const wf = createEmptyWorkflow('MCP');
  wf.nodes[1]!.config = { mcpArgs: { inputRefs: 'literal', left: 'node.old.output' } };
  const session = encodeDocument(wf, []);
  expect(decodeDocument(session.json, [], {}, wf, session.nodeIds)).toEqual(wf);
});
it('round trips opaque IDs, positions, references and literal text', () => {
  const wf = createEmptyWorkflow('Round trip');
  const start = wf.nodes[0]!;
  const end = wf.nodes[1]!;
  end.config = {
    message: `Use {{node.${start.id}.output}}; literal node.${start.id}.output`,
    inputRefs: [start.id],
    retry: { maxAttempts: 3, delayMs: 12, backoff: true },
    extendOnOutput: true,
  };
  const session = encodeDocument(wf, []);
  expect(session.json).not.toContain('position');
  expect((JSON.parse(session.json) as { nodes: { key: string }[] }).nodes[0]?.key).toBe(
    'start',
  );
  // Literal text intentionally stays untouched, including its original ID.
  const doc = JSON.parse(session.json) as { nodes: { config: { message?: string } }[] };
  expect(doc.nodes[1]?.config.message).toContain(`literal node.${start.id}.output`);
  expect(decodeDocument(session.json, [], {}, wf, session.nodeIds)).toEqual(wf);
});
it('round trips script-file Command steps in both formats', () => {
  const wf = createEmptyWorkflow('Scripts');
  wf.nodes.splice(1, 0, {
    id: 'ci',
    type: 'command',
    label: 'CI',
    position: { x: 0, y: 100 },
    config: { executable: 'python3', scriptFile: 'tools/ci.py', args: ['--all'] },
  });
  const session = encodeDocument(wf, []);
  const doc = JSON.parse(session.json) as {
    nodes: { key: string; config: { scriptFile?: string } }[];
  };
  expect(doc.nodes.find((n) => n.key === 'ci')?.config.scriptFile).toBe('tools/ci.py');
  expect(decodeDocument(session.json, [], {}, wf, session.nodeIds)).toEqual(wf);
  // A fresh Simple JSON import (no base workflow) keeps it too.
  const imported = decodeDocument(session.json, [], {});
  expect(imported.nodes.find((n) => n.label === 'CI')?.config.scriptFile).toBe(
    'tools/ci.py',
  );
  // Advanced JSON is the runtime definition itself.
  expect(decodeDocument(JSON.stringify(wf), [], {})).toEqual(wf);
});
it('rejects duplicate keys, malformed config and dangling references', () => {
  const doc = {
    version: 1,
    name: 'test',
    nodes: [
      {
        key: 'a',
        type: 'command',
        config: { executable: 'echo', args: ['{{node.missing.output}}'] },
      },
    ],
    edges: [],
  };
  expect(() => decodeDocument(JSON.stringify(doc), [], {})).toThrow(
    'Unknown node reference',
  );
  doc.nodes[0]!.config.args = [];
  doc.nodes.push(doc.nodes[0]!);
  expect(() => decodeDocument(JSON.stringify(doc), [], {})).toThrow('Duplicate');
  expect(() =>
    decodeDocument(
      JSON.stringify({
        ...doc,
        nodes: [{ key: 'a', type: 'start', config: { mystery: true } }],
      }),
      [],
      {},
    ),
  ).toThrow('Unknown config');
});
it('reads a verdict condition as a strict comparison', () => {
  const clause = (value: Record<string, unknown>): unknown => {
    const text = JSON.stringify({
      version: 1,
      name: 'Gate',
      nodes: [
        { key: 'start', type: 'start', config: {} },
        {
          key: 'gate',
          type: 'condition',
          config: { condition: { logic: 'and', clauses: [value] } },
        },
        { key: 'end', type: 'end', config: {} },
      ],
      edges: [
        { from: 'start', to: 'gate' },
        { from: 'gate', to: 'end', label: 'true' },
        { from: 'gate', to: 'end', label: 'false' },
      ],
    });
    return decodeDocument(text, [], {}).nodes.find((n) => n.type === 'condition')?.config
      .condition?.clauses[0];
  };
  const strict = { left: 'workflow.name', op: 'equals', right: 'PASS', strict: true };
  expect(clause({ left: 'workflow.name', op: 'verdictIs', right: 'PASS' })).toEqual(
    strict,
  );
  expect(clause(strict)).toEqual(strict);
  expect(clause({ ...strict, op: 'contains' })).toEqual({
    left: 'workflow.name',
    op: 'contains',
    right: 'PASS',
  });
});

it('imports legacy JSON without changing its definition', () => {
  const wf = createEmptyWorkflow('Old');
  expect(decodeDocument(JSON.stringify(wf), [], {})).toEqual(wf);
});

it('normalizes optional null usage fields like native serde on both import formats', () => {
  const wf = createEmptyWorkflow('Nullable limits');
  const encoded = encodeDocument(wf, []);
  for (const base of [JSON.parse(encoded.json) as object, wf]) {
    const decoded = decodeDocument(
      JSON.stringify({
        ...base,
        limits: {
          maxAgentAttempts: null,
          maxToolCalls: null,
          maxSubagents: null,
          spendLimitUsd: null,
        },
        nodes: (base as typeof wf).nodes.map((node) => ({
          ...node,
          config: { ...node.config, maxToolCalls: null, maxSubagents: null },
        })),
      }),
      [],
      {},
    );
    expect(decoded.limits).toEqual({});
    expect(decoded.nodes.every((node) => node.config.maxToolCalls === undefined)).toBe(
      true,
    );
    expect(decoded.nodes.every((node) => node.config.maxSubagents === undefined)).toBe(
      true,
    );
  }
});

it('rejects malformed node usage allowance types before importing either format', () => {
  const wf = createEmptyWorkflow('Typed limits');
  const encoded = encodeDocument(wf, []);
  for (const base of [JSON.parse(encoded.json) as typeof wf, wf]) {
    for (const field of ['maxToolCalls', 'maxSubagents']) {
      for (const value of ['2', true, [], -1, 1.5, 4294967296]) {
        const nodes = base.nodes.map((node) => ({
          ...node,
          config: { ...node.config, [field]: value },
        }));
        expect(() => decodeDocument(JSON.stringify({ ...base, nodes }), [], {})).toThrow(
          `Invalid ${field}`,
        );
      }
    }
  }
});

it('rejects malformed typed config, operations, inputs, defaults and graph labels', () => {
  const base = {
    version: 1,
    name: 'Shape',
    nodes: [{ key: 'a', type: 'command', config: {} }],
    edges: [],
  };
  const malformed = [
    ...[
      { args: 42 },
      { executable: 42 },
      { scriptFile: 42 },
      { args: [42] },
      { retry: { maxAttempts: '3' } },
      { condition: { logic: 'and', clauses: [{ left: 1, op: 'equals', right: '' }] } },
      { gitOp: { op: 'checkout', name: 42 } },
      { githubOp: { op: 'prFiles', number: '2' } },
      { mcpArgs: { query: 42 } },
      { timeoutSecs: -1 },
    ].map((config) => ({ ...base, nodes: [{ key: 'a', type: 'command', config }] })),
    { ...base, nodes: [{ key: 'a', type: 'command', label: 2, config: {} }] },
    { ...base, nodes: [{ key: 'a', type: 'agent', profileName: 2, config: {} }] },
    { ...base, defaults: { repoDir: 2 } },
    { ...base, inputs: [{ name: 'testCommand', required: 'yes' }] },
    { ...base, inputs: [{ name: 'tone', options: 'Friendly' }] },
    { ...base, inputs: [{ name: 'tone', multiline: 'yes' }] },
    { ...base, inputs: {} },
    {
      ...base,
      nodes: [
        {
          key: 'a',
          type: 'condition',
          config: { condition: { logic: ['and'], clauses: [] } },
        },
      ],
    },
    { ...base, edges: [{ from: 'a', to: 'a', label: 2 }] },
  ];
  for (const doc of malformed)
    expect(() => decodeDocument(JSON.stringify(doc), [], {})).toThrow();
  const raw = createEmptyWorkflow('Bad raw');
  for (const fields of [{ config: null }, { position: null }, { type: ['start'] }]) {
    expect(() =>
      decodeDocument(
        JSON.stringify({ ...raw, nodes: [{ ...raw.nodes[0], ...fields }] }),
        [],
        {},
      ),
    ).toThrow();
  }
});

it('normalizes legacy GitHub spelling for developer and raw imports', () => {
  const doc = {
    version: 1,
    name: 'Alias',
    nodes: [{ key: 'a', type: 'gitHub', config: { githubOp: { op: 'prStatus' } } }],
    edges: [],
  };
  expect(decodeDocument(JSON.stringify(doc), [], {}).nodes[0]?.type).toBe('github');
  const raw = createEmptyWorkflow('Raw alias');
  const json = JSON.stringify(raw).replace('"type":"start"', '"type":"gitHub"');
  expect(decodeDocument(json, [], {}).nodes[0]?.type).toBe('github');
});

it('resolves exact reviewers and preserves all configurable fields', () => {
  const wf = createEmptyWorkflow('Profiles');
  const profile = {
    id: 'p',
    name: 'Reviewer',
    adapter: 'codex' as const,
    extraArgs: [],
    workingDirMode: 'node' as const,
    defaultTimeoutSecs: 3600,
    role: 'deepReview',
  };
  wf.nodes[1]!.type = 'agent';
  wf.nodes[1]!.config = {
    agentProfileId: 'p',
    prompt: 'Review',
    gitOp: { op: 'checkout', name: 'branch', allowDirty: true },
    githubOp: {
      op: 'createPr',
      title: 'Title',
      base: 'main',
      head: 'branch',
      draft: true,
    },
    mcpArgs: { query: 'value' },
    timeoutSecs: 3600,
    maxVisits: 2,
  };
  const session = encodeDocument(wf, [profile]);
  expect(decodeDocument(session.json, [profile], {}, wf, session.nodeIds)).toEqual(wf);
  // A helper this computer lacks falls back to the step's role.
  const fallback = decodeDocument(session.json, [], {}, wf, session.nodeIds);
  expect(fallback.nodes[1]?.config.agentProfileId).toBeUndefined();
  expect(fallback.nodes[1]?.config.agentRole).toBe('deepReview');
  expect(() =>
    decodeDocument(
      session.json,
      [profile, { ...profile, id: 'other' }],
      {},
      wf,
      session.nodeIds,
    ),
  ).toThrow('More than one AI');
});

it('opens a workflow that names a helper this computer lacks (mirrors workflow_document.rs)', () => {
  const doc = (node: Record<string, unknown>): string =>
    JSON.stringify({
      version: 1,
      name: 'Old',
      nodes: [
        { key: 'start', type: 'start', config: {} },
        node,
        { key: 'end', type: 'end', config: {} },
      ],
      edges: [
        { from: 'start', to: 'a' },
        { from: 'a', to: 'end' },
      ],
    });
  // The role its name says, when the step gives none.
  const named = decodeDocument(
    doc({
      key: 'a',
      type: 'agent',
      profileName: 'Claude Code — Analyst',
      config: { prompt: 'x' },
    }),
    [],
    {},
  );
  expect(named.nodes[1]?.config.agentRole).toBe('analyst');
  expect(named.nodes[1]?.config.agentProfileId).toBeUndefined();
  // The step's own role wins over the name and maps through the role map.
  const both = decodeDocument(
    doc({
      key: 'a',
      type: 'agent',
      profileName: 'Claude Code — Analyst',
      role: 'writer',
      config: { prompt: 'x' },
    }),
    [],
    { writer: 'p-writer' },
  );
  expect(both.nodes[1]?.config.agentProfileId).toBe('p-writer');
  expect(both.nodes[1]?.config.agentRole).toBeUndefined();
  // A name that says no role, on a step without one, still explains itself.
  expect(() =>
    decodeDocument(
      doc({
        key: 'a',
        type: 'agent',
        profileName: 'Reviewer bot',
        config: { prompt: 'x' },
      }),
      [],
      {},
    ),
  ).toThrow("No AI helper named 'Reviewer bot'");
});

it('keeps the fields of a table, and refuses what the core cannot read', () => {
  const wf = createEmptyWorkflow('Invoices');
  const start = wf.nodes[0]!;
  const records = {
    fields: [
      { name: 'Number', type: 'text' as const, key: true },
      { name: 'Amount', type: 'amount' as const, required: true, max: '10000' },
    ],
    decimals: 'comma' as const,
    dates: 'dayFirst' as const,
    ask: true,
  };
  const file = { action: 'record' as const, path: 'Invoices.csv', text: '[]', records };
  wf.nodes.push({ ...start, id: 'keep', type: 'file', config: { file } });
  const encoded = encodeDocument(wf, []);
  const read = (json: string): unknown =>
    decodeDocument(json, [], {}, wf, encoded.nodeIds).nodes.at(-1)?.config.file;
  expect(read(encoded.json)).toEqual(file);
  const other = (from: string, to: string): unknown =>
    read(encoded.json.replace(from, to));
  expect(() => other('"amount"', '"money"')).toThrow('Invalid type');
  expect(() => other('"comma"', '"german"')).toThrow('Invalid decimals');
  expect(() => other('"max": "10000"', '"max": 10000')).toThrow('Invalid max');
  expect(() => other('"ask": true', '"ask": "yes"')).toThrow('Invalid ask');
  expect(other('"max": "10000"', '"max": null')).toMatchObject({
    records: { fields: [records.fields[0], { name: 'Amount', required: true }] },
  });
});

it('carries what may leave the computer, never the own words, and a file cannot loosen it', () => {
  const wf = createEmptyWorkflow('Guests');
  const strict = { ...wf, limits: { privacy: { mayLeave: 'local' as const } } };
  const { json } = encodeDocument(strict, []);
  expect(JSON.parse(json)).toMatchObject({ limits: { privacy: { mayLeave: 'local' } } });
  expect(decodeDocument(json, [], {}).limits).toEqual(strict.limits);
  const open = JSON.stringify({
    ...wf,
    limits: { privacy: { mayLeave: 'hide', shown: ['iban'], openFiles: true } },
  });
  // The kinds that are not hidden, and programs that open files, are for the
  // person to allow.
  expect(decodeDocument(open, [], {}).limits).toEqual({ privacy: { mayLeave: 'hide' } });
  expect(decodeDocument(open, [], {}, strict).limits).toEqual(strict.limits);
  expect(decodeDocument(JSON.stringify(wf), [], {}, strict).limits).toEqual(
    strict.limits,
  );
});

it('refuses a choice that it does not know, so nothing runs with less protection', () => {
  const wf = createEmptyWorkflow('Guests');
  for (const privacy of [
    { mayLeave: 'nothing' },
    {},
    'local',
    { mayLeave: 'hide', shown: ['shoe size'] },
    { mayLeave: 'hide', shown: 'mail' },
    { mayLeave: 'hide', openFiles: 'yes' },
    { mayLeave: 'hide', words: ['Blue Falcon'] },
  ])
    expect(() =>
      decodeDocument(JSON.stringify({ ...wf, limits: { privacy } }), [], {}),
    ).toThrow(/privacy|openFiles/);
});
