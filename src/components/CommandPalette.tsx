import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { choiceTitle, findAppChoices } from '../lib/app-choices';
import { startWithAction } from '../lib/app-start';
import { appNames } from '../lib/app-words';
import {
  availableApps,
  isOwnApp,
  offersMessages,
  type BusinessApp,
} from '../lib/business-apps';
import { findable, shown, t } from '../lib/language';
import { mergeActiveRuns, runPriority, unfinished } from '../lib/dashboard';
import { formatTime } from '../lib/time';
import { statusWords } from '../lib/run-status';
import { errorMessage } from '../lib/errors';
import { mayEdit, mayRun, pairedBrowser } from '../lib/backend';
import { useAppStore, viewAllowed, type View } from '../store';
import { BrandIcon } from './BrandIcon';
import { confirmDialog } from './ConfirmDialog';
import { Icon, type IconName } from './Icon';
import { mayFindRepeats } from './RepeatedWork';
import { Modal } from './Modal';
import { useAppConnections } from './useAppConnections';

export interface PaletteCommand {
  id: string;
  label: string;
  /** The label is a name that somebody gave, so it is shown as it is. */
  given?: boolean;
  /** Group shown on the right: Go to, Workflow, Template, Run, Action. */
  group: string;
  icon: IconName;
  /** A business app, which shows its own sign in place of the icon. */
  app?: BusinessApp;
  /** Extra words that match, not shown. */
  keywords?: string;
  run: () => void;
}

/** Views the palette can open, in sidebar order. */
export const PALETTE_VIEWS: { id: View; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'advisor', label: 'What could Orchevia do for you?', icon: 'search' },
  { id: 'workflows', label: 'Workflows', icon: 'workflows' },
  { id: 'templates', label: 'Templates', icon: 'templates' },
  { id: 'runs', label: 'Runs', icon: 'runs' },
  { id: 'automations', label: 'Automations', icon: 'automations' },
  { id: 'assistants', label: 'Assistants', icon: 'briefcase' },
  { id: 'conversations', label: 'Conversations', icon: 'chat' },
  { id: 'inbox', label: 'Inbox', icon: 'inbox' },
  { id: 'sent', label: 'Sent and changed', icon: 'inbox' },
  { id: 'records', label: 'Entries for your tables', icon: 'inbox' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
  { id: 'agents', label: 'Your AIs', icon: 'agents' },
  { id: 'apps', label: 'Apps', icon: 'plug' },
  { id: 'keys', label: 'Keys', icon: 'key' },
  { id: 'websites', label: 'Websites', icon: 'compass' },
  { id: 'tools', label: 'Tools & folders', icon: 'terminal' },
  { id: 'memory', label: 'Playbooks', icon: 'playbooks' },
  { id: 'runMemory', label: 'Memory', icon: 'memory' },
  { id: 'usage', label: 'Usage & costs', icon: 'usage' },
];

/** Everyday words for a page, and old names people may still type. */
const VIEW_KEYWORDS: Partial<Record<View, string>> = {
  home: 'start dashboard task do now ask overview today',
  workflows: 'steps routine process build change edit automation',
  templates: 'examples ready made library ideas',
  runs: 'history results reports log what happened answer approve waiting failed',
  automations:
    'schedule timer time clock every day week repeat by itself start stop pause turn off switch trigger watch mail folder',
  inbox: 'notifications news messages approve waiting needs me',
  advisor:
    'advisor automate repeat find ideas save time potential estimate mailbox folder process',
  assistants:
    'bookkeeping office front desk hotel sales customer care deliveries stock recruitment business',
  sent: 'messages comments files record log history outside actions twice',
  records:
    'records review invoices orders csv duplicates changed missing unclear exceptions',
  agents:
    'agents profiles settings cli permissions abilities setup check connect model claude codex chatgpt gemini',
  apps: 'connections connect environment mcp servers integrations settings accounts mail calendar',
  keys: 'api key token secret password credentials services settings',
  websites: 'website export list table scrape sign in browser portal settings',
  tools: 'connections environment tools git gh media workspace folder settings',
  settings: 'preferences options theme general setup version updates about diagnostics',
  memory: 'settings project knowledge rules commands',
  runMemory: 'settings remember notes',
  usage: 'settings cost tokens money price bill spend plans',
};

/** Parts of a page that people look for by name. */
const PLACES: {
  /** The id of its heading or card. */
  section: string;
  view: View;
  label: string;
  icon: IconName;
  keywords: string;
  allowed?: () => boolean;
}[] = [
  {
    section: 'settings-language',
    view: 'settings',
    label: 'Language',
    icon: 'settings',
    keywords: 'settings translate english french dutch german spanish',
  },
  {
    section: 'settings-look',
    view: 'settings',
    label: 'Appearance',
    icon: 'palette',
    keywords: 'settings dark light theme mode night colors look simple advanced',
  },
  {
    section: 'settings-messages-title',
    view: 'apps',
    label: 'Messages',
    icon: 'inbox',
    keywords:
      'settings connect chat whatsapp telegram slack discord teams bot customers reply',
    allowed: offersMessages,
  },
  {
    section: 'settings-mailboxes-title',
    view: 'apps',
    label: 'Mailboxes',
    icon: 'inbox',
    keywords: 'settings connect mailbox mail email account outlook gmail imap',
  },
  {
    section: 'settings-connected',
    view: 'settings',
    label: 'Connected devices',
    icon: 'plug',
    keywords: 'settings connect phone tablet browser web pair remote away',
  },
  {
    section: 'settings-privacy',
    view: 'settings',
    label: 'What may leave this computer',
    icon: 'shield',
    keywords: 'settings privacy personal data protect hide names',
  },
  {
    section: 'settings-backup',
    view: 'settings',
    label: 'Backup',
    icon: 'history',
    keywords: 'settings save copy restore export move new computer',
    allowed: () => pairedBrowser() === null,
  },
  {
    section: 'settings-updates',
    view: 'settings',
    label: 'Updates',
    icon: 'redo',
    keywords: 'settings new version upgrade install',
  },
  {
    section: 'usage-budget',
    view: 'usage',
    label: 'Monthly budget',
    icon: 'usage',
    keywords: 'settings limit money costs spend',
    allowed: mayEdit,
  },
];

/** Every word of the query appears in the label, group or keywords. */
export function paletteMatches(command: PaletteCommand, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [command.label, command.group, command.keywords ?? '']
    .map(findable)
    .join(' ')
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

const namedSo = (command: PaletteCommand, query: string): boolean =>
  paletteMatches({ ...command, group: '', keywords: '' }, query);

const MAX_RESULTS = 40;
/** How many ready actions show when no app is named. */
const FEW_ACTIONS = 6;

/** Opens what an app can do, where one of its actions can be chosen. */
const appCommand = (app: BusinessApp): PaletteCommand => ({
  id: `app-${app.id}`,
  label: app.name,
  group: 'App',
  icon: 'plug',
  app,
  keywords: [app.about, app.words, ...appNames(app.id)].join('\n'),
  run: () => {
    const store = useAppStore.getState();
    if (!isOwnApp(app)) store.setAppsOpen(app.id);
    else {
      store.setOpenChat('');
      store.setView('conversations');
    }
  },
});

/**
 * Ctrl/⌘ + K: find a view, a workflow (open or run it), a template, a recent
 * run or an action, and draft a workflow from whatever was typed.
 */
export function CommandPalette({
  onClose,
  onOpenWizard,
}: {
  onClose: () => void;
  onOpenWizard: () => void;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const runs = useAppStore((s) => s.runs);
  const activeRuns = useAppStore((s) => s.activeRuns);
  const runsCurrent = useAppStore((s) => s.runsCurrent);
  const builtinTemplates = useAppStore((s) => s.builtinTemplates);
  const userTemplates = useAppStore((s) => s.userTemplates);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();

  const commands = useMemo((): PaletteCommand[] => {
    const store = useAppStore.getState;
    const go = (view: View): void => {
      store().setView(view);
    };
    const names = new Map(workflows.map((w) => [w.id, w.name]));
    const all: (PaletteCommand | false)[] = [
      // The part of a page comes before the page.
      ...PLACES.filter(
        ({ view, allowed }) => viewAllowed(view) && (allowed === undefined || allowed()),
      ).map(({ section, view, label, icon, keywords }) => ({
        id: `place-${section}`,
        label,
        group: 'Settings',
        icon,
        keywords,
        run: () => {
          store().setPendingSettingsSection(section);
          go(view);
        },
      })),
      ...PALETTE_VIEWS.filter((view) => viewAllowed(view.id)).map((view) => ({
        id: `view-${view.id}`,
        label: view.label,
        group: 'Go to',
        icon: view.icon,
        keywords: VIEW_KEYWORDS[view.id] ?? '',
        run: () => {
          go(view.id);
        },
      })),
      mayEdit() && {
        id: 'action-connect-ai',
        label: 'Connect an AI',
        group: 'Action',
        icon: 'agents' as const,
        keywords: 'add install sign in model claude codex chatgpt gemini',
        run: () => {
          store().setConnectAiOpen(true);
        },
      },
      mayEdit() && {
        id: 'action-new',
        label: 'New workflow',
        group: 'Action',
        icon: 'plus' as const,
        keywords: 'create blank',
        run: () => {
          store().setPendingIntent({ kind: 'new' });
          go('workflows');
        },
      },
      mayFindRepeats() && {
        id: 'action-repeats',
        label: 'Find the work you repeat',
        group: 'Action',
        icon: 'search' as const,
        keywords: 'automate habits history chatgpt export save time',
        run: () => {
          store().setRepeatsOpen(true);
        },
      },
      mayEdit() && {
        id: 'action-teach',
        label: 'Teach by example',
        group: 'Action',
        icon: 'wand' as const,
        keywords: 'new workflow learn rule examples answers without ai',
        run: () => {
          store().setTeachOpen(true);
        },
      },
      mayEdit() && {
        id: 'action-new-files',
        label: 'Show what is new in a folder',
        group: 'Action',
        icon: 'folder' as const,
        keywords: 'files watch look downloads notify',
        run: () => {
          store().setLookout({ kind: 'folder' });
        },
      },
      mayEdit() && {
        id: 'action-new-headlines',
        label: 'Collect new headlines',
        group: 'Action',
        icon: 'megaphone' as const,
        keywords: 'news feed rss website blog watch look',
        run: () => {
          store().setLookout({ kind: 'feed' });
        },
      },
      {
        id: 'action-demos',
        label: 'Watch it catch a mistake',
        group: 'Action',
        icon: 'eye' as const,
        keywords: 'demo example try invoice review reply promise duplicate',
        run: () => {
          store().setDemo('reply');
        },
      },
      {
        id: 'action-help',
        label: 'Help with this page',
        group: 'Action',
        icon: 'help' as const,
        keywords: 'guide what how explain tutorial support question',
        run: () => {
          store().setHelpOpen(true);
        },
      },
      {
        id: 'action-shortcuts',
        label: 'Keyboard shortcuts',
        group: 'Action',
        icon: 'command' as const,
        keywords: 'keys hotkeys help',
        run: () => {
          store().setShortcutsOpen(true);
        },
      },
      mayEdit() && {
        id: 'action-wizard',
        label: 'Open setup (your work, your AI)',
        group: 'Action',
        icon: 'check' as const,
        keywords: 'onboarding install sign in',
        run: onOpenWizard,
      },
      ...(mayEdit() ? availableApps().map(appCommand) : []),
      ...workflows.flatMap((workflow) => [
        {
          id: `open-${workflow.id}`,
          label: workflow.name,
          given: true,
          group: 'Workflow',
          icon: 'workflows' as const,
          keywords: 'open edit',
          run: () => {
            store().selectWorkflow(workflow.id);
            go('workflows');
          },
        },
        mayRun() && {
          id: `run-${workflow.id}`,
          label: t('Run {0}', [workflow.name]),
          given: true,
          group: 'Workflow',
          icon: 'play' as const,
          keywords: 'run\nstart',
          run: () => {
            store().selectWorkflow(workflow.id);
            store().setPendingIntent({ kind: 'run' });
            go('workflows');
          },
        },
      ]),
      ...(mayEdit() ? [...builtinTemplates, ...userTemplates] : []).map((template) => ({
        id: `template-${template.id}`,
        label: template.name,
        given: userTemplates.includes(template),
        group: 'Template',
        icon: 'templates' as const,
        keywords: `${template.category}\n${template.description}`,
        run: () => {
          store().setTemplateDomain('all');
          store().setTemplateQuery(template.name);
          go('templates');
        },
      })),
      ...mergeActiveRuns(runs, activeRuns)
        .filter(
          (run, index) =>
            index < 10 || run.status === 'running' || run.status === 'paused',
        )
        .sort((a, b) => runPriority(b) - runPriority(a))
        .map((run) => ({
          id: `past-run-${run.id}`,
          label: [
            names.get(run.workflowId) ?? run.execution?.file?.name ?? run.workflowId,
            shown(
              !runsCurrent && unfinished(run) ? 'unconfirmed' : statusWords(run.status),
            ),
            formatTime(run.startedAt),
          ].join(' · '),
          given: true,
          group: 'Run',
          icon: 'runs' as const,
          keywords: 'history result',
          run: () => {
            void store()
              .openRunInRuns(run.id)
              .catch((err: unknown) => {
                store().pushUiNotice({ content: errorMessage(err), variant: 'error' });
              });
          },
        })),
    ];
    return all.filter((command) => command !== false);
  }, [
    workflows,
    runs,
    activeRuns,
    runsCurrent,
    builtinTemplates,
    userTemplates,
    onOpenWizard,
  ]);

  const trimmed = query.trim();
  const { connections } = useAppConnections();
  const inApps = useMemo(() => {
    if (trimmed === '' || !mayEdit()) return { first: [], more: [], known: false };
    const { choices, named, others, known, exact } = findAppChoices(
      trimmed,
      connections ?? [],
    );
    const actions = choices
      .filter(({ weak }) => named.length > 0 || weak !== true)
      .slice(0, named.length > 0 ? choices.length : FEW_ACTIONS)
      .map((choice): PaletteCommand => ({
        id: `app-action-${choice.id}`,
        label: choiceTitle(choice),
        group: 'Ready action',
        icon: 'plug',
        app: choice.app,
        run: () => {
          void startWithAction(choice);
        },
      }));
    const isApp = named.length > 0 || exact;
    // An app that is named comes first, and before it only a title in full.
    const apps = named.map(appCommand);
    // Another product has no ready action, but there can be a setup for AI steps.
    const [other] = isApp ? [] : others;
    const setups: PaletteCommand[] =
      other === undefined
        ? []
        : [
            {
              id: 'app-other',
              label: `Look for ${other.name} among the apps for AI steps`,
              group: 'No ready action',
              icon: 'plug',
              run: () => {
                useAppStore.getState().setPendingAppSearch(other.name);
                useAppStore.getState().setView('apps');
              },
            },
          ];
    return {
      first: isApp ? (exact ? [...actions, ...apps] : [...apps, ...actions]) : setups,
      more: isApp ? [] : actions,
      known: known && actions.length > 0,
    };
  }, [trimmed, connections]);
  const matches = useMemo(() => {
    const ids = new Set(inApps.first.map((c) => c.id));
    const found = commands.filter((c) => !ids.has(c.id) && paletteMatches(c, trimmed));
    // Somebody who already has a workflow with this name wants that one.
    const own = found.filter(
      (c) => c.group === 'Workflow' && c.label.toLowerCase() === trimmed.toLowerCase(),
    );
    // With nothing typed, show places and actions, not every workflow twice.
    const shown =
      trimmed === ''
        ? found.filter(
            (c) =>
              c.group !== 'Template' && c.group !== 'Settings' && c.app === undefined,
          )
        : // What is called so comes before what only has to do with it.
          [
            ...found.filter((c) => namedSo(c, trimmed)),
            ...found.filter((c) => !namedSo(c, trimmed)),
          ];
    const draft: PaletteCommand[] =
      trimmed.length >= 8 && mayEdit()
        ? [
            {
              id: 'action-do-now',
              label: `Do it now: “${trimmed}”`,
              group: 'Home',
              icon: 'play',
              // Home names the AI that does it and what it may do, then asks.
              run: () => {
                const { homeTask, setHomeTask, setView } = useAppStore.getState();
                const left = homeTask.trim();
                setView('home');
                if (left === '' || left === trimmed) setHomeTask(trimmed);
                else
                  void confirmDialog({
                    title: 'Replace the text on Home?',
                    message: `You have not sent this yet: “${left.length > 200 ? `${left.slice(0, 200)}…` : left}”`,
                    confirmLabel: 'Replace it',
                    cancelLabel: 'Keep it',
                  }).then((yes) => {
                    if (!yes) return;
                    setHomeTask(trimmed);
                    // They belonged to the other text.
                    useAppStore.setState({ homeFiles: [] });
                  });
              },
            },
            {
              id: 'action-draft',
              label: `Build with AI: “${trimmed}”`,
              group: 'Build with AI',
              icon: 'sparkle',
              run: () => {
                useAppStore
                  .getState()
                  .setPendingIntent({ kind: 'generate', goal: trimmed });
                useAppStore.getState().setView('workflows');
              },
            },
          ]
        : [];
    const usual = [
      ...own,
      ...inApps.first,
      ...shown.filter((c) => !own.includes(c)),
    ].slice(0, MAX_RESULTS);
    // A sentence with more in it than an action does is first for the AI.
    return inApps.known
      ? [...usual, ...inApps.more, ...draft]
      : [...usual, ...draft, ...inApps.more];
  }, [commands, trimmed, inApps]);
  const current = Math.min(active, Math.max(0, matches.length - 1));
  // The focus stays in the field, so nothing else brings the row into view.
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const row = list.current?.querySelector('[aria-selected="true"]');
    if (typeof row?.scrollIntoView === 'function')
      row.scrollIntoView({ block: 'nearest' });
  }, [current, query]);
  // Rows that move under a resting mouse look like a move of the mouse.
  const pointer = useRef<string | null>(null);

  const choose = (command: PaletteCommand | undefined): void => {
    if (command === undefined) return;
    onClose();
    command.run();
  };

  return (
    <Modal
      label="Command palette"
      onClose={onClose}
      closeLabel="Close command palette"
      onBackdrop={onClose}
      maxWidth={640}
      className="palette"
    >
      <div className="palette-input-row">
        <Icon name="search" size={18} />
        <input
          className="palette-input"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            matches[current] === undefined ? undefined : `${listId}-${String(current)}`
          }
          aria-label="Search views, workflows, templates and actions"
          placeholder="Search, or describe what you want done…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((current + 1) % Math.max(1, matches.length));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((current - 1 + matches.length) % Math.max(1, matches.length));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(matches[current]);
            }
          }}
        />
      </div>
      <ul
        className="palette-list"
        id={listId}
        role="listbox"
        aria-label="Results"
        ref={list}
      >
        {matches.length === 0 && (
          <li className="palette-empty" role="presentation">
            Nothing found. Type a longer text to let an AI do it or to draft a workflow.
          </li>
        )}
        {matches.map((command, index) => (
          <li
            key={command.id}
            id={`${listId}-${String(index)}`}
            role="option"
            aria-selected={index === current}
            className={`palette-item${index === current ? ' active' : ''}`}
            onMouseMove={(e) => {
              const before = pointer.current;
              pointer.current = `${String(e.screenX)} ${String(e.screenY)}`;
              if (before === null || before === pointer.current) return;
              if (index !== current) setActive(index);
            }}
            onMouseDown={(e) => {
              // Keep focus in the input until the command runs.
              e.preventDefault();
            }}
            onClick={() => {
              choose(command);
            }}
          >
            <span className="palette-item-icon" aria-hidden="true">
              {command.app === undefined ? (
                <Icon name={command.icon} size={16} />
              ) : (
                <BrandIcon
                  kind="mcp"
                  id={command.app.id}
                  name={command.app.name}
                  size={18}
                />
              )}
            </span>
            {command.given === true ? (
              <span className="palette-item-label" dir="auto">
                {command.label}
              </span>
            ) : (
              <span className="palette-item-label">{command.label}</span>
            )}
            <span className="palette-item-group">{command.group}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
