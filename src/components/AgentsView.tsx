import './AgentsView.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { byName, findable, shown } from '../lib/language';
import { agentLeftOut, LEFT_OUT } from '../lib/older-computer';
import { getBackend } from '../lib/backend';
import { aisOf, namesOf } from '../lib/second-opinion';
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
  profileSectionId,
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
import { modelEnd } from '../lib/model-ends';
import { ModelEndBadge, ModelEndHelp } from './ModelEnds';
import { ProfilePlan } from './ProfilePlan';
import { profilesToCreate } from '../lib/personal';
import { BrowseButton, DirPicker } from './DirPicker';
import { DurationField } from './DurationField';
import { ToolRulesField } from './ToolRulesField';
import { confirmDialog } from './ConfirmDialog';
import { KEPT_NEWER, mayReplace, toChange } from './mayReplace';
import { SettingsHeader } from './SettingsView';
import { BrandIcon } from './BrandIcon';
import { Icon } from './Icon';
import { Segmented } from './Segmented';
import { isPlanProvider, planSectionId, profilePlanProvider } from '../lib/usage';
import { MAX_TIMEOUT_SECS, sameContent, type ToolStatus } from '../lib/workflow';
import { AgentRulesSection } from './EnvironmentView';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { FormError, useSubmitValidation } from './FormValidation';
import { MoreSettings } from './MoreSettings';
import { SecondChoiceField } from './SecondChoiceField';
import { secondFor, secondOf } from '../lib/no-answer';
import { durationText } from '../lib/duration';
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
import { useUnsaved } from './useUnsaved';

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
  { value: 'configured', label: 'Added' },
  { value: 'missing', label: 'Not found' },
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
  return tool.installed ? 'Installed' : 'Not found';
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
  // Another page opens one AI, such as one whose model stops.
  const [providerId, setProviderId] = useState(() => {
    const pending = useAppStore.getState().pendingSettingsSection;
    const wanted = profiles.find(({ id }) => profileSectionId(id) === pending);
    return wanted === undefined ? '' : profilePlanProvider(wanted);
  });
  const [discoveryId, setDiscoveryId] = useState('');
  const providerSearch = useRef<HTMLInputElement>(null);
  const activeQuery = discovering ? discoveryQuery : query;
  const setActiveQuery = discovering ? setDiscoveryQuery : setQuery;
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<(typeof AGENT_FILTERS)[number]['value']>('all');
  const [refreshing, setRefreshing] = useState(false);
  // What + Connect an AI creates: a CLI found here, a preset found here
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
        setMessage(`Added ${String(suggestions.length)}. Choose Edit to change a model.`);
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
        ).some((node) => aisOf(node).includes(profileId)),
      )
      .map((automation) => automation.name);
  };

  const save = (profile: AgentProfile, onFailure: () => void): void => {
    const errors = validateProfile(profile);
    if (errors.length > 0) {
      setMessage(errors[0] ?? 'Something in this form is not right.', 'error');
      return;
    }
    const before = profiles.find((p) => p.id === profile.id);
    const confirmations: { title: string; message: string; confirmLabel: string }[] = [];
    if (hasFullAccess(profile) && (before === undefined || !hasFullAccess(before)))
      confirmations.push({
        title: `Give '${profile.name}' full access?`,
        message: `${ADAPTER_LABELS[profile.adapter]} can then do everything on this computer without asking. A schedule with it needs your permission once.`,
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
        message: `Claude can then open pages and act in the browser you are signed in to, without asking.${
          affected.length > 0
            ? ` These enabled automations will use it too, unattended: ${affected.join(', ')}.`
            : ''
        }`,
        confirmLabel: 'Use my browser',
      });
    }
    void (async () => {
      const saved = (): Promise<AgentProfile[]> => getBackend().listAgentProfiles();
      if (!(await mayReplace(profile, editing, saved))) {
        setMessage(KEPT_NEWER, 'error');
        return;
      }
      for (const confirmation of confirmations)
        if (!(await confirmDialog({ ...confirmation, danger: true }))) return;
      persist(profile, onFailure);
    })().catch((err: unknown) => setMessage(errorMessage(err), 'error'));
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
      .then((stored) => refreshProfiles().then(() => stored))
      .then((stored) => {
        setEditing(null);
        setProviderId(profilePlanProvider(profile));
        if (discovering || !profiles.some((p) => p.id === profile.id)) {
          setDiscovering(false);
          setFilter('all');
          setQuery('');
        }
        setMessage(agentLeftOut(profile, stored) ? LEFT_OUT : `Saved '${profile.name}'.`);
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
    const waiting = secondFor(id, profiles);
    void confirmDialog({
      title: `Delete '${name}'?`,
      message: [
        'The program stays installed. A workflow that uses it needs another AI before it can run.',
        ...(waiting.length === 0
          ? []
          : [
              `It is also the second choice of ${namesOf(waiting)}. That choice is cleared too.`,
            ]),
      ].join(' '),
      confirmLabel: 'Delete',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      return getBackend()
        .deleteAgentProfile(id)
        .then(() => refreshProfiles())
        .then(() => {
          setMessage(`Deleted '${name}'.`);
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
      setMessage('Looked again for AI programs.');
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
      'Orchevia talks to the service itself, so you install nothing. Choose one of the services, or a model that runs on this computer with Ollama or LM Studio. An agent that you have in another system can do steps too, such as one in Dify, n8n or Mistral, or any agent that speaks A2A.',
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
    const used = new Set(workflow.definition.nodes.flatMap(aisOf));
    for (const id of used) workflowUse.set(id, (workflowUse.get(id) ?? 0) + 1);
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
          findable(roleLabel(p.role ?? '')),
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
        byName(a.label, b.label),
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
    const model = profileModelName(p) ?? shown('Its usual model');
    const check = setupState(p);
    const cli = profileTool(
      p,
      p.executable?.trim() ? [...checkedExecutables, ...tools] : tools,
    );
    const issue = validateProfile(p, cli?.catalog)[0] ?? modelNotice(p, cli?.catalog);
    const count = workflowUse.get(p.id) ?? 0;
    const second = secondOf(p, profiles);
    return (
      <section
        className="profile-card agent-profile-row"
        key={p.id}
        id={profileSectionId(p.id)}
        tabIndex={-1}
        aria-label={p.name}
      >
        <div className="profile-head">
          <div className="profile-title">
            <h4 title={p.name}>{p.name}</h4>
            <div className="profile-sub">
              <span>{p.role ? roleLabel(p.role) : 'For any work'}</span>
              <span dir="auto" className="provider-model" title={model}>
                {model}
              </span>
              <ModelEndBadge profile={p} />
              {p.speed === 'fast' && (
                <span className="status-pill status-paused">Fast</span>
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
                  Program not found
                </span>
              )}
              {check !== undefined && <SetupCheckStatusLine state={check} />}
              {check === undefined && !missing && (
                <span className="status-pill">Not checked yet</span>
              )}
            </div>
          </div>

          <div className="profile-actions">
            <button className="btn" onClick={() => openEditor(toChange(p))}>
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
              aria-label={`Delete '${p.name}'`}
              title={`Delete '${p.name}'`}
              onClick={() => remove(p.id, p.name)}
            >
              <Icon name="trash" size={15} />
            </button>
          </div>
        </div>
        <ModelEndHelp profile={p} onDone={setMessage} />
        {issue && !missing && <p className="field-hint">{issue}</p>}
        <details className="agent-check-details provider-profile-details">
          <summary>Details</summary>
          <dl className="profile-facts">
            {supportsProfileControls(p.adapter) && (
              <div>
                <dt>Speed</dt>
                <dd>
                  {p.speed === 'fast'
                    ? 'Fast'
                    : p.speed === 'normal'
                      ? 'Normal'
                      : 'As set in the program'}
                </dd>
              </div>
            )}
            {p.connection === undefined ? (
              <div>
                <dt>Program</dt>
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
                  {p.skills?.join(', ') || 'It chooses itself'}
                </dd>
              </div>
            )}
            <div>
              <dt>Folder</dt>
              <dd title={p.workingDirMode === 'profile' ? p.workingDir : undefined}>
                {p.workingDirMode === 'profile' && (p.workingDir ?? '').trim() !== ''
                  ? (p.workingDir as string)
                  : p.workingDirMode === 'profile'
                    ? '—'
                    : p.workingDirMode === 'node'
                      ? 'The folder of the step'
                      : 'The folder of Orchevia'}
              </dd>
            </div>
            <div>
              <dt>Stops after</dt>
              <dd>{durationText(p.defaultTimeoutSecs)}</dd>
            </div>
            {second !== undefined && (
              <div>
                <dt>If it does not answer, ask</dt>
                <dd dir="auto">{second.name}</dd>
              </div>
            )}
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
                <dt>What it may do</dt>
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
                    ? `Also what you named (${String((p.allowedTools ?? []).length)})`
                    : p.permissionLevel === 'fullAccess'
                      ? 'Full access'
                      : p.permissionLevel === 'cliSettings'
                        ? 'As set in the program'
                        : permissionLevelLabel(p.adapter, undefined, appDefault)}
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
            <summary>What the check found</summary>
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
        ? 'Your own program'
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
                    ? 'How to install it'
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
                  Choose Look again after you installed it. If it is not found, choose
                  Edit and enter where the program is.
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
                    ? 'Add another'
                    : 'Use this AI'}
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
              aria-label="AI to add"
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
                <option value="direct">AI service or a model on this computer</option>
                <option value="custom">Any other program</option>
              </optgroup>
            </select>
            <button className="btn btn-primary" onClick={startNewProfile}>
              + Connect an AI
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
                {discovering ? 'Search what you can install' : 'Search AI agents'}
              </span>
              <input
                className="input"
                type="search"
                ref={providerSearch}
                value={activeQuery}
                placeholder={
                  discovering
                    ? 'Search what you can install'
                    : 'Search by name, model or kind of work'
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
                {refreshing ? 'Looking…' : 'Look again'}
              </button>
            </div>
          </div>
          <div className="provider-summary">
            <span className="field-hint" role="status">
              {refreshing
                ? 'Looking for AI programs…'
                : discovering
                  ? `${String(visible.length)} available to install`
                  : visible.length === 1
                    ? '1 to choose from'
                    : `${String(visible.length)} to choose from`}
            </span>
            <button className="btn btn-ghost btn-inline" onClick={showDiscovery}>
              {discovering ? 'Back to my AIs' : 'AIs you can install'}
            </button>
          </div>
          {selected === undefined ? (
            <p className="field-hint provider-empty">
              {discovering || terms.length > 0 || filter !== 'all'
                ? 'Nothing matches this search.'
                : 'Install an AI program and sign in to it, or connect an AI service with a key.'}
            </p>
          ) : (
            <div className="provider-browser">
              <nav
                className="provider-list"
                aria-label={
                  discovering ? 'AIs you can install' : 'AI programs and services'
                }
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
                          {count > 0 && ` · ${String(count)} added`}
                        </small>
                        {needsRepair(agent) && (
                          <small className="provider-alert">Needed by workflows</small>
                        )}
                        {agent.profiles.some((p) => modelEnd(p) !== null) && (
                          <small className="provider-alert">Needs another model</small>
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
              How to set up an AI
            </button>
            <a className="btn btn-ghost" href="#agent-rules">
              What they may do
            </a>
          </div>
          <details className="playbook-section agent-data-note">
            <summary>What an AI gets to see</summary>
            <p className="field-hint">
              An AI program sends your task, and the files it reads for it, to the company
              behind it, with the sign-in you use there. Check setup sends one short task
              on your plan.
            </p>
          </details>
        </section>

        {(suggestions.length > 0 || target !== '') && editing === null && (
          <section aria-label="An AI for every kind of work" className="role-suggestions">
            <h3 className="subsection-title">An AI for every kind of work</h3>
            <p className="field-hint">
              Orchevia gives each step to the AI that suits the work, for example one to
              write and one to check. This adds the kinds that are missing. What you have
              stays as it is.
            </p>
            {newKinds.length > 1 && (
              <label className="field">
                With which program
                <select
                  className="input"
                  value={target}
                  disabled={addingSuggested}
                  onChange={(e) => setSuggestionTool(e.target.value)}
                >
                  <option value="">All that are installed</option>
                  {newKinds.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {suggestions.length === 0 ? (
              <p className="field-hint">This program has every kind of work already.</p>
            ) : (
              <ProfilePlan
                roles={WELL_KNOWN_ROLES}
                additions={suggestions}
                summary="See what is added"
              />
            )}
            <button
              className="btn"
              disabled={addingSuggested || suggestions.length === 0}
              onClick={addSuggested}
            >
              {addingSuggested
                ? 'Adding…'
                : suggestions.length === 1
                  ? 'Add it'
                  : `Add all ${String(suggestions.length)}`}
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
          <section aria-label="Folders you used" style={{ marginTop: 20 }}>
            <h2 className="section-title">Folders you used</h2>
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
              profiles.some((p) => p.id === editing.id) ? 'Edit AI' : 'Connect an AI'
            }
            onClose={() => {
              setEditing(null);
            }}
            closeLabel="Close"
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
        Names of models that Orchevia suggests. You can add others; which ones work
        depends on the program and your plan.
      </p>
      <div className="tool-grid agent-model-grid">
        {ADAPTER_KINDS.filter((id) => id !== 'direct').map((adapter) => (
          <div key={adapter} className="tool-card">
            <h3 style={{ margin: 0 }}>{ADAPTER_LABELS[adapter]}</h3>
            <p className="field-hint">
              {catalog(adapter)?.signedIn
                ? 'From the program you are signed in to'
                : catalog(adapter)?.models.length
                  ? 'From the program · not tried'
                  : 'Examples · not tried'}
            </p>
            <div
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0' }}
              aria-label={`Known ${ADAPTER_LABELS[adapter]} models`}
            >
              {modelSuggestions(adapter, catalog(adapter)).map((m) => (
                <span
                  dir="auto"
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
  useUnsaved(
    manualSkill.trim() !== '' ||
      !sameContent(
        { ...form, skills: form.skills ?? [] },
        { ...initial, skills: initial.skills ?? [] },
      ),
  );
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
      ? 'Install the program first, then choose Look again.'
      : fastSpeedIssue(form);
  const fastAvailable = fastIssue === null && current?.state === 'available';
  const verifySpeed = (): void => {
    const id = ++generation.current;
    const key = verificationKey;
    setVerification({
      key,
      state: 'checking',
      message: 'Checking…',
    });
    void getBackend()
      .verifyAgentSpeed(form.adapter, form.model?.trim() ?? '')
      .then(() => {
        if (generation.current === id)
          setVerification({
            key,
            state: 'available',
            message: 'Fast works with this model and your plan.',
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
    errors.push('Check first if Fast works with this model, or choose Normal.');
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

  const changedSettings = [
    ...((form.bestFor ?? '').trim() === '' ? [] : ['what it is best for']),
    ...(form.secondChoice === undefined ? [] : ['the second AI']),
    ...(form.adapter === 'custom' || (form.executable ?? '').trim() === ''
      ? []
      : ['where the program is']),
    ...(currentEffort === '' ? [] : ['effort']),
    ...(form.speed === 'fast' ? ['speed'] : []),
    ...((form.skills ?? []).length === 0 ? [] : ['skills']),
    ...(form.browser === undefined ? [] : ['browser']),
    ...(form.extraArgs.some((arg) => arg.trim() !== '') ? ['options'] : []),
    ...(form.workingDirMode === 'node' ? [] : ['folder']),
    ...(form.defaultTimeoutSecs === 3600 ? [] : ['time']),
  ];
  const executableField = (
    <div className="field">
      <label className="field-label" htmlFor="prof-exe">
        {form.adapter === 'custom'
          ? 'The program, with its full path'
          : 'Where the program is'}
      </label>
      <div className="with-browse">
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
        <BrowseButton
          pick="file"
          value={form.executable ?? ''}
          label="Browse for the program"
          onPicked={(executable) => set({ executable })}
        />
      </div>
      {cli?.path && (
        <span className="field-hint cli-path">
          {cli.path} · {cli.version ?? 'version unknown'}
        </span>
      )}
      {path && form.adapter !== 'custom' && (
        <button type="button" className="btn" disabled={checking} onClick={inspectPath}>
          {checking ? 'Checking…' : 'Check this program'}
        </button>
      )}
      {probeError && <span className="draft-warning">{probeError}</span>}
    </div>
  );

  const fields = (
    <div
      className="modal-body agent-profile-editor"
      aria-label="Settings of the AI"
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
            AI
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
                  ? ' (not installed here)'
                  : ''}
              </option>
            ))}
          </select>
          {form.adapter === 'custom' && (
            <span className="field-hint">
              Orchevia starts the program with --model and the model if you name one, then
              your options, and the task as the last one.
            </span>
          )}
          {form.adapter === 'custom' &&
            (form.model ?? '').trim() !== '' &&
            form.extraArgs[0] !== undefined &&
            !form.extraArgs[0].startsWith('-') && (
              <span className="field-hint field-hint-warn" role="note">
                --model comes before “{form.extraArgs[0]}”. Some programs need it after:
                Ollama, Crush, Factory Droid, Goose and Kiro CLI. Leave Model empty for
                them and put the model in the options.
              </span>
            )}
        </div>
        <div className="field">
          <label className="field-label" htmlFor="prof-role">
            Kind of work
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
            <option value="">Any work</option>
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
              ? ROLE_PURPOSES[form.role as keyof typeof ROLE_PURPOSES]
              : 'New workflows give a step to the AI for its kind of work. You can always choose another one on the step.'}
          </span>
        </div>
      </div>
      {form.adapter === 'custom' && executableField}
      <div className="field">
        <label className="field-label" htmlFor="prof-model">
          Model (optional)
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
                : 'The name of the model'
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
                dir="auto"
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
            {model.label} {model.resolved}
          </span>
        )}
        {notice && <span className="field-hint">{notice}</span>}
        <span className="field-hint">
          Leave it empty for the model the program uses by itself.
        </span>
      </div>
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
      <MoreSettings changed={changedSettings}>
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
            Helps Orchevia choose between two AIs for the same kind of work. The AI that
            drafts workflows reads it, so leave out private things.
          </span>
        </div>
        <SecondChoiceField
          id="prof-second"
          profile={form}
          profiles={profiles}
          onChange={(secondChoice) => set({ secondChoice })}
        />
        <div className="profile-editor-grid">
          {form.adapter !== 'custom' && executableField}
          <div className="field">
            <label className="field-label" htmlFor="prof-effort">
              How much it thinks
            </label>
            <select
              id="prof-effort"
              aria-describedby="prof-effort-hint"
              disabled={
                !currentEffort && (!supportsEffort(form.adapter) || !levels.length)
              }
              className="input"
              value={currentEffort}
              onChange={(e) => {
                set({ effort: e.target.value === '' ? undefined : e.target.value });
              }}
            >
              <option value="">
                As usual
                {model?.defaultEffort
                  ? ' · for this model ' +
                    effortLabel({ adapter: form.adapter, effort: model.defaultEffort })
                  : ''}
              </option>
              {unsupported && (
                <option value={currentEffort}>{effortLabel(form)} · please check</option>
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
                  <code>{effortArgs(form, catalog?.codexOptions).join(' ')}</code> ·{' '}
                </>
              )}
              {unsupported
                ? 'This model does not know that level. Choose another one.'
                : !supportsEffort(form.adapter) || model?.efforts?.length === 0
                  ? 'This program or model has no such setting.'
                  : model?.efforts === undefined
                    ? 'More thinking takes longer and uses more of your plan. Not every model knows every level.'
                    : (levels.find((level) => level.value === currentEffort)
                        ?.description ??
                      'More thinking takes longer and uses more of your plan.')}
            </span>
            {levels.length > 0 && (
              <details className="field-hint">
                <summary>What the levels mean</summary>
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
                <option value="">As set in the program</option>
              </select>
              <span className="field-hint" id="prof-speed-hint">
                {form.speed === undefined
                  ? 'The program decides.'
                  : 'Orchevia asks for this speed at every step.'}{' '}
                Fast uses more of your plan.
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-inline speed-check"
                disabled={fastIssue !== null || current?.state === 'checking' || saving}
                onClick={verifySpeed}
                title="Asks the program about your account and the model. Sends no task."
              >
                Check if Fast works
              </button>
              <span className="field-hint" role="status">
                {speedIssue(form) ??
                  fastIssue ??
                  current?.message ??
                  (form.speed === 'fast'
                    ? 'Check again before you save.'
                    : 'Sends no task.')}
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
              Ready instructions that every task with this AI gets. With none,{' '}
              {` ${ADAPTER_LABELS[form.adapter]}`} chooses itself. Take only skills you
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
                      set({
                        skills: (form.skills ?? []).filter((skill) => skill !== name),
                      })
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
            {skillsLoading && (
              <span className="field-hint">Looking for local skills…</span>
            )}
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
                  No skills found here. You can still enter the name of one above.
                </span>
              ))}
            <span className="field-hint">
              Shown are your own skills, and those of the folder below when you chose one.
            </span>
          </div>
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
            Options for the program (one per line)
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
            The program gets them exactly as they are here. Never put a key in here.
          </span>
        </div>
        <div className="profile-editor-grid profile-editor-folders">
          <div className="field">
            <label className="field-label" htmlFor="prof-wdmode">
              Works in
            </label>
            <select
              id="prof-wdmode"
              className="input"
              value={form.workingDirMode}
              onChange={(e) => {
                set({ workingDirMode: e.target.value as WorkingDirMode });
              }}
            >
              <option value="node">The folder of the step</option>
              <option value="profile">Always the same folder</option>
              <option value="inherit">The folder Orchevia runs in</option>
            </select>
          </div>
          <div
            inert={form.workingDirMode !== 'profile'}
            style={form.workingDirMode !== 'profile' ? { opacity: 0.5 } : undefined}
          >
            <DirPicker
              id="prof-wd"
              label="Folder"
              value={form.workingDir ?? ''}
              onChange={(v) => {
                set({ workingDir: v === '' ? undefined : v });
              }}
            />
          </div>
          <DurationField
            label="Stop a step after"
            secs={form.defaultTimeoutSecs}
            max={MAX_TIMEOUT_SECS}
            usual={3600}
            onChange={(secs) => {
              set({ defaultTimeoutSecs: secs ?? 3600 });
            }}
            hint="Usually 1 hour. A step can have a time of its own."
          />
        </div>
      </MoreSettings>
    </div>
  );
  return (
    <>
      <h3 className="modal-title">{isNew ? 'Connect an AI' : 'Edit AI'}</h3>
      {fields}
      <div className="modal-footer">
        <FormError error={validation.error} />
        <button className="btn btn-ghost" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          disabled={saving || checking}
          onClick={() => validation.attempt(() => onSave(form, invalidateSpeed))}
        >
          {saving ? 'Saving…' : 'Save AI'}
        </button>
      </div>
    </>
  );
}

/** The Browser fact on a profile card: what its runs pass, and why. */
function browserFact(profile: AgentProfile, appBrowser: boolean): string {
  if (profile.extraArgs.includes('--chrome')) return 'On, with an option';
  if (profile.extraArgs.includes('--no-chrome')) return 'Off, with an option';
  if (profile.browser !== undefined) return profile.browser ? 'On' : 'Off';
  return appBrowser ? 'On, as for all' : 'As set in Claude Code';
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
          As for all my AIs ({appBrowser ? 'uses my browser' : 'as set in Claude Code'})
        </option>
        <option value="on">Use my browser (Claude in Chrome)</option>
        <option value="off">Off</option>
      </select>
      <span className="field-hint">
        {value === false
          ? 'Claude never uses your browser, whatever its own settings say.'
          : effective
            ? 'Claude can open pages and act in the browser you are signed in to, without asking. A workflow with it says so before it runs by itself.'
            : 'The settings of Claude Code decide. Turn it on here, or for all in Settings → AI agents.'}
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
    return `As you chose for all your AIs in Settings → AI agents, now ${permissionDefaultLabel(appDefault)}.`;
  if (level === 'allowedTools')
    return (
      <>
        Only what is in the list below, and what the settings of Claude Code allow
        already.
      </>
    );
  return `The settings of ${cli} decide. It cannot ask you while a step runs, so what they do not allow is refused, and the step fails.`;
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
        What it may do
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
          {cli} can then run any program, change any file and use any connected app
          without asking. Use it only for work you trust it with. A schedule with it needs
          your permission once.
        </Notice>
      ) : (
        <span className="field-hint">
          {permissionHint(level, cli, appDefault)}
          {adapter === 'codex' && ' Codex has no list of single permissions.'}
        </span>
      )}
      {adapter === 'claude' && level === 'allowedTools' && (
        <ToolRulesField
          id="prof-allowed-tools"
          label="What it may use (one per line)"
          value={allowedTools}
          onChange={onTools}
          placeholder={'Edit\nmcp__jira\nBash(git status *)'}
          hint="Edit and Write change files, mcp__ and a name is an app, Bash(git status *) is one command. When a step is refused something, its run offers the right line with one click."
        />
      )}
    </div>
  );
}
