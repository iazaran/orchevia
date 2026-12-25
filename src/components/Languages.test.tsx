import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../languages/messages.json';
import de from '../languages/de.json';
import es from '../languages/es.json';
import fr from '../languages/fr.json';
import nl from '../languages/nl.json';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { setLanguage, setWordsForTests, type Words } from '../lib/language';
import { STEP_CHOICES } from '../lib/step-choices';
import { builtinTemplates } from '../lib/templates';
import { KINDS } from '../lib/watch-kinds';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { HomeView } from './HomeView';
import { LanguageSelect } from './LanguageSelect';
import { StartRunDialog } from './RunControls';
import { StepPicker } from './StepPicker';

const LISTS = { fr, nl, de, es } satisfies Record<string, Words>;
type Other = keyof typeof LISTS;
const OTHERS = Object.keys(LISTS) as Other[];

/** Everything a person reads or hears on this screen. */
function readable(root: ParentNode): string[] {
  const out: string[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walk.nextNode() !== null) {
    const text = walk.currentNode.textContent?.trim() ?? '';
    const from = walk.currentNode.parentElement;
    if (
      text !== '' &&
      from?.closest('[translate="no"], [dir="auto"], kbd, code') === null
    )
      out.push(text);
  }
  for (const element of root.querySelectorAll('[aria-label], [title], [placeholder]')) {
    if (element.closest('[translate="no"], [dir="auto"]') !== null) continue;
    for (const name of ['aria-label', 'title', 'placeholder']) {
      const text = element.getAttribute(name);
      if (text !== null && text !== '') out.push(text);
    }
  }
  return out;
}

/** Texts that are still a text of the app in English. */
function englishLeft(language: Other): string[] {
  const words: Words = LISTS[language];
  const own = new Set(Object.values(words));
  return readable(document.body).filter(
    (text) => Object.hasOwn(messages, text) && words[text] !== text && !own.has(text),
  );
}

function seedHome(): void {
  const workflow = createEmptyWorkflow('Weekly report');
  const now = new Date().toISOString();
  useAppStore.setState({
    view: 'home',
    workflows: [
      {
        id: workflow.id,
        name: workflow.name,
        definition: workflow,
        createdAt: now,
        updatedAt: now,
      },
    ],
    runs: [
      { id: 'wait', workflowId: workflow.id, status: 'paused', startedAt: now },
      {
        id: 'fail',
        workflowId: workflow.id,
        status: 'failed',
        startedAt: now,
        finishedAt: now,
      },
    ],
    profiles: [createDefaultProfile('claude')],
    schedules: [],
    watchers: [],
    notifications: [],
    activeRuns: [],
    builtinTemplates: builtinTemplates(),
    userTemplates: [],
    pendingIntent: null,
    templateDomain: 'all',
    templateQuery: '',
  });
}

/** A workflow of a person, with names that are also words of the app. */
function ofAPerson(): Workflow {
  const workflow = createEmptyWorkflow('Home');
  workflow.inputs = [
    { name: 'about', label: 'Settings', description: 'Workflows', required: true },
    { name: 'kind', label: 'Kind', options: ['Runs', 'Templates'], default: 'Runs' },
  ];
  workflow.nodes.splice(1, 0, {
    id: 'a',
    type: 'agent',
    label: 'Inbox',
    position: { x: 0, y: 0 },
    config: { prompt: 'Say hello' },
  });
  return workflow;
}

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  setWordsForTests('en', null);
  localStorage.clear();
});

describe.each(OTHERS)('the first screens in %s', (language) => {
  beforeEach(() => {
    setWordsForTests(language, LISTS[language]);
  });

  it('show Home without a word of English', async () => {
    seedHome();
    render(<HomeView />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(readable(document.body).length).toBeGreaterThan(40);
    expect(englishLeft(language)).toEqual([]);
  });

  it('show the step picker without a word of English', () => {
    render(
      <StepPicker
        workflow={createEmptyWorkflow('Prices')}
        start={{}}
        profileId="agent-1"
        onAdd={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(readable(document.body).length).toBeGreaterThan(40);
    expect(englishLeft(language)).toEqual([]);
  });

  it('show the start of a workflow, with the texts of the person as they are', async () => {
    render(
      <StartRunDialog
        workflow={ofAPerson()}
        initialMode="live"
        onStart={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName(/ · Home$/);
    expect(within(dialog).getByText('Workflows')).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: /^Settings/ })).toBeVisible();
    const kind = within(dialog).getByRole('combobox', { name: 'Kind' });
    expect(within(kind).getByRole('option', { name: 'Runs' })).toBeInTheDocument();
    expect(within(kind).getByRole('option', { name: 'Templates' })).toBeInTheDocument();
    // The name of the workflow, in a tooltip.
    expect(englishLeft(language)).toEqual(['Home']);
  });

  it('finds a step by a word of this language and by the English one', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <StepPicker
        workflow={createEmptyWorkflow('Prices')}
        start={{}}
        profileId="agent-1"
        onAdd={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const words: Words = LISTS[language];
    const search = document.querySelector<HTMLInputElement>('input');
    if (search === null) throw new Error('no search');
    for (const wish of ['Translate it', words['Translate it'] ?? '']) {
      await user.clear(search);
      await user.type(search, wish);
      expect(
        screen.getAllByText(words['Translate it'] ?? '', { exact: false }).length,
      ).toBeGreaterThan(0);
    }
    unmount();
  });
});

describe('whole sentences', () => {
  it('have the order and the number of the language', async () => {
    seedHome();
    setWordsForTests('de', {
      ...de,
      '{0} more in Runs': 'Unter „Läufe“ sind {0} weitere',
    });
    const startedAt = new Date().toISOString();
    useAppStore.setState({
      runs: Array.from({ length: 7 }, (_, i) => ({
        id: `r${String(i)}`,
        workflowId: `w${String(i)}`,
        status: 'paused' as const,
        startedAt,
      })),
    });
    render(<HomeView />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.getByRole('button', { name: 'Unter „Läufe“ sind 3 weitere' }),
    ).toBeVisible();
  });

  it('stay English where a translation is missing', () => {
    const { 'Add a step': _left, ...some } = de;
    setWordsForTests('de', some);
    render(
      <StepPicker
        workflow={createEmptyWorkflow('Prices')}
        start={{}}
        profileId={null}
        onAdd={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Add a step' })).toBeVisible();
    expect(screen.getAllByText(de['Translate it'], { exact: false })[0]).toBeVisible();
  });

  it('has a translation of each step that the picker offers', () => {
    for (const language of OTHERS) {
      const words: Words = LISTS[language];
      for (const { title } of STEP_CHOICES) expect(words[title]).toBeTruthy();
    }
  });
});

describe('the choice', () => {
  it('changes the language at once and keeps it', async () => {
    const user = userEvent.setup();
    await act(async () => {
      await setLanguage('en');
    });
    render(<LanguageSelect />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'nl');
    expect(await screen.findByRole('combobox', { name: 'Taal' })).toHaveValue('nl');
    expect(document.documentElement.lang).toBe('nl');
    // Everybody finds the own language.
    for (const name of ['English', 'Français', 'Nederlands', 'Deutsch', 'Español'])
      expect(screen.getByRole('option', { name })).toBeInTheDocument();
    await waitFor(async () =>
      expect(await getBackend().getSetting('ui.language')).toBe('nl'),
    );
  });

  it('tells when the computer could not keep it', async () => {
    const user = userEvent.setup();
    const failed = vi.fn();
    vi.spyOn(getBackend(), 'setSetting').mockRejectedValue(new Error('disk full'));
    render(<LanguageSelect onError={failed} />);
    await user.selectOptions(screen.getByRole('combobox'), 'es');
    await waitFor(() => expect(failed).toHaveBeenCalled());
  });
});

it('has a text of its own for every start, and for what a template asks', () => {
  const texts = Object.values(KINDS).flatMap(({ title, start }) => [title, start]);
  const asked = ['optional', 'a file', 'a folder', 'one or more files'];
  const missing = [...texts, ...asked].filter((text) => !Object.hasOwn(messages, text));
  expect(missing).toEqual([]);
});
