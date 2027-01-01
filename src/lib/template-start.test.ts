import { expect, it } from 'vitest';
import cases from '../test/template-start.json';
import { builtinTemplates, importTemplateDocument } from './templates';
import { askedWith, startIntent, startText, type TemplateStart } from './template-start';
import type { WorkflowTemplate } from './generation';

const find = (id: string): WorkflowTemplate => {
  const template = builtinTemplates().find((one) => one.id === id);
  if (template === undefined) throw new Error(id);
  return template;
};

it('takes the same starts as the desktop app', () => {
  const template = find('website-check');
  for (const { start, ok } of cases) {
    const read = (): unknown =>
      importTemplateDocument(JSON.stringify({ ...template, start }), []).start;
    if (ok) expect(read, JSON.stringify(start)).not.toThrow();
    else expect(read, JSON.stringify(start)).toThrow();
  }
  const { start } = importTemplateDocument(JSON.stringify(template), []);
  expect(start).toEqual(template.start);
});

it('says how each everyday template starts', () => {
  const texts = builtinTemplates()
    .filter((one) => one.start !== undefined)
    .map((one) => [one.id, startText(one.start as TemplateStart)]);
  expect(Object.fromEntries(texts)).toEqual({
    'answer-messages': 'When a message arrives',
    'requests-from-messages': 'When a message arrives',
    'reply-when-closed': 'When a message arrives',
    'morning-news': 'Every weekday at 8:00 AM',
    'mail-replies': 'When a mail arrives',
    'mail-invoices': 'When a mail arrives',
    'page-watch': 'When a page changes',
    'entry-notes': 'When a site has something new',
    'article-posts': 'When a site has something new',
    'guest-welcome': 'When a mail arrives',
    'folder-table': 'When a file arrives',
    'new-files': 'When a file arrives',
    'new-headlines': 'When a site has something new',
    'website-check': 'Every 15 minutes',
    'invoice-check': 'When a file arrives',
    'payment-reminders': 'Every Monday at 8:00 AM',
    'ends-soon': 'Every Monday at 8:00 AM',
    arrivals: 'Every day at 5:00 PM',
    'request-table': 'When a mail arrives',
    'open-answers': 'Every weekday at 7:00 AM',
    'request-sorter': 'When a mail arrives',
    'open-questions': 'Every Monday at 8:00 AM',
    'delivery-notes': 'When a file arrives',
    'late-deliveries': 'Every weekday at 7:00 AM',
    'low-stock': 'Every weekday at 7:00 AM',
    'application-table': 'When a mail arrives',
  });
});

it('asks only for what the start does not bring, and opens its form', () => {
  const page = find('page-watch');
  const asked = askedWith(page.start, page.workflow.inputs ?? []);
  expect(asked.map(({ name }) => name)).toEqual(['wish']);
  expect(askedWith(undefined, page.workflow.inputs ?? [])).toHaveLength(3);
  // Outlook fills in the mail and its mailbox, so nobody is asked for them.
  const replies = find('mail-replies');
  expect(
    askedWith(replies.start, replies.workflow.inputs ?? []).map(({ name }) => name),
  ).toEqual(['about', 'files']);
  const invoices = find('mail-invoices');
  const open = (template: WorkflowTemplate): unknown =>
    startIntent(
      template.start as TemplateStart,
      { id: 'wf', name: template.name },
      '/home/ana/Invoices',
    );
  expect(open(invoices)).toMatchObject({
    kind: 'watcher',
    workflowId: 'wf',
    preset: { kind: 'newMail', repoDir: '/home/ana/Invoices' },
  });
  expect(open(find('morning-news'))).toMatchObject({
    kind: 'schedule',
    schedule: { name: 'Morning News Brief', trusted: false, timezone: 'local' },
  });
});
