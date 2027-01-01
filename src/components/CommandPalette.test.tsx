import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CommandPalette } from './CommandPalette';
import * as dialogs from './ConfirmDialog';
import * as access from '../lib/backend';
import { APP_CHOICES } from '../lib/app-choices';
import { BUSINESS_APPS } from '../lib/business-apps';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';

beforeEach(() => {
  localStorage.clear();
  access.__setMockBackendForTests();
  Element.prototype.scrollIntoView = vi.fn();
  useAppStore.setState({
    view: 'runs',
    homeTask: '',
    pendingIntent: null,
    appsOpen: null,
  });
});
afterEach(() => {
  useAppStore.setState({ homeTask: '', pendingIntent: null });
});

it('brings the row that the arrow keys choose into view', () => {
  const shown: (string | null)[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    shown.push(this.getAttribute('aria-selected') === 'true' ? this.id : null);
  };
  render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
  const field = screen.getByRole('combobox');
  const rows = screen.getAllByRole('option');
  shown.length = 0;
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  expect(shown).toEqual([rows[1]?.id, rows[0]?.id, rows.at(-1)?.id]);
  // The rows moved under a mouse that rests: the choice of the keys stays.
  const third = rows[2] as HTMLElement;
  fireEvent.mouseMove(third, { screenX: 5, screenY: 5 });
  fireEvent.mouseMove(third, { screenX: 5, screenY: 5 });
  expect(rows.at(-1)).toHaveAttribute('aria-selected', 'true');
  fireEvent.mouseMove(third, { screenX: 5, screenY: 6 });
  expect(third).toHaveAttribute('aria-selected', 'true');
});

it('puts a typed task in the box of Home, where its AI is named first', () => {
  const close = vi.fn();
  render(<CommandPalette onClose={close} onOpenWizard={vi.fn()} />);
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: ' Answer the last mail of the guest ' },
  });
  fireEvent.click(
    screen.getByRole('option', {
      name: /Do it now: “Answer the last mail of the guest”/,
    }),
  );
  expect(close).toHaveBeenCalledOnce();
  expect(useAppStore.getState().homeTask).toBe('Answer the last mail of the guest');
  expect(useAppStore.getState().view).toBe('home');
  // Nothing starts from the search itself.
  expect(useAppStore.getState().pendingIntent).toBeNull();
});

it('asks before it replaces a text on Home that was not sent', async () => {
  useAppStore.setState({ homeTask: 'A long letter', homeFiles: ['/home/me/a.pdf'] });
  const ask = vi.spyOn(dialogs, 'confirmDialog');
  const choose = (): void => {
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Call Ana' } });
    fireEvent.click(screen.getByRole('option', { name: /Do it now: “Call Ana”/ }));
  };
  render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
  ask.mockResolvedValueOnce(false);
  choose();
  await waitFor(() => expect(ask).toHaveBeenCalledOnce());
  expect(ask.mock.calls[0]?.[0].message).toContain('“A long letter”');
  expect(useAppStore.getState()).toMatchObject({
    homeTask: 'A long letter',
    homeFiles: ['/home/me/a.pdf'],
    view: 'home',
  });
  ask.mockResolvedValueOnce(true);
  choose();
  await waitFor(() => expect(useAppStore.getState().homeTask).toBe('Call Ana'));
  expect(useAppStore.getState().homeFiles).toEqual([]);
});

it('drafts a workflow from the same text', () => {
  render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'Collect the news of my town' },
  });
  fireEvent.click(screen.getByRole('option', { name: /Build with AI/ }));
  expect(useAppStore.getState().pendingIntent).toMatchObject({
    kind: 'generate',
    goal: 'Collect the news of my town',
  });
  expect(useAppStore.getState().view).toBe('workflows');
});

const type = (value: string): void => {
  fireEvent.change(screen.getByRole('combobox'), { target: { value } });
};
const found = (): string[] =>
  screen
    .getAllByRole('option')
    .map((option) => option.querySelector('.palette-item-label')?.textContent ?? '');

describe('business apps', () => {
  it('finds each app by its name and each action by its title', () => {
    render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
    // Nobody asked for an app yet.
    expect(screen.queryByRole('option', { name: /Odoo/ })).toBeNull();
    for (const { name } of BUSINESS_APPS) {
      type(name);
      expect(found()[0], name).toBe(name);
    }
    for (const { title } of APP_CHOICES) {
      type(title);
      expect(found()[0], title).toBe(title);
    }
  });

  it('answers an everyday question with the actions, before a draft by an AI', () => {
    render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
    type('Who owes me money?');
    const actions = found().findIndex((name) => name.startsWith('List unpaid invoices'));
    const draft = found().findIndex((name) => name.startsWith('Build with AI'));
    expect(actions).toBeGreaterThanOrEqual(0);
    expect(actions).toBeLessThan(draft);
  });

  it('opens the list with the chosen app', () => {
    const close = vi.fn();
    render(<CommandPalette onClose={close} onOpenWizard={vi.fn()} />);
    type('odoo.com');
    fireEvent.click(screen.getByRole('option', { name: /^Odoo/ }));
    expect(close).toHaveBeenCalledOnce();
    expect(useAppStore.getState().appsOpen).toBe('odoo');
  });

  it('keeps another product apart, and looks for its setup', () => {
    render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
    type('Google Drive');
    expect(found()[0]).toBe('Look for Google Drive among the apps for AI steps');
    expect(found().join(' ')).not.toMatch(/OneDrive/);
    fireEvent.click(screen.getByRole('option', { name: /^Look for Google Drive/ }));
    expect(useAppStore.getState()).toMatchObject({
      view: 'apps',
      pendingAppSearch: 'Google Drive',
    });
  });

  it('puts the own workflow first when its name is typed', () => {
    const now = new Date().toISOString();
    const definition = createEmptyWorkflow('Odoo');
    useAppStore.setState({
      workflows: [
        { id: definition.id, name: 'Odoo', definition, createdAt: now, updatedAt: now },
      ],
    });
    render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
    type('odoo');
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Workflow');
    expect(found().slice(0, 4)).toContain('Odoo');
    useAppStore.setState({ workflows: [] });
  });

  it('offers no action to a browser that may not change workflows', () => {
    vi.spyOn(access, 'mayEdit').mockReturnValue(false);
    render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
    type('List unpaid invoices in Odoo');
    expect(screen.queryByRole('option', { name: /Odoo/ })).toBeNull();
    vi.restoreAllMocks();
  });
});

describe('everyday words', () => {
  const first = (words: string): string | null => {
    fireEvent.change(screen.getByRole('combobox'), { target: { value: words } });
    return screen.getAllByRole('option')[0]?.textContent ?? null;
  };

  it.each([
    ['dark', 'AppearanceSettings'],
    ['language', 'LanguageSettings'],
    ['mailbox', 'MailboxesSettings'],
    ['connect mail', 'MailboxesSettings'],
    ['stop automation', 'AutomationsGo to'],
    ['connect phone', 'Connected devicesSettings'],
    ['connect an ai', 'Connect an AIAction'],
  ])('find the page for “%s”', (words, place) => {
    useAppStore.setState({ workflows: [] });
    render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
    expect(first(words)).toBe(place);
  });

  it('open the part of the page that was asked for', () => {
    render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
    // Nobody asked yet, so these stay out of the list.
    expect(screen.queryByRole('option', { name: /^Appearance/ })).toBeNull();
    first('dark');
    fireEvent.click(screen.getByRole('option', { name: /^Appearance/ }));
    expect(useAppStore.getState()).toMatchObject({
      view: 'settings',
      pendingSettingsSection: 'settings-look',
    });
    useAppStore.setState({ pendingSettingsSection: null });
  });
});
