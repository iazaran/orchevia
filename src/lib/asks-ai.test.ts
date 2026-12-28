import { expect, it } from 'vitest';
import { aiShare, type AiShare } from './asks-ai';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type NodeKind,
  type Workflow,
  type WorkflowNode,
} from './workflow';

type Step = [id: string, type: NodeKind, config?: NodeConfig];

/** Start, these steps one after the other, and End. An edge can have a label:
 * `['check>fix', 'true']`. */
function flow(steps: Step[], ways?: [string, string?][]): Workflow {
  const nodes = [['start', 'start'], ...steps, ['end', 'end']] as Step[];
  const line = nodes
    .slice(1)
    .map(([id], at): [string] => [`${nodes[at]?.[0] ?? ''}>${id}`]);
  return {
    ...createEmptyWorkflow('Letters'),
    id: steps.map(([id]) => id).join('-'),
    nodes: nodes.map(([id, type, config = {}]): WorkflowNode => ({
      id,
      type,
      position: { x: 0, y: 0 },
      config,
    })),
    edges: (ways ?? line).map(([way, label], at) => {
      const [source = '', target = ''] = way.split('>');
      return {
        id: `e${String(at)}`,
        source,
        target,
        ...(label !== undefined && { label }),
      };
    }),
  };
}

const read = (workflow: Workflow, others: Workflow[] = []): Record<string, unknown> => {
  const share: AiShare = aiShare(workflow, (id) => others.find((w) => w.id === id), []);
  return Object.fromEntries(
    Object.entries(share)
      .map(([name, value]): [string, unknown] => [
        name,
        Array.isArray(value) ? value.map((node: WorkflowNode) => node.id) : value,
      ])
      .filter(([, value]) => !Array.isArray(value) || value.length > 0),
  );
};

const PAGE = { http: { url: 'https://example.com', method: 'get' as const } };

it('counts the steps that ask an AI, and names what goes outside without one', () => {
  expect(
    read(
      flow([
        ['page', 'http', PAGE],
        ['sort', 'data', {}],
        ['write', 'agent', { prompt: 'Write' }],
        ['tell', 'message', { message: 'Done', sendTo: 'inbox' }],
      ]),
    ),
  ).toEqual({ total: 4, always: true, asking: ['write'], outside: ['page'] });
});

it('knows a workflow that needs no AI, and what nobody can see', () => {
  const check = flow([
    ['tests', 'command', { executable: 'pnpm', args: ['test'] }],
    ['save', 'command', { executable: 'git', args: ['push'] }],
  ]);
  expect(read(check)).toEqual({
    total: 2,
    always: true,
    outside: ['save'],
    perhaps: ['tests'],
  });
});

it.each([
  ['claude', ['-p', 'Write'], true],
  ['copilot', ['-p', 'Write'], true],
  ['bash', ['-c', 'cd app && MODE=fast codex exec "Write"'], true],
  ['bash', ['-c', "exec codex exec 'Summarize this'"], true],
  ['bash', ['-c', 'text=$(nohup timeout 60 claude -p "Write" </dev/null)'], true],
  ['bash', ['-c', 'ask() { "$@"; }\nask gemini -p "Write"'], true],
  ['zsh', ['-c', "bash -c 'codex exec -'"], true],
  ['env', ['MODE=fast', '/usr/local/bin/codex', 'exec', "It's new"], true],
  ['npx', ['-y', '@openai/codex@latest', 'exec', 'Write'], true],
  ['bash', ['-c', 'npx prettier --check .'], false],
  ['codex', ['--version'], false],
  ['bash', ['-c', 'claude -v && codex login status && codex exec --help'], false],
  ['bash', ['-c', 'command -v codex'], false],
  ['bash', ['-c', 'echo "claude is a name"'], false],
  ['git', ['log', 'claude'], false],
])('sees that a command starts an AI: %s %j', (executable, args, asks) => {
  const share = read(flow([['run', 'command', { executable, args }]]));
  expect(share.asking).toEqual(asks ? ['run'] : undefined);
});

it.each([
  ['bash', ['-c', '"$AI" "Write"'], true],
  ['bash', ['-c', 'source ./setup.sh; check'], true],
  ['bash', ['-c', 'echo "not the end'], true],
  ['sh', ['write.sh'], true],
  ['bash', ['-c', 'for f in *.md; do (wc -l "$f"); done'], false],
  ['pnpm', ['test'], false],
])('says when it cannot see that: %s %j', (executable, args, unclear) => {
  const share = read(flow([['run', 'command', { executable, args }]]));
  expect(share.asking).toBeUndefined();
  expect(share.unclear).toEqual(unclear ? ['run'] : undefined);
});

it('names rounds and other AIs, and does not count on a step behind a condition', () => {
  const workflow = flow(
    [
      ['write', 'agent', { secondOpinion: { by: ['reviewer'] } }],
      ['review', 'agent', { maxVisits: 3 }],
      ['found', 'condition', { maxVisits: 3 }],
      ['fix', 'agent', { maxVisits: 2 }],
    ],
    [
      ['start>write'],
      ['write>review'],
      ['review>found'],
      ['found>fix', 'true'],
      ['fix>review'],
      ['found>end', 'false'],
    ],
  );
  expect(read(workflow)).toEqual({
    total: 4,
    always: false,
    asking: ['write', 'review', 'fix'],
    rounds: ['review', 'fix'],
    checked: ['write'],
  });
});

it('looks into the workflows that its steps run', () => {
  const one = flow([
    ['page', 'http', PAGE],
    ['answer', 'agent', {}],
  ]);
  const all = flow([
    ['each', 'workflow', { workflowId: one.id, forEach: '{{input.list}}' }],
    ['later', 'workflow', {}],
  ]);
  expect(read(all, [one])).toEqual({
    total: 2,
    always: true,
    asking: ['each'],
    lists: ['each'],
    open: ['later'],
    outside: ['each'],
  });
  // One that runs itself comes to an end.
  const loop = flow([['again', 'workflow', { workflowId: 'again' }]]);
  expect(read(loop, [loop])).toEqual({ total: 1, always: true });
});
