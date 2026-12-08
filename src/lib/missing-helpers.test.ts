import { describe, expect, it } from 'vitest';
import { createDefaultProfile, type AgentProfile } from './agents';
import { helperProfile, helpersNeeded } from './missing-helpers';

const simple = (nodes: Record<string, unknown>[]): string =>
  JSON.stringify({ version: 1, name: 'Old', nodes, edges: [] });

const profile = (name: string, role: string): AgentProfile => ({
  ...createDefaultProfile('claude'),
  id: `p-${role}`,
  name,
  role,
});

describe('helpers a workflow needs', () => {
  it('names a helper this computer lacks, on the CLI its name says when installed', () => {
    const text = simple([
      { key: 'a', type: 'agent', profileName: 'Codex — Analyst', config: {} },
    ]);
    expect(helpersNeeded(text, [], {}, 'claude', ['claude', 'codex'])).toEqual([
      { name: 'Codex — Analyst', role: 'analyst', adapter: 'codex' },
    ]);
    // Without Codex here, the helper runs on the CLI in use and says so.
    expect(helpersNeeded(text, [], {}, 'claude', ['claude'])).toEqual([
      { name: 'Claude Code — Analyst', role: 'analyst', adapter: 'claude' },
    ]);
    // A name that says no CLI keeps its name on the CLI in use.
    const plain = simple([
      { key: 'a', type: 'agent', profileName: 'Our analyst', role: 'analyst' },
    ]);
    expect(helpersNeeded(plain, [], {}, 'gemini', ['gemini'])).toEqual([
      { name: 'Our analyst', role: 'analyst', adapter: 'gemini' },
    ]);
  });

  it('needs nothing when the named helper exists or its role has one', () => {
    const text = simple([
      { key: 'a', type: 'agent', profileName: 'Claude Code — Analyst', config: {} },
    ]);
    expect(
      helpersNeeded(text, [profile('Claude Code — Analyst', 'x')], {}, 'claude'),
    ).toEqual([]);
    // Analyst falls back to the Maker: the role map already holds it.
    expect(helpersNeeded(text, [], { analyst: 'p-maker' }, 'claude')).toEqual([]);
  });

  it('makes one helper per role, named for the role when the step names none', () => {
    const text = simple([
      { key: 'a', type: 'agent', role: 'writer', config: {} },
      { key: 'b', type: 'agent', role: 'writer', config: {} },
      { key: 'c', type: 'agent', profileName: 'Mystery bot', config: {} },
      { key: 'd', type: 'command', config: {} },
    ]);
    expect(helpersNeeded(text, [], {}, 'gemini')).toEqual([
      { name: 'Gemini CLI — Writer', role: 'writer', adapter: 'gemini' },
    ]);
  });

  it('reads roles from Advanced JSON and ignores text that does not parse', () => {
    const advanced = JSON.stringify({
      schemaVersion: 1,
      nodes: [
        { id: 'a', type: 'agent', config: { agentRole: 'planning' } },
        { id: 'b', type: 'agent', config: { agentProfileId: 'p1', agentRole: 'writer' } },
      ],
      edges: [],
    });
    expect(helpersNeeded(advanced, [], {}, 'claude').map((h) => h.role)).toEqual([
      'planning',
    ]);
    expect(helpersNeeded('{ not json', [], {}, 'claude')).toEqual([]);
  });
});

describe('a needed helper as a profile', () => {
  it('keeps the name the workflow uses and the role', () => {
    const made = helperProfile(
      { name: 'Claude Code — Analyst', role: 'analyst', adapter: 'claude' },
      [],
    );
    expect(made.name).toBe('Claude Code — Analyst');
    expect(made.role).toBe('analyst');
    expect(made.adapter).toBe('claude');
  });

  it('never reads the same as a profile already here', () => {
    const made = helperProfile(
      { name: 'Claude Code — Analyst', role: 'analyst', adapter: 'claude' },
      [profile('Claude Code — Analyst', 'writer')],
    );
    expect(made.name).not.toBe('Claude Code — Analyst');
    expect(made.name.startsWith('Claude Code — Analyst')).toBe(true);
  });
});
