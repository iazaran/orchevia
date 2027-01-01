import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import {
  profilesForRole,
  profileInstalled,
  profileOptionLabel,
  profilePreset,
  roleLabel,
} from '../lib/agents';
import { getBackend, mayEdit } from '../lib/backend';
import {
  checkedApp,
  changedReviewedHelpers,
  discoverApp,
  matchingApps,
  type AppDiscovery,
  type WorkflowTemplate,
} from '../lib/generation';
import {
  AUTOMATIC,
  withAnswerLanguage,
  type AnswerLanguage,
} from '../lib/answer-language';
import { BuildOffer, openBuilder } from './BuildWithAi';
import { FormError, goToMissing } from './FormValidation';
import { HelpMark } from './HelpMark';
import { AnswerLanguageField } from './AnswerLanguage';
import { StepAppPicker } from './StepAppPicker';
import { Icon } from './Icon';
import { confirmDialog } from './ConfirmDialog';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { sourceMissing, TemplateSourceField } from './TemplateSourceField';
import { ToolGrantNotice } from './ToolGrantNotice';
import { TouchDetails } from './TouchLabel';
import { TryExampleButton } from './TryExample';
import { withRoles } from '../lib/touch';
import { errorMessage } from '../lib/errors';
import { messageTarget } from '../lib/plain-steps';
import { lastRepository } from '../lib/repositories';
import { stepName } from '../lib/run-report';
import { tellLeftOut } from '../lib/save-step';
import {
  issueLine,
  inputPathKind,
  isMotif,
  programName,
  setWorkflowDefaults,
  validateWorkflowLocal,
  type Workflow,
  type WorkflowInput,
  type WorkflowNode,
  stepCount,
} from '../lib/workflow';
import {
  startsAloneText,
  templateNeedsRepository,
  templateRoleSteps,
} from '../lib/templates';
import { orList, shown as translated, t } from '../lib/language';
import { inYourWords } from '../lib/your-words';
import { takenFrom, type ChosenSource } from '../lib/template-source';
import { askedWith, startIntent, startNext, startText } from '../lib/template-start';
import { useSimple } from '../lib/ui-mode';
import { DirPicker } from './DirPicker';
import { demoOf } from '../lib/catch-demos';
import { CopyButton } from './CopyButton';
import { JsonEditor, JsonView } from './JsonEditor';
import { OneAi } from './OneAi';
import { Segmented } from './Segmented';
import { SendTo } from './SendTo';
import { toN8n } from '../lib/n8n';
import { prepareImportText } from '../lib/n8n-import';
import { MCP_PRESETS, TICKET_TOOLS, type McpServerConfig } from '../lib/integrations';
import {
  domainLabel,
  matchesTemplateSearch,
  nameMatches,
  TEMPLATE_DOMAINS,
  templateDomain,
  templateNeeds,
} from '../lib/template-domains';

const STARTER_TEMPLATE = 'first-workflow';

/** The MCP setups whose tools a template's MCP and Ticket steps call. */
function expectedMcpSetups(template: WorkflowTemplate): string[] {
  const tools = template.workflow.nodes.flatMap((n) =>
    n.type === 'ticket'
      ? [...TICKET_TOOLS]
      : n.type === 'mcp'
        ? [n.config.mcpTool ?? '']
        : [],
  );
  return MCP_PRESETS.filter((preset) =>
    preset.tools.some((tool) => tools.includes(tool.name)),
  ).map((preset) => preset.name);
}

/** A message that the template keeps for the person. */
const tellsOnlyMe = (node: WorkflowNode): boolean =>
  node.type === 'message' && messageTarget(node.config) === 'inbox';

/** The workflow with those messages going where the person chose. */
const sentTo = (workflow: Workflow, to: string): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) => {
    if (!tellsOnlyMe(node)) return node;
    const { sendTo: _inbox, ...config } = node.config;
    void _inbox;
    return { ...node, config: to === '' ? config : { ...config, sendTo: to } };
  }),
});

/** A built-in template has a name of the app, the others have one of the person. */
const nameOf = (template: WorkflowTemplate, builtin: boolean): string =>
  builtin ? translated(template.name) : template.name;

function categoryTone(category: string): string {
  switch (category) {
    case 'research':
      return 'cyan';
    case 'getting-started':
      return 'green';
    case 'review':
      return 'violet';
    case 'bugfix':
      return 'red';
    case 'feature':
      return 'blue';
    case 'integration':
    case 'media':
      return 'pink';
    case 'content':
    case 'data':
      return 'green';
    default:
      return 'amber';
  }
}

/** Says that a new workflow can be tested, with the way there. */
function SamplesNotice(props: {
  name: string;
  count: number;
  onTest: () => void;
}): React.JSX.Element {
  const { name, count, onTest } = props;
  return (
    <>
      <span>
        <strong dir="auto">{name}</strong>{' '}
        {count === 1
          ? 'has a made-up example. You can test it at once, for free.'
          : `has ${String(count)} made-up examples. You can test it at once, for free.`}
      </span>{' '}
      <button type="button" className="btn btn-inline" onClick={onTest}>
        Test it
      </button>
    </>
  );
}

/** What a start asks for besides the name: “ (a file, optional)”. */
function aboutInput(input: WorkflowInput): string {
  const kind = inputPathKind(input);
  const options = input.options ?? [];
  const usual = input.default?.trim() ?? '';
  const optional = input.required === true ? '' : t('optional', []);
  const what =
    kind === 'files'
      ? t('one or more files', [])
      : kind === 'folder'
        ? t('a folder', [])
        : kind === 'file'
          ? t('a file', [])
          : options.length > 0
            ? t('choose: {0}', [options.join(', ')])
            : usual !== ''
              ? t('usually: {0}', [usual])
              : '';
  const said = [what, options.length > 0 || usual !== '' ? '' : optional].filter(
    (one) => one !== '',
  );
  return said.length === 0 ? '' : ` (${said.join(', ')})`;
}

export function TemplatesView(): React.JSX.Element {
  const builtinTemplates = useAppStore((s) => s.builtinTemplates);
  const setDemo = useAppStore((s) => s.setDemo);
  const domain = useAppStore((s) => s.templateDomain);
  const setDomain = useAppStore((s) => s.setTemplateDomain);
  const tools = useAppStore((s) => s.tools);
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const query = useAppStore((s) => s.templateQuery);
  const setQuery = useAppStore((s) => s.setTemplateQuery);
  const userTemplates = useAppStore((s) => s.userTemplates);
  const workflows = useAppStore((s) => s.workflows);
  const refreshLibrary = useAppStore((s) => s.refreshLibrary);
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const setView = useAppStore((s) => s.setView);
  const setPendingAutomation = useAppStore((s) => s.setPendingAutomation);

  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  const [useTarget, setUseTarget] = useState<{
    /** With the steps for the app that the person chose, if any. */
    template: WorkflowTemplate;
    builtin: boolean;
    repoDir: string;
    /** As it is listed, with every app that it offers. */
    listed: WorkflowTemplate;
    source: ChosenSource | null;
  } | null>(null);
  // Whether the workflow should also start by itself.
  const [byItself, setByItself] = useState(true);
  /** Who gets the messages of its steps. */
  const [sendTo, setSendTo] = useState('inbox');
  const [language, setLanguage] = useState<AnswerLanguage | undefined>(AUTOMATIC);
  const session = useRef(0);
  const [creating, setCreating] = useState(false);
  // A yes for tools is being saved: the AI of a step is about to change.
  const [allowing, setAllowing] = useState(false);
  const [creationError, setCreationError] = useState<string | null>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (creationError) errorBox.current?.focus();
  }, [creationError]);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<AppDiscovery>({});
  const [checkMessage, setCheckMessage] = useState<string | null>(null);
  const [appChoices, setAppChoices] = useState(new Map<number, string>());
  const [useRoleMap, setUseRoleMap] = useState<Record<string, string> | undefined>();
  const simple = useSimple();
  const [pickEach, setPickEach] = useState(false);
  const eachRole = pickEach || !simple;
  const mcpServers = useAppStore((s) => s.mcpServers);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [ioModal, setIoModal] = useState<
    | { mode: 'import' }
    | {
        mode: 'export';
        name: string;
        json: string;
        workflow: WorkflowTemplate['workflow'];
      }
    | null
  >(null);
  const [exportFormat, setExportFormat] = useState<'orchevia' | 'n8n'>('orchevia');
  const profiles = useAppStore((s) => s.profiles);
  const importPrepared = useMemo(() => prepareImportText(importText), [importText]);
  // The last imported template, checked against the profiles its roles map to.
  const [imported, setImported] = useState<{
    template: WorkflowTemplate;
    roleMap: Record<string, string>;
  } | null>(null);

  const reload = (): void => {
    void refreshLibrary();
  };
  const needsRepository =
    useTarget !== null &&
    !(useTarget.builtin && useTarget.template.id === STARTER_TEMPLATE) &&
    templateNeedsRepository(useTarget.template);
  // Agent steps can work in a folder even when nothing requires one.
  const optionalRepository =
    useTarget !== null &&
    !needsRepository &&
    !(useTarget.builtin && useTarget.template.id === STARTER_TEMPLATE) &&
    useTarget.template.workflow.nodes.some((n) => n.type === 'agent');
  const start = byItself ? useTarget?.template.start : undefined;
  // The folder to watch, or the one for the files that arrive.
  const startFolder = start?.by === 'event' && start.folder === true;
  const folderMissing =
    (needsRepository || startFolder) && useTarget?.repoDir.trim() === '';
  const asked = askedWith(start, useTarget?.template.workflow.inputs ?? []);
  const expectedSetups = useTarget === null ? [] : expectedMcpSetups(useTarget.template);
  // Who does each kind of step: the defaults, changeable before creating.
  const roleSteps = useTarget === null ? [] : templateRoleSteps(useTarget.template);
  /** It writes texts for people, not code. */
  const inWords =
    useTarget?.builtin === true &&
    roleSteps.length > 0 &&
    !templateNeedsRepository(useTarget.template);
  const isBriefing = useTarget !== null && isMotif(useTarget.template.workflow);
  const eligible = isBriefing
    ? profiles.filter(
        (p) =>
          p.adapter === 'claude' &&
          (!p.executable || programName(p.executable) === 'claude'),
      )
    : profiles;
  /** Nobody can do its steps yet: the way goes to the AIs first. */
  const needsAi =
    !isBriefing &&
    roleSteps.length > 0 &&
    useRoleMap !== undefined &&
    eligible.length === 0;
  const unassignedRoles =
    useRoleMap === undefined
      ? []
      : roleSteps.filter(({ role }) => !eligible.some((p) => p.id === useRoleMap[role]));
  // What still has to be chosen, in the order of the window.
  const missing =
    useTarget === null
      ? null
      : sourceMissing(useTarget.source)
        ? 'Choose a connection first.'
        : folderMissing
          ? needsRepository
            ? 'Choose the folder of the repository first.'
            : start?.by === 'event' && start.kind === 'folderChanged'
              ? 'Choose the folder to watch first.'
              : 'Choose the folder for the files first.'
          : unassignedRoles.length > 0
            ? `Choose an AI first for: ${unassignedRoles.map(({ role }) => roleLabel(role)).join(', ')}.`
            : null;
  // Said at the first try, and until it is there.
  const [triedToCreate, setTriedToCreate] = useState(false);
  const setupBody = useRef<HTMLDivElement>(null);

  // A separate choice per unbound step. Instantiation refreshes node IDs
  // but preserves order. Check step type and tool again before binding.
  const appSteps =
    useTarget?.template.workflow.nodes.flatMap((node, index) =>
      (node.type === 'ticket' || node.type === 'mcp') && !node.config.mcpServerId
        ? [{ node, index }]
        : [],
    ) ?? [];
  const savedSteps =
    useTarget?.template.workflow.nodes.filter(
      (n) =>
        ((n.type === 'mcp' || n.type === 'ticket') && n.config.mcpServerId) ||
        (n.type === 'agent' && n.config.agentProfileId) ||
        n.type === 'workflow',
    ) ?? [];
  const enabledApps = mcpServers.filter((s) => s.enabled);
  const recheckingSelection =
    checking !== null && [...appChoices.values()].includes(checking);
  const checkApp = (app: McpServerConfig): void => {
    if (creating || checking !== null) return;
    const current = session.current;
    const keepCompatibleChoices = (result: AppDiscovery): void => {
      setAppChoices((prior) => {
        const next = new Map(prior);
        for (const { node, index } of appSteps) {
          if (prior.get(index) === app.id && !matchingApps(node, result, [app]).length)
            next.delete(index);
        }
        return next;
      });
    };
    setChecking(app.id);
    setCreationError(null);
    setCheckMessage(null);
    void discoverApp(
      getBackend(),
      app,
      discovery,
      useAppStore.getState().refreshIntegrations,
    )
      .then((result) => {
        if (session.current !== current) return;
        setDiscovery(result);
        keepCompatibleChoices(result);
        const matches = appSteps.some(
          ({ node }) => matchingApps(node, result, [app]).length > 0,
        );
        setCheckMessage(
          matches
            ? `${app.name} has a matching tool. Choose it for a step below.`
            : `${app.name} has no matching tools for these steps.`,
        );
      })
      .catch((err: unknown) => {
        if (session.current !== current) return;
        const remaining = {
          ...discovery,
          mcpSources: (discovery.mcpSources ?? []).filter((s) => s.id !== app.id),
        };
        setDiscovery(remaining);
        keepCompatibleChoices(remaining);
        setCheckMessage(`Could not check ${app.name}. ${errorMessage(err)}`);
      })
      .finally(() => {
        if (session.current === current) setChecking(null);
      });
  };
  const closeUse = (): void => {
    if (creating) return;
    session.current++;
    setUseTarget(null);
  };
  const loadProfiles = (): void => {
    const current = session.current;
    setProfileError(null);
    setUseRoleMap(undefined);
    void getBackend()
      .roleMapDefault()
      .then((map) => {
        if (session.current === current) setUseRoleMap(map);
      })
      .catch((err: unknown) => {
        if (session.current === current) setProfileError(errorMessage(err));
      });
  };
  // One that is connected over this window does the steps of the template.
  const takeNewAi = useEffectEvent(() => {
    if (useTarget !== null && roleSteps.length > 0) loadProfiles();
  });
  useEffect(
    () =>
      useAppStore.subscribe((now, before) => {
        if (before.profiles.length === 0 && now.profiles.length > 0) takeNewAi();
      }),
    [],
  );
  const openUse = (template: WorkflowTemplate, builtin: boolean): void => {
    session.current++;
    setChecking(null);
    setDiscovery({});
    setAppChoices(new Map());
    setCheckMessage(null);
    setCreationError(null);
    setProfileError(null);
    setTriedToCreate(false);
    setByItself(true);
    setSendTo('inbox');
    setLanguage(AUTOMATIC);
    setUseTarget({
      template,
      builtin,
      repoDir: template.workflow.defaults?.repoDir ?? '',
      listed: template,
      source: null,
    });
    if (
      !(builtin && template.id === STARTER_TEMPLATE) &&
      templateNeedsRepository(template) &&
      template.workflow.defaults?.repoDir === undefined
    ) {
      const current = session.current;
      void lastRepository(useAppStore.getState().knownFolders).then((repoDir) => {
        if (session.current !== current) return;
        // What the person chose meanwhile stays.
        setUseTarget((now) =>
          now === null || now.repoDir !== '' ? now : { ...now, repoDir },
        );
      });
    }
    if (templateRoleSteps(template).length) loadProfiles();
    else setUseRoleMap({});
  };
  // Another page asked for the setup of a template.
  const wanted = useAppStore((s) =>
    s.templateSetup === null
      ? undefined
      : s.builtinTemplates.find((one) => one.id === s.templateSetup),
  );
  const openWanted = useEffectEvent((template: WorkflowTemplate) => {
    useAppStore.setState({ templateSetup: null });
    openUse(template, true);
  });
  useEffect(() => {
    if (wanted === undefined) return;
    const soon = setTimeout(() => openWanted(wanted));
    return () => clearTimeout(soon);
  }, [wanted]);

  const instantiate = (): void => {
    if (!useTarget || creating || recheckingSelection || useRoleMap === undefined) return;
    if (missing !== null) {
      setTriedToCreate(true);
      goToMissing(setupBody.current);
      return;
    }
    const { template, builtin, repoDir, source } = useTarget;
    const backend = getBackend();
    setCreating(true);
    setCreationError(null);
    void (async () => {
      try {
        const preview = await backend.instantiateTemplate(
          template.id,
          builtin,
          useRoleMap,
          source,
        );
        const made = sentTo(
          setWorkflowDefaults(
            builtin ? inYourWords(preview.workflow) : preview.workflow,
            repoDir,
            preview.workflow.defaults?.branch ?? '',
          ),
          sendTo,
        );
        const workflow = inWords ? withAnswerLanguage(made, language) : made;
        if (roleSteps.length) {
          const changed = changedReviewedHelpers(
            {
              ...workflow,
              nodes: workflow.nodes.filter(
                (_, i) => !template.workflow.nodes[i]?.config.agentProfileId,
              ),
            },
            profiles,
            await backend.listAgentProfiles(),
          );
          if (changed.length) {
            await useAppStore.getState().refreshProfiles();
            setUseRoleMap(
              Object.fromEntries(
                Object.entries(useRoleMap).filter(
                  ([, id]) => !changed.some((item) => item.id === id),
                ),
              ),
            );
            throw new Error(
              `The AI changed for ${changed.map(({ step }) => `“${step}”`).join(', ')}. Choose one again.`,
            );
          }
        }
        if (appChoices.size) {
          const current = await backend.listMcpServers();
          for (const [index, id] of appChoices) {
            const node = workflow.nodes[index];
            const original = template.workflow.nodes[index];
            if (
              !original ||
              !node ||
              node.type !== original.type ||
              node.config.mcpTool !== original.config.mcpTool ||
              node.config.mcpServerId ||
              !matchingApps(node, discovery, current).some((s) => s.id === id)
            ) {
              await useAppStore.getState().refreshIntegrations();
              setAppChoices(
                new Map(
                  [...appChoices].filter(
                    ([, choice]) =>
                      choice !== id &&
                      current.some((s) => s.id === choice && checkedApp(discovery, s)),
                  ),
                ),
              );
              setDiscovery({
                ...discovery,
                mcpSources: (discovery.mcpSources ?? []).filter((s) => s.id !== id),
              });
              setCheckMessage(null);
              throw new Error(
                `A selected app changed for “${original?.label ?? original?.id ?? template.name}”. Check and choose the app again or leave it for later.`,
              );
            }
            node.config.mcpServerId = id;
          }
        }
        const remaining = validateWorkflowLocal(workflow)
          .filter((issue) => issue.severity === 'error')
          .map((issue) => issueLine(workflow, issue));
        const setupItems = [...new Set(remaining)];
        const stored = await backend.saveWorkflow(workflow);
        tellLeftOut(workflow, stored);
        // The workflow is there, also when its examples cannot be added.
        const samples =
          builtin && (template.samples ?? []).length > 0
            ? await backend.addTemplateSamples(stored.id, template.id).catch(() => 0)
            : 0;
        session.current++;
        setUseTarget(null);
        // Shown app-wide: this page closes as the new workflow opens.
        if (setupItems.length > 0)
          useAppStore.getState().pushUiNotice({
            variant: 'warn',
            text: `Setup needed for ${nameOf(template, builtin)}: ${setupItems.join(' ')}`,
            content: (
              <>
                <strong>Setup needed for {nameOf(template, builtin)}:</strong>
                <ul>
                  {setupItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </>
            ),
          });
        // The form that comes next would hide it, and the choice was just made.
        const next = setupItems.length === 0 ? start : undefined;
        const alone = preview.freshSessionSteps ?? [];
        if (alone.length > 0 && next === undefined)
          useAppStore.getState().pushUiNotice({ content: startsAloneText(alone) });
        if (samples > 0) {
          const text = `“${stored.name}” has ${String(samples)} made-up examples.`;
          useAppStore.getState().pushUiNotice({
            text,
            offers: true,
            content: (
              <SamplesNotice
                name={stored.name}
                count={samples}
                onTest={() => {
                  const { uiNotices, removeUiNotice } = useAppStore.getState();
                  uiNotices
                    .filter((notice) => notice.text === text)
                    .forEach(({ id }) => removeUiNotice(id));
                  selectWorkflow(stored.id);
                  setView('workflows');
                  useAppStore.getState().setPendingIntent({ kind: 'examples' });
                }}
              />
            ),
          });
        }
        try {
          await refreshWorkflows();
          if (useAppStore.getState().view === 'templates') {
            selectWorkflow(stored.id);
            if (next === undefined) setView('workflows');
            else {
              setPendingAutomation(startIntent(next, stored.definition, repoDir.trim()));
              setView('automations');
            }
          }
        } catch (err) {
          setMessage(
            `Saved “${stored.name}”. Refresh Workflows to see it. ${errorMessage(err)}`,
            'warn',
          );
        }
      } catch (err) {
        setCreationError(errorMessage(err));
      } finally {
        setCreating(false);
      }
    })();
  };

  const doExport = (template: WorkflowTemplate, builtin: boolean): void => {
    void getBackend()
      .exportTemplate(template.id, builtin)
      .then((json) => {
        setExportFormat('orchevia');
        setIoModal({
          mode: 'export',
          name: nameOf(template, builtin),
          json,
          workflow: template.workflow,
        });
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const doImport = (): void => {
    if (importing) return;
    if (importText.trim() === '') {
      setMessage('Paste a workflow or template first, then choose Import.', 'warn');
      return;
    }
    const prepared = importPrepared;
    if (prepared.problem !== undefined) {
      setMessage(prepared.problem, 'error');
      return;
    }
    setImporting(true);
    void getBackend()
      .importTemplate(prepared.json)
      .then(async (t) => {
        setImportText('');
        setIoModal(null);
        setMessage(
          prepared.source === 'n8n'
            ? `Imported n8n workflow as template '${t.name}'. ${prepared.notes.length === 1 ? 'One thing is' : `${String(prepared.notes.length)} things are`} not the same as in n8n. For the whole report, import it under Workflows.`
            : `Imported template '${t.name}'.`,
          prepared.source === 'n8n' && prepared.notes.length > 0 ? 'warn' : 'info',
        );
        reload();
        const roleMap = await getBackend()
          .roleMapDefault()
          .catch(() => ({}));
        setImported({ template: t, roleMap });
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      })
      .finally(() => setImporting(false));
  };

  const removeUser = (id: string, name: string): void => {
    void confirmDialog({
      title: `Delete template '${name}'?`,
      message: 'The template leaves your library. Workflows made from it are kept.',
      confirmLabel: 'Delete',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      return getBackend()
        .deleteUserTemplate(id)
        .then(() => reload())
        .catch((err: unknown) => {
          setMessage(errorMessage(err), 'error');
        });
    });
  };

  const needs = useMemo(
    () =>
      new Map(
        [...builtinTemplates, ...userTemplates].map((t) => [t, templateNeeds(t, tools)]),
      ),
    [builtinTemplates, userTemplates, tools],
  );

  const renderCard = (
    template: WorkflowTemplate,
    builtin: boolean,
  ): React.JSX.Element => (
    <div key={template.id} className="tool-card template-card">
      {!builtin && (
        <CloseButton
          variant="card"
          label={`Delete template '${template.name}'`}
          title={`Delete template '${template.name}'`}
          onClose={() => removeUser(template.id, template.name)}
        />
      )}
      <div className="template-card-head" style={{ paddingInlineEnd: builtin ? 0 : 36 }}>
        <h3>{nameOf(template, builtin)}</h3>
        <div className="template-tags">
          <span className={`tag tag-${categoryTone(template.category)}`}>
            {builtin ? domainLabel(templateDomain(template.category)) : template.category}
          </span>
          {template.workflow.nodes.some(
            (n) => n.type === 'mcp' || n.type === 'ticket',
          ) && (
            <span className="tag tag-mcp" title="Needs a connected app (Settings → Apps)">
              App
            </span>
          )}
          <span className="tag">
            {stepCount(template.workflow) === 1
              ? '1 step'
              : `${String(stepCount(template.workflow))} steps`}
          </span>
        </div>
      </div>
      <p className="template-desc">{template.description}</p>
      {template.start !== undefined && (
        <p className="template-starts">
          <Icon name="clock" size={14} /> {startText(template.start)}
        </p>
      )}
      {askedWith(template.start, template.workflow.inputs ?? []).length > 0 && (
        <p className="template-inputs">
          <span>Asks for</span>{' '}
          {askedWith(template.start, template.workflow.inputs ?? []).map((i) => (
            <span key={i.name} className="input-chip" title={i.label ?? i.name}>
              {i.label || i.name}
            </span>
          ))}
        </p>
      )}
      {(needs.get(template)?.length ?? 0) > 0 && (
        <p className="template-inputs template-needs">
          <span>Needs</span>{' '}
          {needs.get(template)?.map((need) => (
            <span
              key={need.label}
              className={`need-chip${need.ready === false ? ' missing' : need.ready === true ? ' ready' : ''}`}
              title={need.hint}
            >
              {need.ready === true ? '✓ ' : need.ready === false ? '✕ ' : ''}
              {need.label}
            </span>
          ))}
        </p>
      )}
      <div className="template-actions">
        <button
          className="btn btn-primary"
          aria-label={t('Use template: {0}', [nameOf(template, builtin)])}
          onClick={() => {
            openUse(template, builtin);
          }}
        >
          Use template
        </button>
        <button
          className="btn btn-ghost"
          aria-label={t('Share: {0}', [nameOf(template, builtin)])}
          title="Copy this template as a text for Orchevia or n8n, without keys"
          onClick={() => doExport(template, builtin)}
        >
          Share
        </button>
      </div>
    </div>
  );

  return (
    <>
      <div className="topbar">
        <h1>Templates</h1>
        <HelpMark />
        <span className="topbar-sub">
          Pick a starting point and review the setup. Nothing runs until you choose Run.
        </span>
        <div className="topbar-actions">
          <button
            className="btn"
            data-help="template-import"
            title="Paste a workflow or template, also one of n8n, to add it to your library"
            onClick={() => {
              setImportText('');
              setIoModal({ mode: 'import' });
            }}
          >
            Import…
          </button>
          <button className="btn" onClick={reload}>
            Refresh
          </button>
        </div>
      </div>
      <div className="view">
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
        {imported !== null && (
          <ToolGrantNotice
            workflow={imported.template.workflow}
            roleMap={imported.roleMap}
            style={{ marginBottom: 12 }}
            onDismiss={() => {
              setImported(null);
            }}
          />
        )}
        <div className="template-filters">
          <label className="sr-only" htmlFor="template-search">
            Search templates
          </label>
          <input
            id="template-search"
            data-help="template-search"
            className="input template-search"
            type="search"
            placeholder="Search templates (mail, invoice, video, code review…)"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
          <div className="filter-chips" role="group" aria-label="Template kinds">
            {(['all', ...TEMPLATE_DOMAINS.map((d) => d.id)] as const).map((id) => {
              const count = [...builtinTemplates, ...userTemplates].filter(
                (t) => id === 'all' || templateDomain(t.category) === id,
              ).length;
              if (count === 0 && id !== 'all') return null;
              return (
                <button
                  key={id}
                  type="button"
                  className={`filter-chip${domain === id ? ' active' : ''}`}
                  aria-pressed={domain === id}
                  onClick={() => {
                    setDomain(id);
                  }}
                >
                  {id === 'all' ? 'All' : domainLabel(id)}{' '}
                  <span className="filter-chip-count">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
        {query.trim() === '' && (
          <div className="template-ideas">
            <p className="field-hint">
              These are starting points. Build your own workflow for any field.
            </p>
            <div className="step-row">
              {mayEdit() && (
                <button
                  type="button"
                  className="btn btn-build"
                  onClick={() => openBuilder()}
                >
                  <Icon name="sparkle" size={15} /> Build with AI
                </button>
              )}
              <TryExampleButton />
              <button
                type="button"
                className="btn"
                onClick={() => {
                  useAppStore.getState().setPendingIntent({ kind: 'new' });
                  setView('workflows');
                }}
              >
                <Icon name="plus" size={14} /> Start from scratch
              </button>
            </div>
          </div>
        )}
        {domain === 'all' && query.trim() === '' && (
          <div className="template-quick" role="group" aria-label="Quick start">
            {(
              [
                ['mail-replies', 'inbox', 'Drafts wait for you, nothing is sent'],
                ['morning-news', 'megaphone', 'Two minutes of reading each weekday'],
                ['website-check', 'pulse', 'Tells you when it is down · No AI needed'],
                [STARTER_TEMPLATE, 'play', 'See how it works · No AI needed'],
              ] as const
            ).map(([id, icon, hint]) => {
              const template = builtinTemplates.find((t) => t.id === id);
              if (!template) return null;
              return (
                <button
                  key={id}
                  type="button"
                  className="btn template-quick-item"
                  onClick={() => openUse(template, true)}
                >
                  <Icon name={icon} size={18} />
                  <span>
                    <strong>{nameOf(template, true)}</strong>
                    <small>{hint}</small>
                  </span>
                  <Icon name="arrowRight" size={16} />
                </button>
              );
            })}
          </div>
        )}
        {(() => {
          const order = (t: WorkflowTemplate): number =>
            TEMPLATE_DOMAINS.findIndex((d) => d.id === templateDomain(t.category));
          const shown = (t: WorkflowTemplate): boolean =>
            (domain === 'all' || templateDomain(t.category) === domain) &&
            matchesTemplateSearch(t, query);
          const inName = (t: WorkflowTemplate): number => (nameMatches(t, query) ? 0 : 1);
          const builtins = builtinTemplates
            .filter(shown)
            .sort((a, b) => inName(a) - inName(b) || order(a) - order(b));
          const mine = userTemplates.filter(shown);
          const grouped = domain === 'all' && query.trim() === '';
          if (builtinTemplates.length === 0 && userTemplates.length === 0)
            return (
              <div className="empty-state" role="status">
                <strong>Getting the templates…</strong>
                <p>If this takes long, choose Refresh.</p>
              </div>
            );
          return (
            <>
              {builtins.length === 0 && mine.length === 0 && (
                <div className="empty-state">
                  <strong>No template fits.</strong>
                  <p className="field-hint">
                    Try another word, or let your AI build it from what you typed.
                  </p>
                  <div className="template-actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setQuery('');
                        setDomain('all');
                      }}
                    >
                      Clear filters
                    </button>
                    {query.trim() && (
                      <button
                        type="button"
                        className="btn btn-build"
                        onClick={() => openBuilder(query.trim())}
                      >
                        <Icon name="sparkle" size={15} /> Build with AI
                      </button>
                    )}
                  </div>
                </div>
              )}
              {builtins.length > 0 && (
                <h2 className="section-title">Built-in ({builtins.length})</h2>
              )}
              {grouped ? (
                TEMPLATE_DOMAINS.map((d) => {
                  const inDomain = builtins.filter(
                    (t) => templateDomain(t.category) === d.id,
                  );
                  if (inDomain.length === 0) return null;
                  return (
                    <section
                      key={d.id}
                      className="template-group"
                      aria-labelledby={`template-group-${d.id}`}
                    >
                      <h3 id={`template-group-${d.id}`} className="subsection-title">
                        {d.label}
                      </h3>
                      <p className="field-hint section-hint">{d.blurb}</p>
                      <div className="tool-grid">
                        {inDomain.map((t) => renderCard(t, true))}
                      </div>
                    </section>
                  );
                })
              ) : (
                <div className="tool-grid">
                  {builtins.map((t) => renderCard(t, true))}
                </div>
              )}
              <h2 className="section-title">Mine ({mine.length})</h2>
              {userTemplates.length === 0 && (
                <p className="field-hint">
                  Save a workflow as a template on the Workflows page, or import one
                  above.
                </p>
              )}
              <div className="tool-grid">{mine.map((t) => renderCard(t, false))}</div>
              {builtins.length + mine.length > 0 && <BuildOffer goal={query.trim()} />}
            </>
          );
        })()}
        <p className="field-hint" style={{ marginTop: 20 }}>
          Tip: save any workflow as a template from the Workflows tab (“Save as
          template”), or bring a portable template in with <strong>Import…</strong> above.
          To give one to somebody else, choose <strong>Share</strong> on its card.
        </p>
      </div>
      {useTarget !== null && (
        <Modal
          label={`Use template ${nameOf(useTarget.template, useTarget.builtin)}`}
          onClose={closeUse}
          closeDisabled={creating}
          closeLabel="Close template setup"
          onBackdrop={closeUse}
          className="template-setup"
        >
          <h3
            className="modal-title"
            title={nameOf(useTarget.template, useTarget.builtin)}
          >
            Use “{nameOf(useTarget.template, useTarget.builtin)}”
          </h3>
          <div className="modal-body" ref={setupBody}>
            <fieldset disabled={creating}>
              <p className="field-hint">{useTarget.template.description}</p>
              <TemplateSourceField
                template={useTarget.listed}
                source={useTarget.source}
                onChange={(source) => {
                  const template = takenFrom(useTarget.listed, source);
                  setUseTarget({ ...useTarget, template, source });
                }}
              />
              {useTarget.template.start !== undefined && (
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={byItself}
                    onChange={(e) => setByItself(e.target.checked)}
                  />
                  <span>
                    Start by itself: {startText(useTarget.template.start)}
                    <span className="field-hint">
                      {byItself
                        ? startNext(useTarget.template.start)
                        : 'You start it yourself. You can change this later in Automations.'}
                    </span>
                  </span>
                </label>
              )}
              {(useTarget.template.samples ?? []).length > 0 && (
                <div className="template-samples">
                  <p>
                    <strong>It comes with made-up examples.</strong>{' '}
                    {needsAi
                      ? 'Once you connected an AI, you can test it with them. The test asks no AI, and nothing is sent.'
                      : 'You can test it with them at once. No AI is asked, and nothing is sent.'}
                  </p>
                  <ul>
                    {useTarget.template.samples?.map((name) => (
                      <li key={name}>{name}</li>
                    ))}
                  </ul>
                  {demoOf(useTarget.template.id) !== null && (
                    <button
                      type="button"
                      className="btn btn-inline"
                      onClick={() => setDemo(demoOf(useTarget.template.id))}
                    >
                      Watch it catch a mistake
                    </button>
                  )}
                </div>
              )}
              {startFolder && (
                <DirPicker
                  id="tpl-repo"
                  label={
                    start.kind === 'folderChanged'
                      ? 'Folder to watch'
                      : 'Folder for the files'
                  }
                  value={useTarget.repoDir}
                  example="folder"
                  required
                  onChange={(repoDir) => {
                    setUseTarget({ ...useTarget, repoDir });
                  }}
                />
              )}
              {needsRepository && (
                <>
                  <DirPicker
                    id="tpl-repo"
                    label="Repository folder (required)"
                    value={useTarget.repoDir}
                    example="project"
                    required
                    onChange={(repoDir) => {
                      setUseTarget({ ...useTarget, repoDir });
                    }}
                  />
                  <p className="field-hint">
                    The steps work here: your AI changes and checks this repository. An AI
                    whose settings name another folder works there. You can choose another
                    one later in the settings of the workflow.
                  </p>
                </>
              )}
              {savedSteps.length > 0 && (
                <div className="field">
                  <span className="field-label">
                    Saved connections, AIs and workflows
                  </span>
                  <ul className="preview-checklist">
                    {savedSteps.map((node) => {
                      const target =
                        node.type === 'agent'
                          ? profiles.find((p) => p.id === node.config.agentProfileId)
                          : node.type === 'workflow'
                            ? workflows.find((w) => w.id === node.config.workflowId)
                            : enabledApps.find((s) => s.id === node.config.mcpServerId);
                      return (
                        <li key={node.id}>
                          {stepName(node.id, node)} ·{' '}
                          {target?.name ??
                            (node.type === 'workflow'
                              ? 'Choose the workflow that it runs in this step.'
                              : 'Not there. Choose another app in this step.')}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {appSteps.length > 0 && (
                <div className="field" role="group" aria-label="Connected apps">
                  <span className="field-label">Connected apps</span>
                  {enabledApps.length ? (
                    <>
                      <p className="field-hint">
                        Check an app to list its tools. Choose the account for each step
                        or finish setup later.
                      </p>
                      <div className="wizard-row">
                        {enabledApps.map((app) => (
                          <button
                            key={app.id}
                            type="button"
                            className="btn btn-inline"
                            disabled={checking !== null || creating}
                            onClick={() => checkApp(app)}
                          >
                            {checking === app.id
                              ? 'Checking…'
                              : `${checkedApp(discovery, app) ? 'Recheck' : 'Check'} ${app.name}`}
                          </button>
                        ))}
                      </div>
                      {checking !== null && (
                        <p className="field-hint" role="status">
                          {recheckingSelection
                            ? 'Rechecking a selected app. Clear its selection to finish setup later.'
                            : 'Checking available tools. You can create the workflow now and connect the app later.'}
                        </p>
                      )}
                      {checkMessage && (
                        <p role="status" className="field-hint">
                          {checkMessage}
                        </p>
                      )}
                      {appSteps.map(({ node, index }) => (
                        <StepAppPicker
                          key={node.id}
                          node={node}
                          discovery={discovery}
                          showStep
                          busy={creating}
                          value={appChoices.get(index) ?? ''}
                          onChange={(value) => {
                            setCreationError(null);
                            setAppChoices((prior) => {
                              const next = new Map(prior);
                              if (value) next.set(index, value);
                              else next.delete(index);
                              return next;
                            });
                          }}
                        />
                      ))}
                    </>
                  ) : (
                    <p className="field-hint">
                      Connect an app in Settings → Apps, or choose it in the step before
                      you run it.
                    </p>
                  )}
                  {expectedSetups.length > 0 && (
                    <p className="field-hint">
                      Expects the <strong>{orList(expectedSetups)}</strong> setup from
                      Settings → Apps → + Add an app.
                    </p>
                  )}
                </div>
              )}
              {asked.length > 0 && (
                <div className="field">
                  <span className="field-label">
                    {start === undefined ? 'Each run asks for' : 'Next you also fill in'}
                  </span>
                  <ul className="preview-checklist">
                    {asked.map((input) => (
                      <li key={input.name}>
                        {input.label ?? input.name}
                        {aboutInput(input)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {roleSteps.length > 0 &&
                useRoleMap === undefined &&
                (profileError ? (
                  <Notice inline variant="error">
                    {profileError}{' '}
                    <button
                      className="btn btn-inline"
                      type="button"
                      onClick={loadProfiles}
                    >
                      Try again
                    </button>{' '}
                    <button
                      className="btn btn-inline"
                      type="button"
                      onClick={() => setUseRoleMap({})}
                    >
                      Choose manually
                    </button>
                  </Notice>
                ) : (
                  <p role="status" className="field-hint">
                    Looking for your AIs…
                  </p>
                ))}
              {useRoleMap !== undefined && roleSteps.length > 0 && (
                <div
                  className="field"
                  role="group"
                  aria-label="The AIs for this template"
                >
                  <span className="field-label">
                    {eachRole || roleSteps.length === 1
                      ? 'Who does each kind of step'
                      : 'Your AI'}
                  </span>
                  {eligible.length === 0 ? (
                    <p className="field-hint">
                      {isBriefing
                        ? 'Add Claude Code under Settings, AI agents, or use Motif · Local change report, which needs no AI.'
                        : 'This template needs an AI. What you chose here stays while you connect one.'}{' '}
                      {!needsAi && (
                        <button
                          className="btn btn-inline"
                          type="button"
                          onClick={() => setView('agents')}
                        >
                          Open AI agents
                        </button>
                      )}
                    </p>
                  ) : (
                    !eachRole &&
                    roleSteps.length > 1 && (
                      <OneAi
                        roles={roleSteps.map(({ role }) => role)}
                        steps={roleSteps.reduce(
                          (sum, { steps }) => sum + steps.length,
                          0,
                        )}
                        profiles={eligible}
                        chosen={useRoleMap}
                        disabled={creating}
                        onChoose={(chosen) => {
                          setCreationError(null);
                          setUseRoleMap({ ...useRoleMap, ...chosen });
                        }}
                        onEach={() => setPickEach(true)}
                      />
                    )
                  )}
                  {eligible.length > 0 &&
                    (eachRole || roleSteps.length === 1) &&
                    roleSteps.map(({ role, steps }) => {
                      const selected = eligible.find((p) => p.id === useRoleMap[role]);
                      return (
                        <div key={role} className="role-pick">
                          <label className="field-hint" htmlFor={`tpl-role-${role}`}>
                            <strong>{roleLabel(role)}</strong> · {steps.join(', ')}
                          </label>
                          <select
                            id={`tpl-role-${role}`}
                            className="input"
                            value={selected?.id ?? ''}
                            disabled={creating}
                            aria-required
                            onChange={(e) => {
                              setCreationError(null);
                              setUseRoleMap({ ...useRoleMap, [role]: e.target.value });
                            }}
                          >
                            <option value="" disabled>
                              Choose an AI…
                            </option>
                            {profilesForRole(eligible, role).map((p) => (
                              <option key={p.id} value={p.id}>
                                {profileOptionLabel(p)}
                                {profileInstalled(p, tools) === false
                                  ? ' (not on this computer)'
                                  : ''}
                              </option>
                            ))}
                          </select>
                          {selected?.bestFor && (
                            <small className="field-hint">{selected.bestFor}</small>
                          )}
                          {selected && profilePreset(selected)?.textOnly && (
                            <small className="field-hint">
                              This AI reads and writes texts only. Choose another one for
                              files, web pages or commands.
                            </small>
                          )}
                        </div>
                      );
                    })}
                  <p className="field-hint" hidden={needsAi}>
                    {isBriefing
                      ? 'Claude Code gets only the report of the changes and can do nothing else. It may cost nothing in 24 hours until you allow it.'
                      : 'You can choose another AI for a single step later.'}
                  </p>
                </div>
              )}
              {optionalRepository && !startFolder && (
                <details
                  className="preview-details field"
                  // This one explains the folder: show where to choose it.
                  open={
                    useTarget.template.workflow.defaults?.repoDir ||
                    useTarget.template.id === 'explain-project'
                      ? true
                      : undefined
                  }
                >
                  <summary>
                    Project folder · {useTarget.repoDir.trim() || 'A folder of its own'}
                  </summary>
                  <DirPicker
                    id="tpl-repo"
                    label="Project folder (optional)"
                    value={useTarget.repoDir}
                    placeholder={
                      workspaceRoot === null
                        ? 'Empty: a new folder for this workflow'
                        : `Empty: a new folder in ${workspaceRoot}`
                    }
                    onChange={(repoDir) => {
                      setUseTarget({ ...useTarget, repoDir });
                    }}
                  />
                  <p className="field-hint">
                    Choose one when your AI should work with the files in it. Else it
                    works in a new folder. An AI whose settings name another folder works
                    there.
                  </p>
                </details>
              )}
              {useTarget.template.workflow.nodes.some(tellsOnlyMe) && (
                <SendTo
                  id="tpl-send-to"
                  label="Where should it tell you?"
                  value={sendTo}
                  onChange={setSendTo}
                />
              )}
              {inWords && <AnswerLanguageField value={language} onChange={setLanguage} />}
              {useRoleMap !== undefined && (
                <ToolGrantNotice
                  workflow={useTarget.template.workflow}
                  roleMap={useRoleMap}
                  style={{ marginBottom: 12 }}
                  onBusy={setAllowing}
                />
              )}
              <TouchDetails
                workflow={sentTo(
                  setWorkflowDefaults(
                    withRoles(useTarget.template.workflow, useRoleMap),
                    useTarget.repoDir,
                    useTarget.template.workflow.defaults?.branch ?? '',
                  ),
                  sendTo,
                )}
              />
              {creationError && (
                <div ref={errorBox} tabIndex={-1}>
                  <Notice inline variant="error">
                    {creationError}
                  </Notice>
                </div>
              )}
            </fieldset>
          </div>
          <div className="modal-footer">
            <FormError error={triedToCreate ? missing : null} />
            <button className="btn btn-ghost" disabled={creating} onClick={closeUse}>
              Cancel
            </button>
            {needsAi && (
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => useAppStore.getState().setConnectAiOpen(true)}
              >
                Connect an AI
              </button>
            )}
            <button
              className="btn btn-primary"
              hidden={needsAi}
              disabled={
                creating ||
                allowing ||
                recheckingSelection ||
                (useRoleMap === undefined && roleSteps.length > 0)
              }
              title={
                start === undefined
                  ? 'Create the workflow and open it'
                  : 'Create the workflow and set when it starts'
              }
              onClick={instantiate}
            >
              {creating
                ? 'Creating…'
                : start === undefined
                  ? 'Create workflow'
                  : 'Create and set the start'}
            </button>
          </div>
        </Modal>
      )}
      {ioModal !== null && (
        <Modal
          label={
            ioModal.mode === 'import' ? 'Import template JSON' : 'Export template JSON'
          }
          onClose={() => {
            setIoModal(null);
          }}
          closeLabel="Close template import/export"
          onBackdrop={() => {
            setIoModal(null);
          }}
        >
          {ioModal.mode === 'import' ? (
            <>
              <h3 className="modal-title">Import template JSON</h3>
              <div className="modal-body">
                <p className="field-hint">
                  Paste a workflow or template of Orchevia, or an{' '}
                  <strong>n8n workflow</strong>. It becomes a new template. A text with
                  keys or passwords is refused.
                </p>
                <div className="field">
                  <div className="field-row">
                    <label className="field-label" htmlFor="tpl-import">
                      The workflow or template
                    </label>
                    {importText.trim() !== '' && (
                      <span
                        className={`format-badge ${importPrepared.source === 'n8n' ? 'is-n8n' : ''}`}
                      >
                        {importPrepared.source === 'n8n'
                          ? 'n8n workflow'
                          : 'Orchevia JSON'}
                      </span>
                    )}
                  </div>
                  <JsonEditor
                    id="tpl-import"
                    rows={10}
                    allowEmpty
                    value={importText}
                    onChange={setImportText}
                  />
                </div>
                {importPrepared.source === 'n8n' && importPrepared.notes.length > 0 && (
                  <div className="transfer-notes" style={{ marginBottom: 12 }}>
                    <span className="field-label">What is not the same</span>
                    <ul>
                      {importPrepared.notes.map((note) => (
                        <li key={note} dir="auto">
                          {note}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button
                  className="btn btn-ghost"
                  onClick={() => {
                    setIoModal(null);
                  }}
                >
                  Cancel
                </button>
                <button
                  className="btn btn-primary"
                  disabled={importing}
                  onClick={doImport}
                >
                  Import into my library
                </button>
              </div>
            </>
          ) : (
            <>
              <h3 className="modal-title" title={ioModal.name}>
                Export: {ioModal.name}
              </h3>
              <div className="modal-body">
                <p className="field-hint">
                  {exportFormat === 'n8n'
                    ? 'Paste it onto the canvas of n8n (Ctrl+V or ⌘V), or import it there from a file.'
                    : 'It holds no keys. Copy and share it, or import it on another computer.'}
                </p>
                <Segmented
                  label="Export format"
                  className="transfer-switches"
                  value={exportFormat}
                  onChange={setExportFormat}
                  options={[
                    { value: 'orchevia', label: 'Orchevia template' },
                    { value: 'n8n', label: 'n8n workflow' },
                  ]}
                />
                <JsonView
                  className="transfer-output"
                  value={
                    exportFormat === 'n8n'
                      ? toN8n(ioModal.workflow, profiles).workflow
                      : ioModal.json
                  }
                />
                {exportFormat === 'n8n' &&
                  toN8n(ioModal.workflow, profiles).notes.length > 0 && (
                    <div className="transfer-notes">
                      <span className="field-label">What changes in n8n</span>
                      <ul>
                        {toN8n(ioModal.workflow, profiles).notes.map((note) => (
                          <li key={note} dir="auto">
                            {note}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
              </div>
              <div className="modal-footer">
                <button
                  className="btn"
                  onClick={() => {
                    setIoModal(null);
                  }}
                >
                  Close
                </button>
                <CopyButton
                  className="btn btn-primary"
                  label={exportFormat === 'n8n' ? 'Copy n8n JSON' : 'Copy'}
                  text={
                    exportFormat === 'n8n'
                      ? JSON.stringify(
                          toN8n(ioModal.workflow, profiles).workflow,
                          null,
                          2,
                        )
                      : ioModal.json
                  }
                />
              </div>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
