/**
 * The check before a run in the browser copy (twin of `preflight.rs`). A
 * browser sees no folders, no programs and no environment variables, and it
 * never got the tools of an app, so it says nothing about them.
 */
import type { AgentProfile } from './agents';
import {
  businessApp,
  findConnection,
  isOwnApp,
  type AppAction,
  type AppConnection,
} from './business-apps';
import { factCheckOf } from './data-change';
import { errorMessage } from './errors';
import { keyMayGoTo, type KeyInfo } from './keys';
import type { McpServerConfig } from './integrations';
import { telling } from './mock-private';
import { checkNested, nestedBelow, type WorkflowLookup } from './nested';
import { secondForStep, wouldGoOn, type Why } from './no-answer';
import type { Finding, FixPlace, PreflightReport, Starter } from './preflight';
import {
  conflictsIn,
  copyConflict,
  ownPrivacy,
  providerOf,
  privacyBelow,
  type AiPreview,
  type Privacy,
} from './private-mode';
import { kindNames } from './private-text';
import {
  automationTriggerInputs,
  nestedTrustError,
  resolveAutomationInputs,
  scheduleTrustError,
} from './scheduler';
import { checkersOf, opinionOn, type MissingChecker, type Same } from './second-opinion';
import { missingIn } from './unfinished';
import {
  classifyEdgeLabel,
  isMotif,
  resolveRunInputs,
  validateWorkflowLocal,
  type ValidationIssue,
  type Workflow,
  type WorkflowNode,
  shownName,
} from './workflow';

export interface PreflightHost {
  lookup: WorkflowLookup;
  profiles: AgentProfile[];
  keys: KeyInfo[];
  server: (id: string) => McpServerConfig | undefined;
  /** What this computer lacks for a step, with what to do after it. */
  missing: (node: WorkflowNode) => string | null;
  /** The same for the AI of a step alone. */
  missingFor: (profile: AgentProfile) => string | null;
  /** Whether that is a reason to ask the second choice of the AI. */
  noAnswer: (profile: AgentProfile) => Why | null;
  /** The AIs that should check its answer and cannot. */
  checkers: (
    node: WorkflowNode,
  ) => { id: string; code: MissingChecker; message: string }[];
  /** The monthly budget is used up and holds what starts by itself. */
  held: boolean;
  /** Whether a new mail starts this workflow. */
  hasMailbox: (workflowId: string) => boolean;
  /** Approvals that go on by themselves for now. */
  passes: (workflowId: string, nodeId: string) => boolean;
  /** What may leave this computer for this workflow, and for all. */
  privacy: Privacy;
  forAll: Privacy;
  servers: McpServerConfig[];
  /** Connections to business apps. */
  apps: AppConnection[];
  /** No run of it sent anything yet. */
  neverRan: boolean;
  previewOf: (nodeId: string, inputs: Record<string, string>) => AiPreview;
}

/** Most messages say what is wrong and then what to do. */
function inTwo(message: string, otherwise: string): { problem: string; fix: string } {
  const text = message.trim().replace(/\.$/, '');
  const at = text.lastIndexOf('. ');
  return at < 0
    ? { problem: `${text}.`, fix: otherwise }
    : { problem: `${text.slice(0, at)}.`, fix: `${text.slice(at + 2)}.` };
}

/** What two AIs have in common, as a code and in words. */
const SAME: Record<Same, [string, string]> = {
  ai: ['same-ai', 'is the same AI'],
  model: ['same-ai-model', 'uses the same model'],
  provider: ['same-ai-provider', 'comes from the same provider'],
};

const goesOn = (workflow: Workflow, node: WorkflowNode): boolean =>
  workflow.edges.some(
    (edge) => edge.source === node.id && classifyEdgeLabel(edge.label) === 'failure',
  );

/** Host and port of an address, when no step decides where it goes. */
function hostOf(address: string): URL | null {
  const [scheme = '', rest = ''] = address.trim().split('://');
  const host = rest.split(/[/?#]/)[0] ?? '';
  if (host === '' || host.includes('{{') || host.includes('@')) return null;
  try {
    return new URL(`${scheme}://${host}/`);
  } catch {
    return null;
  }
}

function setupPlace(node: WorkflowNode): [string, Finding['kind'], FixPlace] {
  if (node.type === 'agent') return ['ai-service-not-ready', 'ai', 'agents'];
  if (node.type === 'http' && node.config.appAction !== undefined)
    return ['app-connection-missing', 'app', 'step'];
  if (node.type === 'http')
    return node.config.website === undefined
      ? ['key-missing', 'key', 'keys']
      : ['website-missing', 'website', 'websites'];
  return node.config.draft === undefined
    ? ['message-service-missing', 'message', 'step']
    : ['mailbox-missing', 'mailbox', 'mailboxes'];
}

export function mockPreflight(
  workflow: Workflow,
  by: Starter,
  host: PreflightHost,
): PreflightReport {
  const findings: Finding[] = [];
  const contacts: string[] = [];
  const add = (finding: Finding): void => {
    if (
      !findings.some(
        (one) => one.problem === finding.problem && one.nodeId === finding.nodeId,
      )
    )
      findings.push(finding);
  };
  const below = [...nestedBelow(workflow, host.lookup).values()];

  const issues = (list: ValidationIssue[], within: Workflow): void => {
    for (const issue of list.filter((one) => one.severity === 'error')) {
      const node = within.nodes.find((one) => one.id === issue.nodeId);
      add({
        code: node === undefined ? 'workflow-incomplete' : 'step-incomplete',
        kind: 'step',
        severity: 'stops',
        ...inTwo(
          issue.message,
          node === undefined
            ? 'Open the workflow and complete it.'
            : 'Open the step and complete it.',
        ),
        place: node === undefined ? 'workflow' : 'step',
        ...at(within, node),
      });
    }
  };
  const at = (within: Workflow, node?: WorkflowNode): Partial<Finding> => ({
    ...(node !== undefined && {
      nodeId: node.id,
      step: node.label?.trim() || node.id,
    }),
    ...(within.id !== workflow.id && { workflowId: within.id, workflow: within.name }),
  });

  startProblems(workflow, by, below, host).forEach(add);
  choice(workflow, by, host).forEach(add);
  issues(checkNested(workflow, host.lookup), workflow);
  const chosen = privacyBelow(host.privacy, below, host.forAll);
  for (const each of [workflow, ...below]) {
    issues(validateWorkflowLocal(each), each);
    const privacy = chosen.get(each.id) ?? host.privacy;
    for (const { node, conflict } of conflictsIn(privacy, each, host))
      add({
        ...conflict,
        kind: 'privacy',
        severity: 'stops',
        place: 'step',
        ...at(each, node),
      });
    const copy = copyConflict(privacy, each);
    if (copy !== null)
      add({
        ...copy,
        kind: 'privacy',
        severity: 'stops',
        place: 'workflow',
        ...at(each),
      });
    for (const node of each.nodes) {
      const here = at(each, node);
      const wrong = goesOn(each, node) ? 'mayStop' : 'stops';
      const open = missingIn(node);
      if (open !== undefined) {
        add({
          code: 'step-unfinished',
          kind: 'step',
          severity: 'stops',
          problem: `This step is not finished. ${open.trim()}`.trim(),
          fix: 'Open the step and finish it, or put another one in its place.',
          place: 'step',
          ...here,
        });
        continue;
      }
      const readsMails = factCheckOf(node.config.data)?.sources.some(
        ({ from }) => from === 'mail',
      );
      if (readsMails === true && !host.hasMailbox(each.id))
        add({
          code: 'source-mailbox-missing',
          kind: 'mailbox',
          severity: wrong,
          problem:
            'A source of this step reads the mailbox that starts this workflow, and there is none.',
          fix: 'Let a new mail start the workflow, or take this source out of the step.',
          place: 'step',
          ...here,
        });
      const missing = host.missing(node);
      const other = secondChoice(each, node, privacy, here, missing === null);
      if (missing !== null && other === null) {
        const [code, kind, place] = setupPlace(node);
        const fix = 'Open the AI in Settings → AI agents.';
        add({ code, kind, severity: 'stops', ...inTwo(missing, fix), place, ...here });
        continue;
      }
      if (node.type === 'approval' && by.kind !== 'person') {
        if (!host.passes(each.id, node.id))
          add({
            code: 'waits-for-approval',
            kind: 'waits',
            severity: 'fine',
            problem: 'The run waits here until you say yes or no, also at night.',
            fix: 'Answer in the Inbox or on your phone, or take the step out if you do not need it.',
            place: 'step',
            ...here,
          });
      }
      if (node.type === 'agent') agent(node, here, other);
      if (node.type === 'mcp' || node.type === 'ticket') app(node, here);
      if (node.type === 'http' && node.config.appAction !== undefined) {
        appStep(node.config.appAction, here);
        continue;
      }
      if (node.type === 'http' && node.config.http !== undefined) {
        const url = hostOf(node.config.http.url);
        if (url === null) continue;
        const name = node.config.http.auth?.key.trim();
        const key = host.keys.find((one) => one.name === name);
        if (key !== undefined && !keyMayGoTo(key.hosts, url.hostname)) {
          add({
            code: 'key-not-allowed',
            kind: 'key',
            severity: wrong,
            problem: `The key '${key.name}' may not go to ${url.hostname}.`,
            fix: 'Add this address to the key in Settings under Keys if you trust it.',
            place: 'keys',
            ...here,
          });
          continue;
        }
        if (!contacts.includes(url.hostname)) contacts.push(url.hostname);
      }
    }
  }

  /** What it lacks was said before. */
  function appStep(action: AppAction, here: Partial<Finding>): void {
    const app = businessApp(action.app);
    if (app === undefined) return;
    if (isOwnApp(app)) {
      add({
        code: 'app-connection-missing',
        kind: 'app',
        severity: 'fine',
        problem: 'Your conversations are on this computer.',
        place: 'step',
        ...here,
      });
      return;
    }
    const account = action.account.trim();
    add({
      code: 'app-connection-missing',
      kind: 'app',
      severity: 'fine',
      problem: `The connection “${account}” to ${app.name} is on this computer.`,
      place: 'step',
      ...here,
    });
    const { settings } = findConnection(host.apps, app, account) ?? {};
    const leads = app.hosts?.[0] ?? settings?.address;
    if (leads !== undefined && !contacts.includes(leads)) contacts.push(leads);
  }

  /** The other AIs that check the answer of a step. */
  function secondOpinion(node: WorkflowNode, here: Partial<Finding>): void {
    const setting = opinionOn(node);
    if (setting === null) return;
    if ((setting.whenOpen ?? 'ask') === 'ask' && by.kind !== 'person')
      add({
        code: 'waits-for-opinions',
        kind: 'waits',
        severity: 'fine',
        problem:
          'When the AIs do not agree about the answer, the run waits until you decide, also at night.',
        fix: 'Answer in the Inbox or on your phone, or choose another way in the step.',
        place: 'step',
        ...here,
      });
    const writer = host.profiles.find((one) => one.id === node.config.agentProfileId);
    for (const one of checkersOf(setting, writer, host.profiles)) {
      if (one.same !== undefined)
        add({
          code: SAME[one.same][0],
          kind: 'ai',
          severity: 'fine',
          problem: `“${one.name}” checks the answer and ${SAME[one.same][1]} as ${one.sameAs === undefined ? 'the one that writes it' : `“${one.sameAs}”, which checks it too`}. They can make the same mistakes.`,
          fix: 'Choose an AI of another provider to check the answer.',
          place: 'step',
          profileId: one.id,
          ...here,
        });
    }
    const missing = host.checkers(node);
    for (const { code, message } of missing) {
      const ready = code !== 'ai-service-not-ready';
      const fix = ready
        ? 'Choose another AI to check the answer.'
        : 'Look at this AI in Settings → AI agents, or choose another one to check the answer.';
      add({
        code,
        kind: 'ai',
        severity: 'stops',
        ...inTwo(message, fix),
        place: ready ? 'step' : 'agents',
        ...here,
      });
    }
    for (const id of setting.by) {
      const profile = host.profiles.find((one) => one.id === id);
      if (profile !== undefined && !missing.some((one) => one.id === id))
        signIn(profile, here);
    }
  }

  /**
   * What the second choice of its AI means for this step. Gives that one when
   * the first is not ready here, so the other does the step.
   */
  function secondChoice(
    within: Workflow,
    node: WorkflowNode,
    privacy: Privacy,
    here: Partial<Finding>,
    ready: boolean,
  ): AgentProfile | null {
    const first = host.profiles.find((one) => one.id === node.config.agentProfileId);
    if (node.type !== 'agent' || first === undefined || isMotif(within)) return null;
    const { profiles, missingFor } = host;
    const second = secondForStep(node, first, profiles, privacy, missingFor);
    const why = host.noAnswer(first);
    const note = { code: 'ai-second-choice', kind: 'ai', severity: 'fine' } as const;
    if (second.is === 'refused' && ready)
      add({
        ...note,
        problem: `If ${first.name} does not answer, ${second.by.name} is not asked for this step. ${second.because}`,
        fix: 'Choose another AI for such a case in Settings → AI agents.',
        place: 'agents',
        profileId: first.id,
        ...here,
      });
    if (second.is !== 'ready' || why === null) return null;
    add({
      ...note,
      problem: wouldGoOn(why, first, second.by),
      fix: 'Make the first AI ready in Settings → AI agents, or choose the other one in the step.',
      place: 'agents',
      profileId: first.id,
      ...here,
    });
    return second.by;
  }

  function agent(
    node: WorkflowNode,
    here: Partial<Finding>,
    other: AgentProfile | null,
  ): void {
    secondOpinion(node, here);
    if (node.config.askQuestions === true && by.kind !== 'person')
      add({
        code: 'waits-for-answers',
        kind: 'waits',
        severity: 'fine',
        problem:
          'This AI may ask you something, and the run waits until you answer, also at night.',
        fix: 'Answer in the Inbox or on your phone, or turn its questions off in the step.',
        place: 'step',
        ...here,
      });
    const id = node.config.agentProfileId ?? '';
    const profile = host.profiles.find((one) => one.id === id);
    if ((node.config.agentRole ?? '').trim() !== '') {
      add({
        code: 'ai-not-chosen',
        kind: 'ai',
        severity: 'stops',
        problem: 'Choose the AI that does this step.',
        fix: 'Open the step and choose the AI that does it.',
        place: 'step',
        ...here,
      });
      return;
    }
    // Without a choice, the check of the workflow says so.
    if (profile === undefined) {
      if (id !== '')
        add({
          code: 'ai-missing',
          kind: 'ai',
          severity: 'stops',
          problem: 'The AI of this step is not there any more.',
          fix: 'Choose another AI in the step.',
          place: 'step',
          ...here,
        });
      return;
    }
    signIn(other ?? profile, here);
  }

  function signIn(profile: AgentProfile, here: Partial<Finding>): void {
    if (profile.connection !== undefined) return;
    add({
      code: 'ai-sign-in-unknown',
      kind: 'ai',
      severity: 'fine',
      problem: `Orchevia cannot see whether the AI “${profile.name}” is signed in.`,
      fix: 'To be sure, check it in Settings → AI agents. That gives it one small task, on your plan.',
      place: 'agents',
      profileId: profile.id,
      ...here,
    });
  }

  function app(node: WorkflowNode, here: Partial<Finding>): void {
    const id = node.config.mcpServerId ?? '';
    if (id === '') return;
    const server = host.server(id);
    if (server?.enabled === true) {
      const problem = `The app “${server.name}” is set up.`;
      const code = 'app-tool-unknown';
      add({ code, kind: 'app', severity: 'fine', problem, place: 'step', ...here });
      return;
    }
    add({
      code: server === undefined ? 'app-missing' : 'app-off',
      kind: 'app',
      severity: 'stops',
      problem:
        server === undefined
          ? 'The app of this step is not there any more.'
          : `The app “${server.name}” is turned off.`,
      fix:
        server === undefined
          ? 'Choose another app in the step.'
          : 'Turn it on in Settings → Apps.',
      place: server === undefined ? 'step' : 'apps',
      ...here,
    });
  }

  const rank = (one: Finding): number =>
    one.severity === 'stops' ? 0 : one.severity === 'mayStop' ? 1 : one.fix ? 2 : 3;
  return { findings: findings.sort((a, b) => rank(a) - rank(b)), contacts };
}

/** What may leave this computer, or the offer to hide personal data first. */
function choice(workflow: Workflow, by: Starter, host: PreflightHost): Finding[] {
  const say = (code: string, problem: string, fix?: string): Finding => ({
    code,
    kind: 'privacy',
    severity: 'fine',
    problem,
    ...(fix !== undefined && { fix }),
    place: 'workflow',
  });
  if (host.privacy.mayLeave === 'hide')
    return [
      say(
        'private-choice',
        'Personal data is hidden before a text goes to an AI outside this computer. Rules find most of it, not all.',
      ),
      ...workflow.nodes.flatMap((node): Finding[] => {
        const profile = host.profiles.find(({ id }) => id === node.config.agentProfileId);
        if (node.type !== 'agent' || profile === undefined) return [];
        const to = providerOf(profile);
        return to.here || !to.opensFiles || host.privacy.openFiles !== true
          ? []
          : [
              {
                ...say(
                  'private-files-open',
                  `${to.name} opens files by itself. Personal data in them is not hidden.`,
                  'Choose an AI service for this step if its files hold personal data.',
                ),
                place: 'step',
                nodeId: node.id,
                step: node.label?.trim() || node.id,
              },
            ];
      }),
    ];
  if (host.privacy.mayLeave === 'local')
    return [say('private-choice', 'Nothing leaves this computer.')];
  if (ownPrivacy(workflow) !== undefined || !host.neverRan) return [];
  for (const node of workflow.nodes) {
    if (node.type !== 'agent') continue;
    try {
      const { to, text } = host.previewOf(node.id, by.kind === 'person' ? by.inputs : {});
      const kinds = to.here ? [] : telling(text);
      if (kinds.length > 0)
        return [
          say(
            'private-offer',
            `${kindNames(kinds)} go to ${to.name} as they are.`,
            'Orchevia can put stand-ins such as “Person 1” in their place first.',
          ),
        ];
    } catch {
      // Without an AI, the check of the step says so.
    }
  }
  return [];
}

/** What is wrong with the start itself: its fields, what was allowed, limits. */
function startProblems(
  workflow: Workflow,
  by: Starter,
  below: Workflow[],
  host: PreflightHost,
): Finding[] {
  const found: Finding[] = [];
  const place = by.kind === 'person' ? 'startForm' : 'automation';
  const automation =
    by.kind === 'schedule' ? by.schedule : by.kind === 'watcher' ? by.watcher : null;
  const later = automation === null ? {} : automationTriggerInputs(workflow, automation);
  const given = automation?.inputs ?? (by.kind === 'person' ? by.inputs : {});
  for (const input of workflow.inputs ?? []) {
    if (Object.hasOwn(later, input.name)) continue;
    const label = shownName(input);
    const own = Object.hasOwn(given, input.name)
      ? { [input.name]: given[input.name] ?? '' }
      : {};
    const empty = (own[input.name] ?? input.default ?? '').trim() === '';
    // The form marks its empty fields itself.
    if (empty && (input.required !== true || by.kind === 'person')) continue;
    const openIt =
      by.kind === 'watcher'
        ? `Open the automation and give “${label}” a value that fits.`
        : `Open the schedule and give “${label}” a value that fits.`;
    if (empty) {
      found.push({
        code: 'input-required',
        kind: 'input',
        severity: 'stops',
        problem: `“${label}” has no value, and nobody is there to fill it in when it starts by itself.`,
        fix: openIt,
        place,
      });
      continue;
    }
    try {
      resolveRunInputs([input], own);
    } catch (error: unknown) {
      found.push({
        code: 'input-invalid',
        kind: 'input',
        severity: 'stops',
        problem: errorMessage(error),
        fix:
          by.kind === 'person'
            ? `Give “${label}” another value in the start form.`
            : openIt,
        place,
      });
    }
  }
  if (automation === null) return found;
  const start = {
    code: 'start-not-allowed',
    kind: 'start',
    severity: 'stops',
    place,
  } as const;
  if (
    by.kind === 'schedule' &&
    scheduleTrustError(workflow, host.profiles, by.schedule.trusted, below) !== null
  )
    found.push({
      ...start,
      problem: 'This schedule may not do yet what its workflow does.',
      fix: 'Open the schedule, look at what the workflow can touch, and allow it there.',
    });
  const added = nestedTrustError(below, host.profiles, automation.approvedRisks ?? []);
  if (added !== null)
    found.push({ ...start, ...inTwo(added, 'Open it, review it and save it again.') });
  if (found.length === 0) {
    try {
      resolveAutomationInputs(workflow, automation);
    } catch (error: unknown) {
      const fix = `Open the ${by.kind} and save it again.`;
      found.push({ ...start, ...inTwo(errorMessage(error), fix) });
    }
  }
  if (host.held)
    found.push({
      code: 'budget-used',
      kind: 'limit',
      severity: 'stops',
      problem:
        'The AI budget of this month is used up, so nothing with an AI starts by itself.',
      fix: 'Raise the budget in Settings → Usage & costs, or wait for the next month.',
      place: 'usage',
    });
  return found;
}
