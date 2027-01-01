import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultProfile, MODEL_PRESETS, type AgentProfile } from './agents';
import { AI_SERVICES } from './ai-services';
import {
  closedEnds,
  closeEnd,
  endDay,
  endingModels,
  MODEL_ENDS,
  modelEnd,
} from './model-ends';

/** Noon here, so that no time zone moves the day. */
const on = (day: string): number => new Date(`${day}T12:00:00`).getTime();
const claude = (model?: string): AgentProfile => ({
  ...createDefaultProfile('claude'),
  name: 'Writer',
  model,
});
const service = (id: string, model: string): AgentProfile => ({
  ...createDefaultProfile('direct'),
  model,
  connection: { service: id, key: 'mine' },
});
const TODAY = on('2027-01-01');

describe('which model ends', () => {
  it('knows the other names and a snapshot that ended before the rest', () => {
    expect(modelEnd(service('mistral', 'codestral-latest'), TODAY)).toMatchObject({
      ends: '2026-12-31',
      daysLeft: -1,
    });
    expect(modelEnd(service('openai', 'gpt-4o-2024-05-13'), TODAY)?.ends).toBe(
      '2026-10-23',
    );
    expect(modelEnd(service('openai', 'gpt-4o'), TODAY)?.ends).toBe('2027-01-14');
  });

  it('knows a model with and without its date, and the size behind it', () => {
    for (const model of [
      'claude-opus-4-5',
      'claude-opus-4-5-20251101',
      ' Claude-Opus-4-5 ',
      'claude-opus-4-5[1m]',
    ])
      expect(modelEnd(claude(model), TODAY)).toMatchObject({
        name: 'Claude Opus 4.5',
        ends: '2027-01-22',
        daysLeft: 21,
        next: 'claude-opus-5-6',
      });
  });

  it.each([
    'claude-opus-4-50',
    'claude-opus-4-5-20991231',
    'claude-opus-4-6',
    'my-claude-opus-4-5',
    'us.anthropic.claude-opus-4-5-20251101-v1:0',
    'claude-opus-4-5@20251101',
    'opus',
    'sonnet',
    'default',
    '',
    undefined,
  ])('says nothing about %s', (model) => {
    expect(modelEnd(claude(model), TODAY)).toBeNull();
  });

  it('counts a date only where the maker says it', () => {
    expect(modelEnd(service('openai', 'gpt-4o'), TODAY)?.ends).toBe('2027-01-14');
    expect(modelEnd(service('anthropic', 'claude-opus-4-5'), TODAY)).not.toBeNull();
    // A reseller has dates of its own, and so has Codex with a ChatGPT plan.
    for (const other of ['openrouter', 'vercel', 'other', 'ollama'])
      for (const model of ['gpt-4o', 'openai/gpt-4o', 'claude-opus-4-5'])
        expect(modelEnd(service(other, model), TODAY)).toBeNull();
    const april = on('2027-04-01');
    expect(modelEnd(service('openai', 'gpt-5.3-codex'), april)).not.toBeNull();
    const codex = { ...createDefaultProfile('codex'), model: 'gpt-5.3-codex' };
    expect(modelEnd(codex, april)).toBeNull();
    const custom = { ...createDefaultProfile('custom'), model: 'claude-opus-4-5' };
    expect(modelEnd(custom, TODAY)).toBeNull();
  });

  it('keeps the provider that OpenCode writes before a model', () => {
    const openCode = (model: string): AgentProfile => ({
      ...createDefaultProfile('opencode'),
      model,
    });
    expect(modelEnd(openCode('anthropic/claude-opus-4-5'), TODAY)?.next).toBe(
      'anthropic/claude-opus-5-6',
    );
    expect(modelEnd(openCode('openrouter/claude-opus-4-5'), TODAY)).toBeNull();
    expect(modelEnd(openCode('claude-opus-4-5'), TODAY)).toBeNull();
  });
});

it('speaks from 60 days before the end, on the day itself and after it', () => {
  const left = (day: string): number | undefined =>
    modelEnd(claude('claude-opus-4-5'), on(day))?.daysLeft;
  expect(left('2026-11-22')).toBeUndefined();
  expect(left('2026-11-23')).toBe(60);
  expect(left('2027-01-22')).toBe(0);
  expect(left('2027-01-23')).toBe(-1);
  // The day counts, not the hour.
  const late = new Date('2027-01-22T23:59:00').getTime();
  expect(modelEnd(claude('claude-opus-4-5'), late)?.daysLeft).toBe(0);
  expect(endDay({ ends: '2027-01-22' })).toBe('January 22, 2027');
});

it('puts the AIs with one model together, and what ends first at the top', () => {
  const list = endingModels(
    [
      claude('claude-opus-4-5'),
      service('anthropic', 'claude-opus-4-5-20251101'),
      claude('opus'),
      service('openai', 'gpt-4o'),
      claude('claude-sonnet-4-5'),
    ],
    TODAY,
  );
  expect(list.map(({ name, profiles }) => [name, profiles.length])).toEqual([
    ['Claude Sonnet 4.5', 1],
    ['GPT-4o', 1],
    ['Claude Opus 4.5', 2],
  ]);
});

describe('a note that was closed', () => {
  beforeEach(() => localStorage.clear());
  const key = (day: string): string =>
    endingModels([claude('claude-opus-4-5')], on(day))[0]?.key ?? '';

  it('comes back once, when the day is over', () => {
    expect(closedEnds()).toEqual([]);
    closeEnd(key('2027-01-01'));
    expect(closedEnds()).toContain(key('2027-01-22'));
    expect(closedEnds()).not.toContain(key('2027-01-23'));
    closeEnd(key('2027-01-23'));
    expect(closedEnds()).toContain(key('2027-05-01'));
  });

  it('survives a broken list', () => {
    localStorage.setItem('orchevia.modelEnds.closed.v1', '{"no');
    expect(closedEnds()).toEqual([]);
  });
});

describe('the list', () => {
  const all = MODEL_ENDS.flatMap(({ where, models }) =>
    models.flatMap((model) => where.map((place) => ({ place, ...model }))),
  );

  it('has real days, sources and one entry for each model', () => {
    for (const { source, read } of MODEL_ENDS) {
      expect(source).toMatch(/^https:\/\//);
      expect(read).toMatch(/^\d{4}-\d\d-\d\d$/);
    }
    for (const { ends, ids } of all) {
      expect(new Date(`${ends}T00:00:00Z`).toISOString().slice(0, 10)).toBe(ends);
      expect(ids.map((id) => id.toLowerCase())).toEqual(ids);
    }
    const names = all.flatMap(({ place, ids }) => ids.map((id) => `${place} ${id}`));
    expect(new Set(names).size).toBe(names.length);
  });

  it('never leads to a model that ends too, and Orchevia suggests none of them', () => {
    const ending = (place: string, id: string): boolean =>
      all.some((one) => one.place === place && one.ids.includes(id));
    for (const { place, next } of all)
      if (next !== undefined) expect([next, ending(place, next)]).toEqual([next, false]);
    for (const [adapter, models] of Object.entries(MODEL_PRESETS))
      for (const model of models)
        expect([model, ending(adapter, model)]).toEqual([model, false]);
    for (const { id, suggested = [] } of AI_SERVICES)
      for (const model of suggested)
        expect([model, ending(`direct:${id}`, model)]).toEqual([model, false]);
  });
});
