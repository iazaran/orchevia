import { describe, expect, it } from 'vitest';
import {
  AI_SUBSCRIPTIONS,
  EMPTY_PROFILE,
  WORK_APPS,
  WORK_ROLES,
  WORK_TOPICS,
  demoWorkSignals,
  guessProfile,
  notableTopics,
  parsePersonalProfile,
  profilesToCreate,
  rankRoles,
  recommendFor,
  roleTasks,
  serializePersonalProfile,
  topicShares,
  type WorkSignals,
} from './personal';
import {
  BUILTIN_ADAPTERS,
  CUSTOM_CLI_PRESETS,
  WELL_KNOWN_ROLES,
  createDefaultProfile,
  profileFromPreset,
} from './agents';
import { MCP_PRESETS } from './integrations';
import { isIconName } from '../components/Icon';
import catalog from './work-profiles.json';

function signals(hits: Record<string, number>, prompts = 100): WorkSignals {
  return {
    sources: [{ id: 'claude', name: 'Claude Code', found: true, items: prompts }],
    topics: WORK_TOPICS.map((t) => ({
      id: t.id,
      promptHits: hits[t.id] ?? 0,
      commandHits: 0,
    })),
    programs: [],
    prompts,
    commands: 0,
    projects: 1,
  };
}

describe('the work catalog', () => {
  it('names only things that exist', async () => {
    const { builtinTemplates } = await import('./templates');
    const templates = new Set([...builtinTemplates().map((t) => t.id)]);
    const topics = new Set(WORK_TOPICS.map((t) => t.id));
    for (const role of WORK_ROLES) {
      expect(isIconName(role.icon), role.id).toBe(true);
      for (const topic of Object.keys(role.topics)) expect(topics.has(topic)).toBe(true);
      for (const id of role.templates) expect(templates.has(id), id).toBe(true);
      for (const kind of role.profileRoles)
        expect(WELL_KNOWN_ROLES as readonly string[]).toContain(kind);
      expect(role.ideas.length).toBeGreaterThan(0);
      // Free tools need no account: no sign-in, no key.
      for (const id of role.mcp ?? [])
        expect(MCP_PRESETS.find((p) => p.id === id)?.auth, id).toBe('none');
    }
    for (const app of WORK_APPS) {
      expect(
        MCP_PRESETS.some((p) => p.id === app.mcp),
        app.id,
      ).toBe(true);
      for (const topic of app.topics) expect(topics.has(topic)).toBe(true);
    }
    for (const sub of AI_SUBSCRIPTIONS) {
      if (sub.adapter !== undefined)
        expect(BUILTIN_ADAPTERS as readonly string[]).toContain(sub.adapter);
      else expect(CUSTOM_CLI_PRESETS.some((p) => p.id === sub.preset)).toBe(true);
    }
  });

  it('keeps keywords lower case and unique per topic', () => {
    for (const topic of catalog.topics) {
      expect(topic.keywords.every((k) => k === k.toLowerCase())).toBe(true);
      expect(new Set(topic.keywords).size).toBe(topic.keywords.length);
    }
  });
});

describe('guessing the work', () => {
  it('weighs prompts over commands and caps shares at 1', () => {
    const shares = topicShares({
      ...signals({ video: 40 }),
      commands: 10,
      topics: [{ id: 'video', promptHits: 40, commandHits: 10 }],
    });
    expect(shares.get('video')).toBeCloseTo(0.75 * 0.4 + 0.25 * 1);
  });

  it('ranks a creator first for video and writing', () => {
    const ranked = rankRoles(signals({ video: 50, writing: 30, marketing: 20 }));
    expect(ranked[0]?.id).toBe('creator');
    expect(ranked.map((r) => r.score)).toEqual(
      [...ranked.map((r) => r.score)].sort((a, b) => b - a),
    );
    expect(ranked.some((r) => r.id === 'other')).toBe(false);
  });

  it('guesses nothing from too little history', () => {
    expect(guessProfile(signals({ video: 5 }, 6))).toEqual({ roles: [], tasks: [] });
  });

  it('guesses at most two kinds of work and the notable topics', () => {
    const guess = guessProfile(signals({ code: 60, review: 30, writing: 2 }));
    expect(guess.roles[0]).toBe('developer');
    expect(guess.roles.length).toBeLessThanOrEqual(2);
    expect(guess.tasks).toEqual(['code', 'review']);
    expect(notableTopics(signals({ code: 60, writing: 2 })).map((t) => t.id)).toEqual([
      'code',
    ]);
  });

  it('shows the demo counts only for what was chosen', () => {
    expect(demoWorkSignals({ aiHistory: false, shellHistory: false }).sources).toEqual(
      [],
    );
    const ai = demoWorkSignals({ aiHistory: true, shellHistory: false });
    expect(ai.commands).toBe(0);
    expect(ai.programs).toEqual([]);
    expect(guessProfile(ai).roles).toContain('creator');
  });
});

describe('the saved profile', () => {
  it('round-trips and drops what it does not know', () => {
    const profile = {
      roles: ['creator', 'travel', 'nope'],
      tasks: ['video', 'video', 'unknown'],
      apps: ['notion'],
      ideas: ['Make a weekly plan'],
    };
    expect(parsePersonalProfile(serializePersonalProfile(profile))).toEqual({
      roles: ['creator', 'travel'],
      tasks: ['video'],
      apps: ['notion'],
      ideas: ['Make a weekly plan'],
    });
    expect(parsePersonalProfile(null)).toBeNull();
    expect(parsePersonalProfile('not json')).toBeNull();
    expect(parsePersonalProfile('"text"')).toBeNull();
    expect(parsePersonalProfile('{"roles":["a","b","c","d","creator"]}')?.roles).toEqual([
      'creator',
    ]);
  });
});

describe('recommendations', () => {
  it('fits a YouTuber', () => {
    const recs = recommendFor({ ...EMPTY_PROFILE, roles: ['creator'], apps: ['notion'] });
    expect(recs.templates[0]).toBe('youtube-video-kit');
    expect(recs.profileRoles).toContain('designer');
    expect(recs.profileRoles.at(-1)).toBe('workflowGenerator');
    expect(recs.ideas.length).toBeGreaterThan(0);
    expect(recs.mcp).toEqual(['notion']);
    expect(recs.tools).toEqual(['youtube-transcript']);
  });

  it('interleaves two kinds of work and caps the lists', () => {
    const recs = recommendFor({ ...EMPTY_PROFILE, roles: ['travel', 'coach'] });
    expect(recs.templates.slice(0, 2)).toEqual(['trip-itinerary', 'training-plan']);
    expect(recs.templates.length).toBeLessThanOrEqual(8);
    expect(recs.ideas.length).toBeLessThanOrEqual(6);
    expect(new Set(recs.templates).size).toBe(recs.templates.length);
    // Flights, stays and weather for the trip; weather once for both.
    expect(recs.tools).toEqual(['kiwi', 'airbnb', 'open-meteo']);
  });

  it('brings in the kind of work a lone task is most about', () => {
    const recs = recommendFor({ ...EMPTY_PROFILE, tasks: ['travel'] });
    expect(recs.templates).toContain('trip-itinerary');
  });

  it('falls back to general work when nothing is chosen', () => {
    const other = WORK_ROLES.find((r) => r.id === 'other');
    expect(recommendFor(EMPTY_PROFILE).templates).toEqual(other?.templates);
  });

  it('lists the topics a kind of work is mostly about', () => {
    expect(roleTasks('developer')).toContain('code');
    expect(roleTasks('missing')).toEqual([]);
  });
});

describe('profiles to create', () => {
  it('fills only missing provider and role pairs, including a second Planner', () => {
    const existing = [
      { ...createDefaultProfile('claude'), name: 'My planner', role: 'planning' },
    ];
    const made = profilesToCreate(
      existing,
      ['claude', 'codex', 'gemini', 'codex'],
      ['planning', 'analyst', 'planning'],
    );
    expect(made.map((p) => p.name).sort()).toEqual([
      'Claude Code — Analyst',
      'Codex — Analyst',
      'Codex — Planner',
      'Gemini CLI — Analyst',
      'Gemini CLI — Planner',
    ]);
    expect(new Set(made.map((p) => p.id)).size).toBe(5);
  });

  it('uses the CLIs given and skips kinds already covered', () => {
    const existing = [{ ...createDefaultProfile('claude'), role: 'writer' }];
    const made = profilesToCreate(existing, ['claude'], ['writer', 'planning']);
    expect(made.map((p) => p.role)).toEqual(['planning']);
    expect(made.every((p) => p.adapter === 'claude')).toBe(true);
  });

  it('makes one profile per kind from a More-CLIs preset alone', () => {
    const copilot = CUSTOM_CLI_PRESETS.find((p) => p.id === 'copilot');
    if (copilot === undefined) throw new Error('needs the Copilot preset');
    const preset = profileFromPreset(copilot);
    const made = profilesToCreate([], [], ['planning', 'writer'], [preset]);
    expect(made.map((p) => [p.adapter, p.executable, p.role, p.name])).toEqual([
      ['custom', 'copilot', 'planning', 'GitHub Copilot CLI — Planner'],
      ['custom', 'copilot', 'writer', 'GitHub Copilot CLI — Writer'],
    ]);
    expect(new Set(made.map((p) => p.id)).size).toBe(2);
  });

  it('creates nothing without a choice and offers each catalog tool exactly once', () => {
    expect(profilesToCreate([], [], WELL_KNOWN_ROLES)).toEqual([]);
    expect(AI_SUBSCRIPTIONS.map((s) => s.adapter ?? s.preset).sort()).toEqual(
      [...BUILTIN_ADAPTERS, ...CUSTOM_CLI_PRESETS.map((p) => p.id)].sort(),
    );
    expect(new Set(AI_SUBSCRIPTIONS.map((s) => s.id)).size).toBe(AI_SUBSCRIPTIONS.length);
  });
});

describe('the saved setting', () => {
  it('accepts only an object of text lists (Rust validate_personal_setting)', async () => {
    const { validatePersonalSetting } = await import('./personal');
    expect(() =>
      validatePersonalSetting('{"roles":["creator"],"ideas":[]}'),
    ).not.toThrow();
    expect(() => validatePersonalSetting('{}')).not.toThrow();
    for (const bad of ['', '[]', '"text"', '{"roles":"creator"}', '{"tasks":[1]}'])
      expect(() => validatePersonalSetting(bad), bad).toThrow(
        'The work profile must be a JSON object of text lists.',
      );
  });
});

it('covers a preset role through a pinned alias without mixing unrelated tools', () => {
  const cursor = CUSTOM_CLI_PRESETS.find((p) => p.id === 'cursor');
  if (!cursor) throw new Error('needs Cursor preset');
  const preset = profileFromPreset(cursor);
  const saved = { ...preset, role: 'writer', executable: '/apps/Cursor-Agent.EXE' };
  expect(profilesToCreate([saved], [], ['writer'], [preset])).toEqual([]);
  expect(
    profilesToCreate([{ ...saved, executable: 'ollama' }], [], ['writer'], [preset]),
  ).toHaveLength(1);
});
