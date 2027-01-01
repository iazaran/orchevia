import { expect, it } from 'vitest';
import { builtinTemplates } from './templates';
import type { WorkflowTemplate } from './generation';
import {
  matchesTemplateSearch,
  TEMPLATE_DOMAINS,
  templateDomain,
  templateNeeds,
} from './template-domains';
import moreWords from './template-words.json';

it('puts every built-in in a domain shown on Home and Templates', () => {
  const byDomain = new Map<string, string[]>();
  for (const template of builtinTemplates()) {
    const domain = templateDomain(template.category);
    expect(domain, template.id).not.toBe('other');
    byDomain.set(domain, [...(byDomain.get(domain) ?? []), template.id]);
  }
  for (const domain of TEMPLATE_DOMAINS)
    expect(byDomain.get(domain.id)?.length ?? 0, domain.id).toBeGreaterThan(0);
  expect(byDomain.get('content')).toEqual([
    'blog-post',
    'launch-kit',
    'translate-document',
    'youtube-video-kit',
    'content-calendar',
    'write-after-questions',
    'quick-follow-up',
    'shift-handover',
  ]);
  expect(byDomain.get('business')).toEqual([
    'trip-itinerary',
    'weekly-briefing',
    'product-spec',
    'customer-replies',
    'training-plan',
    'payment-reminders',
    'payments-match',
    'ends-soon',
    'arrivals',
    'review-answers',
    'request-table',
    'price-quote',
    'open-answers',
    'request-sorter',
    'open-questions',
    'delivery-notes',
    'late-deliveries',
    'low-stock',
    'delay-message',
    'application-table',
    'interview-questions',
    'candidate-answers',
    'job-ad',
    'answer-messages',
    'requests-from-messages',
    'reply-when-closed',
  ]);
  expect(byDomain.get('media')).toEqual(['image-set', 'social-video-cuts']);
  expect(templateDomain('General')).toBe('other');
  expect(templateDomain(' Feature ')).toBe('software');
});

it('searches names, descriptions, kinds and inputs with every word', () => {
  const blog = builtinTemplates().find((t) => t.id === 'blog-post');
  if (blog === undefined) throw new Error('fixture');
  expect(matchesTemplateSearch(blog, '')).toBe(true);
  expect(matchesTemplateSearch(blog, 'BLOG social')).toBe(true);
  expect(matchesTemplateSearch(blog, 'marketing')).toBe(true);
  expect(matchesTemplateSearch(blog, 'tone')).toBe(true);
  expect(matchesTemplateSearch(blog, 'blog ffmpeg')).toBe(false);
});

it('finds a template by the other words that people use for its work', () => {
  const found = (query: string): string[] =>
    builtinTemplates()
      .filter((t) => matchesTemplateSearch(t, query))
      .map(({ id }) => id);
  for (const query of ['invoices folder', 'scan', 'scans', 'papers', 'scan my papers'])
    expect(found(query), query).toContain('folder-table');
  expect(found('Rechnungen')).toContain('mail-invoices');
  expect(found('vertalen')).toEqual(['translate-document']);
  expect(found('holiday')).toEqual(['trip-itinerary', 'reply-when-closed']);
  // Little words alone are still looked for, and every other word has to fit.
  expect(found('my').length).toBeLessThan(builtinTemplates().length);
  expect(found('scan holiday')).toEqual([]);
});

it('has other words only for templates that are there', () => {
  const ids = new Set(builtinTemplates().map(({ id }) => id));
  expect(Object.keys(moreWords).filter((id) => !ids.has(id))).toEqual([]);
});

it('names what a template needs and checks local tools against detection', () => {
  const find = (id: string): WorkflowTemplate => {
    const template = builtinTemplates().find((t) => t.id === id);
    if (template === undefined) throw new Error(id);
    return template;
  };
  const video = find('social-video-cuts');
  expect(templateNeeds(video, [])).toEqual([
    expect.objectContaining({ label: 'FFmpeg', ready: null }),
  ]);
  expect(
    templateNeeds(video, [{ id: 'ffmpeg', displayName: 'FFmpeg', installed: false }]),
  ).toEqual([expect.objectContaining({ label: 'FFmpeg', ready: false })]);
  expect(templateNeeds(find('research-report'), []).map((n) => n.label)).toEqual([
    'Web search',
  ]);
  expect(templateNeeds(find('web-page-brief'), []).map((n) => n.label)).toEqual([
    'App for your AI',
  ]);
  expect(templateNeeds(find('create-draft-pr'), []).map((n) => n.label)).toContain(
    'Git repository',
  );
  expect(templateNeeds(find('blog-post'), [])).toEqual([]);
  expect(
    templateNeeds(find('spreadsheet-insights'), [
      { id: 'python', displayName: 'Python', installed: true },
    ]),
  ).toEqual([expect.objectContaining({ label: 'Python', ready: true })]);
  // It only looks which tools are there.
  expect(templateNeeds(find('computer-check'), [])).toEqual([]);
  // Without Python the invoices still arrive, so nothing is missing.
  const python = { id: 'python', displayName: 'Python', installed: false };
  expect(templateNeeds(find('spreadsheet-insights'), [python])).toEqual([
    expect.objectContaining({ label: 'Python', ready: false }),
  ]);
  expect(templateNeeds(find('mail-invoices'), [python])).toEqual([
    expect.objectContaining({
      label: 'Python, only for Word files and e-books',
      ready: null,
    }),
  ]);
});
