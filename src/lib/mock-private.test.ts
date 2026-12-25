import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from './backend';
import { createDefaultProfile, type AgentProfile } from './agents';
import { toldOf, withPrivacy, type MayLeave } from './private-mode';
import { resultMetadata } from './run-controls';
import type { Workflow } from './workflow';

const LETTER = 'From: Jan Peeters\nPlease pay BE71 0961 2345 6769 to me.';

let backend: Backend;

const ai = (id: string, more: Partial<AgentProfile> = {}): AgentProfile => ({
  ...createDefaultProfile('direct'),
  id,
  name: id,
  model: 'big',
  connection: { service: 'anthropic', key: 'Test' },
  ...more,
});
const here = ai('here', { model: 'tiny', connection: { service: 'ollama' } });

const workflow = (profile = 'cloud', mayLeave?: MayLeave): Workflow =>
  withPrivacy(
    {
      id: 'w',
      schemaVersion: 6,
      name: 'Answers',
      inputs: [{ name: 'letter', label: 'Letter' }],
      nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'write',
          type: 'agent',
          label: 'Write',
          position: { x: 0, y: 0 },
          config: { agentProfileId: profile, prompt: 'Answer: {{input.letter}}' },
        },
        { id: 'end', type: 'end', position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [
        { id: 'a', source: 'start', target: 'write' },
        { id: 'b', source: 'write', target: 'end' },
      ],
    },
    mayLeave && { mayLeave },
  );

const codes = async (one: Workflow, letter = LETTER): Promise<string[]> => {
  const { findings } = await backend.preflight(
    one,
    { kind: 'person', inputs: { letter } },
    false,
  );
  return findings.filter(({ kind }) => kind === 'privacy').map(({ code }) => code);
};

beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  await backend.saveKey('Test', 'invented', ['api.anthropic.com']);
  await backend.saveAgentProfile(ai('cloud'));
  await backend.saveAgentProfile(here);
});

describe('private mode without the app', () => {
  it('shows the text with stand-ins, and the words only when asked', async () => {
    const inputs = { letter: LETTER };
    const shown = await backend.previewAiText(workflow('cloud', 'hide'), 'write', inputs);
    expect(shown.text).toBe('Answer: From: Person 1\nPlease pay IBAN 1 to me.');
    expect(shown.hidden).toEqual({ person: 1, iban: 1 });
    expect(shown.to).toMatchObject({ name: 'Anthropic', here: false });
    expect(
      await backend.previewHiddenValues(workflow('cloud', 'hide'), 'write', inputs),
    ).toEqual([
      { kind: 'person', label: 'Person 1', value: 'Jan Peeters' },
      { kind: 'iban', label: 'IBAN 1', value: 'BE71 0961 2345 6769' },
    ]);
    const open = await backend.previewAiText(workflow(), 'write', {});
    expect(open.text).toBe('Answer: (the value of “Letter”)');
    const local = await backend.previewAiText(workflow('here', 'hide'), 'write', inputs);
    expect(local.text).toContain('Jan Peeters');
  });

  it('never takes two addresses of computers for one', async () => {
    // Without its dots, 10.1.23.4 reads like 10.12.3.4.
    const letter = 'From 10.1.23.4 to 10.12.3.4, 2001:db8:0:0:0:0:0:1 or 2001:DB8::1';
    const inputs = { letter };
    const shown = await backend.previewAiText(workflow('cloud', 'hide'), 'write', inputs);
    expect(shown.text).toBe(
      'Answer: From IP address 1 to IP address 2, IP address 3 or IP address 3',
    );
    // A browser reads 010 as 8.
    const zero = { letter: '10.0.0.010, 10.0.0.8, 10.0.0.10 and 10.0.0.010' };
    const other = await backend.previewAiText(workflow('cloud', 'hide'), 'write', zero);
    expect(other.text).toBe(
      'Answer: IP address 1, IP address 2, IP address 3 and IP address 1',
    );
  });

  it('refuses a run whose texts would leave, and names the step', async () => {
    await backend.saveWorkflow(workflow('cloud', 'local'));
    await expect(backend.runWorkflow('w', { letter: LETTER })).rejects.toThrow(
      /Write.*outside this computer/,
    );
    expect(await codes(workflow('cloud', 'local'))).toEqual([
      'local-ai-outside',
      'private-choice',
    ]);
    expect(await codes(workflow('here', 'local'))).toEqual(['private-choice']);
  });

  it('follows the choice for all, and keeps what a step really got', async () => {
    await backend.savePrivacyDefault({ mayLeave: 'hide' });
    expect(await backend.privacySettings()).toEqual({
      forAll: { mayLeave: 'hide' },
      words: 0,
    });
    await backend.saveWorkflow(workflow());
    const { runId } = await backend.runWorkflow('w', { letter: LETTER });
    await vi.waitFor(
      async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
      5000,
    );
    const row = (await backend.getRunResults(runId)).find((r) => r.nodeId === 'write');
    if (row === undefined) throw new Error('There is no result.');
    expect(toldOf(resultMetadata(row))).toMatchObject({
      mayLeave: 'hide',
      to: 'Anthropic',
      hidden: { person: 1, iban: 1 },
    });
    const [sent] = await backend.sentToAi(runId, row.id);
    expect(sent?.text).toContain('From: Person 1');
    expect(sent?.text).not.toContain('Peeters');
    expect(await backend.hiddenFromAi(runId, row.id)).toHaveLength(2);
  });

  it('offers to hide bank accounts once, and not to somebody who chose', async () => {
    expect(await codes(workflow())).toEqual(['private-offer']);
    expect(await codes(workflow(), 'From: Jan Peeters\nHello')).toEqual([]);
    expect(await codes(workflow('here'))).toEqual([]);
    expect(await codes(workflow('cloud', 'everything'))).toEqual([]);
    expect(await codes(workflow('cloud', 'hide'))).toEqual(['private-choice']);
  });

  it('tidies the own words, and hides them in any case', async () => {
    expect(
      await backend.saveOwnHiddenWords(['  Blue   Falcon ', '', 'blue falcon']),
    ).toEqual(['Blue Falcon']);
    expect((await backend.privacySettings()).words).toBe(1);
    await expect(backend.saveOwnHiddenWords(['a'])).rejects.toThrow('too short');
    const shown = await backend.previewAiText(workflow('cloud', 'hide'), 'write', {
      letter: 'About BLUE FALCON.',
    });
    expect(shown.text).toBe('Answer: About Hidden word 1.');
  });
});
