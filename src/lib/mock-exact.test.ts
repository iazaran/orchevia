import { expect, it } from 'vitest';
import type { ExactApproval } from './exact';
import { compareText, type TextCheck } from './fact-check';
import { mockDecide } from './mock-exact';

// Mirrors `a_reason_for_one_check_says_nothing_about_another_one` of the core.
const text = 'Dear Noor, check-in is at 10:00.';
const check = (nodeId: string): TextCheck => ({
  nodeId,
  step: nodeId,
  report: compareText(
    { about: '', rules: [], pass: [], sources: [{ name: 'Notes', text: 'Noor' }] },
    text,
  ),
});
const asked = (...checks: TextCheck[]): ExactApproval =>
  ({
    seen: 'now',
    actions: [
      { nodeId: 'send', step: 'Send', does: 'Send it', kind: 'message', text, checks },
    ],
  }) as unknown as ExactApproval;

it('takes a reason of an older page that does not say which check it is', () => {
  const [problem] = check('one').report.claims;
  const allow = { nodeId: 'send', key: problem?.key ?? '', note: 'She knows.' };
  const yes = { seen: 'now', edits: [], allow: [allow] };
  const { actions } = mockDecide(asked(check('one')), yes);
  expect(actions[0]?.checks?.[0]?.allowed).toMatchObject([{ note: 'She knows.' }]);
  // It cannot tell two checks apart, so nobody guesses which one it meant.
  const both = asked(check('one'), check('two'));
  expect(() => mockDecide(both, yes)).toThrow(/^Several checks stop “10:00”/);
  const each = ['one', 'two'].map((one) => ({ ...allow, check: one }));
  expect(mockDecide(both, { ...yes, allow: each }).decidedAt).toBeDefined();
  // One reason counts once.
  expect(() =>
    mockDecide(asked(check('one')), { ...yes, allow: [allow, allow] }),
  ).toThrow(/^You allowed something that this text does not say/);
});
