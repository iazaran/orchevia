import './AgentsView.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  ADAPTER_LABELS,
  ADAPTERS,
  ADAPTER_KINDS,
  agentInstall,
  installIsCommand,
  presetInstall,
  AGENT_SETUP_GUIDE,
  agentSignIn,
  CUSTOM_CLI_PRESETS,
  presetToolId,
  switchProfileAdapter,
  withUniqueName,
  profileInstalled,
  presetExecutable,
  profileFromPreset,
  supportsProfileControls,
  supportsEffort,
  effortArgs,
  effortChoices,
  profileTool,
  selectedModel,
  modelSuggestions,
  modelNotice,
  mergeModelSuggestions,
  isCliAdapter,
  serviceProfile,
  WELL_KNOWN_ROLES,
  BUILTIN_ADAPTERS,
  ROLE_LABELS,
  ROLE_PURPOSES,
  createDefaultProfile,
  roleLabel,
  createRoleProfile,
  profileModelName,
  profileProviderName,
  recommendedModel,
  uniqueProfileName,
  effectiveExecutable,
  effortLabel,
  hasFullAccess,
  permissionDefaultLabel,
  permissionLevelLabel,
  permissionLevels,
  validateProfile,
  fastSpeedIssue,
  speedIssue,
  resolveForRun,
  usesBrowser,
  withAppDefault,
  type AdapterKind,
  type AgentProfile,
  type AgentSkillInfo,
  type AppPermissionDefault,
  type PermissionLevel,
  type WorkingDirMode,
} from '../lib/agents';
import { ProfilePlan } from './ProfilePlan';
import { profilesToCreate } from '../lib/personal';
import { DirPicker } from './DirPicker';
import { ToolRulesField } from './ToolRulesField';
import { confirmDialog } from './ConfirmDialog';
import { SettingsHeader } from './SettingsView';
import { BrandIcon } from './BrandIcon';
import { Icon } from './Icon';
import { Segmented } from './Segmented';
import { isPlanProvider, planSectionId, profilePlanProvider } from '../lib/usage';
import type { ToolStatus } from '../lib/workflow';
import { AgentRulesSection } from './EnvironmentView';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { FormError, useSubmitValidation } from './FormValidation';
import { errorMessage } from '../lib/errors';
import { LinesTextarea } from './DraftText';
import { AI_SERVICES, connectionAccess, newConnection } from '../lib/ai-services';
import { AiServiceEditor } from './AiServiceFields';
import { CopyButton } from './CopyButton';
import {
  SETUP_CHECK_COST_NOTE,
  SetupCheckResult,
  SetupCheckStatusLine,
  useSetupChecks,
  type SetupCheckState,
} from './SetupCheck';
import { useSystem } from './useSystem';

/** The observed field of each role a preference can set (Rust `preference_key`). */
const ROLE_PREFERENCE_FIELDS: Partial<Record<string, string>> = {
  planning: 'planningProfile',
  implementation: 'implementationProfile',
  fastReview: 'fastReviewProfile',
  deepReview: 'deepReviewProfile',
  writer: 'writerProfile',
  researcher: 'researcherProfile',
  analyst: 'analystProfile',
  designer: 'designerProfile',
  generalPurpose: 'generalPurposeProfile',
  workflowAssistance: 'workflowAssistanceProfile',
  workflowGenerator: 'generatorProfile',
};

/** A new profile for a CLI, named apart from the profiles already here. */
function emptyForm(
  adapter: AdapterKind,
  existing: AgentProfile[],
  tools: ToolStatus[],
): AgentProfile {
  const base = createDefaultProfile(adapter);
  const service = AI_SERVICES[0];
  if (adapter === 'direct' && service !== undefined)
    return serviceProfile(service, existing);
  if (adapter === 'custom') return withUniqueName(base, existing);
  return withUniqueName(
    createRoleProfile(adapter, base.role ?? 'generalPurpose', tools),
    existing,
  );
}

const AGENT_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'installed', label: 'Installed' },
  { value: 'configured', label: 'Configured' },
  { value: 'missing', label: 'Missing' },
] as const;

interface CatalogAgent {
  id: string;
  label: string;
  executable: string;
  notes?: string;
  install?: string;
  signIn?: string;
  tool?: ToolStatus;
  profiles: AgentProfile[];
  create?: () => AgentProfile;
}

function cliStatus(tool: ToolStatus | undefined): string {
  if (tool === undefined) return 'Not checked';
  return tool.installed ? 'Installed' : 'Missing';
}

export function AgentsView(): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const appAbilities = useAppStore((s) => s.agentAbilities);
  const workflows = useAppStore((s) => s.workflows);
  const setView = useAppStore((s) => s.setView);
  const setPendingSettingsSection = useAppStore((s) => s.setPendingSettingsSection);
  const tools = useAppStore((s) => s.tools);
  const checkedExecutables = useAppStore((s) => s.checkedExecutables);
  const knownFolders = useAppStore((s) => s.knownFolders);
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const refreshTools = useAppStore((s) => s.refreshTools);

  const [editing, setEditing] = useState<AgentProfile | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  const setupChecks = useSetupChecks(profiles);
  const [query, setQuery] = useState('');
  const [discoveryQuery, setDiscoveryQuery] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [providerId, setProviderId] = useState('');
  const [discoveryId, setDiscoveryId] = useState('');
  const providerSearch = useRef<HTMLInputElement>(null);
  const activeQuery = discovering ? discoveryQuery : query;
  const setActiveQuery = discovering ? setDiscoveryQuery : setQuery;
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<(typeof AGENT_FILTERS)[number]['value']>('all');
  const [refreshing, setRefreshing] = useState(false);
  // What + New profile creates: a CLI found here, a preset found here
  // (`preset:<id>`), or Custom CLI, which is always offered.
  const [newKind, setNewKind] = useState('');
  const [customModels, setCustomModels] = useState<
    Partial<Record<AdapterKind, string[]>>
  >({});

  const reloadCustomModels = useCallback((): void => {
    for (const adapter of ADAPTER_KINDS) {
      void getBackend()
        .listCustomModels(adapter)
        .then((models) => {
          setCustomModels((prev) => ({ ...prev, [adapter]: models }));
        })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    reloadCustomModels();
  }, [reloadCustomModels]);

  const toolsById = new Map(tools.map((tool) => [tool.id, tool]));
  const { installedAgents, installedPresets } = useMemo(() => {
    const ids = new Set(tools.filter((t) => t.installed).map((t) => t.id));
    return {
      installedAgents: BUILTIN_ADAPTERS.filter((id) => ids.has(id)),
      installedPresets: CUSTOM_CLI_PRESETS.filter((p) => ids.has(presetToolId(p))),
    };
  }, [tools]);
  const newKinds: { value: string; label: string }[] = [
    ...installedAgents.map((id) => ({ value: id, label: ADAPTER_LABELS[id] })),
    ...installedPresets.map((preset) => ({
      value: `preset:${preset.id}`,
      label: preset.name,
    })),
  ];
  const selectedKind = [...newKinds.map((k) => k.value), 'direct', 'custom'].includes(
    newKind,
  )
    ? newKind
    : (newKinds[0]?.value ?? 'direct');
  const startNewProfile = (): void => {
    const preset = CUSTOM_CLI_PRESETS.find((p) => `preset:${p.id}` === selectedKind);
    setEditing(
      preset !== undefined
        ? withUniqueName(profileFromPreset(preset, tools), profiles)
        : emptyForm(selectedKind as AdapterKind, profiles, tools),
    );
    setMessage(null);
  };
  const [suggestionTool, setSuggestionTool] = useState('');
  const target =
    newKinds.length > 1 && newKinds.some((k) => k.value === suggestionTool)
      ? suggestionTool
      : '';
  const suggestions = useMemo(
    () =>
      profilesToCreate(
        profiles.filter((p) => profileInstalled(p, tools) !== false),
        installedAgents.filter((id) => !target || target === id),
        WELL_KNOWN_ROLES,
        installedPresets
          .filter((p) => !target || target === `preset:${p.id}`)
          .map((p) => profileFromPreset(p, tools)),
        profiles,
        tools,
      ),
    [profiles, tools, installedAgents, installedPresets, target],
  );
  const [addingSuggested, setAddingSuggested] = useState(false);
  const addSuggested = (): void => {
    setAddingSuggested(true);
    setMessage(null);
    void (async () => {
      try {
        for (const profile of suggestions) await getBackend().saveAgentProfile(profile);
        await refreshProfiles();
        setMessage(
          `Added ${String(suggestions.length)} profile${suggestions.length === 1 ? '' : 's'}. Choose Edit to change a model or effort.`,
        );
      } catch (err) {
        setMessage(errorMessage(err), 'error');
        await refreshProfiles();
      } finally {
        setSuggestionTool('');
        setAddingSuggested(false);
      }
    })();
  };

  /** Enabled schedules and watchers whose workflow has a step with this profile. */
  const automationsUsingProfile = (profileId: string): string[] => {
    const { schedules, watchers, workflows } = useAppStore.getState();
    return [...schedules, ...watchers]
      .filter((automation) => automation.enabled)
      .filter((automation) =>
        (
          workflows.find((w) => w.id === automation.workflowId)?.definition.nodes ?? []
        ).some(
          (node) => node.type === 'agent' && node.config.agentProfileId === profileId,
        ),
      )
      .map((automation) => automation.name);
  };

  const save = (profile: AgentProfile, onFailure: () => void): void => {
    const errors = validateProfile(profile);
    if (errors.length > 0) {
      setMessage(errors[0] ?? 'Invalid profile.', 'error');
      return;
    }
    const before = profiles.find((p) => p.id === profile.id);
    const confirmations: { title: string; message: string; confirmLabel: string }[] = [];
    if (hasFullAccess(profile) && (before === undefined || !hasFullAccess(before)))
      confirmations.push({
        title: `Give '${profile.name}' full access?`,
        message: `${ADAPTER_LABELS[profile.adapter]} can run tools without asking under this configuration. Schedules that use it need the trusted opt-in.`,
        confirmLabel: 'Allow full access',
      });
    // Judged as runs resolve it, so --chrome among the extra arguments asks too.
    const browserNow = usesBrowser(resolveForRun(profile, appDefault, appAbilities));
    // A new profile that only follows the app's choice asks nothing: that was
    // confirmed when the app's browser was turned on.
    const newlyAsked =
      before === undefined
        ? profile.browser === true || profile.extraArgs.includes('--chrome')
        : !usesBrowser(resolveForRun(before, appDefault, appAbilities));
    if (browserNow && newlyAsked) {
      const affected = automationsUsingProfile(profile.id);
      confirmations.push({
        title: `Let '${profile.name}' use your browser?`,
        message: `Its steps run Claude Code with Claude in Chrome: Claude can open pages and act in the browser you are signed in to, without asking.${
          affected.length > 0
            ? ` These enabled automations will use it too, unattended: ${affected.join(', ')}.`
            : ''
        }`,
        confirmLabel: 'Use my browser',
      });
    }
    void (async () => {
      for (const confirmation of confirmations)
        if (!(await confirmDialog({ ...confirmation, danger: true }))) return;
      persist(profile, onFailure);
    })();
  };

  const persist = (profile: AgentProfile, onFailure: () => void): void => {
    // Observe role-default changes for memory suggestions: if this profile
    // takes over a role from another profile, that is a repeated-edit signal.
    setSaving(true);
    const previous = profiles.find((p) => p.role === profile.role && p.id !== profile.id);
    const initialRole = editing?.role;
    // Only the roles a preference can set (Rust `preference_key`).
    const field = ROLE_PREFERENCE_FIELDS[profile.role ?? ''];
    void getBackend()
      .saveAgentProfile(profile)
      .then(() => refreshProfiles())
      .then(() => {
        setEditing(null);
        setProviderId(profilePlanProvider(profile));
        if (discovering || !profiles.some((p) => p.id === profile.id)) {
          setDiscovering(false);
          setFilter('all');
          setQuery('');
        }
        setMessage(`Saved profile '${profile.name}'.`);
        if (field !== undefined && profile.role !== initialRole) {
          void getBackend()
            .observeEdits([
              {
                scope: '*',
                field,
                from: previous?.id ?? initialRole ?? '',
                to: profile.id,
              },
            ])
            .then((suggestions) => {
              if (suggestions.length > 0) {
                setMessage(
                  `Saved. Review the suggested preference in Playbooks (${suggestions[0]?.key ?? ''}).`,
                );
              }
            })
            .catch(() => {});
        }
      })
      .catch((err: unknown) => {
        // Fast is checked again at save time. Its prior verification
        // must not keep the option enabled after the CLI refuses it.
        if (profile.speed === 'fast') onFailure();
        setMessage(errorMessage(err), 'error');
      })
      .finally(() => setSaving(false));
  };

  const remove = (id: string, name: string): void => {
    void confirmDialog({
      title: `Delete Agent Profile '${name}'?`,
      message: 'Workflows referencing it will fail validation until remapped.',
      confirmLabel: 'Delete',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      return getBackend()
        .deleteAgentProfile(id)
        .then(() => refreshProfiles())
        .then(() => {
          setMessage(`Deleted profile '${name}'.`);
        })
        .catch((err: unknown) => {
          setMessage(errorMessage(err), 'error');
        });
    });
  };

  const addCustomModel = (adapter: AdapterKind, name: string): void => {
    const trimmed = name.trim();
    if (trimmed === '') return;
    const current = customModels[adapter] ?? [];
    if (current.some((m) => m.toLowerCase() === trimmed.toLowerCase())) return;
    void getBackend()
      .saveCustomModels(adapter, [...current, trimmed])
      .then((models) => {
        setCustomModels((prev) => ({ ...prev, [adapter]: models }));
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const removeCustomModel = (adapter: AdapterKind, name: string): void => {
    void getBackend()
      .saveCustomModels(
        adapter,
        (customModels[adapter] ?? []).filter((m) => m !== name),
      )
      .then((models) => {
        setCustomModels((prev) => ({ ...prev, [adapter]: models }));
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const openPlan = (provider: string): void => {
    setPendingSettingsSection(planSectionId(provider));
    setView('usage');
  };
  const openEditor = (profile: AgentProfile): void => {
    setEditing(profile);
    setMessage(null);
  };
  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    setMessage(null);
    try {
      await Promise.all([refreshProfiles(), refreshTools()]);
      reloadCustomModels();
      setMessage('Agent detection refreshed.');
    } catch (error: unknown) {
      setMessage(errorMessage(error), 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const system = useSystem();
  const catalog = new Map<string, CatalogAgent>();
  for (const id of BUILTIN_ADAPTERS) {
    const tool = toolsById.get(id);
    catalog.set(id, {
      id,
      label: ADAPTER_LABELS[id],
      executable: ADAPTERS[id].executable,
      notes: ADAPTERS[id].notes,
      install: agentInstall(id, system),
      signIn: agentSignIn(id, system),
      profiles: [],
      create: () => emptyForm(id, profiles, tools),
      ...(tool === undefined ? {} : { tool }),
    });
  }
  catalog.set('direct', {
    id: 'direct',
    label: 'AI services',
    executable: 'Your key, or a model on this computer',
    notes:
      'Orchevia talks to the service itself, so you install nothing. Choose one of the services, or a model that runs on this computer with Ollama or LM Studio.',
    profiles: [],
    create: () => emptyForm('direct', profiles, tools),
  });
  for (const preset of CUSTOM_CLI_PRESETS) {
    const id = presetToolId(preset);
    const tool = toolsById.get(id);
    catalog.set(id, {
      id,
      label: preset.name,
      executable: presetExecutable(preset, tools),
      notes: preset.notes,
      install: presetInstall(preset, system),
      profiles: [],
      create: () => withUniqueName(profileFromPreset(preset, tools), profiles),
      ...(tool === undefined ? {} : { tool }),
    });
  }
  for (const profile of profiles) {
    const id = profilePlanProvider(profile);
    const agent = catalog.get(id);
    if (agent !== undefined) agent.profiles.push(profile);
    else
      catalog.set(id, {
        id,
        label: ADAPTER_LABELS.custom,
        executable: effectiveExecutable(profile),
        profiles: [profile],
      });
  }

  const workflowUse = new Map<string, number>();
  for (const workflow of workflows) {
    const used = new Set(
      workflow.definition.nodes
        .filter((node) => node.type === 'agent')
        .map((node) => node.config.agentProfileId),
    );
    for (const id of used)
      if (id !== undefined) workflowUse.set(id, (workflowUse.get(id) ?? 0) + 1);
  }

  const setupState = (profile: AgentProfile): SetupCheckState | undefined =>
    setupChecks.checks.get(profile.id);
  const missingProfile = (profile: AgentProfile): boolean => {
    const check = setupState(profile);
    const result =
      check?.kind === 'done'
        ? check.report.items.find((item) => item.id === 'installed')?.status
        : undefined;
    return (
      result === 'failed' ||
      (result !== 'passed' && profileInstalled(profile, tools) === false)
    );
  };
  const needsRepair = (agent: CatalogAgent): boolean =>
    agent.profiles.some((p) => missingProfile(p) && workflowUse.has(p.id));
  const terms = activeQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string): boolean =>
    terms.every((term) => text.toLowerCase().includes(term));
  // Match all terms against one profile plus its provider. Two different
  // profiles cannot satisfy half the query each.
  const matchedProfiles = (agent: CatalogAgent): AgentProfile[] => {
    if (terms.length === 0) return agent.profiles;
    const provider = `${agent.label} ${agent.executable}`;
    return agent.profiles.filter((p) =>
      matches(
        [
          provider,
          p.name,
          p.connection === undefined ? effectiveExecutable(p) : profileProviderName(p),
          profileModelName(p),
          p.bestFor,
          roleLabel(p.role ?? ''),
          p.role,
        ].join(' '),
      ),
    );
  };
  const visible = [...catalog.values()]
    .filter((agent) => {
      const installed = agent.tool?.installed === true;
      const configured = agent.profiles.length > 0;
      if (discovering) {
        if (installed || agent.install === undefined) return false;
      } else {
        if (filter === 'installed' && !installed) return false;
        if (filter === 'configured' && !configured) return false;
        if (
          filter === 'missing' &&
          agent.tool?.installed !== false &&
          !agent.profiles.some(missingProfile)
        )
          return false;
        // A direct search still finds a CLI to install, even before detection.
        if (
          filter === 'all' &&
          terms.length === 0 &&
          !installed &&
          !configured &&
          agent.id !== 'direct'
        )
          return false;
      }
      return (
        matches(`${agent.label} ${agent.executable}`) || matchedProfiles(agent).length > 0
      );
    })
    .sort(
      (a, b) =>
        Number(b.profiles.length > 0) - Number(a.profiles.length > 0) ||
        Number(needsRepair(b)) - Number(needsRepair(a)) ||
        Number(b.tool?.installed === true) - Number(a.tool?.installed === true) ||
        a.label.localeCompare(b.label),
    );
  const selected =
    visible.find((agent) => agent.id === (discovering ? discoveryId : providerId)) ??
    visible[0];
  const showDiscovery = (): void => {
    setDiscovering(!discovering);
    providerSearch.current?.focus();
  };
  const labelFor = (agent: CatalogAgent): string =>
    agent.create === undefined ? (agent.profiles[0]?.name ?? agent.label) : agent.label;

  const renderProfile = (p: AgentProfile): React.JSX.Element => {
    const missing = missingProfile(p);
    const model = profileModelName(p) ?? 'CLI default';
    const check = setupState(p);
    const cli = profileTool(
      p,
      p.executable?.trim() ? [...checkedExecutables, ...tools] : tools,
    );
    const issue = validateProfile(p, cli?.catalog)[0] ?? modelNotice(p, cli?.catalog);
    const count = workflowUse.get(p.id) ?? 0;
    return (
      <section className="profile-card agent-profile-row" key={p.id} aria-label={p.name}>
        <div className="profile-head">
          <div className="profile-title">
            <h4 title={p.name}>{p.name}</h4>
            <div className="profile-sub">
              <span>{p.role ? `${roleLabel(p.role)} role` : 'No default role'}</span>
              <span className="provider-model" title={model}>
                {model}
              </span>
              {p.speed === 'fast' && (
                <span className="status-pill status-paused">Fast requested</span>
              )}
              {count > 0 && (
                <span>
                  {String(count)} workflow{count === 1 ? '' : 's'}
                </span>
              )}
              {missing && (
                <span
                  className="status-pill status-cancelled"
                  title={effectiveExecutable(p)}
                >
                  Missing executable
                </span>
              )}
              {check !== undefined && <SetupCheckStatusLine state={check} />}
              {check === undefined && !missing && (
                <span className="status-pill status-paused">Setup unchecked</span>
              )}
            </div>
          </div>

          <div className="profile-actions">
            <button className="btn" onClick={() => openEditor(p)}>
              Edit
            </button>
            <button
              className="btn btn-ghost"
              title={SETUP_CHECK_COST_NOTE}
              disabled={refreshing || setupChecks.busy}
              onClick={() => {
                void setupChecks.run([p.id]);
              }}
            >
              Check setup
            </button>
            <button
              className="btn btn-ghost danger-hover agent-icon-button"
              aria-label={`Delete profile '${p.name}'`}
              title={`Delete profile '${p.name}'`}
              onClick={() => remove(p.id, p.name)}
            >
              <Icon name="trash" size={15} />
            </button>
          </div>
        </div>
        {issue && !missing && <p className="field-hint">{issue}</p>}
        <details className="agent-check-details provider-profile-details">
          <summary>Profile details</summary>
          <dl className="profile-facts">
            {supportsProfileControls(p.adapter) && (
              <div>
                <dt>Requested speed</dt>
                <dd>
                  {p.speed === 'fast'
                    ? 'Fast'
                    : p.speed === 'normal'
                      ? 'Normal'
                      : 'CLI settings'}
                </dd>
              </div>
            )}
            {p.connection === undefined ? (
              <div>
                <dt>Executable</dt>
                <dd title={cli?.path ?? effectiveExecutable(p)}>
                  {cli?.path ?? effectiveExecutable(p)} {cli?.version}
                </dd>
              </div>
            ) : (
              <>
                <div>
                  <dt>Service</dt>
                  <dd>
                    {profileProviderName(p)}
                    {p.connection.key ? ` · key ${p.connection.key}` : ''}
                  </dd>
                </div>
                <div>
                  <dt>What it may do</dt>
                  <dd>{connectionAccess(p.connection)}</dd>
                </div>
              </>
            )}
            <div>
              <dt>Effort</dt>
              <dd>{effortLabel(p)}</dd>
            </div>
            {p.connection === undefined && (
              <div>
                <dt>Skills</dt>
                <dd title={p.skills?.join(', ')}>
                  {p.skills?.join(', ') || 'CLI chooses'}
                </dd>
              </div>
            )}
            <div>
              <dt>Directory</dt>
              <dd title={p.workingDirMode === 'profile' ? p.workingDir : undefined}>
                {p.workingDirMode === 'profile' && (p.workingDir ?? '').trim() !== ''
                  ? (p.workingDir as string)
                  : p.workingDirMode === 'profile'
                    ? '—'
                    : p.workingDirMode === 'node'
                      ? 'Per workflow node'
                      : 'App directory'}
              </dd>
            </div>
            <div>
              <dt>Timeout</dt>
              <dd>{p.defaultTimeoutSecs}s</dd>
            </div>
            {p.adapter === 'claude' && (
              <div>
                <dt>Browser</dt>
                <dd
                  className={
                    usesBrowser(resolveForRun(p, appDefault, appAbilities))
                      ? 'profile-fact-risk'
                      : undefined
                  }
                >
                  {browserFact(p, appAbilities.browser)}
                </dd>
              </div>
            )}
            {supportsProfileControls(p.adapter) && (
              <div>
                <dt>Permissions</dt>
                <dd
                  className={
                    hasFullAccess(withAppDefault(p, appDefault))
                      ? 'profile-fact-risk'
                      : undefined
                  }
                  title={
                    p.permissionLevel === 'allowedTools'
                      ? (p.allowedTools ?? []).join('\n')
                      : permissionLevelLabel(p.adapter, p.permissionLevel, appDefault)
                  }
                >
                  {p.permissionLevel === 'allowedTools'
                    ? `Allowed tools (${String((p.allowedTools ?? []).length)})`
                    : p.permissionLevel === 'fullAccess'
                      ? 'Full access'
                      : p.permissionLevel === 'cliSettings'
                        ? 'CLI settings'
                        : `App default · ${withAppDefault(p, appDefault).permissionLevel === 'fullAccess' ? 'Full access' : 'CLI settings'}`}
                </dd>
              </div>
            )}
          </dl>
        </details>

        {check?.kind === 'done' && (
          <details
            className="agent-check-details"
            open={check.report.status !== 'passed' || undefined}
          >
            <summary>Setup details</summary>
            <SetupCheckResult report={check.report} />
          </details>
        )}
        {check?.kind === 'error' && <p className="field-hint">{check.message}</p>}
      </section>
    );
  };

  const renderAgent = (agent: CatalogAgent): React.JSX.Element => {
    const service = agent.id === 'direct';
    const status =
      agent.create === undefined
        ? 'Custom executable'
        : service
          ? 'Nothing to install'
          : cliStatus(agent.tool);
    const statusClass =
      service || agent.tool?.installed === true
        ? 'status-succeeded'
        : agent.tool?.installed === false
          ? 'status-cancelled'
          : 'status-paused';
    const canConfigurePlan =
      isPlanProvider(agent.id) &&
      (agent.tool?.installed === true || agent.profiles.length > 0);
    const create = agent.create;
    const accessibleName = labelFor(agent);
    const missing = agent.tool?.installed !== true && agent.install !== undefined;
    return (
      <article
        className="provider-detail agent-entry"
        key={agent.id}
        aria-label={accessibleName}
      >
        <div className="agent-entry-top">
          <div className="agent-entry-header">
            <BrandIcon
              kind="cli"
              id={agent.id.replace(/^cli-/, '')}
              name={agent.label}
              size={38}
            />
            <div className="agent-entry-title">
              <h3>{agent.label}</h3>
              <div className="agent-entry-meta">
                {service ? (
                  <span>{agent.executable}</span>
                ) : (
                  <code title={agent.executable}>{agent.executable}</code>
                )}
                {agent.tool?.installed === true && agent.tool.version !== undefined && (
                  <span className="agent-version" title={agent.tool.version}>
                    {agent.tool.version}
                  </span>
                )}
              </div>
            </div>
            <span className={`agent-cli-status ${statusClass}`}>{status}</span>
          </div>
          {service && <p className="field-hint agent-entry-note">{agent.notes}</p>}
          {!service && (agent.notes !== undefined || missing) && (
            <details
              className="agent-check-details provider-instructions"
              open={agent.profiles.length === 0 && missing}
            >
              <summary>
                {missing
                  ? agent.profiles.length > 0
                    ? 'Repair installation'
                    : 'How to install'
                  : 'Setup instructions'}
              </summary>
              {agent.notes !== undefined && (
                <p className="field-hint agent-entry-note">{agent.notes}</p>
              )}
              {missing &&
                agent.install !== undefined &&
                (installIsCommand(agent.install) ? (
                  <div className="install-line">
                    <code title={agent.install}>{agent.install}</code>
                    <CopyButton
                      className="btn btn-ghost btn-inline"
                      text={agent.install}
                    />
                  </div>
                ) : (
                  <p className="field-hint agent-entry-note">{agent.install}</p>
                ))}
              {agent.signIn !== undefined && (
                <p className="field-hint agent-entry-note">{agent.signIn}</p>
              )}
              {missing && (
                <p className="field-hint agent-entry-note">
                  Refresh detection after installing. You can also edit a profile to set
                  its executable path.
                </p>
              )}
            </details>
          )}
          <div className="agent-entry-actions">
            {create !== undefined && (
              <button
                className={`btn${(service || agent.tool?.installed === true) && agent.profiles.length === 0 ? ' btn-primary' : ''}`}
                onClick={() => openEditor(create())}
              >
                {service
                  ? agent.profiles.length > 0
                    ? 'Connect another AI'
                    : 'Connect an AI'
                  : agent.profiles.length > 0
                    ? 'Add profile'
                    : 'Create profile'}
              </button>
            )}
            {canConfigurePlan && (
              <button
                className="btn btn-ghost"
                onClick={() => openPlan(agent.id)}
                aria-label={`Plan & usage for ${accessibleName}`}
              >
                <Icon name="usage" size={15} />
                Plan &amp; usage
              </button>
            )}
          </div>
        </div>
        {agent.profiles.length > 0 && (
          <div className="provider-profiles">
            {matchedProfiles(agent).map(renderProfile)}
          </div>
        )}
      </article>
    );
  };

  return (
    <>
      <SettingsHeader
        current="agents"
        actions={
          <div className="agent-create-actions">
            <select
              className="input"
              aria-label="AI CLI for new profile"
              value={selectedKind}
              onChange={(e) => setNewKind(e.target.value)}
            >
              {newKinds.length > 0 && (
                <optgroup label="Found on this computer">
                  {newKinds.map((kind) => (
                    <option key={kind.value} value={kind.value}>
                      {kind.label}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="More ways">
                <option value="direct">AI service or local model (no program)</option>
                <option value="custom">{ADAPTER_LABELS.custom} (any program)</option>
              </optgroup>
            </select>
            <button className="btn btn-primary" onClick={startNewProfile}>
              + New profile
            </button>
          </div>
        }
      />
      <div className="view agents-view">
        {message !== null && (
          <Notice
            variant={messageVariant}
            eventId={messageEvent}
            onDismiss={() => setMessage(null)}
          >
            {message}
          </Notice>
        )}
        <section aria-label="AI agent catalog" className="provider-catalog">
          <div className="agent-catalog-toolbar">
            <label className="agent-search">
              <Icon name="search" size={17} />
              <span className="sr-only">
                {discovering ? 'Search available CLIs' : 'Search AI agents'}
              </span>
              <input
                className="input"
                type="search"
                ref={providerSearch}
                value={activeQuery}
                placeholder={
                  discovering
                    ? 'Search available CLIs'
                    : 'Search by CLI, profile, model or role'
                }
                onChange={(event) => setActiveQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && activeQuery !== '') {
                    event.stopPropagation();
                    setActiveQuery('');
                  }
                }}
              />
            </label>
            <div className="agent-filter-actions">
              {!discovering && (
                <Segmented
                  label="Filter AI agents"
                  value={filter}
                  options={AGENT_FILTERS}
                  onChange={setFilter}
                  size="small"
                />
              )}
              <button
                className="btn"
                disabled={refreshing || setupChecks.busy}
                onClick={() => void refresh()}
              >
                {refreshing ? 'Refreshing…' : 'Refresh detection'}
              </button>
            </div>
          </div>
          <div className="provider-summary">
            <span className="field-hint" role="status">
              {refreshing
                ? 'Checking installed CLIs…'
                : discovering
                  ? `${String(visible.length)} available to install`
                  : `${String(visible.length)} provider${visible.length === 1 ? '' : 's'}`}
            </span>
            <button className="btn btn-ghost btn-inline" onClick={showDiscovery}>
              {discovering ? 'Back to my agents' : 'Find a CLI to install'}
            </button>
          </div>
          {selected === undefined ? (
            <p className="field-hint provider-empty">
              {discovering || terms.length > 0 || filter !== 'all'
                ? 'No agents match this search and filter.'
                : 'Install and sign in to an AI CLI to get started.'}
            </p>
          ) : (
            <div className="provider-browser">
              <nav
                className="provider-list"
                aria-label={discovering ? 'Available CLIs' : 'AI providers'}
              >
                {visible.map((agent) => {
                  const count = agent.profiles.length;
                  const label = labelFor(agent);
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      className="provider-choice"
                      aria-current={agent.id === selected.id ? 'true' : undefined}
                      onClick={() => {
                        if (discovering) setDiscoveryId(agent.id);
                        else setProviderId(agent.id);
                        if (agent.id === 'direct' || agent.tool?.installed === true)
                          setNewKind(agent.id.replace(/^cli-/, 'preset:'));
                      }}
                    >
                      <BrandIcon
                        kind="cli"
                        id={agent.id.replace(/^cli-/, '')}
                        name={agent.label}
                        size={29}
                      />
                      <span>
                        <strong title={label}>{label}</strong>
                        <small>
                          {agent.id === 'direct'
                            ? 'Nothing to install'
                            : agent.create === undefined
                              ? 'Custom'
                              : cliStatus(agent.tool)}
                          {count > 0 &&
                            ` · ${String(count)} profile${count === 1 ? '' : 's'}`}
                        </small>
                        {needsRepair(agent) && (
                          <small className="provider-alert">Needed by workflows</small>
                        )}
                      </span>
                    </button>
                  );
                })}
              </nav>
              {renderAgent(selected)}
            </div>
          )}
          <div className="agent-support-actions">
            <button
              className="btn btn-ghost btn-inline"
              onClick={() => {
                void getBackend()
                  .openExternalUrl(AGENT_SETUP_GUIDE)
                  .catch((error: unknown) => setMessage(errorMessage(error), 'error'));
              }}
            >
              Agent setup guide
            </button>
            <a href="#agent-rules">Agent permissions</a>
          </div>
          <details className="playbook-section agent-data-note">
            <summary>What agents can access</summary>
            <p className="field-hint">
              Local CLIs can send prompts and accessible files to their providers. They
              use your existing CLI sign-in. Check setup sends a short prompt using your
              plan.
            </p>
          </details>
        </section>

        {(suggestions.length > 0 || target !== '') && editing === null && (
          <section
            aria-label="Profiles for every kind of work"
            className="role-suggestions"
          >
            <h3 className="subsection-title">Profiles for every kind of work</h3>
            <p className="field-hint">
              Adding missing roles keeps your saved profiles and workflows intact.
              Automatic choices for new drafts and templates can change. Choose a default
              for each role in Playbooks or pick a profile on a step.
            </p>
            {newKinds.length > 1 && (
              <label className="field">
                Add profiles for
                <select
                  className="input"
                  value={target}
                  disabled={addingSuggested}
                  onChange={(e) => setSuggestionTool(e.target.value)}
                >
                  <option value="">All installed tools</option>
                  {newKinds.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {suggestions.length === 0 ? (
              <p className="field-hint">All jobs already have a profile for this tool.</p>
            ) : (
              <ProfilePlan
                roles={WELL_KNOWN_ROLES}
                additions={suggestions}
                summary="Review the profiles and models to add"
              />
            )}
            <button
              className="btn"
              disabled={addingSuggested || suggestions.length === 0}
              onClick={addSuggested}
            >
              {addingSuggested
                ? 'Adding…'
                : `Add ${String(suggestions.length)} profile${suggestions.length === 1 ? '' : 's'}`}
            </button>
          </section>
        )}

        <AgentRulesSection />

        <details className="playbook-section">
          <summary>Known models</summary>
          <ModelCatalog
            customModels={customModels}
            onAdd={addCustomModel}
            onRemove={removeCustomModel}
          />
        </details>

        {knownFolders.length > 0 && (
          <section aria-label="Recent project folders" style={{ marginTop: 20 }}>
            <h2 className="section-title">Recent project folders (local only)</h2>
            <ul>
              {knownFolders.map((f) => (
                <li key={f} className="tool-version">
                  {f}
                </li>
              ))}
            </ul>
          </section>
        )}

        {editing !== null && (
          <Modal
            label={
              profiles.some((p) => p.id === editing.id)
                ? 'Edit agent profile'
                : 'New agent profile'
            }
            onClose={() => {
              setEditing(null);
            }}
            closeLabel="Close profile editor"
            closeDisabled={saving}
            onBackdrop={() => {
              if (!saving) setEditing(null);
            }}
          >
            {editing.adapter === 'direct' ? (
              <AiServiceEditor
                initial={editing}
                saving={saving}
                onCancel={() => setEditing(null)}
                onSave={(profile) => save(profile, () => undefined)}
              />
            ) : (
              <ProfileEditor
                initial={editing}
                saving={saving}
                customModels={customModels}
                onCancel={() => {
                  setEditing(null);
                }}
                onService={setEditing}
                onSave={save}
              />
            )}
          </Modal>
        )}
      </div>
    </>
  );
}

function ModelCatalog({
  customModels,
  onAdd,
  onRemove,
}: {
  customModels: Partial<Record<AdapterKind, string[]>>;
  onAdd: (adapter: AdapterKind, name: string) => void;
  onRemove: (adapter: AdapterKind, name: string) => void;
}): React.JSX.Element {
  const [drafts, setDrafts] = useState<Partial<Record<AdapterKind, string>>>({});
  const tools = useAppStore((s) => s.tools);
  const catalog = (id: AdapterKind): ToolStatus['catalog'] =>
    tools.find((t) => t.id === id && t.installed)?.catalog;
  const submit = (adapter: AdapterKind): void => {
    onAdd(adapter, drafts[adapter] ?? '');
    setDrafts((prev) => ({ ...prev, [adapter]: '' }));
  };
  return (
    <section aria-label="Known models">
      <p className="field-hint" style={{ maxWidth: 720 }}>
        Add any model name your CLI supports. Saved names appear as suggestions in every
        profile editor; availability depends on your CLI and account.
      </p>
      <div className="tool-grid agent-model-grid">
        {ADAPTER_KINDS.filter((id) => id !== 'direct').map((adapter) => (
          <div key={adapter} className="tool-card">
            <h3 style={{ margin: 0 }}>{ADAPTER_LABELS[adapter]}</h3>
            <p className="field-hint">
              {catalog(adapter)?.signedIn
                ? 'From the signed-in CLI'
                : catalog(adapter)?.models.length
                  ? 'CLI list · access unverified'
                  : 'Examples · access unverified'}
            </p>
            <div
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0' }}
              aria-label={`Known ${ADAPTER_LABELS[adapter]} models`}
            >
              {modelSuggestions(adapter, catalog(adapter)).map((m) => (
                <span
                  key={m}
                  className="status-pill status-cancelled"
                  title={
                    catalog(adapter)?.models.find((model) => model.id === m)?.label ??
                    'Example model'
                  }
                >
                  {m}
                </span>
              ))}
              {(customModels[adapter] ?? []).map((m) => (
                <span
                  key={m}
                  className="status-pill status-succeeded"
                  title="Your addition — click ✕ to remove"
                >
                  {m}{' '}
                  <CloseButton
                    variant="ghost"
                    label={`Remove model '${m}'`}
                    style={{ padding: '0 4px' }}
                    onClose={() => {
                      onRemove(adapter, m);
                    }}
                  />
                </span>
              ))}
              {modelSuggestions(adapter, catalog(adapter)).length === 0 &&
                (customModels[adapter] ?? []).length === 0 && (
                  <span className="field-hint">
                    No suggestions — type any model name.
                  </span>
                )}
            </div>
            <div className="model-add-row">
              <input
                className="input"
                value={drafts[adapter] ?? ''}
                placeholder="Add model name, e.g. gpt-6-turbo"
                aria-label={`Add ${ADAPTER_LABELS[adapter]} model`}
                onChange={(e) => {
                  const value = e.target.value;
                  setDrafts((prev) => ({ ...prev, [adapter]: value }));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit(adapter);
                }}
              />
              <button
                className="btn"
                disabled={(drafts[adapter] ?? '').trim() === ''}
                onClick={() => {
                  submit(adapter);
                }}
              >
                Add
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function ProfileEditor({
  initial,
  saving,
  customModels,
  onCancel,
  onService,
  onSave,
}: {
  initial: AgentProfile;
  saving: boolean;
  customModels: Partial<Record<AdapterKind, string[]>>;
  onCancel: () => void;
  /** Go on with an AI service: it has a form of its own. */
  onService: (p: AgentProfile) => void;
  onSave: (p: AgentProfile, onFailure: () => void) => void;
}): React.JSX.Element {
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const appAbilities = useAppStore((s) => s.agentAbilities);
  const profiles = useAppStore((s) => s.profiles);
  const isNew = !profiles.some((p) => p.id === initial.id);
  // Once edited, even an intentionally blank model must stay the user's choice.
  const nameEdited = useRef(false);
  const modelEdited = useRef(false);
  const tools = useAppStore((s) => s.tools);
  const [form, setForm] = useState<AgentProfile>(() =>
    isNew
      ? initial
      : {
          ...initial,
          extraArgs: [...initial.extraArgs],
          skills: [...(initial.skills ?? [])],
          ...(initial.allowedTools === undefined
            ? {}
            : { allowedTools: [...initial.allowedTools] }),
        },
  );
  // CLIs found here, the profile's own CLI (even if it is missing now) and
  // Custom CLI.
  const adapterChoices = ADAPTER_KINDS.filter(
    (id) =>
      !isCliAdapter(id) ||
      id === initial.adapter ||
      id === form.adapter ||
      tools.some((t) => t.id === id && t.installed),
  );
  const [skillsResult, setSkillsResult] = useState<{
    adapter: AdapterKind;
    directory: string | undefined;
    skills: AgentSkillInfo[];
    error: string | null;
  } | null>(null);
  const [manualSkill, setManualSkill] = useState('');
  const skillDirectory = form.workingDirMode === 'profile' ? form.workingDir : undefined;
  const currentSkills =
    skillsResult?.adapter === form.adapter && skillsResult.directory === skillDirectory
      ? skillsResult
      : null;
  const availableSkills = currentSkills?.skills ?? [];
  const skillsLoading = currentSkills === null;
  const skillsError = currentSkills?.error ?? null;
  useEffect(() => {
    let active = true;
    void getBackend()
      .listAgentSkills(form.adapter, skillDirectory)
      .then((skills) => {
        if (active) {
          setSkillsResult({
            adapter: form.adapter,
            directory: skillDirectory,
            skills,
            error: null,
          });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setSkillsResult({
            adapter: form.adapter,
            directory: skillDirectory,
            skills: [],
            error: errorMessage(error),
          });
        }
      });
    return () => {
      active = false;
    };
  }, [form.adapter, skillDirectory]);
  const [verification, setVerification] = useState<{
    key: string;
    state: 'checking' | 'available' | 'unavailable';
    message: string;
  } | null>(null);
  const generation = useRef(0);
  const detected = tools.find((t) => t.id === form.adapter && t.installed);
  const verificationKey = JSON.stringify([
    form.adapter,
    form.model,
    form.executable,
    form.extraArgs,
    detected?.path,
    detected?.version,
  ]);
  const current = verification?.key === verificationKey ? verification : null;
  const fastIssue =
    detected === undefined
      ? 'Install this CLI and refresh detection to verify Fast.'
      : fastSpeedIssue(form);
  const fastAvailable = fastIssue === null && current?.state === 'available';
  const verifySpeed = (): void => {
    const id = ++generation.current;
    const key = verificationKey;
    setVerification({
      key,
      state: 'checking',
      message: 'Checking this model and account…',
    });
    void getBackend()
      .verifyAgentSpeed(form.adapter, form.model?.trim() ?? '')
      .then(() => {
        if (generation.current === id)
          setVerification({
            key,
            state: 'available',
            message: 'Fast is available for this model and account.',
          });
      })
      .catch((error: unknown) => {
        if (generation.current === id)
          setVerification({ key, state: 'unavailable', message: errorMessage(error) });
      });
  };
  const invalidateSpeed = (): void => {
    generation.current++;
    setVerification(null);
  };
  const checkedExecutables = useAppStore((s) => s.checkedExecutables);
  const [checking, setChecking] = useState(false);
  const [probeError, setProbeError] = useState('');
  const probe = useRef(0);
  const path = form.executable?.trim();
  const inspectPath = (): void => {
    if (!path) return;
    const id = ++probe.current;
    setChecking(true);
    const others = checkedExecutables.filter(
      (t) => t.path !== path || t.id !== form.adapter,
    );
    useAppStore.setState({ checkedExecutables: others });
    setProbeError('');
    void getBackend()
      .inspectAgentExecutable(form.adapter, path)
      .then((result) => {
        if (probe.current === id && tools === useAppStore.getState().tools)
          useAppStore.setState({ checkedExecutables: [result, ...others].slice(0, 32) });
      })
      .catch((error: unknown) => {
        if (probe.current === id) setProbeError(errorMessage(error));
      })
      .finally(() => {
        if (probe.current === id) setChecking(false);
      });
  };
  const cli = profileTool(form, path ? [...checkedExecutables, ...tools] : tools);
  const catalog = cli?.catalog;
  const model = selectedModel(form, catalog);
  const levels = effortChoices(form, catalog);
  const currentEffort = form.effort?.trim().toLowerCase() ?? '';
  const unsupported = !!currentEffort && !levels.some((e) => e.value === currentEffort);
  const notice = modelNotice(form, catalog);
  const errors = validateProfile(form, catalog);
  if (form.speed === 'fast' && !fastAvailable)
    errors.push('Check Fast availability for this model and account or choose Normal.');
  const validation = useSubmitValidation(errors);
  const suggestions = mergeModelSuggestions(
    modelSuggestions(form.adapter, catalog),
    customModels[form.adapter] ?? [],
  );
  const set = (patch: Partial<AgentProfile>): void => {
    const changedModel = 'model' in patch && patch.model !== form.model;
    if (changedModel || 'executable' in patch || 'extraArgs' in patch) invalidateSpeed();
    if ('executable' in patch) {
      probe.current++;
      setChecking(false);

      setProbeError('');
    }
    setForm((f) => ({
      ...f,
      ...patch,
      ...(changedModel && f.speed === 'fast' ? { speed: 'normal' as const } : {}),
    }));
  };
  const addSkill = (name: string): void => {
    const trimmed = name.trim();
    if (trimmed === '') return;
    setForm((current) => {
      const existing = current.skills ?? [];
      return existing.some((skill) => skill.toLowerCase() === trimmed.toLowerCase())
        ? current
        : { ...current, skills: [...existing, trimmed] };
    });
    setManualSkill('');
  };

  const fields = (
    <div
      className="modal-body agent-profile-editor"
      aria-label="Profile editor"
      aria-busy={saving}
    >
      <div className="field">
        <label className="field-label" htmlFor="prof-name">
          Name
        </label>
        <input
          id="prof-name"
          className="input"
          value={form.name}
          onChange={(e) => {
            nameEdited.current = true;
            set({ name: e.target.value });
          }}
          placeholder="Claude Code — Writer"
        />
      </div>
      <div className="profile-editor-grid">
        <div className="field">
          <label className="field-label" htmlFor="prof-adapter">
            Provider / CLI
          </label>
          <select
            id="prof-adapter"
            className="input"
            value={form.adapter}
            onChange={(e) => {
              const adapter = e.target.value as AdapterKind;
              invalidateSpeed();
              probe.current++;

              setChecking(false);
              setProbeError('');
              const next = switchProfileAdapter(form, adapter, {
                isNew: isNew && !nameEdited.current,
                knownModels: mergeModelSuggestions(
                  modelSuggestions(
                    adapter,
                    tools.find((t) => t.id === adapter && t.installed)?.catalog,
                  ),
                  customModels[adapter] ?? [],
                ),
                existing: profiles,
              });
              const service = AI_SERVICES[0];
              if (adapter === 'direct' && service !== undefined) {
                onService({ ...next, connection: newConnection(service) });
                return;
              }
              if (isNew && !modelEdited.current && next.role)
                next.model = recommendedModel(adapter, next.role, tools);
              setForm(next);
            }}
          >
            {adapterChoices.map((id) => (
              <option key={id} value={id}>
                {ADAPTER_LABELS[id]}
                {isCliAdapter(id) && !tools.some((t) => t.id === id && t.installed)
                  ? ' (not found here)'
                  : ''}
              </option>
            ))}
          </select>
          {form.adapter === 'custom' && (
            <span className="field-hint">
              Runs: the program, then --model when Model is set, then your extra
              arguments, then the prompt as the final argument. Effort is ignored (CLI
              default applies).
            </span>
          )}
          {form.adapter === 'custom' &&
            (form.model ?? '').trim() !== '' &&
            form.extraArgs[0] !== undefined &&
            !form.extraArgs[0].startsWith('-') && (
              <span className="field-hint field-hint-warn" role="note">
                --model comes before “{form.extraArgs[0]}”. CLIs whose model flag belongs
                after a subcommand (Ollama, Crush, Factory Droid, Goose, Kiro CLI) need
                Model empty: put the model in the extra arguments instead.
              </span>
            )}
        </div>
        <div className="field">
          <label className="field-label" htmlFor="prof-role">
            Role (default mapping)
          </label>
          <select
            id="prof-role"
            className="input"
            value={form.role ?? ''}
            onChange={(e) => {
              const role = e.target.value || undefined;
              const cli = profileProviderName(form);
              set({
                role,
                ...(isNew && !nameEdited.current
                  ? {
                      name: uniqueProfileName(
                        role ? `${cli} — ${roleLabel(role)}` : cli,
                        profiles,
                      ),
                    }
                  : {}),
                ...(isNew && !modelEdited.current && !path
                  ? {
                      model: role
                        ? recommendedModel(form.adapter, role, tools)
                        : undefined,
                    }
                  : {}),
              });
            }}
          >
            <option value="">— No default role —</option>
            {WELL_KNOWN_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
            {form.role !== undefined &&
              form.role !== '' &&
              !(WELL_KNOWN_ROLES as readonly string[]).includes(form.role) && (
                <option value={form.role}>{form.role}</option>
              )}
          </select>
          <span className="field-hint">
            {form.role !== undefined &&
            (WELL_KNOWN_ROLES as readonly string[]).includes(form.role)
              ? `${ROLE_PURPOSES[form.role as keyof typeof ROLE_PURPOSES]} Choose a default for this role in Playbooks or pick a profile on a step.`
              : 'Templates give each step to the profile for its kind of work; any step can still pick a profile by name.'}
          </span>
        </div>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="prof-best-for">
          Best for (optional)
        </label>
        <input
          className="input"
          id="prof-best-for"
          value={form.bestFor ?? ''}
          maxLength={160}
          placeholder="e.g. Friendly customer emails in French"
          aria-describedby="prof-best-for-help"
          onChange={(e) => set({ bestFor: e.target.value || undefined })}
        />
        <span className="field-hint" id="prof-best-for-help">
          Help Orchevia choose between profiles with the same role. This line goes to the
          AI that drafts workflows. Leave out private details and credentials.
        </span>
      </div>
      <div className="profile-editor-grid">
        <div className="field">
          <label className="field-label" htmlFor="prof-exe">
            Executable{' '}
            {form.adapter === 'custom' ? '(required full path)' : '(blank = auto-detect)'}
          </label>
          <input
            id="prof-exe"
            className="input"
            value={form.executable ?? ''}
            onChange={(e) => {
              set({ executable: e.target.value === '' ? undefined : e.target.value });
            }}
            placeholder={
              effectiveExecutable({ ...form, executable: undefined }) ||
              '/home/user/.local/bin/aichat'
            }
          />
          {cli?.path && (
            <span className="field-hint cli-path">
              {cli.path} · {cli.version ?? 'Version unknown'}
            </span>
          )}
          {path && form.adapter !== 'custom' && (
            <button
              type="button"
              className="btn"
              disabled={checking}
              onClick={inspectPath}
            >
              {checking ? 'Checking CLI…' : 'Check models with this executable'}
            </button>
          )}
          {probeError && <span className="draft-warning">{probeError}</span>}
        </div>
        <div className="field">
          <label className="field-label" htmlFor="prof-model">
            Model (adapter-specific, optional)
          </label>
          <input
            id="prof-model"
            className="input"
            list="orchevia-model-presets"
            value={form.model ?? ''}
            onChange={(e) => {
              modelEdited.current = true;
              set({ model: e.target.value === '' ? undefined : e.target.value });
            }}
            placeholder={
              form.adapter === 'claude'
                ? 'e.g. opus'
                : form.adapter === 'codex'
                  ? 'e.g. gpt-6.3-astra'
                  : 'e.g. provider-model (optional)'
            }
          />
          <datalist id="orchevia-model-presets">
            {suggestions.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          {suggestions.length > 0 && (
            <div
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}
              className="model-choices"
              aria-label="Suggested models"
            >
              {suggestions.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`tool-chip${(form.model ?? '') === m ? ' selected' : ''}`}
                  title={`Use model '${m}'`}
                  onClick={() => {
                    modelEdited.current = true;
                    set({ model: m });
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
          )}
          {model && (
            <span className="field-hint">
              {model.label} {model.resolved} · CLI list
            </span>
          )}
          {notice && <span className="field-hint">{notice}</span>}
          <span className="field-hint">
            Blank uses the CLI default. You can also enter a model ID.
          </span>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="prof-effort">
            Effort / reasoning (optional)
          </label>
          <select
            id="prof-effort"
            aria-describedby="prof-effort-hint"
            disabled={!currentEffort && (!supportsEffort(form.adapter) || !levels.length)}
            className="input"
            value={currentEffort}
            onChange={(e) => {
              set({ effort: e.target.value === '' ? undefined : e.target.value });
            }}
          >
            <option value="">
              CLI default
              {model?.defaultEffort
                ? ' · model default ' +
                  effortLabel({ adapter: form.adapter, effort: model.defaultEffort })
                : ''}
            </option>
            {unsupported && (
              <option value={currentEffort}>
                {effortLabel(form)} · review selection
              </option>
            )}
            {levels.map((level) => (
              <option key={level.value} value={level.value}>
                {level.label}
              </option>
            ))}
          </select>
          <span className="field-hint" id="prof-effort-hint">
            {currentEffort && !unsupported && (
              <>
                <code>{effortArgs(form).join(' ')}</code> ·{' '}
              </>
            )}
            {unsupported
              ? 'Review the saved effort for this model. Choose a supported level or CLI default.'
              : !supportsEffort(form.adapter) || model?.efforts?.length === 0
                ? 'This CLI or model has no effort control.'
                : model?.efforts === undefined
                  ? 'Model-specific effort is unverified. Check the CLI before use.'
                  : (levels.find((level) => level.value === currentEffort)?.description ??
                    'CLI default sends no effort flag. CLI settings may override the model default.')}
          </span>
          {levels.length > 0 && (
            <details className="field-hint">
              <summary>{ADAPTER_LABELS[form.adapter]} effort levels</summary>
              {levels.map((level) => (
                <div key={level.value}>
                  <strong>{level.label}</strong> · {level.description}
                </div>
              ))}
            </details>
          )}
        </div>
        {supportsProfileControls(form.adapter) && (
          <div className="field">
            <label className="field-label" htmlFor="prof-speed">
              Speed
            </label>
            <select
              id="prof-speed"
              className="input"
              aria-describedby="prof-speed-hint"
              value={form.speed ?? ''}
              onChange={(e) =>
                set({
                  speed:
                    e.target.value === 'normal'
                      ? 'normal'
                      : e.target.value === 'fast'
                        ? 'fast'
                        : undefined,
                })
              }
            >
              <option value="normal">Normal</option>
              <option value="fast" disabled={!fastAvailable}>
                Fast
              </option>
              <option value="">CLI settings</option>
            </select>
            <span className="field-hint" id="prof-speed-hint">
              {form.speed === undefined
                ? 'Keeps the CLI’s speed settings and extra arguments.'
                : 'Requests this speed for each invocation. The provider may use a different speed.'}{' '}
              Fast uses more of your plan or credits.
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-inline speed-check"
              disabled={fastIssue !== null || current?.state === 'checking' || saving}
              onClick={verifySpeed}
              title="Checks CLI account and model metadata without sending a prompt."
            >
              Check Fast availability
            </button>
            <span className="field-hint" role="status">
              {speedIssue(form) ??
                fastIssue ??
                current?.message ??
                (form.speed === 'fast'
                  ? 'Verify Fast again before saving this profile.'
                  : 'Checks account and model support without sending a prompt.')}
            </span>
          </div>
        )}
      </div>
      {supportsProfileControls(form.adapter) && (
        <div className="field">
          <label className="field-label" htmlFor="prof-skill-name">
            Skills (optional)
          </label>
          <span className="field-hint">
            Selected skills run with every task using this profile. With none selected,
            {` ${ADAPTER_LABELS[form.adapter]}`} chooses normally. Only select skills you
            trust.
          </span>
          {(form.skills ?? []).length > 0 && (
            <div className="chip-list" aria-label="Selected skills">
              {(form.skills ?? []).map((name) => (
                <button
                  key={name}
                  type="button"
                  className="tool-chip selected"
                  title={`Remove ${name}`}
                  onClick={() =>
                    set({ skills: (form.skills ?? []).filter((skill) => skill !== name) })
                  }
                >
                  {name} · Remove
                </button>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              id="prof-skill-name"
              className="input"
              value={manualSkill}
              onChange={(e) => setManualSkill(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addSkill(manualSkill);
                }
              }}
              placeholder={
                form.adapter === 'claude'
                  ? 'e.g. code-review or plugin:skill'
                  : 'e.g. review-pr'
              }
            />
            <button
              type="button"
              className="btn"
              onClick={() => addSkill(manualSkill)}
              disabled={manualSkill.trim() === ''}
            >
              Add skill
            </button>
          </div>
          {skillsLoading && <span className="field-hint">Looking for local skills…</span>}
          {skillsError !== null && (
            <span className="field-hint">Could not list skills: {skillsError}</span>
          )}
          {!skillsLoading &&
            skillsError === null &&
            (availableSkills.length > 0 ? (
              <div className="chip-list" aria-label="Discovered skills">
                {availableSkills.map((skill) => (
                  <button
                    key={skill.source}
                    type="button"
                    className={`tool-chip${(form.skills ?? []).includes(skill.name) ? ' selected' : ''}`}
                    title={`${skill.description || skill.name}\n${skill.source}`}
                    onClick={() => addSkill(skill.name)}
                  >
                    + {skill.name}
                  </button>
                ))}
              </div>
            ) : (
              <span className="field-hint">
                No file-backed skills found. You can enter a plugin, synced, or project
                skill name above.
              </span>
            ))}
          <span className="field-hint">
            Personal skills appear here. Choose a fixed profile directory to discover that
            repository’s skills; per-node repositories and plugin skills can be entered by
            name. Test a small workflow to confirm the CLI loads them.
          </span>
        </div>
      )}
      {supportsProfileControls(form.adapter) && (
        <PermissionsEditor
          adapter={form.adapter}
          level={form.permissionLevel ?? 'appDefault'}
          appDefault={appDefault}
          allowedTools={form.allowedTools ?? []}
          onLevel={(permissionLevel) => {
            set({ permissionLevel });
          }}
          onTools={(allowedTools) => {
            set({ allowedTools: allowedTools.length > 0 ? allowedTools : undefined });
          }}
        />
      )}
      {form.adapter === 'claude' && (
        <BrowserField
          value={form.browser}
          appBrowser={appAbilities.browser}
          onChange={(browser) => {
            set({ browser });
          }}
        />
      )}
      <div className="field">
        <label className="field-label" htmlFor="prof-args">
          Additional arguments (one per line, no secrets)
        </label>
        <LinesTextarea
          id="prof-args"
          rows={2}
          value={form.extraArgs}
          onChange={(extraArgs) => {
            set({ extraArgs });
          }}
          placeholder="--verbose"
        />
        <span className="field-hint">
          Passed verbatim as argv (no shell). Credential flags are rejected.
        </span>
      </div>
      <div className="profile-editor-grid profile-editor-folders">
        <div className="field">
          <label className="field-label" htmlFor="prof-wdmode">
            Working directory mode
          </label>
          <select
            id="prof-wdmode"
            className="input"
            value={form.workingDirMode}
            onChange={(e) => {
              set({ workingDirMode: e.target.value as WorkingDirMode });
            }}
          >
            <option value="node">Per-node (from workflow)</option>
            <option value="profile">Fixed profile directory</option>
            <option value="inherit">Inherit app directory</option>
          </select>
        </div>
        <div
          inert={form.workingDirMode !== 'profile'}
          style={form.workingDirMode !== 'profile' ? { opacity: 0.5 } : undefined}
        >
          <DirPicker
            id="prof-wd"
            label="Profile directory"
            value={form.workingDir ?? ''}
            onChange={(v) => {
              set({ workingDir: v === '' ? undefined : v });
            }}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="prof-timeout">
            Default timeout in seconds (1–43200, default 3600 = 1 h)
          </label>
          <input
            id="prof-timeout"
            className="input"
            type="number"
            min={1}
            max={43200}
            value={form.defaultTimeoutSecs}
            onChange={(e) => {
              set({ defaultTimeoutSecs: Number(e.target.value) });
            }}
          />
        </div>
      </div>
    </div>
  );
  return (
    <>
      <h3 className="modal-title">{isNew ? 'New profile' : 'Edit profile'}</h3>
      {fields}
      <div className="modal-footer">
        <FormError error={validation.error} />
        <button
          className="btn btn-primary"
          disabled={saving || checking}
          onClick={() => validation.attempt(() => onSave(form, invalidateSpeed))}
        >
          {saving ? 'Saving…' : 'Save profile'}
        </button>
        <button className="btn btn-ghost" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

/** The Browser fact on a profile card: what its runs pass, and why. */
function browserFact(profile: AgentProfile, appBrowser: boolean): string {
  if (profile.extraArgs.includes('--chrome')) return 'On (extra argument)';
  if (profile.extraArgs.includes('--no-chrome')) return 'Off (extra argument)';
  if (profile.browser !== undefined) return profile.browser ? 'On' : 'Off';
  return appBrowser ? 'On (app)' : 'Claude settings (app)';
}

/** Whether a Claude Code profile runs with Claude in Chrome (`--chrome`). */
function BrowserField({
  value,
  appBrowser,
  onChange,
}: {
  value: boolean | undefined;
  appBrowser: boolean;
  onChange: (value: boolean | undefined) => void;
}): React.JSX.Element {
  const effective = value ?? appBrowser;
  return (
    <div className="field">
      <label className="field-label" htmlFor="prof-browser">
        Browser
      </label>
      <select
        id="prof-browser"
        className="input"
        value={value === undefined ? 'app' : value ? 'on' : 'off'}
        onChange={(e) => {
          const next = e.target.value;
          onChange(next === 'app' ? undefined : next === 'on');
        }}
      >
        <option value="app">
          App default ({appBrowser ? 'uses my browser' : 'Claude Code settings decide'})
        </option>
        <option value="on">Use my browser (Claude in Chrome)</option>
        <option value="off">Off</option>
      </select>
      <span className="field-hint">
        {value === false
          ? 'Steps run Claude Code with --no-chrome, whatever its own settings say.'
          : effective
            ? 'Steps run Claude Code with --chrome: Claude can open pages and act in your signed-in browser, and may use the browser tools without asking. Workflows using this profile list it among their automation risks.'
            : 'Orchevia adds no browser flag, so your Claude Code settings decide. Turn it on here, or for every profile in Settings → AI agents → Abilities.'}
      </span>
    </div>
  );
}

function permissionHint(
  level: PermissionLevel,
  cli: string,
  appDefault: AppPermissionDefault | null,
): React.ReactNode {
  if (level === 'appDefault')
    return `Follows Settings → AI agents → Agent permissions, now ${permissionDefaultLabel(appDefault)}. Choose another level to give this profile its own.`;
  if (level === 'allowedTools')
    return (
      <>
        Passes <code>--allowedTools</code> with these rules. What the Claude Code settings
        already allow still applies. Orchevia never edits settings files.
      </>
    );
  return `No permission flag: ${cli} decides from its own settings. Headless runs cannot ask, so any tool those settings do not allow is refused and the step fails.`;
}

function PermissionsEditor({
  adapter,
  level,
  appDefault,
  allowedTools,
  onLevel,
  onTools,
}: {
  adapter: AdapterKind;
  level: PermissionLevel;
  appDefault: AppPermissionDefault | null;
  allowedTools: string[];
  onLevel: (level: PermissionLevel) => void;
  onTools: (tools: string[]) => void;
}): React.JSX.Element {
  const cli = ADAPTER_LABELS[adapter];
  return (
    <div className="field">
      <label className="field-label" htmlFor="prof-permissions">
        Permissions
      </label>
      <select
        id="prof-permissions"
        className="input"
        value={level}
        onChange={(e) => {
          onLevel(e.target.value as PermissionLevel);
        }}
      >
        {permissionLevels(adapter).map((option) => (
          <option key={option} value={option}>
            {permissionLevelLabel(adapter, option, appDefault)}
          </option>
        ))}
      </select>
      {level === 'fullAccess' ? (
        <Notice inline variant="warn" style={{ marginTop: 8 }}>
          Full access skips every permission check (
          <code>
            {adapter === 'codex'
              ? '--dangerously-bypass-approvals-and-sandbox'
              : '--permission-mode bypassPermissions'}
          </code>
          ): {cli} can run any command, change any file and call any MCP tool without
          asking. Use it only for repositories and tools you trust. Schedules that use
          this profile need the trusted opt-in.
        </Notice>
      ) : (
        <span className="field-hint">
          {permissionHint(level, cli, appDefault)}
          {adapter === 'codex' &&
            ' Codex has no tool allow-list, so only its settings or full access apply.'}
        </span>
      )}
      {adapter === 'claude' && level === 'allowedTools' && (
        <ToolRulesField
          id="prof-allowed-tools"
          label="Allowed tools (one per line)"
          value={allowedTools}
          onChange={onTools}
          placeholder={'Edit\nmcp__jira\nBash(git status *)'}
          hint="A tool (Edit, Write), an MCP server (mcp__server) or one of its tools, or a tool with a pattern such as Bash(git status *). Refused runs suggest the exact rules."
        />
      )}
    </div>
  );
}
