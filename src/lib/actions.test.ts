import { expect, it } from 'vitest';
import { kindWords } from './actions';

it('says that a push is a push, and not a pull request', () => {
  const kind = 'pullRequest';
  expect(kindWords({ kind, target: 'Branch fix of acme/shop' })).toBe('Push');
  expect(kindWords({ kind, target: 'acme/shop, fix into main' })).toBe('Pull request');
  expect(kindWords({ kind, target: 'Pull request 42 of acme/shop' })).toBe(
    'Pull request',
  );
  expect(kindWords({ kind: 'job', target: 'Branch fix of acme/shop' })).toBe(
    'GitHub job',
  );
});
