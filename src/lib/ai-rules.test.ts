import { describe, expect, it, vi } from 'vitest';
import shared from '../test/ai-rules.json';
import { createDefaultProfile } from './agents';
import { aiRulesOf, aiRulesProblems, MOST_AI_RULES, wholeTask } from './ai-rules';
import { __setMockBackendForTests } from './backend';
import { leftOut } from './older-computer';
import { originsOfAi } from './outside';
import { changedSteps } from './run-controls';
import { workflowConsumesInput } from './scheduler';
import { decodeDocument, encodeDocument } from './workflow-document';
import {
  createEmptyWorkflow,
  setWorkflowAiRules,
  setWorkflowDefaults,
  validateWorkflowLocal,
  type Workflow,
  type WorkflowNode,
} from './workflow';

const defaults = (rules: string | null): NonNullable<Workflow['defaults']> =>
  rules === null ? {} : { aiRules: rules };

/** One AI step that gets the rules, and one that leaves them out. */
function workflow(rules: string): Workflow {
  const position = { x: 0, y: 0 };
  const config = { agentProfileId: 'p', prompt: 'Write.' };
  return {
    schemaVersion: 6,
    id: 'w',
    name: 'W',
    inputs: [{ name: 'list' }],
    defaults: { aiRules: rules },
    nodes: [
      { id: 'start', type: 'start', position, config: {} },
      { id: 'gets', type: 'agent', position, config },
      { id: 'skips', type: 'agent', position, config: { ...config, skipAiRules: true } },
      { id: 'end', type: 'end', position, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'gets' },
      { id: 'e2', source: 'gets', target: 'skips' },
      { id: 'e3', source: 'skips', target: 'end' },
    ],
  };
}

describe('the rules for every AI step', () => {
  it('stand before the task like on the computer', () => {
    for (const { rules, node, whole } of shared.tasks)
      expect(wholeTask(defaults(rules), node as unknown as WorkflowNode)).toBe(whole);
  });

  it('use only what the first step has', () => {
    for (const { rules, inputs, problems } of shared.problems)
      expect(
        aiRulesProblems({
          defaults: defaults(rules),
          inputs: inputs.map((name) => ({ name })),
        }),
      ).toEqual(problems);
  });

  it('have a limit', () => {
    expect(MOST_AI_RULES).toBe(shared.most);
    const most = '😀'.repeat(MOST_AI_RULES);
    expect(aiRulesProblems({ defaults: { aiRules: most } })).toEqual([]);
    expect(aiRulesProblems({ defaults: { aiRules: `${most}a` } })).toHaveLength(1);
    const codes = validateWorkflowLocal(workflow(`${most}a`)).map(({ code }) => code);
    expect(codes).toEqual(['ai-rules-invalid']);
  });

  it('are set, kept with a new folder, and taken away', () => {
    const made = setWorkflowAiRules(createEmptyWorkflow('W'), 'Be brief. ');
    expect(made.defaults?.aiRules).toBe('Be brief. ');
    expect(setWorkflowDefaults(made, '/work', '').defaults?.aiRules).toBe('Be brief. ');
    expect(setWorkflowAiRules(made, ' \n').defaults).toEqual({ language: 'automatic' });
  });

  it('travel in a file and are checked there', () => {
    const made = workflow('Be brief.');
    const profiles = [{ ...createDefaultProfile('claude'), id: 'p' }];
    const file = encodeDocument(made, profiles).json;
    const read = decodeDocument(file, profiles, {});
    expect(read.defaults?.aiRules).toBe('Be brief.');
    const skips = read.nodes.filter(({ config }) => config.skipAiRules === true);
    expect(skips).toHaveLength(1);
    const wrong = file.replace('"Be brief."', '5');
    expect(() => decodeDocument(wrong, profiles, {})).toThrow('aiRules');
  });

  it('change only the steps that get them', () => {
    const before = workflow('Be brief.');
    expect(changedSteps(before, workflow('Be long.'))).toEqual(['gets']);
    const { defaults: _none, ...without } = before;
    void _none;
    expect(changedSteps(before, without)).toEqual(['gets']);
    const moved = { ...before, defaults: { aiRules: 'Be brief.', repoDir: '/work' } };
    expect(changedSteps(before, moved)).toHaveLength(4);
  });

  it('count for what a step reads', () => {
    const reads = workflow('Keep to {{input.list}}.');
    expect(workflowConsumesInput(reads, 'list')).toBe(true);
    expect(originsOfAi(reads, ['list']).get('node.gets')).toBe('told');
    expect(originsOfAi(reads, ['list']).get('node.skips')).toBeUndefined();
  });

  it('go to the AI in a run of the browser copy too', async () => {
    const backend = __setMockBackendForTests();
    const writer = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const made = workflow('Write about {{input.list}} only.');
    for (const node of made.nodes)
      if (node.type === 'agent') node.config.agentProfileId = writer.id;
    await backend.saveWorkflow(made);
    const { runId } = await backend.runWorkflow('w', { list: 'salt' });
    await vi.waitFor(
      async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
      { timeout: 5000 },
    );
    const texts = async (id: string): Promise<string> => {
      const row = (await backend.getRunResults(runId)).find((one) => one.nodeId === id);
      const sent = await backend.sentToAi(runId, row?.id ?? 0);
      return sent.map(({ text }) => text).join('\n');
    };
    expect(await texts('gets')).toContain('Write about salt only.');
    expect(await texts('skips')).not.toContain('Write about salt only.');
  });

  it('do not get lost on an older computer without a word', () => {
    const sent = workflow('Be brief.');
    expect(leftOut(sent, sent)).toBe(false);
    const { defaults: _none, ...kept } = sent;
    void _none;
    expect(leftOut(sent, kept)).toBe(true);
    const skips = sent.nodes.map(
      ({ config: { skipAiRules: _was, ...config }, ...node }) => ({
        ...node,
        config,
      }),
    );
    expect(leftOut(sent, { ...sent, nodes: skips })).toBe(true);
  });

  it('are only for steps that ask an AI', () => {
    const made = workflow('Be brief.');
    const [start] = made.nodes;
    if (start === undefined) throw new Error('No start.');
    expect(aiRulesOf(made.defaults, start)).toBeUndefined();
    const nodes = made.nodes.map((node) =>
      node.type === 'end' ? { ...node, config: { skipAiRules: true } } : node,
    );
    const found = validateWorkflowLocal({ ...made, nodes });
    expect(found.map(({ code, nodeId }) => [code, nodeId])).toEqual([
      ['step-settings-misplaced', 'end'],
    ]);
  });
});
