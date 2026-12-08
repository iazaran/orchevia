import { useEffect, useState } from 'react';
import { uniqueName } from '../lib/unique-name';
import { getBackend } from '../lib/backend';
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
import {
  ADAPTERS,
  AGENT_SETUP_GUIDE,
  AGENT_SIGN_IN,
  BUILTIN_ADAPTERS,
  CLI_PRESET_TOOL_PREFIX,
} from '../lib/agents';
import { readLocal, writeLocal } from '../lib/storage';
import { AgentAbilitiesPanel } from './AgentAbilities';
import { AgentPermissionsSettings } from './AgentPermissions';
import { confirmDialog } from './ConfirmDialog';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { FormError, useSubmitValidation } from './FormValidation';
import { errorMessage } from '../lib/errors';
import { UpdatesSection } from './Updates';
import { LinesTextarea } from './DraftText';
import { CheckList, SetupCheckPanel } from './SetupCheck';
import { CopyButton } from './CopyButton';
import { Segmented } from './Segmented';
import { DirPicker } from './DirPicker';
import {
  MEDIA_TOOLS,
  validateWorkspaceRoot,
  WORKSPACE_ROOT_SETTING,
} from '../lib/outputs';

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
            ? 'Workspace folder set back to the default.'
            : 'Workspace folder saved. New runs use it.',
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
        Commands and agents in a workflow without a project folder run in{' '}
        <code>{workspaceRoot ?? '…'}/&lt;Workflow name&gt; (&lt;id&gt;)</code>, created on
        the first run. Each run in Runs lists the files its steps made. Workflows with a
        project folder keep using it.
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
          label="Workspace folder (blank = Documents/Orchevia in your home folder)"
          value={value}
          placeholder={workspaceRoot ?? '/path/to/folder'}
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
            Use the default
          </button>
        </div>
      </div>
    </section>
  );
}

export function EnvironmentView(): React.JSX.Element {
  const tools = useAppStore((s) => s.tools);
  const adapters = useAppStore((s) => s.adapters);
  const profiles = useAppStore((s) => s.profiles);
  const mcpServers = useAppStore((s) => s.mcpServers);
  const githubState = useAppStore((s) => s.githubState);
  const refreshTools = useAppStore((s) => s.refreshTools);
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const refreshIntegrations = useAppStore((s) => s.refreshIntegrations);
  const setView = useAppStore((s) => s.setView);

  const [editing, setEditing] = useState<McpServerConfig | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  const [diagnostics, setDiagnostics] = useState<string | null>(null);

  const refreshAll = (): void => {
    void Promise.all([refreshTools(), refreshProfiles(), refreshIntegrations()]);
  };

  const openGuide = (url: string): void => {
    void getBackend()
      .openExternalUrl(url)
      .catch((error: unknown) => setMessage(errorMessage(error), 'error'));
  };

  const newServer = (): void => {
    setEditing({ id: newMcpId(), name: '', command: '', args: [], enabled: true });
  };

  const saveServer = (server: McpServerConfig): void => {
    const errors = validateMcpServer(server);
    if (errors.length > 0) {
      setMessage(errors[0] ?? 'Invalid server.', 'error');
      return;
    }
    void getBackend()
      .saveMcpServer(server)
      .then(() => refreshIntegrations())
      .then(() => {
        setEditing(null);
        setMessage(`Saved MCP server '${server.name}'.`);
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const removeServer = (id: string, name: string): void => {
    void confirmDialog({
      title: `Delete MCP server '${name}'?`,
      message: 'Workflows using it will fail validation.',
      confirmLabel: 'Delete',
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

  // Scroll to the section and move keyboard focus there, as a fragment link
  // would; no smooth scrolling for people who ask for reduced motion.
  const jump = (id: string): void => {
    const target = document.getElementById(id);
    if (target === null) return;
    let reduced = false;
    try {
      reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      // No media queries (tests): scroll smoothly.
    }
    target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    target.focus({ preventScroll: true });
  };

  // Another page asked for a section (the update banner's How to update),
  // before this view opened or while it is open.
  const pendingSection = useAppStore((s) => s.pendingEnvironmentSection);
  useEffect(() => {
    if (pendingSection === null) return;
    useAppStore.getState().setPendingEnvironmentSection(null);
    const target = document.getElementById(pendingSection);
    target?.scrollIntoView({ block: 'start' });
    target?.focus({ preventScroll: true });
  }, [pendingSection]);

  const developerTools = tools.filter((tool) => tool.id === 'git' || tool.id === 'gh');
  const mediaTools = tools.filter((tool) => isMediaTool(tool.id));
  // Preset CLIs show only when found: Agents lists them all with install lines.
  const agentTools = tools.filter(
    (tool) =>
      tool.id !== 'git' &&
      tool.id !== 'gh' &&
      !isMediaTool(tool.id) &&
      (tool.installed || !tool.id.startsWith(CLI_PRESET_TOOL_PREFIX)),
  );

  return (
    <>
      <div className="topbar">
        <h1>Connections &amp; tools</h1>
        <span className="topbar-sub">
          What your AI may do and use, the apps you connect (MCP) and your local tools.
        </span>
        <div className="topbar-actions">
          <button className="btn btn-primary" onClick={newServer}>
            + New MCP server
          </button>
          <button className="btn" onClick={refreshAll}>
            Re-detect
          </button>
        </div>
      </div>
      <div className="view environment-view">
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
        <nav className="page-jump" aria-label="Environment sections">
          {ENVIRONMENT_SECTIONS.map((section) => (
            <a
              key={section.id}
              href={`#${section.id}`}
              className="page-jump-link"
              onClick={(event) => {
                event.preventDefault();
                jump(section.id);
              }}
            >
              {section.label}
              {section.id === 'env-mcp' && mcpServers.length > 0 && (
                <span className="page-jump-count">{mcpServers.length}</span>
              )}
            </a>
          ))}
        </nav>

        <section id="env-agents" aria-labelledby="env-agents-title" tabIndex={-1}>
          <h2 id="env-agents-title" className="section-title">
            Agents
          </h2>
          <p className="field-hint section-hint">
            {profiles.length === 1
              ? '1 profile configured.'
              : `${String(profiles.length)} profiles configured.`}{' '}
            Choose once what Claude Code and Codex may do in a workflow step and what they
            bring from your own setup. Fine-tune any profile in AI agents.
          </p>
          <div className="section-actions">
            <button
              className="btn btn-ghost"
              onClick={() => {
                setView('agents');
              }}
            >
              AI agents <span aria-hidden="true">→</span>
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => openGuide(AGENT_SETUP_GUIDE)}
            >
              Agent setup guide
            </button>
          </div>

          <h3 id="agent-permissions" className="subsection-title">
            Permissions
          </h3>
          <p className="field-hint section-hint">
            Headless Claude Code and Codex cannot ask for permission while a step runs.
            Other agents use their own CLI settings.
          </p>
          <div>
            <AgentPermissionsSettings />
          </div>

          <h3 id="agent-abilities" className="subsection-title">
            Abilities from your own setup
          </h3>
          <AgentAbilitiesPanel />

          <h3 id="setup-check" className="subsection-title">
            Setup check
          </h3>
          <SetupCheckPanel profiles={profiles} />
        </section>

        <section id="env-mcp" aria-labelledby="env-mcp-title" tabIndex={-1}>
          <h2 id="env-mcp-title" className="section-title">
            MCP servers ({mcpServers.length})
          </h2>
          <p className="field-hint section-hint">
            Orchevia’s own servers for MCP Tool and Ticket steps. Start from{' '}
            {String(MCP_PRESETS.length)} ready-made setups such as Google Workspace,
            GitHub, Slack, Jira, Notion and Microsoft 365; credentials stay in your shell.
            Agent steps also reach the connectors set up in Claude Code or Codex, listed
            under Agents.
          </p>
          <div className="section-actions">
            <button className="btn btn-ghost" onClick={() => openGuide(MCP_SETUP_GUIDE)}>
              MCP setup guide
            </button>
          </div>
          {mcpServers.length === 0 ? (
            <div className="empty-inline">
              No MCP servers yet. Choose <strong>+ New MCP server</strong> at the top to
              pick a setup.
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

        <section id="env-tools" aria-labelledby="env-tools-title" tabIndex={-1}>
          <h2 id="env-tools-title" className="section-title">
            Local tools
          </h2>
          <p className="field-hint section-hint">
            Optional: the app works with or without them. Install and sign in to the tools
            you use, then choose Re-detect.
          </p>
          {tools.length === 0 ? (
            <p className="field-hint">Detecting tools…</p>
          ) : (
            <div className="tool-grid">
              {[...developerTools, ...agentTools].map((tool) => (
                <LocalToolCard
                  key={tool.id}
                  tool={tool}
                  githubState={tool.id === 'gh' ? githubState : null}
                />
              ))}
            </div>
          )}
          {adapters.length > 0 && agentTools.length === 0 && tools.length > 0 && (
            <p className="field-hint">No AI CLI found yet.</p>
          )}
          {mediaTools.length > 0 && (
            <>
              <h3 id="media-tools" className="subsection-title">
                Media and documents
              </h3>
              <p className="field-hint section-hint">
                Content, image, audio and video templates use these through Command steps,
                and agents use them when they are installed. Nothing here is required.
              </p>
              <div className="tool-grid">
                {mediaTools.map((tool) => (
                  <LocalToolCard key={tool.id} tool={tool} githubState={null} />
                ))}
              </div>
            </>
          )}
        </section>

        <WorkspaceSection />

        {editing !== null && (
          <Modal
            label="MCP server editor"
            onClose={() => {
              setEditing(null);
            }}
            closeLabel="Close server editor"
            onBackdrop={() => {
              setEditing(null);
            }}
            maxWidth={880}
          >
            <div>
              <McpEditor
                initial={editing}
                servers={mcpServers}
                onCancel={() => {
                  setEditing(null);
                }}
                onSave={saveServer}
              />
            </div>
          </Modal>
        )}

        {/* UpdatesSection is its own "Updates" region. */}
        <div id="env-updates" tabIndex={-1}>
          <h2 className="section-title">Updates</h2>
          <UpdatesSection />
        </div>

        <section
          id="env-diagnostics"
          aria-labelledby="env-diagnostics-title"
          tabIndex={-1}
        >
          <h2 id="env-diagnostics-title" className="section-title">
            Diagnostics
          </h2>
          <p className="field-hint section-hint">
            Local-only support bundle: versions, counts, tool availability, recent error
            titles. No prompts, files, or credentials. Review it before sharing.
          </p>
          <div className="section-actions">
            <button
              className="btn"
              onClick={() => {
                void getBackend()
                  .diagnosticsBundle()
                  .then((json) => {
                    setDiagnostics(json);
                    setMessage(null);
                  })
                  .catch((err: unknown) => {
                    setMessage(errorMessage(err), 'error');
                  });
              }}
            >
              Export diagnostics bundle
            </button>
          </div>
        </section>
        {diagnostics !== null && (
          <DiagnosticsModal
            bundle={diagnostics}
            onClose={() => {
              setDiagnostics(null);
            }}
          />
        )}
      </div>
    </>
  );
}

const ENVIRONMENT_SECTIONS = [
  { id: 'env-agents', label: 'Agents' },
  { id: 'env-mcp', label: 'MCP servers' },
  { id: 'env-tools', label: 'Local tools' },
  { id: 'env-workspace', label: 'Workspace' },
  { id: 'env-updates', label: 'Updates' },
  { id: 'env-diagnostics', label: 'Diagnostics' },
] as const;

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
  return (
    <div className="tool-card">
      <div className="tool-card-head">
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
          Git steps run status, commits, branches and worktrees in the folder each step
          names. Templates include a ready Commit + PR flow.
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
            ? 'Install gh and run gh auth login yourself to enable GitHub steps. No tokens ever enter Orchevia.'
            : githubState !== null && !githubState.authenticated
              ? 'Run gh auth login in a terminal. GitHub steps fail with a clear message until then.'
              : 'GitHub steps open pull requests, read checks and post comments.'}
        </p>
      )}
      {media !== undefined && (
        <p className="field-hint" style={{ marginBottom: 0 }}>
          {media.use}
          {!tool.installed && (
            <>
              {' '}
              Install: <code>{media.install}</code>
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
          {AGENT_SIGN_IN[agent].replaceAll('`', '')}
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
    <div className="tool-card mcp-server-card">
      <div className="mcp-server-head">
        {preset !== undefined && (
          <span
            className="mcp-tile-icon"
            aria-hidden="true"
            style={{ background: presetTone(preset.id) }}
          >
            {presetMark(preset)}
          </span>
        )}
        <div className="mcp-server-title">
          <h3>{server.name}</h3>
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
        label={`Delete MCP server '${server.name}'`}
        title={`Delete MCP server '${server.name}'`}
        onClose={onDelete}
      />
      <div
        className="tool-version"
        style={{ marginTop: 6 }}
        title={[server.command, ...server.args].join(' ')}
      >
        {server.command} {server.args.join(' ')}
      </div>
      {update !== null && !dismissed && (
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
            Workflows keep using this server. After saving, choose Check server to see
            that the tools they call are still there.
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
      )}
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
            title="Starts the server, lists its tools and compares them with your workflows. Never calls a tool."
            onClick={runCheck}
          >
            Check server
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
      {check !== null && (
        <div style={{ marginTop: 8 }} aria-live="polite">
          {check.state === 'checking' && (
            <p className="field-hint">
              Checking: starting the server and listing its tools (up to 45 s)…
            </p>
          )}
          {check.state === 'done' && (
            <>
              <CheckList
                label={`Server check for ${check.report.serverName}`}
                items={check.report.items}
              />
              <button className="btn btn-ghost btn-inline" onClick={runCheck}>
                Check again
              </button>
            </>
          )}
          {check.state === 'error' && (
            <Notice variant="error" style={{ marginBottom: 0 }}>
              Checking {server.name} failed: {check.message}
            </Notice>
          )}
        </div>
      )}
      {tools !== null && (
        <div style={{ marginTop: 8 }}>
          {tools.state === 'loading' && (
            <p className="field-hint" aria-live="polite">
              Listing tools…
            </p>
          )}
          {tools.state === 'ready' && tools.tools.length === 0 && (
            <p className="field-hint">
              No tools exposed — the server started but listed none. Check it implements
              MCP tools/list and that its env vars are set.
            </p>
          )}
          {tools.state === 'ready' && tools.tools.length > 0 && (
            <McpToolsList tools={tools.tools} onRefresh={listTools} />
          )}
          {tools.state === 'error' && (
            <Notice variant="error" style={{ marginBottom: 0 }}>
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
        <p className="field-hint">No tools match “{filter.trim()}”.</p>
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

const PRESET_TONES = [
  '#4f86ff',
  '#a78bfa',
  '#34d399',
  '#f59e0b',
  '#f472b6',
  '#22d3ee',
  '#fb7185',
];

const PRESET_MARKS: Record<string, string> = {
  'microsoft-365': 'M365',
  'aws-knowledge': 'AWS',
  'google-workspace': 'GW',
  jira: 'JC',
  postgres: 'PG',
  context7: 'C7',
  'cloudflare-docs': 'CF',
  playwright: 'PW',
  'brave-search': 'BS',
  shortcut: 'SC',
  markitdown: 'MD',
  'hugging-face': 'HF',
  'google-maps': 'GM',
  arxiv: 'aX',
};

/** A short mark for a setup tile: GitHub → GH, Slack → S. */
function presetMark(preset: McpPreset): string {
  const fixed = PRESET_MARKS[preset.id];
  if (fixed !== undefined) return fixed;
  const capitals = preset.name.match(/[A-Z]/g) ?? [];
  return (
    capitals.length >= 2 ? capitals.slice(0, 2).join('') : preset.name.charAt(0)
  ).toUpperCase();
}

function presetTone(id: string): string {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PRESET_TONES[hash % PRESET_TONES.length] ?? '#4f86ff';
}

const AUTH_LABEL: Record<McpPreset['auth'], string> = {
  none: 'No sign-in',
  env: 'Token in your shell',
  oauth: 'Browser sign-in',
  login: 'One-time login',
};

function McpPresetPicker({
  servers,
  onPick,
  onCancel,
}: {
  servers: McpServerConfig[];
  onPick: (preset: McpPreset | null) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | McpCategory>('all');
  const [showUsed, setShowUsed] = useState(false);
  const used = presetsInUse(servers);
  const needle = query.trim().toLowerCase();
  const list = MCP_PRESETS.filter(
    (preset) =>
      (showUsed || !used.has(preset.id)) &&
      (category === 'all' || preset.category === category) &&
      (needle === '' ||
        `${preset.name} ${preset.summary} ${preset.category}`
          .toLowerCase()
          .includes(needle)),
  );
  const usedPresets = MCP_PRESETS.filter((preset) => used.has(preset.id));
  return (
    <div className="mcp-picker">
      <h3 style={{ marginTop: 0 }}>Add an MCP server</h3>
      <p className="field-hint">
        Pick a ready-made setup to prefill the command and see how to sign in, or start
        blank. Nothing runs until you save and choose Check server.
      </p>
      <div className="mcp-picker-bar">
        <input
          className="input"
          type="search"
          aria-label="Search MCP setups"
          placeholder="Search Google, GitHub, Slack, docs…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Segmented
          label="MCP setup category"
          size="small"
          value={category}
          onChange={setCategory}
          options={[
            { value: 'all', label: 'All' },
            ...MCP_CATEGORIES.map((c) => ({ value: c, label: c })),
          ]}
        />
      </div>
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
            <span
              className="mcp-tile-icon"
              aria-hidden="true"
              style={{ background: presetTone(preset.id) }}
            >
              {presetMark(preset)}
            </span>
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
          <span className="mcp-tile-icon" aria-hidden="true">
            +
          </span>
          <span className="mcp-tile-text">
            <strong>Blank server</strong>
            <span>Any stdio MCP server: a command and its arguments.</span>
          </span>
        </button>
      </div>
      {list.length === 0 && (
        <p className="field-hint">
          {needle === ''
            ? 'You already set up every setup here. Start from a blank server, or choose Add another one below.'
            : `No setup matches “${query}”. Start from a blank server.`}
        </p>
      )}
      {usedPresets.length > 0 && (
        <p className="field-hint mcp-picker-used">
          {showUsed ? 'Marked Set up: ' : 'Hidden because you already set them up: '}
          {usedPresets.map((preset, i) => {
            const names = (used.get(preset.id) ?? []).filter((n) => n !== preset.name);
            return (
              <span key={preset.id}>
                {i > 0 && ', '}
                <strong>{preset.name}</strong>
                {names.length > 0 && ` (as “${names.join('”, “')}”)`}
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
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function McpPresetGuide({ preset }: { preset: McpPreset }): React.JSX.Element {
  const snippet = mcpEnvSnippet(preset);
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
      {snippet !== '' && (
        <div className="mcp-guide-env">
          <div className="log-block">{snippet}</div>
          <McpEnvironmentCheck
            names={names}
            actions={<CopyButton text={snippet} label="Copy exports" />}
          />
        </div>
      )}
      <details className="mcp-guide-tools">
        <summary>Tools to call from an MCP Tool step</summary>
        <ul>
          {preset.tools.map((tool) => (
            <li key={tool.name}>
              <code>{tool.name}</code> <span className="field-hint">{tool.args}</span>
            </li>
          ))}
        </ul>
        <p className="field-hint">
          Press List tools after saving to see every tool with its description.
        </p>
      </details>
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
  const isNew = initial.name.trim() === '' && initial.command.trim() === '';
  const [picking, setPicking] = useState(isNew);
  const [presetId, setPresetId] = useState<string | null>(
    () => matchMcpPreset(initial)?.id ?? null,
  );
  const preset = MCP_PRESETS.find((p) => p.id === presetId);
  const placeholder = preset?.placeholder;
  const validation = useSubmitValidation([
    ...validateMcpServer(form),
    ...(placeholder !== undefined && form.args.some((arg) => arg.includes(placeholder))
      ? [`Replace ${placeholder} in the arguments with your own value.`]
      : []),
  ]);
  const set = (patch: Partial<McpServerConfig>): void => {
    setForm((f) => ({ ...f, ...patch }));
  };
  if (picking)
    return (
      <McpPresetPicker
        servers={servers}
        onCancel={onCancel}
        onPick={(chosen) => {
          setPresetId(chosen?.id ?? null);
          setForm((f) =>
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
  return (
    <>
      <div className="mcp-editor-head">
        {preset !== undefined && (
          <span
            className="mcp-tile-icon"
            aria-hidden="true"
            style={{ background: presetTone(preset.id) }}
          >
            {presetMark(preset)}
          </span>
        )}
        <h3 style={{ margin: 0 }}>{preset?.name ?? 'MCP server'}</h3>
        {isNew && (
          <button className="btn btn-ghost btn-inline" onClick={() => setPicking(true)}>
            Choose another setup
          </button>
        )}
      </div>
      {preset !== undefined && olderMcpSetup(form) !== undefined && (
        <Notice inline variant="warn" style={{ marginBottom: 10 }}>
          This server still runs the setup earlier versions offered (
          <code>{[form.command, ...form.args].join(' ')}</code>). The guide below is for
          the current {preset.name} setup.{' '}
          {olderMcpSetup(form)?.note ??
            'Its sign-in and tools may differ until you update it.'}
        </Notice>
      )}
      {preset !== undefined && <McpPresetGuide preset={preset} />}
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
            placeholder="npx / uvx / docker / /path/to/server"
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
      <div className="field">
        <label className="field-label" htmlFor={`${idPrefix}-args`}>
          Arguments (one per line, no secrets)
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
      <FormError error={validation.error} />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          className="btn btn-primary"
          onClick={() => validation.attempt(() => onSave(form))}
        >
          Save server
        </button>
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

function DiagnosticsModal({
  bundle,
  onClose,
}: {
  bundle: string;
  onClose: () => void;
}): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    try {
      void navigator.clipboard
        .writeText(bundle)
        .then(() => {
          setCopied(true);
        })
        .catch(() => {
          setCopied(false);
        });
    } catch {
      setCopied(false);
    }
  };
  return (
    <Modal
      label="Diagnostics bundle"
      onClose={onClose}
      closeLabel="Close diagnostics"
      onBackdrop={onClose}
    >
      <div>
        <h3 style={{ marginTop: 0 }}>Diagnostics bundle</h3>
        <p className="field-hint">
          Local-only: versions, counts, tool availability, recent error titles. No
          prompts, files, or credentials. Review before sharing.
        </p>
        <textarea
          className="textarea"
          rows={14}
          readOnly
          value={bundle}
          aria-label="Diagnostics bundle preview"
        />
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button className="btn btn-primary" onClick={copy}>
            {copied ? 'Copied ✓' : 'Copy'}
          </button>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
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
          {checking ? 'Checking…' : 'Check what Orchevia sees'}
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
                    ? `${v.name} is visible to Orchevia (value never shown)`
                    : `${v.name} is NOT visible to the running app`
                }
              >
                {v.present ? '✓' : '✕'} {v.name}
              </span>
            ))}
          </div>
          <p className="field-hint" style={{ marginTop: 6 }}>
            Orchevia shows only whether these variables are present. If they are available
            in your terminal, launch <code>orchevia</code> from that terminal and check
            again.
          </p>
        </div>
      )}
    </div>
  );
}
