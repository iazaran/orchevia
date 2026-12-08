import { expect, it } from 'vitest';
import { helperAdapter } from './MissingHelpers';

it('runs new helpers on an installed CLI a helper already uses', () => {
  const profiles = [{ adapter: 'custom' as const }, { adapter: 'codex' as const }];
  expect(helperAdapter(profiles, ['claude', 'codex'])).toBe('codex');
});

it('never picks a Custom CLI and falls back in order', () => {
  // Nothing used is installed: the first installed CLI.
  expect(helperAdapter([{ adapter: 'codex' }], ['gemini'])).toBe('gemini');
  // Nothing installed: a CLI a helper uses, skipping Custom.
  expect(helperAdapter([{ adapter: 'custom' }, { adapter: 'codex' }], [])).toBe('codex');
  // Nothing at all: Claude Code.
  expect(helperAdapter([{ adapter: 'custom' }], [])).toBe('claude');
});
