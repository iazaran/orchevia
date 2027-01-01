import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type NodeKind,
  type Workflow,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { DraftAiShare } from './DraftAiShare';

function draft(
  ...steps: [label: string, type: NodeKind, config?: NodeConfig][]
): Workflow {
  const made = createEmptyWorkflow('Letters');
  const nodes = steps.map(([label, type, config = {}], at) => ({
    id: `s${String(at)}`,
    type,
    label,
    position: { x: 0, y: 0 },
    config,
  }));
  const ids = ['start', ...nodes.map(({ id }) => id), 'end'];
  return {
    ...made,
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      ...nodes,
      { id: 'end', type: 'end', position: { x: 0, y: 0 }, config: {} },
    ],
    edges: ids.slice(1).map((target, at) => ({
      id: `e${String(at)}`,
      source: ids[at] ?? '',
      target,
    })),
  };
}

beforeEach(() => {
  useAppStore.setState({ workflows: [], mcpServers: [] });
});

const inbox = { message: 'Done', sendTo: 'inbox' };
const page = { http: { url: 'https://example.com', method: 'get' as const } };

it.each<[string, Workflow, string[]]>([
  [
    'some steps',
    draft(
      ['Read the page', 'http', page],
      ['Write', 'agent', { secondOpinion: { by: ['other'] } }],
      ['Check', 'agent', { maxVisits: 2 }],
      ['Tell me', 'message', inbox],
    ),
    [
      '2 of 4 steps ask an AI each time it runs. The others follow fixed rules.',
      '“Check” can ask again in each round.',
      'For “Write”, another AI also checks the answer.',
      '“Read the page” uses no AI. It sends or fetches something outside this computer.',
    ],
  ],
  [
    'one step',
    draft(['Write', 'agent'], ['Tell me', 'message', inbox]),
    ['1 of 2 steps asks an AI each time it runs. The others follow fixed rules.'],
  ],
  [
    'no step',
    draft(['Read the page', 'http', page], ['Tell all', 'message', { message: 'Done' }]),
    [
      'No AI is needed to run it. Its steps follow fixed rules.',
      '“Read the page” and “Tell all” use no AI. They send or fetch something outside this computer.',
    ],
  ],
  [
    'a step that sends beside one that nobody can judge',
    draft(
      ['Read the page', 'http', page],
      ['Save', 'command', { executable: 'node', args: ['save.mjs'] }],
    ),
    [
      '“Read the page” uses no AI. It sends or fetches something outside this computer.',
      'Orchevia cannot see whether something leaves this computer in “Save”.',
    ],
  ],
  [
    'a command that nobody can judge',
    draft(
      ['Write', 'agent'],
      ['Check', 'command', { executable: 'bash', args: ['check.sh'] }],
    ),
    [
      'Orchevia sees 1 of 2 steps that asks an AI.',
      'Orchevia cannot see whether an AI is asked in “Check”.',
    ],
  ],
  [
    'only a command that nobody can judge',
    draft(['Check', 'command', { executable: 'bash', args: ['check.sh'] }]),
    ['Orchevia sees no step that asks an AI.'],
  ],
  [
    'a workflow that is not chosen',
    draft(['Weekly report', 'workflow']),
    [
      'No step asks an AI by itself.',
      'What “Weekly report” does depends on the workflow that you choose for it.',
    ],
  ],
])('says it for %s', (_, workflow, sentences) => {
  render(<DraftAiShare draft={workflow} />);
  for (const sentence of sentences)
    expect(document.body).toHaveTextContent(sentence, { normalizeWhitespace: true });
});

it('says nothing about a draft without steps', () => {
  render(<DraftAiShare draft={draft()} />);
  expect(screen.queryByText(/AI/)).toBeNull();
});
