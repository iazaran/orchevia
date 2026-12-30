import { describe, expect, it } from 'vitest';
import { APP_CHOICES } from './app-choices';
import type { AppConnection } from './business-apps';
import { likelyActions, MOST_LIKELY } from './likely-actions';

const connection = (app: string): AppConnection => ({
  app,
  name: 'Our books',
  settings: {},
  personal: false,
  allowed: [],
});

describe('the actions that a request possibly means', () => {
  it('come from the words of the work, without the name of an app', () => {
    const found = likelyActions('Every Monday, list the unpaid invoices.', []);
    expect(found.length).toBeGreaterThan(3);
    expect(found.length).toBeLessThanOrEqual(MOST_LIKELY);
    expect(found).toContain('odoo/list-unpaid-invoices');
    for (const id of found) expect(APP_CHOICES.map((one) => one.id)).toContain(id);
  });

  it('are only those of a connected app when it has some', () => {
    const own = [connection('moneybird')];
    expect(likelyActions('List unpaid invoices', own)).toEqual([
      'moneybird/list-unpaid-invoices',
    ]);
    // The name of the connection is nowhere in what is sent.
    expect(likelyActions('List unpaid invoices', own).join(' ')).not.toContain('books');
  });

  it('come from every sentence, not only from the longest', () => {
    const found = likelyActions(
      'List unpaid invoices.\nThen add a row to my spreadsheet for each of them.',
      [],
    );
    expect(found).toContain('excel/add-row');
    expect(found).toContain('odoo/list-unpaid-invoices');
  });

  it('distinguishes listing requests from creating them', () => {
    expect(likelyActions('List open pull requests', [])).toContain('github/list-pulls');
    expect(likelyActions('Create a new merge request', [])).not.toContain(
      'gitlab/list-merges',
    );
  });

  it('are none for a request about something else', () => {
    expect(likelyActions('Sum up the news', [])).toEqual([]);
    expect(likelyActions('Fix the bug and open a pull request', [])).toEqual([]);
    expect(likelyActions('', [])).toEqual([]);
  });
});
