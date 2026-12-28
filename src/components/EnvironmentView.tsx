import { useEffect, useState } from 'react';
import { findable, shown } from '../lib/language';
import { uniqueName } from '../lib/unique-name';
import { argsWithKeys, argsWithoutKeys, type RegistryApp } from '../lib/app-registry';
import { findAppChoices } from '../lib/app-choices';
import { getBackend, pairedBrowser } from '../lib/backend';
import {
  appDeeds,
  appFamily,
  BUSINESS_APPS,
  isMicrosoftApp,
  lacksPermission,
  type AppConnection,
  type BusinessApp,
} from '../lib/business-apps';
import type { ToolStatus } from '../lib/workflow';
import {
  MCP_CATEGORIES,
  MCP_PRESETS,
  MCP_SETUP_GUIDE,
  matchMcpPreset,
  mcpEnvSnippet,
  mcpSetupUpdate,
  olderMcpSetup,
  newMcpId,
  presetsInUse,
  validateMcpServer,
  type GitHubState,
  type McpCategory,
  type McpPreset,
  type McpServerConfig,
  type McpToolInfo,
  type McpCheckReport,
} from '../lib/integrations';
import { ADAPTERS, agentSignIn, BUILTIN_ADAPTERS } from '../lib/agents';
import { readLocal, writeLocal } from '../lib/storage';
import { useSimple } from '../lib/ui-mode';
import { AgentAbilitiesPanel } from './AgentAbilities';
import { AgentPermissionsSettings } from './AgentPermissions';
import { confirmDialog } from './ConfirmDialog';
import { LeftBehindSection } from './LeftBehind';
import { UndoSetting } from './UndoFiles';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { MailboxSection } from './Mailboxes';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { OtherAisSection } from './OtherAis';
import { FormError, useSubmitValidation } from './FormValidation';
import { errorMessage } from '../lib/errors';
import { LinesTextarea } from './DraftText';
import { CheckList, SetupCheckPanel } from './SetupCheck';
import { CopyButton } from './CopyButton';
import { RegistryGuide, RegistrySearch } from './RegistryApps';
import { Segmented } from './Segmented';
import { AppConnect } from './AppConnect';
import { AppConnections } from './AppConnections';
import { AppKeys } from './AppKeys';
import { AppTiles } from './AppPicker';
import { BrandIcon } from './BrandIcon';
import { Icon } from './Icon';
import { SettingsHeader } from './SettingsView';
import { DirPicker } from './DirPicker';
import {
  MEDIA_TOOLS,
  validateWorkspaceRoot,
  WORKSPACE_ROOT_SETTING,
} from '../lib/outputs';
import { examplePath } from '../lib/system';
import { useAppConnections } from './useAppConnections';
import { useSystem } from './useSystem';

function isMediaTool(id: string): boolean {
  return MEDIA_TOOLS.some((tool) => tool.id === id);
}

/**
 * Where steps without a folder of their own run: `<root>/<Workflow name> (<id>)`,
 * `~/Documents/Orchevia` unless a folder is chosen here.
 */
/** Where folderless steps run; Environment and the setup wizard both show it. */
export function WorkspaceSection({
  idPrefix = 'env',
}: {
  /** Keeps ids unique when the wizard shows it over Environment. */
  idPrefix?: string;
}): React.JSX.Element {
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const refreshWorkspaceRoot = useAppStore((s) => s.refreshWorkspaceRoot);
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  useEffect(() => {
    let alive = true;
    getBackend()
      .getSetting(WORKSPACE_ROOT_SETTING)
      .then((value) => {
        if (alive) setSaved(value ?? '');
      })
      .catch(() => {
        if (alive) setSaved('');
      });
    return () => {
      alive = false;
    };
  }, []);
  const value = draft ?? saved ?? '';
  const save = (next: string): void => {
    const problem = validateWorkspaceRoot(next);
    if (problem !== null) {
      setMessage(problem, 'error');
      return;
    }
    getBackend()
      .setSetting(WORKSPACE_ROOT_SETTING, next.trim())
      .then(async () => {
        setSaved(next.trim());
        setDraft(null);
        await refreshWorkspaceRoot();
        setMessage(
          next.trim() === ''
            ? 'New runs use the usual folder again.'
            : 'Saved. New runs use this folder.',
          'info',
        );
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };
  return (
    <section
      id={`${idPrefix}-workspace`}
      aria-labelledby={`${idPrefix}-workspace-title`}
      tabIndex={-1}
    >
      <h2 id={`${idPrefix}-workspace-title`} className="section-title">
        Workspace
      </h2>
      <p className="field-hint section-hint">
        A workflow without a project folder keeps its files in{' '}
        <code>{workspaceRoot ?? '…'}/&lt;Workflow name&gt; (&lt;id&gt;)</code>. The folder
        is made at the first run, and each run shows the files that it made.
      </p>
      {message !== null && (
        <Notice
          variant={messageVariant}
          eventId={messageEvent}
          onDismiss={() => {
            setMessage(null);
          }}
        >
          {message}
        </Notice>
      )}
      <div>
        <DirPicker
          id={idPrefix === 'env' ? 'workspace-root' : `${idPrefix}-workspace-root`}
          label="Folder for the files of workflows (empty: Documents/Orchevia)"
          value={value}
          placeholder={workspaceRoot ?? undefined}
          example="folder"
          onChange={setDraft}
          onPicked={save}
        />
        <div className="section-actions">
          <button
            className="btn btn-primary"
            disabled={draft === null || draft.trim() === (saved ?? '').trim()}
            onClick={() => {
              save(value);
            }}
          >
            Save folder
          </button>
          <button
            className="btn btn-ghost"
            disabled={(saved ?? '') === '' && draft === null}
            onClick={() => {
              save('');
            }}
          >
            Use the usual folder
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * Settings → AI agents → What your agents may do: the app-wide permission
 * level, the abilities agents bring from their own setup, and the setup check.
 */
export function AgentRulesSection(): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  return (
    <section
      id="agent-rules"
      className="agent-rules"
      aria-labelledby="agent-rules-title"
      tabIndex={-1}
    >
      <h2 id="agent-rules-title" className="section-title">
        What your AIs may do
      </h2>
      <h3 id="agent-permissions" className="subsection-title" tabIndex={-1}>
        Without asking you
      </h3>
      <p className="field-hint section-hint">
        Claude Code and Codex cannot stop and ask you while a step runs, so you decide it
        here once. Other programs follow their own settings, and an AI service with a key
        does only what you chose for it.
      </p>
      <div>
        <AgentPermissionsSettings />
      </div>

      <h3 id="agent-abilities" className="subsection-title" tabIndex={-1}>
        What they can use
      </h3>
      <AgentAbilitiesPanel />

      <h3 id="setup-check" className="subsection-title" tabIndex={-1}>
        Check that they work
      </h3>
      <SetupCheckPanel profiles={profiles} />
    </section>
  );
}

/** Popular setups offered as one-click tiles until they are set up. */
const POPULAR_APPS = [
  'google-workspace',
  'github',
  'slack',
  'notion',
  'jira',
  'microsoft-365',
  'linear',
  'figma',
  'stripe',
  'sentry',
  'supabase',
  'brave-search',
];

/**
 * Settings → Apps: everything a workflow can open. Business apps and mailboxes
 * that steps use without AI, then the MCP servers that AI, App tool and Ticket
 * steps call, each with its brand, and popular setups one click away.
 */
export function AppsView(): React.JSX.Element {
  const mcpServers = useAppStore((s) => s.mcpServers);
  const refreshIntegrations = useAppStore((s) => s.refreshIntegrations);
  const { connections, reload } = useAppConnections();
  const [editing, setEditing] = useState<McpServerConfig | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();

  const openGuide = (url: string): void => {
    void getBackend()
      .openExternalUrl(url)
      .catch((error: unknown) => setMessage(errorMessage(error), 'error'));
  };

  const newServer = (): void => {
    setEditing({ id: newMcpId(), name: '', command: '', args: [], enabled: true });
  };

  const startFrom = (preset: McpPreset): void => {
    setEditing({
      id: newMcpId(),
      name: uniqueName(
        preset.name,
        mcpServers.map((server) => server.name),
      ),
      command: preset.command,
      args: [...preset.args],
      enabled: true,
    });
  };

  const saveServer = (server: McpServerConfig): void => {
    const errors = validateMcpServer(server);
    if (errors.length > 0) {
      setMessage(errors[0] ?? 'This app cannot be saved like this.', 'error');
      return;
    }
    void getBackend()
      .saveMcpServer(server)
      .then(() => refreshIntegrations())
      .then(() => {
        setEditing(null);
        setMessage(`Saved '${server.name}'.`);
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const removeServer = (id: string, name: string): void => {
    void confirmDialog({
      title: `Remove the app '${name}'?`,
      message: 'Workflows that use it won’t run until you add it back.',
      confirmLabel: 'Remove',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      return getBackend()
        .deleteMcpServer(id)
        .then(() => refreshIntegrations())
        .catch((err: unknown) => {
          setMessage(errorMessage(err), 'error');
        });
    });
  };

  const used = presetsInUse(mcpServers);
  const popular = POPULAR_APPS.flatMap((id) => {
    const preset = MCP_PRESETS.find((p) => p.id === id);
    return preset === undefined || used.has(preset.id) ? [] : [preset];
  }).slice(0, 8);

  return (
    <>
      <SettingsHeader
        current="apps"
        actions={
          <>
            <button className="btn btn-primary" onClick={newServer}>
              + Add an app
            </button>
            <button className="btn" onClick={() => void refreshIntegrations()}>
              Refresh
            </button>
          </>
        }
      />
      <div className="view apps-view">
        {message !== null && (
          <Notice
            variant={messageVariant}
            eventId={messageEvent}
            style={{ marginBottom: 12 }}
            onDismiss={() => {
              setMessage(null);
            }}
          >
            <span>{message}</span>{' '}
          </Notice>
        )}
        <p className="field-hint section-hint">
          Connect what your workflows should open for you. Your sign-ins and keys stay on
          this computer.
        </p>
        <AppConnections connections={connections} reload={reload} />
        <MailboxSection />

        <section id="apps-yours" aria-labelledby="apps-yours-title" tabIndex={-1}>
          <h2 id="apps-yours-title" className="section-title">
            Apps for your AI ({mcpServers.length})
          </h2>
          <p className="field-hint section-hint">
            An AI step can read and work in these. There are {String(MCP_PRESETS.length)}{' '}
            ready setups, such as Google Workspace, GitHub, Slack, Jira, Notion and
            Microsoft 365. It can also use the apps that you connected in Claude Code or
            Codex.{' '}
            <button
              className="btn btn-ghost btn-inline"
              onClick={() => openGuide(MCP_SETUP_GUIDE)}
            >
              Guide
            </button>
          </p>
          {mcpServers.length === 0 ? (
            <div className="empty-inline">
              No apps yet. Choose one below, or <strong>+ Add an app</strong> to search
              all {String(MCP_PRESETS.length)} setups.
            </div>
          ) : (
            <div className="tool-grid">
              {mcpServers.map((server) => (
                <McpServerCard
                  // A new command starts a new card: listed tools and checks
                  // belong to the command they ran.
                  key={[server.id, server.command, ...server.args].join('\n')}
                  server={server}
                  onEdit={(next) => {
                    setEditing({ ...next, args: [...next.args] });
                  }}
                  onDelete={() => {
                    removeServer(server.id, server.name);
                  }}
                />
              ))}
            </div>
          )}
        </section>

        {popular.length > 0 && (
          <section aria-labelledby="apps-popular-title">
            <h2 id="apps-popular-title" className="section-title">
              Popular apps for your AI
            </h2>
            <div className="app-suggestions">
              {popular.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="app-suggestion"
                  aria-label={`Add ${preset.name}`}
                  onClick={() => {
                    startFrom(preset);
                  }}
                >
                  <BrandIcon kind="mcp" id={preset.id} name={preset.name} size={40} />
                  <span className="app-suggestion-text">
                    <strong>{preset.name}</strong>
                    <span>{AUTH_LABEL[preset.auth]}</span>
                  </span>
                </button>
              ))}
              <button
                type="button"
                className="app-suggestion is-more"
                onClick={newServer}
              >
                <span className="brand-icon is-line" aria-hidden="true">
                  <Icon name="search" size={20} />
                </span>
                <span className="app-suggestion-text">
                  <strong>All {String(MCP_PRESETS.length)} setups</strong>
                  <span>Search by app or kind of work</span>
                </span>
              </button>
            </div>
          </section>
        )}

        <OtherAisSection />

        {editing !== null && (
          <Modal
            label="App"
            onClose={() => {
              setEditing(null);
            }}
            closeLabel="Close the form"
            onBackdrop={() => {
              setEditing(null);
            }}
            maxWidth={880}
          >
            <McpEditor
              initial={editing}
              servers={mcpServers}
              onCancel={() => {
                setEditing(null);
                // A business app can have been connected in this window.
                void reload();
              }}
              onSave={saveServer}
            />
          </Modal>
        )}
      </div>
    </>
  );
}

/**
 * Settings → Tools & folders: Git, the GitHub CLI and the media tools
 * templates use, and the workspace folder runs keep their files in. The AI
 * CLIs themselves are under AI agents.
 */
export function ToolsView(): React.JSX.Element {
  const simple = useSimple();
  const tools = useAppStore((s) => s.tools);
  const githubState = useAppStore((s) => s.githubState);
  const refreshTools = useAppStore((s) => s.refreshTools);
  const refreshIntegrations = useAppStore((s) => s.refreshIntegrations);
  const developerTools = tools.filter((tool) => tool.id === 'git' || tool.id === 'gh');
  const mediaTools = tools.filter((tool) => isMediaTool(tool.id));
  const developer = (
    <section id="tools-developer" aria-labelledby="tools-developer-title" tabIndex={-1}>
      <h2 id="tools-developer-title" className="section-title">
        Git and GitHub
      </h2>
      <p className="field-hint section-hint">
        For software projects. Install what you use and sign in to it, then choose Look
        again.
      </p>
      {tools.length === 0 ? (
        <p className="field-hint">Looking…</p>
      ) : (
        <div className="tool-grid">
          {developerTools.map((tool) => (
            <LocalToolCard
              key={tool.id}
              tool={tool}
              githubState={tool.id === 'gh' ? githubState : null}
            />
          ))}
        </div>
      )}
    </section>
  );
  return (
    <>
      <SettingsHeader
        current="tools"
        actions={
          <button
            className="btn"
            onClick={() => void Promise.all([refreshTools(), refreshIntegrations()])}
          >
            Look again
          </button>
        }
      />
      <div className="view tools-view">
        {!simple && developer}
        {mediaTools.length > 0 && (
          <section id="media-tools" aria-labelledby="media-tools-title" tabIndex={-1}>
            <h2 id="media-tools-title" className="section-title">
              Media and documents
            </h2>
            <p className="field-hint section-hint">
              Some templates for texts, pictures, sound and video need these programs, and
              your AI can use them too. You need none of them to begin.
            </p>
            <div className="tool-grid">
              {mediaTools.map((tool) => (
                <LocalToolCard key={tool.id} tool={tool} githubState={null} />
              ))}
            </div>
          </section>
        )}
        <WorkspaceSection />
        <UndoSetting />
        {!pairedBrowser() && <LeftBehindSection />}
        {/* Most people never need these two. */}
        {simple && developer}
      </div>
    </>
  );
}

/** One detected CLI. The GitHub CLI card also shows whether gh is signed in. */
function LocalToolCard({
  tool,
  githubState,
}: {
  tool: ToolStatus;
  githubState: GitHubState | null;
}): React.JSX.Element {
  const agent = BUILTIN_ADAPTERS.find((id) => id === tool.id);
  const media = MEDIA_TOOLS.find((m) => m.id === tool.id);
  const system = useSystem();
  return (
    <div className="tool-card">
      <div className="tool-card-head">
        <BrandIcon kind="cli" id={tool.id} name={tool.displayName} size={30} />
        <h3>{tool.displayName}</h3>
        <span
          className={`status-pill ${tool.installed ? 'status-succeeded' : 'status-cancelled'}`}
        >
          {tool.installed ? 'Installed' : 'Not found'}
        </span>
      </div>
      {tool.version !== undefined && <div className="tool-version">{tool.version}</div>}
      {tool.path !== undefined && (
        <div className="tool-version" title={tool.path}>
          {tool.path}
        </div>
      )}
      {tool.id === 'git' && (
        <p className="field-hint" style={{ marginBottom: 0 }}>
          Git steps need it: saving changes, branches and copies of a project.
        </p>
      )}
      {tool.id === 'gh' && githubState !== null && tool.installed && (
        <div style={{ marginTop: 6 }}>
          <span
            className={`status-pill ${githubState.authenticated ? 'status-succeeded' : 'status-paused'}`}
          >
            {githubState.authenticated
              ? `Signed in${githubState.user !== undefined ? ` as ${githubState.user}` : ''}`
              : 'Not signed in'}
          </span>
        </div>
      )}
      {tool.id === 'gh' && (
        <p className="field-hint" style={{ marginBottom: 0 }}>
          {!tool.installed
            ? 'GitHub steps need it. Install gh, then run gh auth login in a terminal. Orchevia never sees your password.'
            : githubState !== null && !githubState.authenticated
              ? 'Run gh auth login in a terminal. Until then, GitHub steps cannot work.'
              : 'Ready for GitHub steps: pull requests, checks and comments.'}
        </p>
      )}
      {media !== undefined && (
        <p className="field-hint" style={{ marginBottom: 0 }}>
          {media.use}
          {!tool.installed && system !== null && (
            <>
              {' '}
              Install: <code>{media.install[system]}</code>
            </>
          )}
        </p>
      )}
      {agent !== undefined && (
        <p className="field-hint" style={{ marginBottom: 0 }}>
          {!tool.installed && (
            <>
              Install <code>{ADAPTERS[agent].executable}</code>.{' '}
            </>
          )}
          {shown(agentSignIn(agent, system)).replaceAll('`', '')}
        </p>
      )}
    </div>
  );
}

type ToolsState =
  | { state: 'loading' }
  | { state: 'ready'; tools: McpToolInfo[] }
  | { state: 'error'; message: string };

type CheckState =
  | { state: 'checking' }
  | { state: 'done'; report: McpCheckReport }
  | { state: 'error'; message: string };

const DISMISSED_UPDATES_KEY = 'orchevia.mcp-setup-updates-dismissed.v1';

function dismissedUpdates(): string[] {
  try {
    const parsed: unknown = JSON.parse(readLocal(DISMISSED_UPDATES_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
  } catch {
    return [];
  }
}

/**
 * A saved MCP server: which setup it came from, an offer to update one made
 * from an older setup, and its tool list and check, each shown on request and
 * hidden again with the same button.
 */
export function McpServerCard({
  server,
  onEdit,
  onDelete,
}: {
  server: McpServerConfig;
  onEdit: (server: McpServerConfig) => void;
  onDelete: () => void;
}): React.JSX.Element {
  const [tools, setTools] = useState<ToolsState | null>(null);
  const [check, setCheck] = useState<CheckState | null>(null);
  const preset = matchMcpPreset(server);
  const update = mcpSetupUpdate(server);
  // One key per offer: what it changes, so a different offer shows again.
  const updateKey = `${server.id}:${JSON.stringify(update?.changes ?? [])}`;
  // Dismissals are per offer: a different offer for the same server shows.
  const [dismissedKeys, setDismissedKeys] = useState(dismissedUpdates);
  const dismissed = dismissedKeys.includes(updateKey);

  const listTools = (): void => {
    setTools({ state: 'loading' });
    void getBackend()
      .mcpListTools(server.id)
      .then((listed) => {
        setTools({ state: 'ready', tools: [...listed] });
      })
      .catch((err: unknown) => {
        setTools({ state: 'error', message: errorMessage(err) });
      });
  };

  const runCheck = (): void => {
    setCheck({ state: 'checking' });
    void getBackend()
      .mcpCheckServer(server.id)
      .then((report) => {
        setCheck({ state: 'done', report });
      })
      .catch((err: unknown) => {
        setCheck({ state: 'error', message: errorMessage(err) });
      });
  };

  return (
    <div className="mcp-pair">
      <div className="tool-card mcp-server-card">
        <div className="mcp-server-head">
          {preset !== undefined ? (
            <BrandIcon kind="mcp" id={preset.id} name={preset.name} size={38} />
          ) : (
            <span className="brand-icon is-line" aria-hidden="true">
              <Icon name="plug" size={20} />
            </span>
          )}
          <div className="mcp-server-title">
            <h3 title={server.name}>{server.name}</h3>
            {preset !== undefined && preset.name !== server.name && (
              <span className="field-hint">From the {preset.name} setup</span>
            )}
          </div>
          <span
            className={`status-pill ${server.enabled ? 'status-succeeded' : 'status-paused'}`}
          >
            {server.enabled ? 'Enabled' : 'Disabled'}
          </span>
        </div>
        <CloseButton
          variant="card"
          label={`Remove '${server.name}'`}
          title={`Remove '${server.name}'`}
          onClose={onDelete}
        />
        <div
          className="tool-version"
          style={{ marginTop: 6 }}
          title={[server.command, ...server.args].join(' ')}
        >
          {server.command} {server.args.join(' ')}
        </div>
        <div className="card-actions mcp-server-actions">
          <button
            className="btn btn-ghost"
            aria-expanded={tools !== null}
            disabled={tools?.state === 'loading'}
            onClick={() => {
              if (tools === null) listTools();
              else setTools(null);
            }}
          >
            {tools === null
              ? 'List tools'
              : tools.state === 'loading'
                ? 'Listing…'
                : 'Hide tools'}
          </button>
          {check?.state === 'checking' ? (
            <button
              className="btn btn-ghost"
              onClick={() => {
                void getBackend().cancelMcpCheck(server.id);
              }}
            >
              Cancel check
            </button>
          ) : check !== null ? (
            <button
              className="btn btn-ghost"
              aria-expanded
              onClick={() => {
                setCheck(null);
              }}
            >
              Hide check
            </button>
          ) : (
            <button
              className="btn btn-ghost"
              title="Starts the app, asks what it can do and compares that with your workflows. It uses nothing."
              onClick={runCheck}
            >
              Check this app
            </button>
          )}
          <button
            className="btn"
            onClick={() => {
              onEdit(server);
            }}
          >
            Edit
          </button>
        </div>
      </div>
      {update !== null && !dismissed && (
        <div className="attached-details">
          <Notice
            inline
            variant="info"
            style={{ marginTop: 10, marginBottom: 0 }}
            dismissLabel={`Keep '${server.name}' as it is`}
            onDismiss={() => {
              const next = [...dismissedUpdates(), updateKey];
              setDismissedKeys(next);
              writeLocal(DISMISSED_UPDATES_KEY, JSON.stringify(next));
            }}
          >
            <strong>Saved from an older {update.preset.name} setup.</strong>
            <ul className="mcp-update-changes" aria-label={`Changes to ${server.name}`}>
              {update.changes.map((change) =>
                change.what === 'name' ? (
                  <li key="name">
                    Name: “{change.from}” <span aria-hidden="true">→</span>{' '}
                    <span className="sr-only">becomes</span> “{change.to}”
                  </li>
                ) : (
                  <li key="command">
                    Command: <code>{change.from}</code> <span aria-hidden="true">→</span>{' '}
                    <span className="sr-only">becomes</span> <code>{change.to}</code>
                  </li>
                ),
              )}
            </ul>
            {update.note !== undefined && (
              <p className="field-hint" style={{ margin: '0 0 8px' }}>
                {update.note}
              </p>
            )}
            <p className="field-hint" style={{ margin: '0 0 8px' }}>
              Workflows keep using this app. After saving, choose Check this app to see
              that it still has what they need.
            </p>
            <button
              className="btn btn-inline"
              onClick={() => {
                onEdit(update.updated);
              }}
            >
              Review the update
            </button>
          </Notice>
        </div>
      )}
      {check !== null && (
        <div className="attached-details" aria-live="polite">
          {check.state === 'checking' && (
            <p className="field-hint">
              Starting the app and asking what it can do. This can take 45 seconds…
            </p>
          )}
          {check.state === 'done' && (
            <>
              <CheckList
                label={`Check of ${check.report.serverName}`}
                items={check.report.items}
              />
              <button className="btn btn-ghost btn-inline" onClick={runCheck}>
                Check again
              </button>
            </>
          )}
          {check.state === 'error' && (
            <Notice inline variant="error" style={{ marginBottom: 0 }}>
              Checking {server.name} failed: {check.message}
            </Notice>
          )}
        </div>
      )}
      {tools !== null && (
        <div className="attached-details">
          {tools.state === 'loading' && (
            <p className="field-hint" aria-live="polite">
              Listing tools…
            </p>
          )}
          {tools.state === 'ready' && tools.tools.length === 0 && (
            <p className="field-hint">
              It started, but has no tools. Often a key or a sign-in is missing.
            </p>
          )}
          {tools.state === 'ready' && tools.tools.length > 0 && (
            <McpToolsList tools={tools.tools} onRefresh={listTools} />
          )}
          {tools.state === 'error' && (
            <Notice inline variant="error" style={{ marginBottom: 0 }}>
              Listing tools for {server.name} failed: {tools.message}
            </Notice>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Compact MCP tool browser. Servers like the Jira one expose 60+ tools with
 * multi-paragraph descriptions — rendering them inline would stretch the card
 * for pages. So: one row per tool (name + first line), a filter box, a
 * capped scroll region, and the full text one click away in <details>.
 */
function McpToolsList({
  tools,
  onRefresh,
}: {
  tools: McpToolInfo[];
  onRefresh: () => void;
}): React.JSX.Element {
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLowerCase();
  const visible =
    query === ''
      ? tools
      : tools.filter(
          (t) =>
            t.name.toLowerCase().includes(query) ||
            t.description.toLowerCase().includes(query),
        );
  return (
    <div>
      <p className="field-hint mcp-tools-count">
        {tools.length} tool{tools.length === 1 ? '' : 's'}
        {query !== '' &&
          ` · ${String(visible.length)} match${visible.length === 1 ? '' : 'es'}`}
        <button className="btn btn-ghost btn-inline" onClick={onRefresh}>
          Refresh
        </button>
      </p>
      {tools.length > 5 && (
        <input
          className="input"
          style={{ marginBottom: 6 }}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
          }}
          placeholder="Filter tools…"
          aria-label="Filter MCP tools"
        />
      )}
      {visible.length === 0 ? (
        <p className="field-hint">No tool fits “{filter.trim()}”.</p>
      ) : (
        <ul className="mcp-tools-list" aria-label="MCP tools">
          {visible.map((t) => (
            <li key={t.name} className="mcp-tool-row">
              <details>
                <summary
                  className="mcp-tool-summary"
                  title={t.description !== '' ? t.description : t.name}
                >
                  <code className="mcp-tool-name">{t.name}</code>
                  {firstLine(t.description) !== '' && (
                    <span className="mcp-tool-brief">{firstLine(t.description)}</span>
                  )}
                </summary>
                {t.description !== '' && <p className="mcp-tool-full">{t.description}</p>}
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function firstLine(text: string): string {
  const line = text.split('\n', 1)[0]?.trim() ?? '';
  return line.length > 140 ? `${line.slice(0, 140)}…` : line;
}

const AUTH_LABEL: Record<McpPreset['auth'], string> = {
  none: 'No sign-in',
  env: 'Needs a key',
  oauth: 'Browser sign-in',
  login: 'One-time login',
};

/** How many business apps the list shows before a person asks for all. */
const FEW_APPS = 6;

function McpPresetPicker({
  servers,
  onBusiness,
  onPick,
  onFound,
  onCancel,
}: {
  servers: McpServerConfig[];
  /** Connect a business app, which has ready actions and needs no program. */
  onBusiness: (app: BusinessApp) => void;
  onPick: (preset: McpPreset | null) => void;
  onFound: (app: RegistryApp) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | McpCategory>('all');
  const [showUsed, setShowUsed] = useState(false);
  const [allBusiness, setAllBusiness] = useState(false);
  const used = presetsInUse(servers);
  const needle = query.trim().toLowerCase();
  const list = MCP_PRESETS.filter(
    (preset) =>
      (showUsed || !used.has(preset.id)) &&
      (category === 'all' || preset.category === category) &&
      (needle === '' ||
        [preset.name, preset.summary, preset.category]
          .map(findable)
          .join(' ')
          .toLowerCase()
          .includes(needle)),
  );
  const usedPresets = MCP_PRESETS.filter((preset) => used.has(preset.id));
  // “invoice” finds the apps that have an action for it.
  const business =
    category !== 'all'
      ? []
      : needle === ''
        ? BUSINESS_APPS
        : BUSINESS_APPS.filter((app) =>
            findAppChoices(needle).choices.some((choice) => choice.app.id === app.id),
          );
  const fields = (
    <div className="modal-body">
      <p className="field-hint">
        Choose an app. You see how to sign in, and nothing starts before you save it.
      </p>
      <div className="mcp-picker-bar">
        <input
          className="input"
          type="search"
          aria-label="Search apps"
          placeholder="Search Google, GitHub, Slack, docs…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Segmented
          label="Kind of app"
          size="small"
          value={category}
          onChange={setCategory}
          options={[
            { value: 'all', label: 'All' },
            ...MCP_CATEGORIES.map((c) => ({ value: c, label: c })),
          ]}
        />
      </div>
      {business.length > 0 && (
        <section className="app-ways" aria-label="Business apps with ready actions">
          <h4 className="field-label">Business apps with ready actions</h4>
          <p className="field-hint">
            For steps such as “Create a draft invoice”. You connect the app once and fill
            in a small form, without AI.
          </p>
          <AppTiles
            apps={allBusiness || needle !== '' ? business : business.slice(0, FEW_APPS)}
            connections={[]}
            onOpen={onBusiness}
          />
          {!allBusiness && needle === '' && business.length > FEW_APPS && (
            <button
              type="button"
              className="btn btn-ghost btn-inline app-more"
              onClick={() => setAllBusiness(true)}
            >
              Show all {business.length} business apps
            </button>
          )}
        </section>
      )}
      {business.length > 0 && list.length > 0 && (
        <h4 className="field-label">Apps that an AI step can use (MCP)</h4>
      )}
      <div className="mcp-preset-grid">
        {list.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="mcp-preset-tile"
            aria-label={`Set up ${preset.name}`}
            aria-describedby={`mcp-preset-${preset.id}`}
            onClick={() => onPick(preset)}
          >
            <BrandIcon kind="mcp" id={preset.id} name={preset.name} size={38} />
            <span className="mcp-tile-text">
              <strong>{preset.name}</strong>
              <span id={`mcp-preset-${preset.id}`}>{preset.summary}</span>
              <span className="mcp-tile-tags">
                {used.has(preset.id) && <span className="tag tag-green">Set up</span>}
                <span className="tag">{AUTH_LABEL[preset.auth]}</span>
                {preset.readOnly && <span className="tag tag-green">Read-only</span>}
                {preset.ticket === true && (
                  <span className="tag tag-blue">Ticket steps</span>
                )}
              </span>
            </span>
          </button>
        ))}
        <button
          type="button"
          className="mcp-preset-tile is-blank"
          onClick={() => onPick(null)}
        >
          <span className="brand-icon is-line" aria-hidden="true">
            <Icon name="plus" size={20} />
          </span>
          <span className="mcp-tile-text">
            <strong>Another app</strong>
            <span>For developers: any MCP server that starts with a command.</span>
          </span>
        </button>
      </div>
      {list.length === 0 && (
        <p className="field-hint">
          {needle === ''
            ? 'You have all of these. Choose Another app, or Add another one below.'
            : `There is no ready setup for “${query}”. Search the public list below, or choose Another app.`}
        </p>
      )}
      <RegistrySearch query={query} onPick={onFound} />
      {usedPresets.length > 0 && (
        <p className="field-hint mcp-picker-used">
          {showUsed ? 'Marked Set up: ' : 'Hidden because you already set them up: '}
          {usedPresets.map((preset, i) => {
            const names = (used.get(preset.id) ?? []).filter((n) => n !== preset.name);
            return (
              <span key={preset.id}>
                {i > 0 && ', '}
                <strong>{preset.name}</strong>
                {names.length > 0 && ` (as ${names.map((n) => `“${n}”`).join(', ')})`}
              </span>
            );
          })}
          .{' '}
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => {
              setShowUsed((on) => !on);
            }}
          >
            {showUsed ? 'Hide them' : 'Add another one'}
          </button>
        </p>
      )}
    </div>
  );
  return (
    <>
      <h3 className="modal-title">Add an app</h3>
      {fields}
      <div className="modal-footer">
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

function McpPresetGuide({ preset }: { preset: McpPreset }): React.JSX.Element {
  const system = useSystem();
  const snippet = system === null ? '' : mcpEnvSnippet(preset, system);
  const names = [...preset.env, ...(preset.envOptional ?? [])];
  return (
    <div className="mcp-guide">
      <div className="mcp-guide-tags">
        <span className="tag">{preset.category}</span>
        <span className="tag">{AUTH_LABEL[preset.auth]}</span>
        {preset.readOnly && <span className="tag tag-green">Read-only</span>}
        {preset.ticket === true && (
          <span className="tag tag-blue">Works with Ticket steps</span>
        )}
        <span className="tag">Needs {preset.needs}</span>
      </div>
      <p className="mcp-guide-summary">{preset.summary}</p>
      <ol className="mcp-guide-steps">
        {preset.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {names.length > 0 && (
        <details className="mcp-guide-env">
          <summary>Or keep them in your terminal instead</summary>
          {snippet !== '' && <div className="log-block">{snippet}</div>}
          <McpEnvironmentCheck
            names={names}
            actions={
              snippet !== '' && <CopyButton text={snippet} label="Copy the lines" />
            }
          />
        </details>
      )}
      {preset.tools.length > 0 && (
        <details className="mcp-guide-tools">
          <summary>Tools to call from an App tool step</summary>
          <ul>
            {preset.tools.map((tool) => (
              <li key={tool.name}>
                <code>{tool.name}</code> <span className="field-hint">{tool.args}</span>
              </li>
            ))}
          </ul>
          <p className="field-hint">After saving, List tools shows all of them.</p>
        </details>
      )}
      <p className="field-hint mcp-guide-source">
        Source: <code>{preset.source}</code>{' '}
        <CopyButton
          className="btn btn-ghost btn-inline"
          text={preset.source}
          label="Copy link"
        />
      </p>
    </div>
  );
}

/** Connects a business app from the list of all apps. */
function BusinessAppSetup({
  app,
  onBack,
  onDone,
}: {
  app: BusinessApp;
  onBack: () => void;
  onDone: () => void;
}): React.JSX.Element {
  const { connections } = useAppConnections();
  const [connecting, setConnecting] = useState(false);
  const [made, setMade] = useState<AppConnection | null>(null);
  const own = (connections ?? []).filter((one) => one.app === appFamily(app));
  // An account of Microsoft that is there already is allowed one thing more.
  const account = isMicrosoftApp(app)
    ? own.find((one) => lacksPermission(app, one).length > 0)
    : undefined;
  const ready = made ?? own.find((one) => lacksPermission(app, one).length === 0);
  return (
    <>
      <h3 className="modal-title app-title">
        <BrandIcon kind="mcp" id={app.id} name={app.name} size={28} />
        {app.name}
      </h3>
      <div className="modal-body">
        <p>{app.about}</p>
        {ready !== undefined && (
          <Notice inline>
            “{ready.name}” is connected. Open a workflow, choose “Add a step” and type
            what it should do, such as “{appDeeds(app)[0]?.name ?? app.name}”. You find
            the connection in Settings under Apps.
          </Notice>
        )}
        <h4 className="field-label">What a step can do there</h4>
        <ul className="app-gives">
          {appDeeds(app).map((deed) => (
            <li key={deed.id}>
              <strong>{deed.name}.</strong> <span>{deed.help}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
        <button type="button" className="btn btn-ghost" onClick={onDone}>
          {made === null ? 'Cancel' : 'Done'}
        </button>
        {!pairedBrowser() && (
          <button
            type="button"
            className={ready === undefined ? 'btn btn-primary' : 'btn'}
            disabled={connections === null}
            onClick={() => setConnecting(true)}
          >
            {ready === undefined ? `Connect ${app.name}` : 'Connect another one'}
          </button>
        )}
      </div>
      {connecting && (
        <AppConnect
          app={app}
          connections={own}
          {...(account !== undefined && { existing: account })}
          onClose={() => setConnecting(false)}
          onConnected={(connection) => {
            setConnecting(false);
            setMade(connection);
          }}
        />
      )}
    </>
  );
}

/** The file or folder that a ready setup needs, while its arguments still fit. */
function pathOf(
  preset: McpPreset | undefined,
  args: readonly string[],
): { at: number; value: string; placeholder: string; pick: 'file' | 'folder' } | null {
  const placeholder = preset?.placeholder;
  if (placeholder?.startsWith('/path/to/') !== true) return null;
  const at = preset?.args.indexOf(placeholder) ?? -1;
  const value = args[at];
  if (value === undefined || args.length !== preset?.args.length) return null;
  return {
    at,
    value: value === placeholder ? '' : value,
    placeholder,
    pick: /\.\w+$/.test(placeholder) ? 'file' : 'folder',
  };
}

export function McpEditor({
  initial,
  servers,
  onCancel,
  onSave,
  idPrefix = 'mcp',
}: {
  initial: McpServerConfig;
  /** Saved servers, so the setup list can leave out what is already set up. */
  servers: McpServerConfig[];
  onCancel: () => void;
  onSave: (s: McpServerConfig) => void;
  /** Keeps field ids unique when the wizard shows the editor. */
  idPrefix?: string;
}): React.JSX.Element {
  const [form, setForm] = useState<McpServerConfig>(initial);
  const system = useSystem();
  const isNew = initial.name.trim() === '' && initial.command.trim() === '';
  const [picking, setPicking] = useState(isNew);
  const [presetId, setPresetId] = useState<string | null>(
    () => matchMcpPreset(initial)?.id ?? null,
  );
  const [found, setFound] = useState<RegistryApp | null>(null);
  const [business, setBusiness] = useState<BusinessApp | null>(null);
  const preset = MCP_PRESETS.find((p) => p.id === presetId);
  const placeholders = [
    ...(preset?.placeholder === undefined ? [] : [preset.placeholder]),
    ...(found?.placeholders ?? []),
  ];
  const ownPath = pathOf(preset, form.args);
  const validation = useSubmitValidation([
    ...validateMcpServer(form),
    ...placeholders
      .filter((mark) => form.args.some((arg) => arg.includes(mark)))
      .map((mark) => `Replace ${mark} in the arguments with your own value.`),
  ]);
  const set = (patch: Partial<McpServerConfig>): void => {
    setForm((f) => ({ ...f, ...patch }));
  };
  if (picking)
    return business !== null ? (
      <BusinessAppSetup
        app={business}
        onBack={() => setBusiness(null)}
        onDone={onCancel}
      />
    ) : (
      <McpPresetPicker
        servers={servers}
        onBusiness={setBusiness}
        onCancel={onCancel}
        onFound={(app) => {
          setPresetId(null);
          setFound(app);
          setForm(({ keys: _keys, ...f }) => ({
            ...f,
            name: uniqueName(
              app.name,
              servers.filter((s) => s.id !== f.id).map((s) => s.name),
            ),
            command: app.command,
            args: [...app.args],
          }));
          setPicking(false);
        }}
        onPick={(chosen) => {
          setFound(null);
          setPresetId(chosen?.id ?? null);
          setForm(({ keys: _keys, ...f }) =>
            // Keys chosen for one app never go to the next one.
            chosen === null
              ? { ...f, name: '', command: '', args: [] }
              : {
                  ...f,
                  // A second server from one setup gets its own name.
                  name: uniqueName(
                    chosen.name,
                    servers.filter((s) => s.id !== f.id).map((s) => s.name),
                  ),
                  command: chosen.command,
                  args: [...chosen.args],
                },
          );
          setPicking(false);
        }}
      />
    );
  const fields = (
    <div className="modal-body">
      {preset !== undefined && olderMcpSetup(form) !== undefined && (
        <Notice inline variant="warn" style={{ marginBottom: 10 }}>
          This app still has the setup of an older version (
          <code>{[form.command, ...form.args].join(' ')}</code>). The guide below is for
          the current {preset.name} setup.{' '}
          {olderMcpSetup(form)?.note ??
            'Its sign-in and tools can differ until you update it.'}
        </Notice>
      )}
      {preset !== undefined && <McpPresetGuide preset={preset} />}
      {found !== null && <RegistryGuide app={found} />}
      <div className="field">
        <label className="field-label" htmlFor={`${idPrefix}-name`}>
          Name
        </label>
        <input
          id={`${idPrefix}-name`}
          className="input"
          value={form.name}
          placeholder="My server"
          onChange={(e) => {
            set({ name: e.target.value });
          }}
        />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div className="field">
          <label className="field-label" htmlFor={`${idPrefix}-cmd`}>
            Command
          </label>
          <input
            id={`${idPrefix}-cmd`}
            className="input input-mono"
            value={form.command}
            placeholder={`npx / uvx / docker / ${examplePath('server', system)}`}
            onChange={(e) => {
              set({ command: e.target.value });
            }}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${idPrefix}-enabled`}>
            State
          </label>
          <select
            id={`${idPrefix}-enabled`}
            className="input"
            value={form.enabled ? 'on' : 'off'}
            onChange={(e) => {
              set({ enabled: e.target.value === 'on' });
            }}
          >
            <option value="on">Enabled</option>
            <option value="off">Disabled</option>
          </select>
        </div>
      </div>
      <AppKeys
        value={form.keys ?? {}}
        needed={preset?.env ?? found?.needed.map((value) => value.variable) ?? []}
        optional={
          preset?.envOptional ?? found?.optional.map((value) => value.variable) ?? []
        }
        onChange={(keys) => {
          setForm((f) => {
            const args = found === null ? f.args : argsWithKeys(found, f.args, keys);
            const next: McpServerConfig = { ...f, keys, args };
            if (Object.keys(keys).length === 0) delete next.keys;
            return next;
          });
        }}
      />
      {ownPath !== null && (
        <DirPicker
          id={`${idPrefix}-path`}
          label={
            ownPath.pick === 'file'
              ? 'The file that it uses'
              : 'The folder that it may use'
          }
          pick={ownPath.pick}
          value={ownPath.value}
          onChange={(path) => {
            const next = path === '' ? ownPath.placeholder : path;
            set({ args: form.args.map((arg, at) => (at === ownPath.at ? next : arg)) });
          }}
        />
      )}
      <div className="field">
        <label className="field-label" htmlFor={`${idPrefix}-args`}>
          What the command gets (one per line, no keys)
        </label>
        <LinesTextarea
          id={`${idPrefix}-args`}
          rows={Math.min(8, Math.max(2, form.args.length))}
          value={form.args}
          onChange={(args) => {
            set({ args });
          }}
        />
      </div>
    </div>
  );
  return (
    <>
      <div className="mcp-editor-head">
        {preset !== undefined && (
          <BrandIcon kind="mcp" id={preset.id} name={preset.name} size={40} />
        )}
        <h3 style={{ margin: 0 }}>{preset?.name ?? found?.name ?? 'MCP server'}</h3>
        {isNew && (
          <button className="btn btn-ghost btn-inline" onClick={() => setPicking(true)}>
            Choose another setup
          </button>
        )}
      </div>
      {fields}
      <div className="modal-footer">
        <FormError error={validation.error} />
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          onClick={() =>
            validation.attempt(() => {
              const own = preset === undefined && found === null;
              const gone = Object.keys(initial.keys ?? {}).filter(
                // “No key” for these. Others may come from the computer itself.
                (name) => name.startsWith('ORCHEVIA_') && !form.keys?.[name],
              );
              onSave(own ? { ...form, args: argsWithoutKeys(form.args, gone) } : form);
            })
          }
        >
          Save app
        </button>
      </div>
    </>
  );
}

function McpEnvironmentCheck({
  names,
  actions,
}: {
  names: string[];
  /** More buttons shown beside the check. */
  actions?: React.ReactNode;
}): React.JSX.Element {
  const system = useSystem();
  const [envState, setEnvState] = useState<{ name: string; present: boolean }[] | null>(
    null,
  );
  const [checking, setChecking] = useState(false);
  const checkEnv = (): void => {
    setChecking(true);
    void getBackend()
      .mcpEnvPresent(names)
      .then(setEnvState)
      .catch(() => {
        setEnvState(null);
      })
      .finally(() => {
        setChecking(false);
      });
  };
  return (
    <div style={{ marginTop: 8 }}>
      <div className="modal-actions" style={{ marginTop: 0 }}>
        {actions}
        <button className="btn" disabled={checking} onClick={checkEnv}>
          {checking ? 'Checking…' : 'Check if Orchevia sees them'}
        </button>
      </div>
      {envState !== null && (
        <div style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {envState.map((v) => (
              <span
                key={v.name}
                className={`status-pill ${v.present ? 'status-succeeded' : 'status-cancelled'}`}
                title={
                  v.present
                    ? `${v.name} is there (Orchevia never shows it)`
                    : `${v.name} is not there for Orchevia`
                }
              >
                {v.present ? '✓' : '✕'} {v.name}
              </span>
            ))}
          </div>
          <p className="field-hint" style={{ marginTop: 6 }}>
            Orchevia looks only whether they are there. If your terminal has them, start{' '}
            <code>
              {system === 'macos'
                ? '/Applications/Orchevia.app/Contents/MacOS/orchevia'
                : 'orchevia'}
            </code>{' '}
            from that terminal and check again.
          </p>
        </div>
      )}
    </div>
  );
}
