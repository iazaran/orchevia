import { describe, expect, it } from 'vitest';
import marks from '../test/ai-marks.json';
import type { AgentProfile } from './agents';
import { aiMark } from './ai-mark';

describe('when an AI is another one', () => {
  const first = marks.profile as AgentProfile;

  it.each(marks.cases.map((one) => [one.name, one] as const))('%s', (_name, one) => {
    const now = { ...first, ...one.change } as AgentProfile;
    expect(aiMark(now).askedAi === aiMark(first).askedAi).toBe(one.same);
  });

  it('is the same one in whatever order its settings were noted', () => {
    const other = Object.fromEntries(Object.entries(first).reverse());
    expect(aiMark(other as unknown as AgentProfile)).toEqual(aiMark(first));
  });
});
