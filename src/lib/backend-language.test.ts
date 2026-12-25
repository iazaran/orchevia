import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests, type Backend } from './backend';
import { proofGroups } from './evidence';
import { loadWordsOf, setLanguage } from './language';
import { resultMetadata } from './run-controls';
import type { StoredNodeResult, Workflow } from './workflow';

const FRENCH =
  'Bonjour, je voudrais réserver une chambre pour deux personnes le 3 mars. Est-ce possible ?';
let backend: Backend;

const workflow = (defaults: Workflow['defaults'], more: object = {}): Workflow => {
  const at = { x: 0, y: 0 };
  return {
    schemaVersion: 6,
    id: 'w',
    name: 'Answer guests',
    ...(defaults && { defaults }),
    inputs: [{ name: 'mail', label: 'The mail' }],
    nodes: [
      { id: 'start', type: 'start', position: at, config: {} },
      {
        id: 'reply',
        type: 'agent',
        label: 'Write the reply',
        position: at,
        config: { agentProfileId: 'ai', prompt: 'Answer:\n{{input.mail}}', ...more },
      },
      { id: 'end', type: 'end', position: at, config: {} },
    ],
    edges: [
      { id: 'a', source: 'start', target: 'reply' },
      { id: 'b', source: 'reply', target: 'end' },
    ],
  };
};

async function go(
  one: Workflow,
  mail: string,
): Promise<[string, StoredNodeResult | undefined]> {
  await backend.saveWorkflow(one);
  const { runId } = await backend.runWorkflow(one.id, { mail });
  await vi.runAllTimersAsync();
  const rows = await backend.getRunResults(runId);
  return [runId, rows.find((row) => row.nodeId === 'reply')];
}

beforeEach(async () => {
  localStorage.clear();
  // A run waits for the words of its language, and a stopped clock does not.
  await loadWordsOf('nl');
  vi.useFakeTimers();
  backend = __setMockBackendForTests();
  await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    id: 'ai',
    name: 'Writer',
  });
  await backend.setSetting('ui.language', 'system:nl');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the language of the results in the browser copy', () => {
  it('is said in the question, in the row and on the page of the run', async () => {
    const [runId, row] = await go(workflow({ language: 'automatic' }), FRENCH);
    expect(row?.stdout).toContain('reads in Dutch, or in the language of');
    expect(row?.stdout).toContain('Orchevia recognized French in the texts');
    expect(row && resultMetadata(row).language).toEqual({
      wanted: 'automatic',
      app: 'nl',
      found: ['fr'],
    });
    const proof = proofGroups(await backend.runEvidence(runId));
    expect(proof.find(({ id }) => id === 'languages')?.lines).toMatchObject([
      {
        title: 'The text is in French, so the AI was asked to reply in this language.',
        about: ['Write the reply'],
      },
    ]);
  });

  it('is not said when the workflow has no choice, as before', async () => {
    const [runId, row] = await go(workflow(undefined), FRENCH);
    expect(row?.stdout).not.toContain('## Language');
    expect(row && resultMetadata(row).language).toBeUndefined();
    const proof = proofGroups(await backend.runEvidence(runId));
    expect(proof.some(({ id }) => id === 'languages')).toBe(false);
  });

  it('can be another one for a step, and the preview shows the same', async () => {
    const one = workflow({ language: 'automatic' }, { language: 'es' });
    const [, row] = await go(one, FRENCH);
    expect(row?.stdout).toContain('Write everything that people read in Spanish');
    const { text } = await backend.previewAiText(one, 'reply', { mail: FRENCH });
    expect(text).toContain('Write everything that people read in Spanish');
    const example = await backend.previewAiText(
      workflow({ language: 'automatic' }),
      'reply',
      {},
    );
    expect(example.text).toContain('## Language');
  });

  it('does not take the words of an example for a language', async () => {
    const { text } = await backend.previewAiText(
      workflow({ language: 'automatic' }),
      'reply',
      {},
    );
    expect(text).not.toContain('Orchevia recognized');
  });

  it('stays the one of the start when the app speaks another one meanwhile', async () => {
    vi.useRealTimers();
    await setLanguage('fr');
    vi.useFakeTimers();
    await backend.setSetting('ui.language', 'system:fr');
    const one = workflow({ language: 'automatic' });
    const list = {
      id: 'list',
      type: 'data' as const,
      position: { x: 0, y: 0 },
      config: {
        data: {
          source: 'n\nx',
          read: 'csv' as const,
          changes: [
            {
              op: 'match' as const,
              with: 'n\ny',
              read: 'csv' as const,
              pairs: [{ own: 'n', other: 'n' }],
            },
          ],
          write: 'csv' as const,
        },
      },
    };
    const looks = {
      id: 'looks',
      type: 'condition' as const,
      position: { x: 0, y: 0 },
      config: {
        condition: {
          logic: 'and' as const,
          clauses: [
            {
              left: 'node.list.output',
              op: 'contains' as const,
              right: 'Nothing fits.',
            },
          ],
        },
      },
    };
    await backend.saveWorkflow({
      ...one,
      nodes: [...one.nodes, list, looks],
      edges: [
        { id: 'a', source: 'start', target: 'reply' },
        { id: 'b', source: 'reply', target: 'list' },
        { id: 'c', source: 'list', target: 'looks' },
        { id: 'd', source: 'looks', target: 'end', label: 'true' },
        { id: 'e', source: 'looks', target: 'end', label: 'false' },
      ],
    });
    const { runId } = await backend.runWorkflow(one.id, { mail: FRENCH });
    await vi.advanceTimersByTimeAsync(1);
    expect((await backend.getRun(runId))?.status).toBe('running');
    await setLanguage('en');
    await vi.runAllTimersAsync();
    const rows = await backend.getRunResults(runId);
    const said = (id: string): string | undefined =>
      rows.find((row) => row.nodeId === id)?.stdout;
    expect(said('list')).toBe('n,match,why\nx,none,Rien ne correspond.');
    expect(said('looks')).toBe('true');
  });
});
