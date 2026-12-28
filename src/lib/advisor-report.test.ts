import { beforeEach, expect, it } from 'vitest';
import type { AdvisorState } from './advisor';
import { advisorReport } from './advisor-report';
import { monthText, totalText } from './advisor-text';
import { __setMockBackendForTests } from './backend';
import { setLanguage } from './language';

let backend: ReturnType<typeof __setMockBackendForTests>;
let state: AdvisorState;
const NOW = '2026-12-24T10:00:00Z';
const PRIVATE = [
  'Mill',
  'Question about booking',
  'Application as cook',
  'Phone',
  'Orders',
];

beforeEach(async () => {
  backend = __setMockBackendForTests();
  await backend.lookWithAdvisor({ source: 'folder', path: '/home/demo/Documents' }, true);
  await backend.lookWithAdvisor(
    {
      source: 'mail',
      mailbox: { host: 'imap.example.com', user: 'me@example.com', key: 'mail' },
      sent: 'Sent',
    },
    true,
  );
  await backend.lookWithAdvisor(
    {
      source: 'process',
      title: 'Orders',
      steps: [
        { text: 'Copy the total', by: 'rule' },
        { text: 'Call Lina', by: 'person', why: 'people' },
      ],
    },
    true,
  );
  state = await backend.getAdvice();
});

it('holds no name, subject, step or place unless the person wants them', () => {
  const report = advisorReport(state, false, NOW);
  for (const word of [
    ...PRIVATE,
    'Copy the total',
    'Call Lina',
    'me@example.com',
    '/home/',
  ])
    expect(report).not.toContain(word);
  expect(report).toContain('about invoices');
  expect(report).toContain('Step 2: a person does this.');

  const named = advisorReport(state, true, NOW);
  for (const word of ['Mill', 'Question about booking', 'Copy the total'])
    expect(named).toContain(word);
  // Where it looked and the single files are in neither.
  for (const word of ['me@example.com', '/home/', 'imap.example.com'])
    expect(named).not.toContain(word);
});

it('says what is assumed, and that nobody promises it', () => {
  const report = advisorReport(state, false, NOW);
  expect(report).toContain('Nobody promises them.');
  expect(report).toContain('## The assumptions');
  expect(report).toContain('It is no advice about law, tax or staff.');
  // A result that is better left alone is shown as one.
  expect(report).toContain('## Leave this as it is');
  expect(report).toContain('What an AI would cost for it is not known.');
  expect(report).not.toMatch(/undefined|NaN|\[object/);
});

it('is the same for the same answers', () => {
  expect(advisorReport(state, true, NOW)).toBe(advisorReport(state, true, NOW));
});

it('never calls a loss a saving', () => {
  const month = (low: number, high: number): string | undefined =>
    monthText({ low, high });
  expect(month(40, 100)).toBe('It could save 40 minutes to 1.7 hours a month.');
  expect(month(-19, 73)).toContain('or cost you up to 19 minutes more');
  expect(month(-30, -5)).not.toMatch(/save/);
  expect(totalText({ low: -19, high: 73 }, 1)).toContain(
    'There may also be nothing to save.',
  );
  expect(totalText({ low: 40, high: 73 }, 2)).not.toContain('nothing');
});

it('writes its numbers as the language does', async () => {
  const review = { low: 150, high: 200 };
  const own = { ...state, numbers: { ...state.numbers, review } };
  const line = (): string | undefined =>
    advisorReport(own, false, NOW)
      .split('\n')
      .find((one) => one.includes('Looking at one result'));
  expect(line()).toContain('takes 1.5 to 2 minutes');
  await setLanguage('de');
  try {
    expect(line()).toContain('takes 1,5 to 2 minutes');
  } finally {
    await setLanguage('en');
  }
});
