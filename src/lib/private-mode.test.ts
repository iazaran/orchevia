import { describe, expect, it } from 'vitest';
import shared from '../test/private-mode.json';
import type { AgentProfile } from './agents';
import type { McpServerConfig } from './integrations';
import {
  checkerConflict,
  conflictOf,
  conflictsIn,
  hiddenLine,
  keepChoice,
  ownPrivacy,
  providerOf,
  privacyBelow,
  stricter,
  tidy,
  withPrivacy,
  type Privacy,
} from './private-mode';
import { createEmptyWorkflow, type Workflow, type WorkflowNode } from './workflow';

const profile = (value: object): AgentProfile =>
  ({ extraArgs: [], ...value }) as unknown as AgentProfile;

describe('where an AI works', () => {
  it.each(shared.providers)('knows it for $profile.name', (one) => {
    expect(providerOf(profile(one.profile))).toEqual(one.to);
  });
});

describe('what a step may not do', () => {
  it.each(shared.steps)('says the same as the engine: $name', (one) => {
    const node = {
      position: { x: 0, y: 0 },
      ...one.step,
    } as unknown as WorkflowNode;
    const ai = 'profile' in one ? profile(one.profile) : undefined;
    const server =
      'server' in one ? (one.server as unknown as McpServerConfig) : undefined;
    for (const mayLeave of ['everything', 'hide', 'local'] as const)
      expect(conflictOf({ mayLeave }, node, ai, server)).toEqual(
        (one as Record<string, unknown>)[mayLeave] ?? null,
      );
  });

  it.each(shared.checkers)('refuses the same AIs that check an answer: $name', (one) => {
    for (const mayLeave of ['everything', 'hide', 'local'] as const)
      expect(checkerConflict({ mayLeave }, profile(one.profile))).toEqual(
        (one as Record<string, unknown>)[mayLeave] ?? null,
      );
  });

  it('names the step whose answer goes outside to be checked', () => {
    const here = profile({
      id: 'here',
      name: 'Here',
      adapter: 'direct',
      model: 'tiny',
      connection: { service: 'ollama' },
    });
    const claude = profile({ id: 'c', name: 'Claude', adapter: 'claude' });
    const workflow = createEmptyWorkflow('Mail');
    workflow.nodes = [
      {
        id: 'a',
        type: 'agent',
        position: { x: 0, y: 0 },
        config: { agentProfileId: 'here', prompt: 'x', secondOpinion: { by: ['c'] } },
      },
    ];
    const known = { profiles: [here, claude] };
    expect(conflictsIn({ mayLeave: 'everything' }, workflow, known)).toEqual([]);
    for (const mayLeave of ['hide', 'local'] as const)
      expect(
        conflictsIn({ mayLeave }, workflow, known).map(({ conflict }) => conflict.code),
      ).toEqual([mayLeave === 'hide' ? 'private-opens-files' : 'local-ai-outside']);
    expect(conflictsIn({ mayLeave: 'hide', openFiles: true }, workflow, known)).toEqual(
      [],
    );
  });

  it('lets a program that opens files work when the person allowed it', () => {
    const node = {
      id: 'a',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: {},
    } as WorkflowNode;
    const claude = profile({ id: 'c', name: 'Claude', adapter: 'claude' });
    expect(conflictOf({ mayLeave: 'hide' }, node, claude)?.code).toBe(
      'private-opens-files',
    );
    expect(conflictOf({ mayLeave: 'hide', openFiles: true }, node, claude)).toBeNull();
  });
});

describe('the choice', () => {
  it('counts the stricter one of two', () => {
    const open: Privacy = {
      mayLeave: 'hide',
      shown: ['mail', 'phone'],
      openFiles: true,
    };
    expect(stricter({ mayLeave: 'everything' }, open)).toBe(open);
    expect(stricter(open, { mayLeave: 'hide', shown: ['phone', 'iban'] })).toEqual({
      mayLeave: 'hide',
      shown: ['phone'],
    });
    expect(tidy({ mayLeave: 'local', shown: ['mail'], openFiles: true })).toEqual({
      mayLeave: 'local',
    });
  });

  it('counts for all that a workflow runs, also further down', () => {
    const one = (id: string, mayLeave: Privacy['mayLeave'], runs?: string): Workflow => ({
      ...withPrivacy(createEmptyWorkflow(id), { mayLeave }),
      id,
      nodes:
        runs === undefined
          ? []
          : [
              {
                id: 'run',
                type: 'workflow',
                position: { x: 0, y: 0 },
                config: { workflowId: runs },
              },
            ],
    });
    // The first one is read before the strict one above it is known.
    const below = [
      one('last', 'everything'),
      one('middle', 'everything', 'last'),
      one('strict', 'local', 'middle'),
      one('beside', 'hide', 'strict'),
    ];
    const chosen = privacyBelow({ mayLeave: 'everything' }, below, {
      mayLeave: 'everything',
    });
    const words = below.map(({ id }) => chosen.get(id)?.mayLeave);
    expect(words).toEqual(['local', 'local', 'local', 'hide']);
  });

  it('is in the limits of a workflow, and leaves no empty ones', () => {
    const workflow = createEmptyWorkflow('Guests');
    const chosen = withPrivacy(workflow, { mayLeave: 'local' });
    expect(chosen.limits).toEqual({ privacy: { mayLeave: 'local' } });
    expect(withPrivacy(chosen, undefined).limits).toBeUndefined();
    const limited = { ...chosen, limits: { ...chosen.limits, maxAgentAttempts: 3 } };
    expect(withPrivacy(limited, undefined).limits).toEqual({ maxAgentAttempts: 3 });
  });

  it('can only be made stricter by a file or a draft', () => {
    const workflow = createEmptyWorkflow('Guests');
    const kept = (chosen?: Privacy, before?: Privacy): Privacy | undefined =>
      ownPrivacy(
        keepChoice(
          withPrivacy(workflow, chosen),
          before && withPrivacy(workflow, before),
        ),
      );
    expect(kept({ mayLeave: 'everything' })).toBeUndefined();
    expect(kept({ mayLeave: 'hide', shown: ['mail'], openFiles: true })).toEqual({
      mayLeave: 'hide',
    });
    expect(kept(undefined, { mayLeave: 'local' })).toEqual({ mayLeave: 'local' });
    expect(kept({ mayLeave: 'everything' }, { mayLeave: 'hide' })).toEqual({
      mayLeave: 'hide',
    });
  });

  it('counts what was hidden in words', () => {
    expect(hiddenLine({ iban: 1, person: 2 })).toBe('Person: 2, IBAN: 1');
  });
});
