import {
  classifyEdgeLabel,
  CURRENT_SCHEMA_VERSION,
  validateWorkflowLocal,
  type NodeKind,
  type StoredWorkflow,
  type Workflow,
} from './workflow';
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
  edges: { from: string; to: string; when?: 'true' | 'false' }[];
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
export type WorkspaceAction =
  | { type: 'status' | 'pause' | 'resume' | 'sync' | 'disconnect' }
  | { type: 'start'; name: string }
  | { type: 'confirm'; account: string }
  | { type: 'share'; selection: ShareSelection }
  | { type: 'unshare'; workflowId: string }
  | { type: 'import'; draft: SharedDraft };
export interface SharePreview {
  fingerprint: string;
  graph: SharedGraph;
  eligible: boolean;
}
export interface SharedLink {
  localId: string;
  fingerprint: string;
  grant: Permission & { id: string; revision: number };
  graph: SharedGraph;
  expires: number;
  pending: boolean;
  conflict: boolean;
}
export interface WorkspaceView {
  endpoint: string | null;
  connected: boolean;
  code: string | null;
  expires: number | null;
  claim: string | null;
  workspace: {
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
  !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]|-----begin |ghp_|github_pat_|sk-proj-|bearer |(?:gh[ousr]_|sk-)[a-zA-Z0-9_-]{15,}/iu.test(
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
        !/^[\w-]{1,64}$/u.test(i.name) ||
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

export async function previewLocal(w: Workflow): Promise<SharePreview> {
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
      rule?.op === 'equals' &&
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
    if (when === 'unknown' || when === 'failure')
      throw new Error('Failure or custom routes cannot be shared as a draft.');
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
  const bytes = new TextEncoder().encode(JSON.stringify(w));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const fingerprint = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  return { graph, eligible, fingerprint };
}
function localCopy(g: SharedGraph): Workflow {
  validate(g);
  return {
    id: crypto.randomUUID(),
    name: g.name + ' (copy)',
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
/** No live accounts or network in pnpm dev. Simulate the device handshake
 * on Sync, and round-trip draft copies through the same projection. */
export class MockWorkspace {
  private state = initial();
  constructor() {
    const raw = readLocal(key);
    if (raw)
      try {
        this.state.workspace = JSON.parse(raw) as WorkspaceView['workspace'];
        for (const l of this.state.workspace.links) l.grant.canCheck = false;
      } catch {
        this.state = initial();
      }
  }
  async act(
    a: WorkspaceAction,
    preview: (id: string) => Promise<SharePreview>,
    save: (w: Workflow) => Promise<StoredWorkflow>,
  ): Promise<WorkspaceView> {
    const s = this.state,
      data = s.workspace;
    s.imported = null;
    if (s.expires !== null && s.expires <= Date.now()) {
      s.code = null;
      s.claim = null;
      s.expires = null;
      s.issue = 'Pairing expired or access revoked. Connect again.';
    }
    switch (a.type) {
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
        if (!s.code || s.claim !== a.account)
          throw new Error('Check the pairing code again.');
        data.account = a.account;
        data.deviceId = crypto.randomUUID();
        s.connected = true;
        s.code = null;
        s.expires = null;
        s.claim = null;
        break;
      case 'pause':
        s.connected = false;
        s.code = null;
        s.expires = null;
        s.claim = null;
        for (const link of data.links) link.grant.canCheck = false;
        break;
      case 'resume':
        if (!data.deviceId) throw new Error('Connect this computer first.');
        s.connected = true;
        break;
      case 'disconnect':
        this.state = initial();
        break;
      case 'share': {
        const x = a.selection;
        if (!data.deviceId) throw new Error('Connect this computer first.');
        if (!x.canEdit && !x.canCheck && !x.canWatch)
          throw new Error('Select at least one permission.');
        const p = await preview(x.workflowId);
        if (p.fingerprint !== x.fingerprint)
          throw new Error('This workflow changed. Review it again.');
        if (x.canCheck && !p.eligible)
          throw new Error('Only a decision tree with fixed choices can run as a check.');
        const old = data.links.find((l) => l.localId === x.workflowId);
        if (!old && data.links.length >= 24) throw new Error('Share up to 24 workflows.');
        if (old?.conflict && !x.keepBoth)
          throw new Error('Keep both versions to preserve online changes.');
        const prior = !x.keepBoth && (x.canCheck || x.canEdit) ? old : undefined;
        data.links = data.links.filter((l) => l.localId !== x.workflowId);
        const pending = x.canEdit || x.canCheck;
        data.links.push({
          localId: x.workflowId,
          grant: {
            id: prior?.grant.id ?? crypto.randomUUID(),
            revision: prior?.grant.revision ?? 0,
            canCheck: x.canCheck,
            canWatch: x.canWatch,
            canEdit: x.canEdit,
          },
          graph: pending
            ? p.graph
            : { name: p.graph.name, steps: [], edges: [], inputs: [] },
          fingerprint: p.fingerprint,
          expires: Date.now() + 1800000,
          pending,
          conflict: false,
        });
        break;
      }
      case 'unshare':
        data.links = data.links.filter((l) => l.localId !== a.workflowId);
        break;
      case 'sync':
        if (s.code) s.claim = 'tester@localhost.invalid';
        if (s.connected) {
          for (const l of data.links) {
            if (l.expires <= Date.now()) l.grant.canCheck = false;
            if (!l.pending || l.conflict) continue;
            const current = data.drafts.find((d) => d.id === l.grant.id);
            if (current && current.revision !== l.grant.revision) {
              l.conflict = true;
              l.grant.canCheck = false;
              continue;
            }
            l.grant.revision++;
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
      case 'import':
        if (
          a.draft.deleted ||
          !data.drafts.some((d) => JSON.stringify(d) === JSON.stringify(a.draft))
        )
          throw new Error('Review the current draft before saving a copy.');
        s.imported = (await save(localCopy(a.draft.graph))).id;
        break;
      case 'status':
        break;
    }
    if (a.type !== 'status') writeLocal(key, JSON.stringify(this.state.workspace));
    return structuredClone(this.state);
  }
}
