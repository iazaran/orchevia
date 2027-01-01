import {
  classifyEdgeLabel,
  copyName,
  CURRENT_SCHEMA_VERSION,
  validateWorkflowLocal,
  type NodeKind,
  type StoredWorkflow,
  type Workflow,
} from './workflow';
import type { AccessLevel } from './access';
import { clauseOp } from './conditions';
import { readLocal, writeLocal } from './storage';

export interface SharedGraph {
  name: string;
  steps: {
    id: string;
    kind: NodeKind;
    label: string;
    x: number;
    y: number;
    condition?: { input: string; equals: string };
  }[];
  edges: { from: string; to: string; when?: 'true' | 'false' | 'failure' }[];
  inputs: { name: string; options: string[] }[];
}
export interface SharedDraft {
  id: string;
  revision: number;
  updatedAt: number;
  deleted: boolean;
  graph: SharedGraph;
}
interface Permission {
  canEdit: boolean;
  canWatch: boolean;
  canCheck: boolean;
}
export interface ShareSelection extends Permission {
  workflowId: string;
  fingerprint: string;
  keepBoth?: boolean;
}
export interface SyncScope {
  workflows: boolean;
  runs: boolean;
  schedules: boolean;
  preferences: boolean;
}
export interface Automatic {
  scope: SyncScope;
  only: string[] | null;
}
export interface StartChoice {
  workflowId: string;
  updatedAt: string;
}
export type WorkspaceAction =
  | { type: 'status' | 'openSignIn' | 'pause' | 'resume' | 'disconnect' }
  /** With `unlock`, a credential prompt that was closed may open again. */
  | { type: 'sync'; unlock?: boolean }
  | { type: 'start'; name: string }
  | { type: 'pairBrowser' | 'cancelBrowser' }
  | { type: 'revokeBrowser'; grant: string; id: string }
  | { type: 'acceptBrowsers'; grant: string; enabled: boolean }
  /** Approve a browser that waits, or change what it may do. */
  | {
      type: 'allowBrowser';
      grant: string;
      id: string;
      level: AccessLevel;
      /** The code on the screen when the person decided. */
      code: string;
    }
  | {
      type: 'confirm';
      account: string;
      browserId: string;
      automatic?: Automatic;
      reports?: boolean;
      starts?: StartChoice[];
    }
  | {
      type: 'browserAccess';
      device: string;
      browser: string;
      full: boolean;
      enabled: boolean;
      /** What the paired browser may do; others wait for approval. */
      level?: AccessLevel;
    }
  | { type: 'startAccess'; device: string; choice: StartChoice; enabled: boolean }
  | { type: 'configure'; automatic: Automatic; expectedDevice?: string }
  | { type: 'arm'; grants: string[] }
  | { type: 'reports'; device: string; enabled: boolean }
  | { type: 'disarm' }
  | { type: 'backup'; workflowIds: string[] }
  | { type: 'restore'; code: string }
  | { type: 'share'; selection: ShareSelection; follow?: boolean }
  | { type: 'unshare' | 'follow'; workflowId: string }
  | {
      type: 'applyVersion';
      draft: SharedDraft;
      fingerprint: string;
      latest: number;
      restore: boolean;
    }
  | { type: 'rejectVersion'; draft: SharedDraft; fingerprint: string }
  | { type: 'deleteDraft'; draft: SharedDraft }
  | { type: 'import'; draft: SharedDraft };
export interface SharePreview {
  fingerprint: string;
  graph: SharedGraph;
  eligible: boolean;
  outlineAvailable: boolean;
  reason?: string | null;
}
export interface SharedLink {
  localId: string;
  fingerprint: string;
  grant: Permission & { id: string; revision: number };
  graph: SharedGraph;
  expires: number;
  pending: boolean;
  conflict: boolean;
  sharedAt: number;
  suspended: boolean;
  outlineRemoved?: boolean;
  relinking?: boolean;
  priorVersions?: string[];
}
export interface BrowserMember {
  id: string;
  kind: string;
  /** Such as "Safari on iPhone"; missing until the browser said it. */
  name?: string | null;
  created: number;
  /** The one that was compared during pairing. */
  paired: boolean;
  /** Null while it waits for approval. */
  level: AccessLevel | null;
  /** Shown on both screens while it waits. */
  code: string | null;
  /** When it was here last, to within a few minutes. */
  seen?: number | null;
}
/** Browsers that wait for someone at this computer. */
export function waitingBrowsers(view: WorkspaceView | null): BrowserMember[] {
  return view?.members?.browsers.filter((browser) => browser.level === null) ?? [];
}
export interface WorkspaceView {
  verification?: string | null;
  recoveryKey?: string | null;
  backupUnconfirmed?: boolean;
  members?: {
    accepting: boolean;
    browsers: BrowserMember[];
  } | null;
  controlUntil?: number | null;
  controlsAvailable?: boolean;
  accountBrowsers?: boolean;
  /** Later than `lastSync` while nothing changed since that sync. */
  upToDateAt?: number | null;
  /** The credential store's prompt was closed. Only the user reopens it. */
  credentialsDeclined?: boolean;
  endpoint: string | null;
  connected: boolean;
  code: string | null;
  expires: number | null;
  claim: string | null;
  workspace: {
    automatic?: Automatic | null;
    history?: SharedDraft[];
    reports?: boolean;
    browserId?: string | null;
    accountAccess?: string | null;
    workspaceAccess?: string | null;
    inputAccess?: string | null;
    reportSalt?: string | null;
    starts?: Record<string, [string, string]>;
    applied?: number;
    followed?: Record<string, SyncScope>;
    paused?: boolean;
    exceptions?: string[];
    skipped?: number;
    skippedSchedules?: number;
    since?: number;
    allowed?: SyncScope | null;
    appearance?: {
      theme: 'system' | 'dark' | 'light';
      collapsed: boolean;
      revision: number;
    } | null;
    deviceId: string;
    account: string;
    links: SharedLink[];
    drafts: SharedDraft[];
    lastSync: number | null;
    receipts: { id: string; state: string; result: string }[];
  };
  issue: string | null;
  imported: string | null;
}

const valid = (s: string, n = 80): boolean =>
  s.trim().length > 0 &&
  s.length <= n &&
  !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\u2065]|-----begin |(?:^|[^a-z0-9])(?:ghp_|github_pat_|sk-proj-|bearer |(?:gh[ousr]_|sk-)[a-z0-9_-]{15,})/iu.test(
    s,
  );
function validate(graph: SharedGraph): void {
  const ids = new Set(graph.steps.map((s) => s.id));
  if (
    !valid(graph.name) ||
    graph.steps.length > 64 ||
    graph.edges.length > 128 ||
    graph.inputs.length > 8 ||
    ids.size !== graph.steps.length ||
    graph.steps.some(
      (s) =>
        !valid(s.label) ||
        !Number.isFinite(s.x) ||
        !Number.isFinite(s.y) ||
        Math.abs(s.x) > 100000 ||
        Math.abs(s.y) > 100000,
    ) ||
    graph.inputs.some(
      (i) =>
        !/^[a-zA-Z_][\w-]{0,63}$/u.test(i.name) ||
        i.name === 'prototype' ||
        Object.hasOwn(Object.prototype, i.name) ||
        i.options.length < 2 ||
        i.options.length > 12 ||
        i.options.some((o) => !valid(o, 48)) ||
        new Set(i.options).size !== i.options.length,
    )
  ) {
    throw new Error('Use short, visible labels and supported draft fields.');
  }
  if (new TextEncoder().encode(JSON.stringify(graph)).length > 32768)
    throw new Error('Draft exceeds 32 KiB.');
}

function outline(w: Workflow): Pick<SharePreview, 'graph' | 'eligible'> {
  if (w.nodes.length > 64 || w.edges.length > 128)
    throw new Error('Use at most 64 steps and 128 connections.');
  const bad = w.nodes.findIndex((n) => n.label?.trim() && !valid(n.label));
  if (bad >= 0)
    throw new Error(
      'Check step ' +
        String(bad + 1) +
        '. Use up to 80 visible characters and remove private credentials.',
    );
  const inputs = (w.inputs ?? []).flatMap((i) =>
    !i.kind && i.options && i.options.length >= 2
      ? [{ name: i.name, options: i.options }]
      : [],
  );
  const steps = w.nodes.map((n, i) => {
    const rules = n.config.condition?.clauses ?? [];
    const rule = rules[0];
    const input = rule?.left.startsWith('input.') ? rule.left.slice(6) : '';
    const condition =
      rules.length === 1 &&
      rule !== undefined &&
      clauseOp(rule) === 'equals' &&
      rule.variable !== true &&
      inputs.some((item) => item.name === input && item.options.includes(rule.right))
        ? { input, equals: rule.right }
        : null;
    return {
      id: 's' + String(i),
      kind: n.type,
      label: n.label?.trim()
        ? n.label
        : n.type === 'github'
          ? 'GitHub'
          : n.type.charAt(0).toUpperCase() + n.type.slice(1),
      x: n.position.x,
      y: n.position.y,
      ...(condition ? { condition } : {}),
    };
  });
  const alias = (id: string): string => {
    const i = w.nodes.findIndex((n) => n.id === id);
    if (i < 0) throw new Error('Unresolved connection.');
    return 's' + String(i);
  };
  const edges = w.edges.map((e) => {
    const when = classifyEdgeLabel(e.label);
    if (when === 'unknown')
      throw new Error('Rename custom routes to success, failure, true or false.');
    const link = { from: alias(e.source), to: alias(e.target) };
    return when === 'success' ? link : { ...link, when };
  });
  const graph: SharedGraph = { name: w.name, steps, edges, inputs };
  validate(graph);
  const eligible =
    !w.defaults &&
    !w.limits &&
    inputs.length === (w.inputs ?? []).length &&
    steps.some((s) => s.kind === 'condition') &&
    steps.every((s) => {
      const routes = edges.filter((e) => e.from === s.id);
      if (s.kind === 'start')
        return routes.length === 1 && !('when' in (routes[0] ?? {}));
      if (s.kind === 'end') return !routes.length;
      return (
        s.kind === 'condition' &&
        s.condition !== undefined &&
        routes.length === 2 &&
        ['true', 'false'].every((branch) =>
          routes.some((e) => 'when' in e && e.when === branch),
        )
      );
    }) &&
    w.nodes.every((n) =>
      Object.keys(n.config).every((k) => k === 'condition' && n.type === 'condition'),
    ) &&
    !validateWorkflowLocal(w).some((i) => i.severity === 'error');
  return { graph, eligible };
}
export async function previewLocal(w: Workflow): Promise<SharePreview> {
  if (!valid(w.name)) throw new Error('Use a short, visible workflow name.');
  const bytes = new TextEncoder().encode(JSON.stringify(w));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const fingerprint = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  try {
    return { ...outline(w), fingerprint, outlineAvailable: true };
  } catch (error) {
    return {
      reason: error instanceof Error ? error.message : 'Review the outline fields.',
      graph: { name: w.name, steps: [], edges: [], inputs: [] },
      eligible: false,
      fingerprint,
      outlineAvailable: false,
    };
  }
}
function localCopy(g: SharedGraph): Workflow {
  validate(g);
  return {
    id: crypto.randomUUID(),
    name: copyName(g.name),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    nodes: g.steps.map((s) => ({
      id: s.id,
      label: s.label,
      type: s.kind,
      position: { x: s.x, y: s.y },
      config: s.condition
        ? {
            condition: {
              logic: 'and',
              clauses: [
                {
                  left: 'input.' + s.condition.input,
                  op: 'equals',
                  right: s.condition.equals,
                },
              ],
            },
          }
        : {},
    })),
    edges: g.edges.map((e, i) => ({
      id: 'edge-' + String(i),
      source: e.from,
      target: e.to,
      ...(e.when ? { label: e.when } : {}),
    })),
    inputs: g.inputs.map((i) => ({ ...i, required: true })),
  };
}
// The simulation follows the desktop's public step IDs. Never take local
// tool settings from an online step or match two workflows by name.
function applyOutline(w: Workflow, base: SharedGraph, graph: SharedGraph): Workflow {
  const copy = localCopy(graph);
  const ids = new Map<string, string>();
  const nodes = copy.nodes.map((node, i) => {
    const index = base.steps.findIndex((s) => s.id === node.id);
    const old = base.steps[index];
    const local = w.nodes[index];
    const next = graph.steps[i];
    if (!next) throw new Error('Unresolved connection.');
    if (old && (!local || local.type !== node.type || old.kind !== node.type))
      throw new Error('A shared step changed type. Use a separate local copy.');
    const id = local?.id ?? crypto.randomUUID();
    ids.set(node.id, id);
    if (!local || !old) return { ...node, id };
    const result = { ...local, position: node.position };
    if (next.label !== old.label) result.label = next.label;
    if (JSON.stringify(next.condition) !== JSON.stringify(old.condition)) {
      result.config = { ...local.config };
      if (node.config.condition) result.config.condition = node.config.condition;
      else delete result.config.condition;
    }
    return result;
  });
  const edges = copy.edges.map((e, i) => {
    const prior = base.edges.findIndex(
      (b) => JSON.stringify(b) === JSON.stringify(graph.edges[i]),
    );
    const source = ids.get(e.source);
    const target = ids.get(e.target);
    if (!source || !target) throw new Error('Unresolved connection.');
    const old = w.edges[prior];
    if (old && old.source === source && old.target === target) return old;
    return { ...e, id: crypto.randomUUID(), source, target };
  });
  const updated = { ...w, name: graph.name, nodes, edges };
  if (JSON.stringify(base.inputs) !== JSON.stringify(graph.inputs)) {
    updated.inputs = (w.inputs ?? []).filter((input) => {
      if (!base.inputs.some((b) => b.name === input.name)) return true;
      const choices = graph.inputs.find((i) => i.name === input.name);
      if (input.default !== undefined && !choices?.options.includes(input.default))
        throw new Error(
          'An online choice would remove a local default. Update the default on desktop first.',
        );
      return false;
    });
    for (const choice of copy.inputs ?? []) {
      if (updated.inputs.some((i) => i.name === choice.name))
        throw new Error('An input would replace a private desktop input.');
      const local = w.inputs?.find((i) => i.name === choice.name);
      updated.inputs.push(local ? { ...local, options: choice.options } : choice);
    }
  }
  if (validateWorkflowLocal(updated).some((i) => i.severity === 'error'))
    throw new Error(
      'This version needs configuration. Save a separate copy and fix the flagged steps before replacing the workflow.',
    );
  return updated;
}
const initial = (): WorkspaceView => ({
  endpoint: 'simulation',
  connected: false,
  code: null,
  expires: null,
  claim: null,
  issue: null,
  imported: null,
  workspace: {
    deviceId: '',
    account: '',
    lastSync: null,
    links: [],
    drafts: [],
    receipts: [],
  },
});
const key = 'orchevia.mock-workspace.v1';
function expireChecks(data: WorkspaceView['workspace'], now = Infinity): void {
  data.links = data.links.filter((link) => {
    if (link.expires <= now) link.grant.canCheck = false;
    if (link.grant.canEdit || link.grant.canCheck) return true;
    if (!link.grant.canWatch && !link.conflict && link.grant.revision > 0) {
      link.suspended = true;
      link.pending = false;
    }
    if (link.pending) {
      link.pending = false;
      link.graph = { name: link.graph.name, inputs: [], steps: [], edges: [] };
      link.grant.id = crypto.randomUUID();
      link.grant.revision = 0;
    }
    return link.grant.canWatch || link.suspended || link.conflict;
  });
}
/** No live accounts or network in pnpm dev. Simulate the device handshake
 * on Sync, and round-trip draft copies through the same projection. */
export class MockWorkspace {
  private state = initial();
  private pointers = new Map<string, Pick<SharedDraft, 'id' | 'revision'>>();
  constructor() {
    const raw = readLocal(key);
    if (raw)
      try {
        this.state.workspace = JSON.parse(raw) as WorkspaceView['workspace'];
        expireChecks(this.state.workspace);
        this.state.connected =
          !!this.state.workspace.deviceId && !this.state.workspace.paused;
      } catch {
        this.state = initial();
      }
  }
  /** What a report link needs. Mirrors `Session::sharing` in `share.rs`. */
  sharing(): { device: string; issue: string | null } {
    const device = this.state.workspace.deviceId;
    if (!device)
      return {
        device,
        issue:
          'To share a link, connect this computer first in Settings under Connected devices.',
      };
    if (this.state.connected) return { device, issue: null };
    return {
      device,
      issue:
        'This computer is not connected right now. Check Connected devices in Settings.',
    };
  }
  async act(
    a: WorkspaceAction,
    preview: (id: string) => Promise<SharePreview>,
    save: (w: Workflow) => Promise<StoredWorkflow>,
    workflows: StoredWorkflow[] = [],
  ): Promise<WorkspaceView> {
    const s = this.state,
      data = s.workspace;
    const ids = workflows.map((w) => w.id);
    const execution = async (w: Workflow): Promise<string> =>
      (
        await previewLocal({
          ...w,
          nodes: w.nodes.map(({ label: _label, ...n }) => ({
            ...n,
            position: { x: 0, y: 0 },
          })),
        })
      ).fingerprint;
    const revoke = (id: string): void => {
      data.starts = Object.fromEntries(
        Object.entries(data.starts ?? {}).filter(([key]) => key !== id),
      );
    };
    const approve = async (choice: StartChoice): Promise<void> => {
      const w = workflows.find((w) => w.id === choice.workflowId);
      const l = data.links.find((l) => l.localId === choice.workflowId);
      if (
        !w ||
        choice.updatedAt !== w.updatedAt ||
        !l?.grant.canWatch ||
        !l.grant.canEdit ||
        l.conflict ||
        l.suspended
      )
        throw new Error('Share the current workflow outline and progress first.');
      data.starts = {
        ...data.starts,
        [w.id]: [l.grant.id, await execution(w.definition)],
      };
    };
    s.imported = null;
    const clearOverride = (workflowId: string): void => {
      if (data.followed)
        data.followed = Object.fromEntries(
          Object.entries(data.followed).filter(([id]) => id !== workflowId),
        );
    };
    const exclude = (id: string): void => {
      const exceptions = (data.exceptions ??= []);
      if (!exceptions.includes(id)) exceptions.push(id);
    };
    const configure = (options: Automatic): void => {
      if (!data.deviceId) throw new Error('Connect this computer first.');
      data.exceptions = (data.exceptions ?? []).filter(
        (id) =>
          !Object.hasOwn(data.followed ?? {}, id) &&
          !data.links.some((l) => l.localId === id),
      );
      data.followed = {};
      expireChecks(data);
      for (const link of data.links) {
        if (
          !link.conflict &&
          (options.only === null || options.only.includes(link.localId))
        )
          link.suspended = false;
      }
      data.since = Date.now();
      data.automatic = options;
    };
    if (s.expires !== null && s.expires <= Date.now()) {
      s.code = null;
      s.claim = null;
      s.expires = null;
      s.issue = 'Pairing expired or access revoked. Connect again.';
    }
    const queue = async (x: ShareSelection, since?: number): Promise<void> => {
      if (!data.deviceId) throw new Error('Connect this computer first.');
      if (!x.canEdit && !x.canCheck && !x.canWatch)
        throw new Error('Select at least one permission.');
      const p = await preview(x.workflowId);
      if (p.fingerprint !== x.fingerprint)
        throw new Error('This workflow changed. Review it again.');
      if (x.canCheck && !p.eligible)
        throw new Error('Only a decision tree with fixed choices can run as a check.');
      if (x.canEdit && !p.outlineAvailable)
        throw new Error('Only progress can be shared for this workflow.');
      const old = data.links.find((l) => l.localId === x.workflowId);
      if (!old && data.links.length >= 24) throw new Error('Share up to 24 workflows.');
      if (old?.conflict && !x.keepBoth)
        throw new Error('Keep both versions to preserve online changes.');
      const prior =
        !x.keepBoth && (x.canCheck || x.canEdit)
          ? old?.grant.revision || old?.pending
            ? old.grant
            : x.canEdit
              ? (this.pointers.get(x.workflowId) ?? old?.grant)
              : old?.grant
          : undefined;
      data.links = data.links.filter((l) => l.localId !== x.workflowId);
      const pending = x.canEdit || x.canCheck;
      data.links.push({
        localId: x.workflowId,
        grant: {
          id: prior?.id ?? crypto.randomUUID(),
          revision: prior?.revision ?? 0,
          canCheck: x.canCheck,
          canWatch: x.canWatch,
          canEdit: x.canEdit,
        },
        graph: pending
          ? p.graph
          : { name: p.graph.name, steps: [], edges: [], inputs: [] },
        fingerprint: p.fingerprint,
        sharedAt: since ?? Date.now(),
        suspended: false,
        expires: Date.now() + 1800000,
        pending,
        conflict: false,
      });
    };
    const refresh = async (): Promise<void> => {
      const options = data.automatic;
      if (!options && !Object.keys(data.followed ?? {}).length) return;
      const { scope: globalScope, only } = options ?? {
        scope: { runs: false, workflows: false },
        only: [] as string[],
      };
      data.skipped = 0;
      const selected = ids.filter(
        (id) =>
          Object.hasOwn(data.followed ?? {}, id) ||
          ((only === null || only.includes(id)) &&
            (globalScope.workflows || globalScope.runs) &&
            !data.exceptions?.includes(id)),
      );
      data.links = data.links.filter(
        (l) =>
          !options ||
          data.exceptions?.includes(l.localId) ||
          selected.includes(l.localId),
      );
      for (const workflowId of selected) {
        const scope =
          (Object.hasOwn(data.followed ?? {}, workflowId)
            ? data.followed?.[workflowId]
            : undefined) ?? globalScope;
        const old = data.links.find((l) => l.localId === workflowId);
        if (old?.conflict || old?.suspended) continue;
        const p = await preview(workflowId).catch(() => null);
        const canEdit = scope.workflows && !!p?.outlineAvailable;
        if (!p || (!canEdit && !scope.runs) || (!old && data.links.length >= 24)) {
          data.links = data.links.filter((l) => l.localId !== workflowId);
          data.skipped++;
          continue;
        }
        if (
          old?.fingerprint === p.fingerprint &&
          old.grant.canEdit === canEdit &&
          old.grant.canWatch === scope.runs
        )
          continue;
        await queue(
          {
            workflowId,
            fingerprint: p.fingerprint,
            canEdit,
            canWatch: scope.runs,
            canCheck: false,
          },
          old?.grant.canWatch ? old.sharedAt : data.since,
        );
      }
    };
    switch (a.type) {
      case 'backup':
      case 'restore':
        throw new Error('Setup transfer requires a paired desktop.');
      case 'arm':
        if (
          !s.connected ||
          !a.grants.length ||
          !data.browserId ||
          a.grants.some(
            (id) =>
              !data.links.some(
                (l) =>
                  l.grant.canEdit &&
                  l.grant.canWatch &&
                  !l.pending &&
                  !l.conflict &&
                  !l.suspended &&
                  l.grant.id + '.' + String(l.grant.revision) === id,
              ),
          )
        )
          throw new Error('Select a synced workflow with its outline and progress.');
        s.controlUntil = Date.now() + 12 * 3600000;
        break;
      case 'revokeBrowser':
      case 'acceptBrowsers':
        if (!s.members || data.accountAccess !== a.grant)
          throw new Error('Full workspace access changed.');
        if (a.type === 'acceptBrowsers') s.members.accepting = a.enabled;
        else s.members.browsers = s.members.browsers.filter((item) => item.id !== a.id);
        break;
      case 'allowBrowser': {
        const browser = s.members?.browsers.find((item) => item.id === a.id);
        if (data.accountAccess !== a.grant)
          throw new Error('Full workspace access changed.');
        if (browser?.code !== a.code)
          throw new Error('This browser is no longer waiting. Check the list again.');
        browser.level = a.level;
        break;
      }
      case 'browserAccess':
        if (
          data.deviceId !== a.device ||
          data.browserId !== a.browser ||
          (a.enabled &&
            (!s.connected ||
              !s.controlsAvailable ||
              (a.full && (!data.allowed || !Object.values(data.allowed).every(Boolean)))))
        )
          throw new Error('Connect the paired browser and check sync permissions first.');
        if (a.full) {
          data.workspaceAccess = null;
          data.accountAccess = a.enabled ? crypto.randomUUID() : null;
          s.members = a.enabled ? { accepting: true, browsers: [] } : null;
        } else data.inputAccess = a.enabled ? crypto.randomUUID() : null;
        s.controlUntil = null;
        break;
      case 'startAccess':
        if (
          data.deviceId !== a.device ||
          (a.enabled && (!s.connected || !data.browserId))
        )
          throw new Error('Reconnect this computer first.');
        if (a.enabled) await approve(a.choice);
        else revoke(a.choice.workflowId);
        break;
      case 'disarm':
        s.controlUntil = null;
        break;
      case 'openSignIn':
        throw new Error('This build has no workspace service configured.');
      case 'cancelBrowser':
        s.code = null;
        s.claim = null;
        s.expires = null;
        s.verification = null;
        break;
      case 'pairBrowser':
        if (!s.connected) throw new Error('Reconnect this computer first.');
        s.code = crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase();
        s.claim = null;
        s.verification = null;
        s.expires = Date.now() + 300000;
        break;
      case 'start':
        if (!valid(a.name, 48) || data.deviceId)
          throw new Error(
            'Choose a short computer name and disconnect any existing pairing.',
          );
        s.code = crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase();
        s.claim = null;
        s.expires = Date.now() + 300000;
        s.issue = null;
        break;
      case 'confirm':
        if (
          !s.code ||
          s.claim !== a.account ||
          !a.browserId ||
          s.verification !== a.browserId
        )
          throw new Error('Check the pairing code again.');
        data.account = a.account;
        data.allowed ??= {
          workflows: true,
          runs: true,
          schedules: true,
          preferences: true,
        };
        if (!data.deviceId) {
          data.deviceId = crypto.randomUUID();
          if (a.automatic) {
            configure(a.automatic);
            await refresh();
          }
          for (const choice of a.starts ?? []) await approve(choice);
          data.reports = a.reports ?? false;
        }
        data.accountAccess = null;
        s.members = null;
        data.workspaceAccess = null;
        data.inputAccess = null;
        data.browserId = a.browserId;
        data.reportSalt = data.reports ? crypto.randomUUID() : null;
        s.verification = null;
        s.connected = true;
        s.code = null;
        s.expires = null;
        s.claim = null;
        break;
      case 'configure':
        if (a.expectedDevice !== undefined && a.expectedDevice !== data.deviceId)
          throw new Error('Pairing changed. Review the current computer.');
        configure(a.automatic);
        await refresh();
        break;
      case 'pause':
        data.accountAccess = null;
        s.members = null;
        data.workspaceAccess = null;
        data.inputAccess = null;
        data.paused = true;
        s.connected = false;
        s.code = null;
        s.expires = null;
        s.claim = null;
        expireChecks(data);
        break;
      case 'resume':
        if (!data.deviceId) throw new Error('Connect this computer first.');
        expireChecks(data);
        data.paused = false;
        s.connected = true;
        break;
      case 'disconnect':
        this.state = initial();
        break;
      case 'share': {
        await queue(a.selection);
        const x = a.selection;
        const options = data.automatic;
        const covered =
          options &&
          options.scope.workflows === x.canEdit &&
          options.scope.runs === x.canWatch &&
          (options.only === null || options.only.includes(x.workflowId)) &&
          !data.exceptions?.includes(x.workflowId);
        clearOverride(x.workflowId);
        if (a.follow && (x.canEdit || x.canWatch)) {
          if (!covered) {
            exclude(x.workflowId);
            data.followed = {
              ...data.followed,
              [x.workflowId]: {
                workflows: x.canEdit,
                runs: x.canWatch,
                schedules: false,
                preferences: false,
              },
            };
          }
        } else exclude(x.workflowId);
        break;
      }
      case 'follow':
        if (!data.automatic) throw new Error('Set up automatic sync first.');
        clearOverride(a.workflowId);
        data.exceptions = (data.exceptions ?? []).filter((id) => id !== a.workflowId);
        if (data.automatic.only && !data.automatic.only.includes(a.workflowId))
          data.automatic.only.push(a.workflowId);
        data.since = Date.now();
        for (const link of data.links) {
          if (link.localId === a.workflowId && !link.conflict) {
            link.suspended = false;
            link.grant.canCheck = false;
          }
        }
        break;
      case 'unshare':
        clearOverride(a.workflowId);
        exclude(a.workflowId);
        data.links = data.links.filter((l) => l.localId !== a.workflowId);
        break;
      case 'sync':
        if (s.code) {
          s.claim = 'tester@localhost.invalid';
          s.verification = '12345678abcdef90';
        }
        if (s.connected) {
          expireChecks(data, Date.now());
          await refresh();
          for (const l of data.links) {
            const local = await preview(l.localId).catch(() => null);
            if (local?.fingerprint !== l.fingerprint) {
              l.suspended = true;
              l.pending = false;
              l.grant.canEdit = false;
              l.grant.canCheck = false;
              l.grant.canWatch = false;
            }
            if (!l.pending || l.conflict || l.suspended) continue;
            const current = data.drafts.find((d) => d.id === l.grant.id);
            if (current && current.revision !== l.grant.revision) {
              l.conflict = true;
              l.pending = false;
              l.grant.canCheck = false;
              continue;
            }
            l.grant.revision++;
            if (l.grant.canEdit)
              this.pointers.set(l.localId, {
                id: l.grant.id,
                revision: l.grant.revision,
              });
            l.pending = false;
            data.drafts = [
              {
                id: l.grant.id,
                graph: l.graph,
                revision: l.grant.revision,
                deleted: false,
                updatedAt: Date.now(),
              },
              ...data.drafts.filter((d) => d.id !== l.grant.id),
            ];
          }
          data.lastSync = Date.now();
        }
        break;
      case 'reports':
        if (
          !data.deviceId ||
          a.device !== data.deviceId ||
          (a.enabled && (!data.browserId || !s.connected))
        )
          throw new Error('Reconnect this computer first.');
        data.reports = a.enabled;
        data.reportSalt = a.enabled ? (data.reportSalt ?? crypto.randomUUID()) : null;
        break;
      case 'deleteDraft':
      case 'rejectVersion':
      case 'applyVersion': {
        const draft = a.draft;
        const link = data.links.find((l) => l.grant.id === draft.id);
        const current = data.drafts.find((d) => d.id === draft.id && !d.deleted);
        const restore = a.type === 'applyVersion' && a.restore;
        const same = (d: SharedDraft): boolean =>
          JSON.stringify(d) === JSON.stringify(draft);
        if (
          !s.connected ||
          data.paused ||
          data.allowed?.workflows === false ||
          !current ||
          (a.type === 'applyVersion' && a.latest !== current.revision) ||
          (restore
            ? draft.revision >= current.revision || !data.history?.some(same)
            : !same(current))
        )
          throw new Error('Check the current draft and sharing permissions.');
        if (a.type === 'deleteDraft') {
          if (link) throw new Error('This workflow changed. Compare it again.');
          data.drafts = data.drafts.filter((d) => d.id !== draft.id);
          data.history = (data.history ?? []).filter((d) => d.id !== draft.id);
          break;
        }
        if (
          !link?.grant.canEdit ||
          link.suspended ||
          link.pending ||
          (!restore &&
            (link.grant.revision >= draft.revision ||
              (!link.conflict && !link.grant.revision))) ||
          link.fingerprint !== a.fingerprint ||
          (await preview(link.localId)).fingerprint !== a.fingerprint
        )
          throw new Error('This workflow changed. Compare it again.');
        if (a.type === 'rejectVersion') {
          const old = data.history ?? [];
          data.history = [
            structuredClone(current),
            ...old.filter((d) => d.id === draft.id).slice(0, 3),
            ...old.filter((d) => d.id !== draft.id),
          ];
          current.graph = structuredClone(link.graph);
          current.revision++;
          current.updatedAt = Date.now();
          link.grant.revision = current.revision;
          this.pointers.set(link.localId, { id: draft.id, revision: current.revision });
        } else {
          const original = workflows.find((w) => w.id === link.localId)?.definition;
          if (!original) throw new Error('Workflow no longer available.');
          const updated = applyOutline(original, link.graph, draft.graph);
          const saved = await save(updated);
          link.fingerprint = (await previewLocal(saved.definition)).fingerprint;
          link.graph = structuredClone(draft.graph);
          link.grant.revision = current.revision;
          link.pending = restore;
          data.applied = (data.applied ?? 0) + 1;
        }
        link.conflict = false;
        link.grant.canCheck = false;
        break;
      }
      case 'import':
        if (
          a.draft.deleted ||
          !data.drafts.some((d) => JSON.stringify(d) === JSON.stringify(a.draft))
        )
          throw new Error('Review the current draft before saving a copy.');
        s.imported = (await save(localCopy(a.draft.graph))).id;
        exclude(s.imported);
        break;
      case 'status':
        break;
    }
    if (data.starts)
      for (const [id, [share, hash]] of Object.entries(data.starts)) {
        const w = workflows.find((w) => w.id === id);
        if (
          !w ||
          (await execution(w.definition)) !== hash ||
          !data.links.some(
            (l) =>
              l.localId === id &&
              l.grant.id === share &&
              (l.suspended || (l.grant.canEdit && l.grant.canWatch)),
          )
        )
          revoke(id);
      }
    if (
      !s.connected ||
      [
        'configure',
        'share',
        'unshare',
        'follow',
        'import',
        'confirm',
        'applyVersion',
        'rejectVersion',
        'deleteDraft',
      ].includes(a.type) ||
      (s.controlUntil ?? 0) < Date.now()
    )
      s.controlUntil = null;
    this.state.accountBrowsers = true;
    this.state.controlsAvailable = this.state.connected || !!this.state.claim;
    if (a.type !== 'status') writeLocal(key, JSON.stringify(this.state.workspace));
    return structuredClone(this.state);
  }
}
