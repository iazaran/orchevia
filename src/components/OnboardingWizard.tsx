import { useEffect, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  createDefaultProfile,
  ADAPTERS,
  ADAPTER_LABELS,
  AGENT_INSTALL,
  AGENT_SETUP_GUIDE,
  AGENT_SIGN_IN,
  BUILTIN_ADAPTERS,
  ROLE_FALLBACKS,
  ROLE_LABELS,
  ROLE_PURPOSES,
  SUGGESTED_ROLES,
  profileOptionLabel,
  suggestedProfiles,
  supportsEffort,
  type AdapterKind,
  type AgentProfile,
} from '../lib/agents';
import {
  MCP_PRESETS,
  newMcpId,
  validateMcpServer,
  type McpServerConfig,
} from '../lib/integrations';
import { useAppStore } from '../store';
import { errorMessage } from '../lib/errors';
import { AgentAbilitiesPanel } from './AgentAbilities';
import { AgentPermissionsSettings } from './AgentPermissions';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { SetupCheckPanel } from './SetupCheck';
import { confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { McpEditor, McpServerCard, WorkspaceSection } from './EnvironmentView';
import { Switch } from './Switch';

interface InstallHint {
  id: string;
  name: string;
  blurb: string;
  /** One command that installs it, offered with a Copy button. */
  install?: string;
  steps: string[];
}

const INSTALL_HINTS: InstallHint[] = [
  {
    id: 'git',
    name: 'Git',
    blurb: 'Version control — needed by Git nodes and the Commit + PR flow.',
    steps: [
      'Install: `sudo apt install git` on Linux, `xcode-select --install` on macOS.',
      'Set your identity: `git config --global user.name "Your Name"` and `git config --global user.email "you@example.com"`.',
      'Back here → Re-detect tools.',
    ],
  },
  {
    id: 'gh',
    name: 'GitHub CLI',
    blurb: 'Needed by GitHub nodes (PRs, checks, comments).',
    steps: [
      'Install: `sudo apt install gh` on Linux, `brew install gh` on macOS.',
      'Authenticate: run `gh auth login` in a terminal and complete the flow.',
      'Back here → Re-detect tools.',
    ],
  },
  ...BUILTIN_ADAPTERS.map((id) => ({
    id,
    name: ADAPTERS[id].name,
    blurb: ADAPTERS[id].notes,
    install: AGENT_INSTALL[id],
    steps: [
      `Install it, then check \`${ADAPTERS[id].executable} --version\` in a terminal.`,
      AGENT_SIGN_IN[id],
    ],
  })),
];

/** Render `code` spans inside help strings. */
function rich(text: string): React.ReactNode {
  const parts = text.split('`');
  return parts.map((part, i) =>
    i % 2 === 1 ? <code key={i}>{part}</code> : <span key={i}>{part}</span>,
  );
}

const STEPS = [
  'Welcome',
  'Tools',
  'Agents',
  'Permissions',
  'Abilities',
  'Connect',
  'Workspace',
  'Start',
] as const;

type StepName = (typeof STEPS)[number];

/** Short hints under each step's name in the progress list. */
const STEP_HINTS: Record<StepName, string> = {
  Welcome: 'What Orchevia does',
  Tools: 'CLIs on this computer',
  Agents: 'Profiles for each role',
  Permissions: 'What agents may do',
  Abilities: 'What they bring along',
  Connect: 'GitHub and MCP servers',
  Workspace: 'Files and alerts',
  Start: 'Your first workflow',
};

/** How to install the GitHub CLI on this computer's system. */
const GH_INSTALL_COMMAND = /mac/i.test(navigator.platform)
  ? 'brew install gh'
  : /win/i.test(navigator.platform)
    ? 'winget install --id GitHub.cli'
    : 'sudo apt install gh';

/** GitHub and Orchevia's own MCP servers, set up without leaving the wizard. */
function ConnectStep({
  onMessage,
}: {
  onMessage: (text: string, variant?: 'info' | 'error') => void;
}): React.JSX.Element {
  const githubState = useAppStore((s) => s.githubState);
  const mcpServers = useAppStore((s) => s.mcpServers);
  const refreshIntegrations = useAppStore((s) => s.refreshIntegrations);
  const [editing, setEditing] = useState<McpServerConfig | null>(null);
  const [checking, setChecking] = useState(false);

  const recheck = (): void => {
    setChecking(true);
    void refreshIntegrations().finally(() => {
      setChecking(false);
    });
  };
  const save = (server: McpServerConfig): void => {
    const errors = validateMcpServer(server);
    if (errors.length > 0) {
      onMessage(errors[0] ?? 'Invalid server.', 'error');
      return;
    }
    void getBackend()
      .saveMcpServer(server)
      .then(() => refreshIntegrations())
      .then(() => {
        setEditing(null);
        onMessage(
          `Saved '${server.name}'. Choose Check server to start it and list its tools.`,
        );
      })
      .catch((err: unknown) => {
        onMessage(errorMessage(err), 'error');
      });
  };
  const remove = (id: string, name: string): void => {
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
          onMessage(errorMessage(err), 'error');
        });
    });
  };

  const github =
    githubState === null
      ? { tone: 'status-paused', label: 'Checking', text: 'Looking for the GitHub CLI…' }
      : !githubState.installed
        ? {
            tone: 'status-cancelled',
            label: 'Not found',
            text: 'Install the GitHub CLI to use GitHub steps (pull requests, checks, comments).',
          }
        : !githubState.authenticated
          ? {
              tone: 'status-paused',
              label: 'Not signed in',
              text: 'Installed. Sign in once in a terminal, then check again.',
            }
          : {
              tone: 'status-succeeded',
              label: 'Signed in',
              text: `GitHub steps run as ${githubState.user ?? 'your account'}.`,
            };

  const githubCommand =
    githubState?.installed === true ? 'gh auth login' : GH_INSTALL_COMMAND;

  return (
    <div className="wizard-connect">
      <section className="tool-card wizard-card" aria-labelledby="setup-github-title">
        <div className="wizard-card-head">
          <h3 id="setup-github-title">GitHub</h3>
          <span className={`status-pill ${github.tone}`}>{github.label}</span>
        </div>
        <p className="field-hint">{github.text}</p>
        {githubState !== null && !githubState.authenticated && (
          <div className="wizard-command">
            <code>{githubCommand}</code>
            <CopyButton className="btn btn-ghost btn-inline" text={githubCommand} />
          </div>
        )}
        <button className="btn" disabled={checking} onClick={recheck}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </section>

      <section className="wizard-mcp" aria-labelledby="setup-mcp-title">
        <div className="wizard-card-head">
          <h3 id="setup-mcp-title">MCP servers ({mcpServers.length})</h3>
          {editing === null && (
            <button
              className="btn btn-primary"
              onClick={() => {
                setEditing({
                  id: newMcpId(),
                  name: '',
                  command: '',
                  args: [],
                  enabled: true,
                });
              }}
            >
              + Add an MCP server
            </button>
          )}
        </div>
        <p className="field-hint">
          Orchevia’s own servers give MCP Tool steps their tools, and Jira works with
          Ticket steps. Pick one of {String(MCP_PRESETS.length)} ready-made setups (
          {MCP_PRESETS.slice(0, 5)
            .map((preset) => preset.name)
            .join(', ')}
          …): Orchevia fills in the command and shows how to sign in. Credentials stay in
          your shell. Connectors you already use in Claude Code or Codex need nothing
          here: the Abilities step lists them.
        </p>
        {editing !== null ? (
          <div className="wizard-mcp-editor">
            <McpEditor
              idPrefix="setup-mcp"
              initial={editing}
              servers={mcpServers}
              onCancel={() => {
                setEditing(null);
              }}
              onSave={save}
            />
          </div>
        ) : mcpServers.length === 0 ? (
          <div className="empty-inline">
            None yet. Add one now, or later from <strong>Environment</strong>.
          </div>
        ) : (
          <div className="tool-grid">
            {mcpServers.map((server) => (
              <McpServerCard
                key={[server.id, server.command, ...server.args].join('\n')}
                server={server}
                onEdit={(next) => {
                  setEditing({ ...next, args: [...next.args] });
                }}
                onDelete={() => {
                  remove(server.id, server.name);
                }}
              />
            ))}
          </div>
        )}
        <p className="field-hint">
          Environment keeps every server with its tools and checks, and new setups arrive
          there first.
        </p>
      </section>
    </div>
  );
}

/** Where steps without a folder write, and whether alerts reach the desktop. */
function WorkspaceStep({
  onMessage,
}: {
  onMessage: (text: string, variant?: 'info' | 'error') => void;
}): React.JSX.Element {
  const [desktop, setDesktop] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .getSetting('notifications.os')
      .then((value) => {
        if (alive) setDesktop(value === '1');
      })
      .catch(() => {
        if (alive) setDesktop(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  const setOs = (on: boolean): void => {
    setDesktop(on);
    void getBackend()
      .setSetting('notifications.os', on ? '1' : '0')
      .catch((err: unknown) => {
        setDesktop(!on);
        onMessage(errorMessage(err), 'error');
      });
  };
  return (
    <>
      <WorkspaceSection idPrefix="setup" />
      <section className="tool-card wizard-card" aria-labelledby="setup-alerts-title">
        <div className="wizard-card-head">
          <h3 id="setup-alerts-title">Alerts</h3>
          <Switch
            checked={desktop === true}
            onChange={setOs}
            label="Also send system desktop notifications"
            onText="Desktop notifications on"
            offText="Desktop notifications off"
            disabled={desktop === null}
          />
        </div>
        <p className="field-hint" style={{ marginBottom: 0 }}>
          Approvals, failures and P0/P1 findings always land in the Inbox. Turn this on to
          see them on your desktop too; choose which ones in Automations.
        </p>
      </section>
    </>
  );
}

/** The last step: something to run now, without hunting for it. */
function StartStep({
  onDone,
  onMessage,
}: {
  onDone: () => Promise<boolean>;
  onMessage: (text: string, variant?: 'info' | 'error') => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const setView = useAppStore((s) => s.setView);
  const setPendingIntent = useAppStore((s) => s.setPendingIntent);
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const canDraft = profiles.length > 0;

  const tryFirstWorkflow = (): void => {
    setBusy(true);
    void (async () => {
      try {
        const preview = await getBackend().instantiateTemplate('first-workflow', true);
        const stored = await getBackend().saveWorkflow(preview.workflow);
        await refreshWorkflows();
        if (!(await onDone())) return;
        selectWorkflow(stored.id);
        setView('workflows');
      } catch (err) {
        onMessage(errorMessage(err), 'error');
      } finally {
        setBusy(false);
      }
    })();
  };
  const draft = (): void => {
    const trimmed = goal.trim();
    if (trimmed === '') return;
    void onDone().then((done) => {
      if (!done) return;
      setPendingIntent({ kind: 'generate', goal: trimmed });
      setView('workflows');
    });
  };
  const browse = (): void => {
    void onDone().then((done) => {
      if (done) setView('templates');
    });
  };

  return (
    <>
      <p className="field-hint">
        Workflows run only when you press ▶ Run, approvals wait for your decision, and
        schedules stay off until you trust them. Reopen this wizard anytime from the
        sidebar.
      </p>
      <div className="wizard-start-grid">
        <section className="tool-card wizard-card" aria-labelledby="setup-first-title">
          <h3 id="setup-first-title">Try the First Workflow</h3>
          <p className="field-hint">
            A local command and an approval: no agent or sign-in needed. It opens in
            Workflows, ready for ▶ Run.
          </p>
          <button className="btn btn-primary" disabled={busy} onClick={tryFirstWorkflow}>
            Create and open it
          </button>
        </section>
        <section className="tool-card wizard-card" aria-labelledby="setup-goal-title">
          <h3 id="setup-goal-title">Describe a goal</h3>
          <label className="sr-only" htmlFor="setup-goal">
            What you want done
          </label>
          <textarea
            id="setup-goal"
            className="input"
            rows={3}
            value={goal}
            placeholder="e.g. Review my current branch with two agents and list what to fix"
            onChange={(e) => {
              setGoal(e.target.value);
            }}
          />
          <button
            className="btn"
            disabled={!canDraft || goal.trim() === ''}
            title={canDraft ? undefined : 'Create an agent profile first (Agents step).'}
            onClick={draft}
          >
            Draft a workflow
          </button>
        </section>
        <section className="tool-card wizard-card" aria-labelledby="setup-browse-title">
          <h3 id="setup-browse-title">Start from a template</h3>
          <p className="field-hint">
            Ready-made workflows for code review, tickets to pull requests, blog posts,
            research, images and more.
          </p>
          <button className="btn" onClick={browse}>
            Browse templates
          </button>
        </section>
      </div>
      <h3 className="subsection-title">Check your agents (optional)</h3>
      <SetupCheckPanel profiles={profiles} />
    </>
  );
}

export function OnboardingWizard({
  onClose,
}: {
  onClose: () => void;
}): React.JSX.Element {
  const tools = useAppStore((s) => s.tools);
  const profiles = useAppStore((s) => s.profiles);
  const refreshAll = useAppStore((s) => s.refreshAll);
  const [step, setStep] = useState(0);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  const [busy, setBusy] = useState(false);
  const [assistanceProfileId, setAssistanceProfileId] = useState('');
  const [pickedAdapter, setPickedAdapter] = useState<AdapterKind | null>(null);
  const [modelDraft, setAssistanceModel] = useState<string | null>(null);
  const [assistanceEffort, setAssistanceEffort] = useState('high');
  const detectedAgents = BUILTIN_ADAPTERS.filter((id) =>
    tools.some((tool) => tool.id === id && tool.installed),
  );
  const assistanceAdapter = pickedAdapter ?? detectedAgents[0] ?? 'claude';
  const assistanceModel =
    modelDraft ??
    (assistanceAdapter === 'claude'
      ? 'fable'
      : assistanceAdapter === 'codex'
        ? 'gpt-6.2-sol'
        : '');

  // The saved choice fills the field until the user picks one here; a later
  // profile refresh (re-detect, permissions) never overrides that pick.
  const assistancePicked = useRef(false);
  useEffect(() => {
    let cancelled = false;
    void getBackend()
      .getSetting('workflow.assistanceProfileId')
      .then((id) => {
        if (
          !cancelled &&
          !assistancePicked.current &&
          id !== null &&
          profiles.some((p) => p.id === id)
        )
          setAssistanceProfileId(id);
      })
      .catch((err: unknown) => {
        if (!cancelled) setMessage(errorMessage(err), 'error');
      });
    return () => {
      cancelled = true;
    };
  }, [profiles, setMessage]);

  const existingAssistant =
    assistanceProfileId !== ''
      ? profiles.find((p) => p.id === assistanceProfileId)
      : profiles.find(
          (p) => p.role === 'workflowAssistance' && p.adapter === assistanceAdapter,
        );
  const missingProfiles = (): AgentProfile[] =>
    suggestedProfiles(profiles, detectedAgents, assistanceAdapter);
  const needsProfiles = missingProfiles().length > 0 || existingAssistant === undefined;

  const installed = (id: string): boolean =>
    tools.some((t) => t.id === id && t.installed);

  const openGuide = (url: string): void => {
    void getBackend()
      .openExternalUrl(url)
      .catch((error: unknown) => setMessage(errorMessage(error), 'error'));
  };

  /** Save the choices and close; false (with a message) when saving failed. */
  const complete = async (): Promise<boolean> => {
    try {
      if (assistanceProfileId !== '')
        await getBackend().setSetting(
          'workflow.assistanceProfileId',
          assistanceProfileId,
        );
      await getBackend().setSetting('onboarding.completed', '1');
      onClose();
      return true;
    } catch (err) {
      setMessage(errorMessage(err), 'error');
      return false;
    }
  };
  const finish = (): void => {
    void complete();
  };
  const current: StepName = STEPS[step] ?? 'Welcome';
  const go = (next: number): void => {
    setMessage(null);
    setStep(Math.max(0, Math.min(STEPS.length - 1, next)));
  };

  const seedProfiles = (): void => {
    setBusy(true);
    setMessage(null);
    const missing = missingProfiles();
    const assistant = existingAssistant ?? {
      ...createDefaultProfile(assistanceAdapter),
      name: `${ADAPTER_LABELS[assistanceAdapter]} — Workflow assistance`,
      role: 'workflowAssistance',
      ...(assistanceModel.trim() ? { model: assistanceModel.trim() } : {}),
      ...(supportsEffort(assistanceAdapter) ? { effort: assistanceEffort } : {}),
    };
    if (!existingAssistant) missing.push(assistant);
    void (async () => {
      try {
        for (const item of missing) {
          await getBackend().saveAgentProfile(item);
        }
        await getBackend().setSetting('workflow.assistanceProfileId', assistant.id);
        setAssistanceProfileId(assistant.id);
        await refreshAll();
        setMessage(
          missing.length === 0
            ? 'All recommended roles already have a profile.'
            : `Created ${missing.map((m) => m.name).join(', ')}. Tune model/effort in Agents anytime.`,
        );
      } catch (err) {
        setMessage(errorMessage(err), 'error');
        // What did save is listed now, so trying again adds only the rest.
        await refreshAll().catch(() => undefined);
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <Modal label="Orchevia setup wizard" maxWidth={920}>
      <div className="wizard">
        <h2 style={{ marginTop: 0 }}>
          Set up Orchevia ({step + 1}/{STEPS.length}: {current})
        </h2>
        <ol className="wizard-progress" aria-label="Setup steps">
          {STEPS.map((name, i) => (
            <li
              key={name}
              className={i < step ? 'is-done' : i === step ? 'is-current' : undefined}
            >
              <button
                type="button"
                aria-label={`Step ${String(i + 1)}: ${name}`}
                title={STEP_HINTS[name]}
                aria-current={i === step ? 'step' : undefined}
                onClick={() => {
                  go(i);
                }}
              >
                <span className="wizard-progress-dot" aria-hidden="true">
                  {i < step ? '✓' : String(i + 1)}
                </span>
                <span className="wizard-progress-text" aria-hidden="true">
                  <strong>{name}</strong>
                  <span>{STEP_HINTS[name]}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>

        {current === 'Welcome' && (
          <>
            <p className="wizard-lead">
              Orchevia runs your own AI CLIs and developer tools as visual workflows, on
              this computer. You sign in to each provider through its own CLI; Orchevia
              keeps workflows, runs and memory locally, with no account and no API keys.
            </p>
            <ul className="wizard-points">
              <li>
                <strong>Agents.</strong> Claude Code, Codex, Gemini CLI and others, each
                with a kind of work: planning, making, writing, research, data, images or
                review.
              </li>
              <li>
                <strong>Connections.</strong> GitHub and MCP servers such as Jira, Slack
                or Google Workspace, added right here.
              </li>
              <li>
                <strong>A first run.</strong> A workflow that needs no setup, or one
                drafted from a sentence.
              </li>
            </ul>
            <p className="field-hint">
              About five minutes. Every step can be skipped and changed later: Agents,
              Environment and Automations hold the full settings.
            </p>
          </>
        )}

        {current === 'Tools' && (
          <>
            <div className="tool-grid">
              {INSTALL_HINTS.map((hint) => (
                <div key={hint.id} className="tool-card">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <h3 style={{ margin: 0 }}>{hint.name}</h3>
                    <span
                      className={`status-pill ${installed(hint.id) ? 'status-succeeded' : 'status-cancelled'}`}
                    >
                      {installed(hint.id) ? 'Detected' : 'Not found'}
                    </span>
                  </div>
                  <p className="field-hint" style={{ marginBottom: 0 }}>
                    {hint.blurb}
                  </p>
                  {!installed(hint.id) && (
                    <>
                      {hint.install !== undefined && (
                        <div className="wizard-command">
                          <code>{hint.install}</code>
                          <CopyButton
                            className="btn btn-ghost btn-inline"
                            text={hint.install}
                          />
                        </div>
                      )}
                      <ol className="wizard-steps">
                        {hint.steps.map((step) => (
                          <li key={step}>{rich(step)}</li>
                        ))}
                      </ol>
                    </>
                  )}
                </div>
              ))}
            </div>
            <p className="field-hint" style={{ marginTop: 12 }}>
              Installed but still “Not found”? Orchevia reads your login shell’s PATH and
              also checks common install locations (nvm, fnm, ~/.local/bin, bun, cargo,
              pnpm, Homebrew). Otherwise paste the full binary path into the Agent
              Profile’s Executable field later, then use Refresh in Environment.
            </p>
            <button
              className="btn"
              style={{ marginTop: 4 }}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void refreshAll().finally(() => {
                  setBusy(false);
                });
              }}
            >
              Re-detect tools
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => openGuide(AGENT_SETUP_GUIDE)}
            >
              Agent setup guide
            </button>
          </>
        )}

        {current === 'Agents' && (
          <>
            <p className="field-hint">
              AI Agent nodes <strong>require</strong> a profile — without one the workflow
              fails validation. Templates, samples and the generator ask for these kinds
              of work. Each profile is named for its work, not for code: a Maker can make
              a document or an image as well as code, and any step can use any profile.
            </p>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
              {[...SUGGESTED_ROLES, 'workflowAssistance' as const].map((role) => {
                const covered = profiles.some((p) => p.role === role);
                const borrowed = covered
                  ? undefined
                  : (ROLE_FALLBACKS[role] ?? []).find((f) =>
                      profiles.some((p) => p.role === f),
                    );
                return (
                  <span
                    key={role}
                    className={`status-pill ${covered ? 'status-succeeded' : 'status-paused'}`}
                    title={
                      borrowed === undefined
                        ? ROLE_PURPOSES[role]
                        : `${ROLE_PURPOSES[role]} Until a profile takes it, its steps use your ${ROLE_LABELS[borrowed]} profile.`
                    }
                  >
                    {covered ? '✓' : '·'} {ROLE_LABELS[role]}
                  </span>
                );
              })}
            </div>
            <div className="field">
              <label className="field-label" htmlFor="setup-assistance-profile">
                Default workflow assistance profile
              </label>
              <select
                id="setup-assistance-profile"
                className="input"
                value={assistanceProfileId}
                onChange={(e) => {
                  assistancePicked.current = true;
                  setAssistanceProfileId(e.target.value);
                }}
              >
                <option value="">Configure a recommendation below</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {profileOptionLabel(p)}
                  </option>
                ))}
              </select>
              <span className="field-hint">
                Assistance arranges or improves an existing workflow through a reviewed
                preview. Existing profiles keep their settings.
              </span>
            </div>
            {assistanceProfileId === '' && (
              <div className="generator-row">
                <div className="field">
                  <label className="field-label" htmlFor="setup-assistance-cli">
                    Assistance CLI
                  </label>
                  <select
                    id="setup-assistance-cli"
                    className="input"
                    value={assistanceAdapter}
                    onChange={(e) => {
                      const adapter = e.target.value as AdapterKind;
                      setPickedAdapter(adapter);
                      setAssistanceModel(null);
                    }}
                  >
                    {BUILTIN_ADAPTERS.map((id) => (
                      <option key={id} value={id}>
                        {ADAPTER_LABELS[id]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="setup-assistance-model">
                    Assistance model
                  </label>
                  <input
                    id="setup-assistance-model"
                    className="input"
                    value={assistanceModel}
                    onChange={(e) => setAssistanceModel(e.target.value)}
                    placeholder="Blank uses CLI default"
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="setup-assistance-effort">
                    Assistance effort
                  </label>
                  <select
                    id="setup-assistance-effort"
                    className="input"
                    disabled={!supportsEffort(assistanceAdapter)}
                    value={assistanceEffort}
                    onChange={(e) => setAssistanceEffort(e.target.value)}
                  >
                    {['low', 'medium', 'high', 'xhigh'].map((effort) => (
                      <option key={effort}>{effort}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              {!needsProfiles ? (
                <p className="field-hint" style={{ marginBottom: 0 }}>
                  ✓ All recommended roles are covered — nothing left to create.
                </p>
              ) : (
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={seedProfiles}
                >
                  Create recommended profiles
                </button>
              )}
            </div>
            <p className="field-hint" style={{ marginTop: 8 }}>
              {detectedAgents.length > 0
                ? 'Recommendations use the CLIs Orchevia detected. You can change their role and model in Agents.'
                : 'Install and re-detect an agent to use it in these recommendations, or create starter profiles for Claude Code and Codex.'}
            </p>
          </>
        )}

        {current === 'Permissions' && (
          <>
            <p className="field-hint">
              Claude Code and Codex run headless in workflows, so they cannot stop and ask
              for permission: a tool they are not allowed is refused, and the step fails.
              Choose what those two CLIs may do here or in Environment → Agent
              permissions. Muse Code, Gemini CLI, Antigravity and OpenCode use their own
              CLI settings.
            </p>
            <AgentPermissionsSettings idPrefix="setup-permissions" />
          </>
        )}

        {current === 'Abilities' && (
          <>
            <p className="field-hint">
              Keep what you already have. Change it anytime in Environment, or per profile
              in Agents.
            </p>
            <AgentAbilitiesPanel />
          </>
        )}

        {current === 'Connect' && (
          <ConnectStep
            onMessage={(text, variant) => {
              setMessage(text, variant);
            }}
          />
        )}

        {current === 'Workspace' && (
          <WorkspaceStep
            onMessage={(text, variant) => {
              setMessage(text, variant);
            }}
          />
        )}

        {current === 'Start' && (
          <StartStep
            onDone={complete}
            onMessage={(text, variant) => {
              setMessage(text, variant);
            }}
          />
        )}

        {message !== null && (
          <Notice
            variant={messageVariant}
            eventId={messageEvent}
            onDismiss={() => setMessage(null)}
          >
            {message}
          </Notice>
        )}

        <div className="wizard-nav">
          <button
            className="btn btn-ghost"
            disabled={step === 0}
            onClick={() => {
              go(step - 1);
            }}
          >
            Back
          </button>
          {step < STEPS.length - 1 ? (
            <button
              className="btn btn-primary"
              onClick={() => {
                go(step + 1);
              }}
            >
              Next
            </button>
          ) : (
            <button className="btn btn-primary" onClick={finish}>
              Finish setup
            </button>
          )}
          <button
            className="btn btn-ghost"
            style={{ marginLeft: 'auto' }}
            onClick={finish}
          >
            Skip
          </button>
        </div>
      </div>
    </Modal>
  );
}
