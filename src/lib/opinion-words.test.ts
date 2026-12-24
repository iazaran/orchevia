import { describe, expect, it } from 'vitest';
import { createDefaultProfile, type AgentProfile } from './agents';
import { nobodyElse, possibleCheckers } from './checker-choice';
import {
  opinionLine,
  opinionNotes,
  partLabel,
  pointState,
  quoteState,
} from './opinion-words';
import { EVERYTHING } from './private-mode';
import type { Checker, OpinionPoint, Opinions } from './second-opinion';

const by = (id: string, more: Partial<Checker> = {}): Checker => ({
  id,
  name: id.toUpperCase(),
  state: 'checked',
  ...more,
});
const point = (id: string, more: Partial<OpinionPoint> = {}): OpinionPoint => ({
  by: id,
  says: 'agrees',
  words: '140 euros',
  quote: 'Double room: 140 euros',
  from: 'Price list',
  inAnswer: true,
  ...more,
});
const against = (id: string, more: Partial<OpinionPoint> = {}): OpinionPoint =>
  point(id, { says: 'disagrees', end: 'open', ...more });
const said = (
  checkers: Checker[],
  points: OpinionPoint[],
  more: Partial<Opinions> = {},
): Opinions => ({ writer: 'Writer', by: checkers, points, ...more });
const line = (opinions: Opinions): string => opinionLine(opinions).text;

describe('what a person reads about a second opinion', () => {
  it('names who found nothing wrong, and never says that the answer is right', () => {
    const two = said([by('a'), by('b')], [point('a'), point('b')]);
    expect(opinionLine(two)).toEqual({
      text: '2 other AIs found nothing wrong: A and B.',
      tone: 'ok',
    });
    expect(line(said([by('a')], [point('a')]))).toBe(
      '1 other AI found nothing wrong: A.',
    );
    expect(line(two)).not.toMatch(/right|true|correct|verified/i);
  });

  it('does not let a majority hide the one that disagrees', () => {
    const three = said(
      [by('a'), by('b'), by('c')],
      [point('a'), point('b'), against('c')],
    );
    expect(opinionLine(three)).toEqual({
      text: 'C disagrees with this answer.',
      tone: 'warn',
    });
  });

  it('counts nobody who did not check, and says why', () => {
    const opinions = said(
      [
        by('a'),
        by('b', { state: 'wrongForm' }),
        by('c', { state: 'noAnswer', problem: 'No credits left.' }),
      ],
      [point('a')],
    );
    expect(opinionLine(opinions)).toEqual({
      text: '1 other AI found nothing wrong: A.',
      tone: 'warn',
    });
    expect(opinionNotes(opinions)).toEqual([
      'B did not check the answer: it answered in the wrong form.',
      'C did not check the answer: it said nothing. No credits left.',
    ]);
    for (const state of ['noEvidence', 'partly', 'wrongForm', 'noAnswer'] as const)
      expect(line(said([by('a', { state })], []))).toBe(
        'No other AI checked this answer.',
      );
  });

  it('keeps a disagreement without evidence apart', () => {
    const doubt = point('a', { says: 'disagrees', from: undefined } as never);
    expect(line(said([by('a')], [point('a'), doubt]))).toBe(
      'A disagrees, but without evidence.',
    );
    expect(line(said([by('a'), by('b')], [doubt, { ...doubt, by: 'b' }]))).toBe(
      'A and B disagree, but without evidence.',
    );
    expect(pointState(doubt).words).toBe('Without evidence');
    expect(quoteState(doubt)).toEqual({
      words: 'Orchevia did not find this quote in the texts.',
      found: false,
    });
    expect(quoteState({ ...doubt, inAnswer: false }).words).toBe(
      'These words are not in the answer.',
    );
  });

  it('says what became of a disagreement, and who decided', () => {
    const settled = [against('a', { end: 'corrected' })];
    expect(line(said([by('a')], settled, { corrected: true }))).toBe(
      'The first AI corrected its answer, and A found nothing wrong with it any more.',
    );
    expect(line(said([by('a')], [against('a', { end: 'withdrawn' })]))).toBe(
      'A disagreed at first and took it back.',
    );
    const decided = said([by('a')], [against('a')], { decided: { chosen: 'keep' } });
    expect(line(decided)).toBe(
      'A disagrees with this answer. You kept the answer as it was.',
    );
    // Others read a copy.
    expect(opinionLine(decided, true).text).toBe(
      'A disagrees with this answer. A person kept the answer as it was.',
    );
  });

  it('says when AIs are not independent', () => {
    expect(
      opinionNotes(
        said(
          [
            by('a', { same: 'ai' }),
            by('b', { same: 'provider' }),
            by('c', { same: 'model', sameAs: 'B' }),
          ],
          [],
        ),
      ),
    ).toEqual([
      'A is the same AI as the AI that writes the answer. It can make the same mistakes.',
      'B comes from the same provider as the AI that writes the answer. It can make the same mistakes.',
      'C uses the same model as B. It can make the same mistakes.',
    ]);
  });

  it('names each part of a check in a run', () => {
    expect(partLabel('answer', '').label).toBe('First answer');
    expect(partLabel('reply', '', 1).label).toBe('Reply to a disagreement');
    expect(partLabel('opinion', 'A', 0).purpose).toBe(
      'A checks the answer, without hearing the others',
    );
    expect(partLabel('opinion', 'A', 1).purpose).toBe('A looks at its open points again');
  });
});

describe('which AI can check an answer', () => {
  const ai = (
    id: string,
    adapter: AgentProfile['adapter'],
    more: Partial<AgentProfile> = {},
  ): AgentProfile => ({ ...createDefaultProfile(adapter), id, name: id, ...more });
  const tools = (['claude', 'codex'] as const).map((id) => ({
    id,
    displayName: id,
    installed: true,
  }));
  const writer = ai('writer', 'claude', { model: 'opus' });
  const same = ai('same', 'claude', { model: 'opus' });
  const near = ai('near', 'claude', { model: 'haiku' });
  const other = ai('other', 'codex');
  const all = [writer, same, near, other];
  const ids = (found: AgentProfile[]): string[] => found.map(({ id }) => id);

  it('puts the one of another provider first and the same AI last', () => {
    expect(ids(possibleCheckers(writer, [], all, tools, EVERYTHING))).toEqual([
      'other',
      'near',
      'same',
      'writer',
    ]);
    // The second one should not be like the first one either.
    expect(
      ids(
        possibleCheckers(
          writer,
          ['other'],
          [...all, ai('x', 'codex')],
          tools,
          EVERYTHING,
        ),
      )[0],
    ).toBe('near');
  });

  it('leaves out what is not there, cannot be held to reading or may not get it', () => {
    const without = tools.map((tool) => ({ ...tool, installed: tool.id === 'claude' }));
    expect(ids(possibleCheckers(writer, [], all, without, EVERYTHING))).not.toContain(
      'other',
    );
    const script = ai('script', 'custom', { executable: 'my-ai' });
    expect(possibleCheckers(writer, [], [script], tools, EVERYTHING)).toEqual([]);
    expect(possibleCheckers(writer, [], all, tools, { mayLeave: 'local' })).toEqual([]);
  });

  it('says in one sentence what is missing', () => {
    expect(nobodyElse(writer, [writer])).toContain('you need a second AI');
    expect(nobodyElse(writer, [writer, near])).toBeNull();
  });
});
