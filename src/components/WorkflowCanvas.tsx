import { copiedStepLabel } from '../lib/plan';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Background,
  Controls,
  ControlButton,
  MiniMap,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type AriaLabelConfig,
  type Connection,
  type FitViewOptions,
  type Edge,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
  type XYPosition,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { insertStep, type NewStep, type StepPlace } from '../lib/add-step';
import { edgeRoutes, runsSideways } from '../lib/edge-path';
import { getBackend } from '../lib/backend';
import { orList, shown, t, useLanguage, type Language } from '../lib/language';
import { withDraftInputs } from '../lib/outlook';
import { stepName } from '../lib/run-report';
import { readLocal, writeLocal } from '../lib/storage';
import {
  stepMeta,
  arrangeWorkflowPositions,
  bypassedEdgeIds,
  classifyEdgeLabel,
  newId,
  nextBranchLabel,
  removeFromWorkflow,
  sparedAnchors,
  type NodeKind,
  type Workflow,
  type WorkflowEdge,
  type WorkflowNode,
} from '../lib/workflow';
import { stepDetail } from '../lib/step-detail';
import { stepInYourWords } from '../lib/your-words';
import { usualProfile } from '../lib/step-choices';
import type { WorkflowLook } from '../lib/ui-mode';
import { useNow } from '../lib/use-now';
import { useAppStore } from '../store';
import { askToDelete } from './delete-steps';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { PlanView } from './PlanView';
import { Segmented } from './Segmented';
import { SetupStatus } from './SetupStatus';
import { RoutedEdge, Routes } from './RoutedEdge';
import { AddAfter, OrcheviaFlowNode, type CanvasNodeData } from './FlowNode';
import { StepPicker, type StepPickerStart } from './StepPicker';

const nodeTypes = { orchevia: OrcheviaFlowNode };
const edgeTypes = { default: RoutedEdge };
const edgeOptions = { interactionWidth: 32 };

/** The same function at every render: a new one draws every step on the map again. */
function useStable<A extends unknown[]>(run: (...args: A) => void): (...args: A) => void {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}

const nodeDetail = (workflow: Workflow, node: WorkflowNode): string =>
  stepDetail(workflow, node, useAppStore.getState().workflows);

/** How the map hears and keeps a step. It follows every change of the workflow. */
function asFlowNode(
  wf: Workflow,
  n: WorkflowNode,
): Pick<Node, 'ariaLabel' | 'domAttributes' | 'deletable'> {
  const alone = (kind: NodeKind): boolean =>
    n.type === kind && wf.nodes.filter(({ type }) => type === kind).length === 1;
  return {
    ariaLabel: stepName(n.id, n),
    domAttributes: { 'aria-roledescription': shown('step') },
    // The toolbar cannot add Start or End, so the only one stays.
    deletable: !alone('start') && !alone('end'),
  };
}

function toFlowNodes(
  wf: Workflow,
  selectedId: string | null,
  overlay: Record<string, string>,
  issues: Record<string, 'error' | 'warning'>,
  direction: 'vertical' | 'horizontal',
): Node<CanvasNodeData>[] {
  return wf.nodes.map((n) => ({
    ...asFlowNode(wf, n),
    id: n.id,
    type: 'orchevia',
    selected: n.id === selectedId,
    position: n.position,
    data: {
      label: stepName(n.id, n),
      kind: n.type,
      kindLabel: stepMeta(n).label,
      detail: nodeDetail(wf, n),
      selected: n.id === selectedId,
      runStatus: overlay[n.id],
      issueSeverity: issues[n.id],
      direction,
    },
  }));
}

/** What a connection says on the canvas. */
function edgeText(label: string | undefined): string | undefined {
  switch (classifyEdgeLabel(label)) {
    case 'success':
      return undefined;
    case 'true':
      return 'yes';
    case 'false':
      return 'no';
    case 'failure':
      return 'if it fails';
    case 'unknown':
      return label;
  }
}

/** The name of a connection for people who hear the map. */
function edgeName(from: string, to: string, label: string | undefined): string {
  switch (classifyEdgeLabel(label)) {
    case 'success':
      return t('From “{0}” to “{1}”', [from, to]);
    case 'true':
      return t('From “{0}” to “{1}”, if yes', [from, to]);
    case 'false':
      return t('From “{0}” to “{1}”, if no', [from, to]);
    case 'failure':
      return t('From “{0}” to “{1}”, if it does not work', [from, to]);
    case 'unknown':
      return t('From “{0}” to “{1}”, named “{2}”', [from, to, label ?? '']);
  }
}

export function toFlowEdges(
  wf: Workflow,
  selectedEdgeId: string | null,
  connected: ReadonlySet<string> | null,
): Edge[] {
  // Two connections between the same steps lie on each other: the upper one
  // names both.
  const names = new Map<string, string[]>();
  const key = (e: WorkflowEdge): string => `${e.source}\n${e.target}`;
  for (const e of wf.edges) {
    const name = edgeText(e.label);
    if (name !== undefined) names.set(key(e), [...(names.get(key(e)) ?? []), name]);
  }
  const upper = new Map(wf.edges.map((e) => [key(e), e.id]));
  const steps = new Map(wf.nodes.map((node) => [node.id, stepName(node.id, node)]));
  return wf.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    label:
      upper.get(key(e)) === e.id
        ? orList((names.get(key(e)) ?? []).map((name) => shown(name))) || undefined
        : undefined,
    ariaLabel: edgeName(
      steps.get(e.source) ?? e.source,
      steps.get(e.target) ?? e.target,
      e.label,
    ),
    domAttributes: { 'aria-roledescription': shown('connection') },
    selected: e.id === selectedEdgeId,
    // Highlight directly connected edges on node hover/focus. Only the
    // stroke width and glow change: selection, edge labels, node accents
    // and run-status styling keep their own colors.
    ...(connected !== null && connected.has(e.id) ? { className: 'edge-connected' } : {}),
  }));
}

const sameFields = (a: object, b: object): boolean => {
  const [before, after] = [Object.entries(a), Object.entries(b)];
  const known = new Map<string, unknown>(before);
  return (
    before.length === after.length &&
    after.every(([key, value]) => known.has(key) && Object.is(known.get(key), value))
  );
};

/**
 * `next`, or the same object as before when it says the same. Only what is another
 * object is drawn again, which a map with many steps feels at every move and key.
 */
function unlessSame<T extends Node | Edge>(before: T | undefined, next: T): T {
  if (before === undefined) return next;
  const flat = (one: T): object => ({
    ...one,
    domAttributes: null,
    data: null,
    position: null,
  });
  const inside = (key: 'domAttributes' | 'data' | 'position'): boolean => {
    const [a, b] = [before, next].map((one) => (one as Partial<Node>)[key]);
    return a === b || (a !== undefined && b !== undefined && sameFields(a, b));
  };
  return inside('position') &&
    inside('data') &&
    inside('domAttributes') &&
    sameFields(flat(before), flat(next))
    ? before
    : next;
}

/** The list from before when each entry in it is still the same object. */
const unlessSameList = <T,>(before: T[], next: T[]): T[] =>
  before.length === next.length && next.every((one, at) => one === before[at])
    ? before
    : next;

/** Per-workflow canvas viewport persistence (guarded localStorage map). */
const VIEWPORT_STORAGE_KEY = 'orchevia.canvasViewport.v1';
const MAP_SIZE = { width: 200, height: 150 };
const COMPACT_MAP_SIZE = { width: 120, height: 90 };
const VIEWPORT_MIN_ZOOM = 0.01;
const VIEWPORT_MAX_ZOOM = 2;

export interface SavedViewport {
  x: number;
  y: number;
  zoom: number;
}

function isValidViewport(value: unknown): value is SavedViewport {
  if (typeof value !== 'object' || value === null) return false;
  const viewport = value as Record<string, unknown>;
  return (
    typeof viewport.x === 'number' &&
    Number.isFinite(viewport.x) &&
    typeof viewport.y === 'number' &&
    Number.isFinite(viewport.y) &&
    typeof viewport.zoom === 'number' &&
    Number.isFinite(viewport.zoom) &&
    viewport.zoom >= VIEWPORT_MIN_ZOOM &&
    viewport.zoom <= VIEWPORT_MAX_ZOOM
  );
}

export function readWorkflowViewport(workflowId: string): SavedViewport | null {
  try {
    const raw = readLocal(VIEWPORT_STORAGE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return null;
    const entry = (parsed as Record<string, unknown>)[workflowId];
    return isValidViewport(entry) ? entry : null;
  } catch {
    // Missing/corrupt/unavailable storage falls back to centered fit.
    return null;
  }
}

function writeWorkflowViewport(workflowId: string, viewport: SavedViewport | null): void {
  if (viewport !== null && !isValidViewport(viewport)) return;
  const raw = readLocal(VIEWPORT_STORAGE_KEY);
  let map: Record<string, unknown> = {};
  try {
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
        map = parsed as Record<string, unknown>;
    }
  } catch {
    // Replace a corrupt map so future viewport changes can persist again.
  }
  if (viewport === null) Reflect.deleteProperty(map, workflowId);
  else map[workflowId] = viewport;
  writeLocal(VIEWPORT_STORAGE_KEY, JSON.stringify(map));
}

export type WorkflowPanel = WorkflowLook | 'details';

/** What the library of the canvas says to a screen reader. It speaks of nodes and
 * edges, and only in English. */
const canvasWords = (
  language: Language,
  readOnly: boolean,
): Partial<AriaLabelConfig> => ({
  'node.a11yDescription.keyboardDisabled': readOnly
    ? shown('Press Enter to open this step.')
    : shown(
        'Press Enter to open this step. Then the arrow keys move it, and Delete removes it.',
      ),
  'edge.a11yDescription.default': readOnly
    ? shown('Press Enter to pick this connection.')
    : shown('Press Enter to pick this connection. Then Delete removes it.'),
  ...(language === 'en'
    ? {}
    : {
        'controls.ariaLabel': shown('Control Panel'),
        'controls.zoomIn.ariaLabel': shown('Zoom In'),
        'controls.zoomOut.ariaLabel': shown('Zoom Out'),
        'controls.fitView.ariaLabel': shown('Fit View'),
        'controls.interactive.ariaLabel': shown('Toggle Interactivity'),
        'handle.ariaLabel': shown('Handle'),
      }),
});

export function WorkflowCanvas({
  workflow,
  readOnly = false,
  compact,
  wide,
}: {
  workflow: Workflow;
  readOnly?: boolean;
  /** A small screen shows one of the three at a time. */
  compact?: { panel: WorkflowPanel; show: (panel: WorkflowPanel) => void };
  /** On a wide one the settings stand beside the steps or the map. */
  wide?: { look: WorkflowLook; show: (look: WorkflowLook) => void };
}): React.JSX.Element {
  const now = useNow(workflow);
  const narrow = compact !== undefined;
  const shownPart = compact?.panel ?? wide?.look;
  const asSteps = shownPart === 'steps';
  const [toolsOpen, setToolsOpen] = useState(false);
  if (!narrow && toolsOpen) setToolsOpen(false);
  // A swipe starting on a phone-sized step should pan without saving a move.
  const [moving, setMoving] = useState(false);
  if (moving && (readOnly || compact?.panel !== 'map')) setMoving(false);
  const canMove = !readOnly && (!narrow || moving);
  const closeTools = (): void => setToolsOpen(false);
  const [picker, setPicker] = useState<StepPickerStart | null>(null);
  // The places of the steps are saved, not the direction they were put in.
  const [appliedDirection, setAppliedDirection] = useState<'vertical' | 'horizontal'>(
    () => (runsSideways(workflow.nodes, workflow.edges) ? 'horizontal' : 'vertical'),
  );
  const [layoutDirection, setLayoutDirection] = useState(appliedDirection);
  if (readOnly && picker !== null) setPicker(null);
  const needsFit = useRef(false);
  const touched = useRef(false);
  // The move that goes on now is a person's.
  const byPerson = useRef(false);
  const markTouched = useCallback((): void => {
    touched.current = true;
    byPerson.current = true;
  }, []);
  const toolbarRef = useRef<HTMLFieldSetElement | null>(null);
  const [toolbarHeight, setToolbarHeight] = useState(0);
  const [compactMap, setCompactMap] = useState(false);
  const [showMap, setShowMap] = useState(
    () => readLocal('orchevia.canvas.minimap') !== 'hidden',
  );
  const fitFrame = useRef<number | null>(null);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectNode = useAppStore((s) => s.selectNode);
  const selectedEdgeId = useAppStore((s) => s.selectedEdgeId);
  const selectEdge = useAppStore((s) => s.selectEdge);
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  const setValidation = useAppStore((s) => s.setValidation);
  const validation = useAppStore((s) => s.validation);
  const overlayResults = useAppStore((s) => s.overlayResults);
  const profiles = useAppStore((s) => s.profiles);

  // Connection highlighting: hovering or keyboard-focusing a node lights up
  // its directly incoming and outgoing edges. Cleared on exit, deletion and
  // workflow switch (remount); composed with selection and run-status styles.
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const { language } = useLanguage();
  const ariaLabels = useMemo(() => canvasWords(language, readOnly), [language, readOnly]);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const highlightedNodeId = hoveredNodeId ?? focusedNodeId;
  const connectedEdgeIds = useMemo(() => {
    if (highlightedNodeId === null) return null;
    if (!workflow.nodes.some((n) => n.id === highlightedNodeId)) return null;
    const ids = new Set<string>();
    for (const edge of workflow.edges) {
      if (edge.source === highlightedNodeId || edge.target === highlightedNodeId)
        ids.add(edge.id);
    }
    return ids;
  }, [highlightedNodeId, workflow.nodes, workflow.edges]);

  // React Flow instance + wrapper size for viewport-aware placement
  // (new nodes land in the center of the current view, not at a fixed spot).
  const flowInstance = useRef<ReactFlowInstance<Node<CanvasNodeData>> | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const wrapper = wrapRef.current;
    const toolbar = narrow ? null : toolbarRef.current;
    let width = wrapper?.clientWidth;
    let height = wrapper?.clientHeight;
    const measure = (): void => {
      if (toolbar) setToolbarHeight(toolbar.getBoundingClientRect().height);
      if (!wrapper) return;
      setCompactMap(wrapper.clientWidth < 720 || wrapper.clientHeight < 610);
      // Keep the same point in view on rotation without fitting the whole
      // graph again when the browser chrome or keyboard changes height.
      const flow = flowInstance.current;
      if (narrow && flow && width && height && width !== wrapper.clientWidth) {
        const view = flow.getViewport();
        void flow.setViewport({
          ...view,
          x: view.x + (wrapper.clientWidth - width) / 2,
          y: view.y + (wrapper.clientHeight - height) / 2,
        });
      }
      width = wrapper.clientWidth;
      height = wrapper.clientHeight;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    if (toolbar) observer.observe(toolbar);
    if (wrapper) observer.observe(wrapper);
    return () => observer.disconnect();
  }, [narrow]);
  const fitPadding = useMemo(
    () =>
      narrow
        ? { top: '12px' as const, x: '16px' as const, bottom: '68px' as const }
        : toolbarHeight > 0
          ? {
              top: `${String(toolbarHeight + 32)}px` as `${number}px`,
              right: '32px' as const,
              bottom: '32px' as const,
              left: '32px' as const,
            }
          : 0.15,
    [narrow, toolbarHeight],
  );

  // Restored viewport for this editable workflow, read synchronously so the
  // first paint already sits where the user left it. Snapshots (readOnly run
  // overlays) never restore or overwrite the editor viewport.
  const savedViewport = useMemo(
    () => (readOnly || narrow ? null : readWorkflowViewport(workflow.id)),
    [narrow, readOnly, workflow.id],
  );

  // The toolbar grows when a setup hint appears. Until the person moves the
  // picture, the first step stays out from under it.
  const fittedBelow = useRef(0);
  useEffect(() => {
    if (narrow || savedViewport !== null || toolbarHeight === 0) return;
    if (fittedBelow.current !== 0 && !touched.current) needsFit.current = true;
    fittedBelow.current = toolbarHeight;
  }, [narrow, savedViewport, toolbarHeight]);

  // A phone needs one readable step even when the complete graph is very tall.
  // Keep the separate Fit View button and Arrange scoped to the whole graph.
  const focusStep =
    workflow.nodes.find((n) => n.id === selectedNodeId) ??
    workflow.nodes.find((n) => n.type === 'start') ??
    workflow.nodes[0];
  const focusOptions = (id: string): FitViewOptions<Node<CanvasNodeData>> => ({
    nodes: [{ id }],
    padding:
      workflow.nodes.find((n) => n.id === id)?.type === 'start' &&
      window.innerHeight > 500
        ? { bottom: '65%', x: '12px' }
        : 0.06,
    maxZoom: 1,
    duration: 0,
  });

  const overlay: Record<string, string> = {};
  for (const r of overlayResults) {
    // Latest row per node wins (retries/loops record multiple rows).
    overlay[r.nodeId] = r.status;
  }
  const issues: Record<string, 'error' | 'warning'> = {};
  // They describe the workflow being edited, not a run's or an older version.
  const ownIssues = readOnly ? [] : validation;
  for (const issue of ownIssues) {
    if (issue.nodeId !== undefined && issues[issue.nodeId] !== 'error') {
      issues[issue.nodeId] = issue.severity;
    }
  }

  // NOTE: parent remounts this component per workflow (`key={workflow.id}`),
  // so initializing canvas state from the workflow is safe here.
  const [nodes, setNodes, onNodesChange] = useNodesState(
    toFlowNodes(workflow, selectedNodeId, overlay, issues, appliedDirection),
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState(
    toFlowEdges(workflow, selectedEdgeId, connectedEdgeIds),
  );

  // Measured on the canvas: a step's size depends on what it says.
  const places = JSON.stringify(
    nodes.flatMap(({ id, position, measured }) =>
      measured?.width === undefined || measured.height === undefined
        ? []
        : [{ id, ...position, width: measured.width, height: measured.height }],
    ),
  );
  const routes = useMemo(
    () =>
      edgeRoutes(
        JSON.parse(places) as Parameters<typeof edgeRoutes>[0],
        workflow.edges,
        appliedDirection === 'horizontal',
      ),
    [places, workflow.edges, appliedDirection],
  );

  const previousDefinition = useRef(workflow.nodes);
  // The step last clicked on the canvas itself (not picked from a list).
  const canvasSelection = useRef<string | null>(null);
  // A step selected with the keyboard (Tab, then Enter) is the app's
  // selection too, so the outline, the inspector and Delete agree.
  const onSelectionChange = useCallback(
    ({ nodes: picked }: { nodes: { id: string }[] }) => {
      const only = picked.length === 1 ? picked[0] : undefined;
      if (only === undefined || only.id === useAppStore.getState().selectedNodeId) return;
      canvasSelection.current = only.id;
      selectNode(only.id);
    },
    [selectNode],
  );

  // Reconcile external JSON/inspector edits while retaining transient drag positions.
  useEffect(() => {
    const prior = previousDefinition.current;
    previousDefinition.current = workflow.nodes;
    setNodes((current) => {
      const known = new Map(current.map((n) => [n.id, n]));
      const old = new Map(prior.map((n) => [n.id, n]));
      // React Flow deletes what *it* has selected, so its selection follows the
      // app's: the highlighted step. A multi-selection made on the canvas
      // (shift-click, a selection box) around the step last clicked there is
      // the person's own and stays; selecting from anywhere else resets it.
      const keepMulti =
        selectedNodeId !== null &&
        canvasSelection.current === selectedNodeId &&
        current.some((n) => n.selected === true && n.id === selectedNodeId);
      const next = workflow.nodes.map((def) => {
        const existing = known.get(def.id);
        const oldDefinition = old.get(def.id);
        const moved =
          oldDefinition?.position.x !== def.position.x ||
          oldDefinition.position.y !== def.position.y;
        const selected = keepMulti
          ? existing?.selected === true
          : def.id === selectedNodeId;
        return unlessSame(existing, {
          ...existing,
          ...asFlowNode(workflow, def),
          selected,
          id: def.id,
          type: 'orchevia',
          position: moved ? def.position : (existing?.position ?? def.position),
          data: {
            direction: appliedDirection,
            label: stepName(def.id, def),
            kind: def.type,
            kindLabel: stepMeta(def).label,
            detail: nodeDetail(workflow, def),
            // Highlighted exactly when Delete would remove it.
            selected,
            runStatus: overlay[def.id],
            issueSeverity: issues[def.id],
          },
        });
      });
      return unlessSameList(current, next);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    workflow.nodes,
    workflow.edges,
    selectedNodeId,
    overlayResults,
    validation,
    appliedDirection,
    readOnly,
    language,
  ]);
  // Apart from the steps: the pointer over a step changes only connections.
  useEffect(() => {
    setEdges((current) => {
      const known = new Map(current.map((e) => [e.id, e]));
      return unlessSameList(
        current,
        toFlowEdges(workflow, selectedEdgeId, connectedEdgeIds).map((edge) =>
          unlessSame(known.get(edge.id), edge),
        ),
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflow.nodes, workflow.edges, selectedEdgeId, connectedEdgeIds, language]);

  const revalidate = useCallback(
    (updated: Workflow) => {
      void getBackend()
        .validateWorkflow(updated)
        .then((issues) => {
          const state = useAppStore.getState();
          if (
            state.activeWorkflowId === updated.id &&
            state.overlayRunId === null &&
            state.workflows.find((w) => w.id === updated.id)?.definition === updated
          )
            setValidation(issues);
        })
        .catch(() => {});
    },
    [setValidation],
  );

  // Open with the current setup status (shown quietly in the toolbar); edits
  // revalidate as they happen.
  const validatedOnOpen = useRef<string | null>(null);
  useEffect(() => {
    if (readOnly || validatedOnOpen.current === workflow.id) return;
    validatedOnOpen.current = workflow.id;
    revalidate(workflow);
  }, [readOnly, revalidate, workflow]);

  const enterStep = useStable((_: unknown, node: Node) => setHoveredNodeId(node.id));
  const leaveStep = useStable(() => setHoveredNodeId(null));
  const clickStep = useStable((event: ReactMouseEvent, node: Node) => {
    canvasSelection.current = node.id;
    selectNode(node.id);
    if (!(event.target instanceof Element && event.target.closest('.react-flow__handle')))
      compact?.show('details');
  });
  const clickEdge = useStable((_: unknown, edge: Edge) => {
    selectEdge(edge.id);
    if (!readOnly) compact?.show('details');
  });
  const placeSteps = (positions: ReadonlyMap<string, XYPosition>): void => {
    updateActiveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((n) => {
        const position = positions.get(n.id);
        return position ? { ...n, position: { ...position } } : n;
      }),
    });
  };
  const dragging = useRef(false);
  // Where the arrow keys brought steps. It is saved when the key is let go, so
  // that a long press is one change to undo.
  const movedByKeys = useRef(new Map<string, XYPosition>());
  const noteMoves = (changes: readonly NodeChange<Node>[]): void => {
    const moves = changes.filter((change) => change.type === 'position');
    if (moves.length === 0) return;
    const byPointer = dragging.current;
    dragging.current = moves.some((move) => move.dragging === true);
    // `onNodeDragStop` saves what a pointer moved.
    if (byPointer || dragging.current) return;
    for (const { id, position } of moves)
      if (position) movedByKeys.current.set(id, position);
  };
  const saveKeyMoves = (): void => {
    if (movedByKeys.current.size === 0) return;
    const positions = movedByKeys.current;
    movedByKeys.current = new Map();
    if (canMove) placeSteps(positions);
  };

  const onConnect = useCallback(
    (connection: Connection) => {
      if (readOnly) return;
      const source = connection.source;
      const target = connection.target;
      if (source === '' || target === '') return;
      // Drop duplicates and lines the new connection bypasses (inserting a
      // node between two linked nodes removes the old direct line).
      const smart = bypassedEdgeIds(workflow.edges, source, target);
      if (smart.dropNew) return;
      // Condition outputs need true/false labels: auto-assign them so a fresh
      // branch validates immediately (first edge → true, second → false).
      // Click the edge afterwards to swap or clear the label.
      let label: string | undefined;
      const sourceNode = workflow.nodes.find((n) => n.id === source);
      if (sourceNode?.type === 'condition') {
        const outs = workflow.edges.filter((e) => e.source === source);
        label = nextBranchLabel(outs.map((e) => e.label));
      }
      const edge: Edge = {
        id: newId('edge'),
        source,
        target,
        ...(label === undefined ? {} : { label }),
      };
      const removed = new Set(smart.removeIds);
      setEdges((current) => [...current.filter((e) => !removed.has(e.id)), edge]);
      const updated: Workflow = {
        ...workflow,
        edges: [
          ...workflow.edges.filter((e) => !removed.has(e.id)),
          {
            id: edge.id,
            source: edge.source,
            target: edge.target,
            ...(label === undefined ? {} : { label }),
          },
        ],
      };
      updateActiveWorkflow(updated);
      revalidate(updated);
    },
    [workflow, updateActiveWorkflow, setEdges, revalidate, readOnly],
  );

  /** The middle of what is in view, for a step that stands on its own. */
  const middle = useCallback((): { x: number; y: number } => {
    const rect = wrapRef.current?.getBoundingClientRect();
    const cascade = (nodes.length % 5) * (narrow ? 10 : 24);
    if (flowInstance.current === null || rect === undefined)
      return { x: 260 + cascade, y: 120 + cascade };
    const point = flowInstance.current.screenToFlowPosition({
      x: rect.left + rect.width / 2 + cascade,
      y: rect.top + rect.height / 2 + cascade,
    });
    // React Flow positions the top left, not the middle of the step.
    return { x: point.x - 110, y: point.y - 45 };
  }, [nodes.length, narrow]);

  /** Move the view only when the step is not in it. */
  const bringIntoView = useCallback((position: { x: number; y: number }) => {
    const flow = flowInstance.current;
    const rect = wrapRef.current?.getBoundingClientRect();
    if (flow === null || rect === undefined) return;
    const { x, y, zoom } = flow.getViewport();
    const left = position.x * zoom + x;
    const top = position.y * zoom + y;
    const above = (toolbarRef.current?.getBoundingClientRect().height ?? 0) + 24;
    if (
      left < 16 ||
      top < above ||
      left + 230 * zoom > rect.width - 16 ||
      top + 130 * zoom > rect.height - 16
    ) {
      byPerson.current = false;
      void flow.setCenter(position.x + 110, position.y + 60, { zoom, duration: 200 });
    }
  }, []);

  const addStep = useCallback(
    (step: NewStep, place: StepPlace | null) => {
      const inserted = insertStep(
        workflow,
        stepInYourWords(step),
        place,
        middle(),
        appliedDirection === 'horizontal',
      );
      const added = { ...inserted, workflow: withDraftInputs(inserted.workflow) };
      setPicker(null);
      setToolsOpen(false);
      updateActiveWorkflow(added.workflow);
      selectNode(added.id);
      revalidate(added.workflow);
      const node = added.workflow.nodes.find((n) => n.id === added.id);
      if (node !== undefined) bringIntoView(node.position);
      // On a phone the step is filled in on its own page.
      compact?.show('details');
    },
    [
      workflow,
      middle,
      appliedDirection,
      updateActiveWorkflow,
      selectNode,
      revalidate,
      bringIntoView,
      compact,
    ],
  );
  const addAfter = useCallback((nodeId: string) => setPicker({ nodeId }), []);

  const arrangeNodes = useCallback(() => {
    const positions = arrangeWorkflowPositions(workflow.nodes, workflow.edges, {
      direction: layoutDirection,
      sizes: Object.fromEntries(
        nodes.map((n) => [
          n.id,
          { width: n.measured?.width ?? 240, height: n.measured?.height ?? 100 },
        ]),
      ),
    });
    // Arrange replaces any earlier pan/zoom with a fit to the new layout.
    // Forget the old view now, even if we switch workflows mid-animation.
    byPerson.current = false;
    touched.current = false;
    writeWorkflowViewport(workflow.id, null);
    needsFit.current = true;
    setAppliedDirection(layoutDirection);
    setNodes((current) =>
      current.map((n) => ({
        ...n,
        position: positions[n.id] ?? n.position,
        data: { ...n.data, direction: layoutDirection },
      })),
    );
    if (
      workflow.nodes.some(({ id, position }) => {
        const next = positions[id];
        return next && (next.x !== position.x || next.y !== position.y);
      })
    ) {
      updateActiveWorkflow({
        ...workflow,
        nodes: workflow.nodes.map((n) => ({
          ...n,
          position: positions[n.id] ?? { ...n.position },
        })),
      });
    }
    // Positions don't affect validation, but re-fit so the result is visible.
  }, [workflow, nodes, layoutDirection, setNodes, updateActiveWorkflow]);
  // Arrange always fits the full graph after the final node synchronization.
  useEffect(() => {
    if (!needsFit.current) return;
    if (fitFrame.current !== null) cancelAnimationFrame(fitFrame.current);
    fitFrame.current = requestAnimationFrame(() => {
      fitFrame.current = null;
      if (nodes.length === 0) {
        needsFit.current = false;
        return;
      }
      void flowInstance.current
        ?.fitView({ padding: fitPadding, maxZoom: 1, duration: 200 })
        .then((fitted) => {
          if (fitted) needsFit.current = false;
        });
    });
  }, [nodes, fitPadding]);
  useEffect(
    () => () => {
      if (fitFrame.current !== null) cancelAnimationFrame(fitFrame.current);
    },
    [],
  );

  const duplicateSelected = useCallback(() => {
    const def = workflow.nodes.find((n) => n.id === selectedNodeId);
    if (def === undefined || def.type === 'start') return;
    const id = newId('node');
    const copy: WorkflowNode = {
      ...def,
      id,
      position: { x: def.position.x + 40, y: def.position.y + 40 },
      label: copiedStepLabel(
        def.label ?? stepMeta(def).label,
        workflow.nodes.map((n) => n.label ?? stepMeta(n).label),
      ),
      config: JSON.parse(JSON.stringify(def.config)) as WorkflowNode['config'],
    };
    const updated: Workflow = { ...workflow, nodes: [...workflow.nodes, copy] };
    setNodes((current) => [
      ...current.map((n) => (n.selected === true ? { ...n, selected: false } : n)),
      {
        id,
        type: 'orchevia',
        selected: true,
        position: { ...copy.position },
        data: {
          label: copy.label ?? '',
          kind: copy.type,
          kindLabel: stepMeta(copy).label,
          detail: nodeDetail(workflow, copy),
          selected: true,
        },
      },
    ]);
    updateActiveWorkflow(updated);
    selectNode(id);
    revalidate(updated);
  }, [workflow, selectedNodeId, setNodes, updateActiveWorkflow, selectNode, revalidate]);

  const selectedKind = workflow.nodes.find(({ id }) => id === selectedNodeId)?.type;
  const tools = (
    <fieldset
      disabled={readOnly}
      className={narrow ? 'workflow-tools-grid' : 'canvas-toolbar'}
      ref={toolbarRef}
      style={{ border: 0, margin: 0 }}
      aria-label="Workflow tools"
    >
      {!narrow && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setPicker({ nodeId: selectedNodeId, edgeId: selectedEdgeId })}
        >
          + Add a step
        </button>
      )}
      <button
        className="tool-chip"
        onClick={() => {
          duplicateSelected();
          closeTools();
        }}
        disabled={selectedNodeId === null || selectedKind === 'start'}
        title={
          selectedKind === 'start'
            ? 'A workflow has one Start, so it cannot be copied'
            : 'Make a copy of the selected step'
        }
      >
        ⧉ Duplicate
      </button>
      <select
        aria-label="Arrange direction"
        className="select"
        style={{ width: 'auto' }}
        value={layoutDirection}
        onChange={(e) =>
          setLayoutDirection(e.target.value === 'horizontal' ? 'horizontal' : 'vertical')
        }
      >
        <option value="vertical">Top to bottom</option>
        <option value="horizontal">Left to right</option>
      </select>
      <button
        className="tool-chip"
        onClick={() => {
          arrangeNodes();
          closeTools();
        }}
        disabled={workflow.nodes.length === 0}
        title="Put all steps in order, along their connections"
      >
        ⤢ Arrange
      </button>
      {!narrow && !readOnly && <SetupStatus workflow={workflow} issues={validation} />}
      {!narrow && workflow.nodes.length <= 3 && (
        <span className="field-hint" style={{ alignSelf: 'center' }}>
          Click a step or a line to change it, Del removes it. Drag from the dot of a step
          to connect it somewhere else.
        </span>
      )}
    </fieldset>
  );

  return (
    <div
      className="canvas-wrap"
      data-help={shownPart === 'map' ? 'workflow-steps' : undefined}
      ref={wrapRef}
      onFocusCapture={(event) => {
        // React Flow focuses its outer node wrapper, outside our custom node.
        const node = event.target.closest<HTMLElement>('.react-flow__node');
        setFocusedNodeId(node?.dataset.id ?? null);
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        const node =
          next instanceof Element && event.currentTarget.contains(next)
            ? next.closest<HTMLElement>('.react-flow__node')
            : null;
        setFocusedNodeId(node?.dataset.id ?? null);
      }}
    >
      {wide !== undefined && (
        <div className="view-switch">
          <Segmented<WorkflowLook>
            label="Workflow view"
            size="small"
            value={wide.look}
            onChange={wide.show}
            options={[
              { value: 'steps', label: 'Steps', title: 'Read the workflow as a plan' },
              { value: 'map', label: 'Map', title: 'See how the steps are connected' },
            ]}
          />
        </div>
      )}
      {asSteps && (
        <PlanView
          workflow={workflow}
          readOnly={readOnly}
          statuses={overlay}
          issues={ownIssues}
          selectedId={selectedNodeId}
          onSelect={(id) => {
            selectNode(id);
            compact?.show('details');
          }}
          onAdd={setPicker}
          onChange={(changed, select) => {
            updateActiveWorkflow(changed);
            selectNode(select);
            revalidate(changed);
          }}
          onMap={(id) => {
            selectNode(id);
            compact?.show('map');
            wide?.show('map');
            void flowInstance.current?.fitView(focusOptions(id));
          }}
        />
      )}
      {asSteps && !narrow && !readOnly && (
        <div className="plan-status">
          <SetupStatus workflow={workflow} issues={validation} />
        </div>
      )}
      {!narrow
        ? !asSteps && tools
        : !readOnly && (
            <div className="compact-tools">
              <button
                className="btn compact-more"
                aria-label="Workflow tools"
                aria-haspopup="dialog"
                onClick={() => setToolsOpen(true)}
              >
                <Icon name="settings" size={16} /> Tools
              </button>
              <button
                className="btn btn-primary compact-add"
                aria-label="Add a step"
                aria-haspopup="dialog"
                onClick={() => setPicker({ nodeId: selectedNodeId })}
              >
                <Icon name="plus" size={16} /> Add
              </button>
              <SetupStatus
                workflow={workflow}
                issues={validation}
                onShowNode={() => compact.show('details')}
              />
              {toolsOpen && (
                <Modal
                  label="Workflow tools"
                  maxWidth={460}
                  onClose={closeTools}
                  onBackdrop={closeTools}
                >
                  <h2 className="modal-title">Workflow tools</h2>
                  <div className="modal-body">{tools}</div>
                </Modal>
              )}
            </div>
          )}
      {picker !== null && (
        <StepPicker
          workflow={workflow}
          start={picker}
          profileId={usualProfile(profiles)}
          onAdd={addStep}
          onClose={() => setPicker(null)}
        />
      )}
      <Routes.Provider value={routes}>
        <AddAfter.Provider value={readOnly || narrow ? null : addAfter}>
          <ReactFlow
            key={narrow ? 'compact' : 'wide'}
            ariaLabelConfig={ariaLabels}
            inert={asSteps || compact?.panel === 'details'}
            nodes={nodes}
            edges={edges}
            onInit={(instance) => {
              flowInstance.current = instance;
            }}
            onMoveStart={(event) => {
              // Only a person's move has an event.
              if (event !== null) markTouched();
            }}
            onMoveEnd={(_, viewport) => {
              // Remember this editable workflow's pan/zoom under its own stable
              // id. Snapshots never persist, and the closure id can never leak
              // one workflow's viewport into another. A picture that nobody moved
              // is not remembered: it fits anew into the room that there is then.
              if (!readOnly && !narrow && byPerson.current)
                writeWorkflowViewport(workflow.id, { ...viewport });
              byPerson.current = false;
            }}
            onNodeMouseEnter={enterStep}
            onNodeMouseLeave={leaveStep}
            onNodesChange={(changes) => {
              if (!readOnly) noteMoves(changes);
              onNodesChange(
                readOnly
                  ? changes.filter((c) => c.type === 'dimensions' || c.type === 'select')
                  : changes,
              );
            }}
            onKeyUp={(event) => {
              if (event.key.startsWith('Arrow')) saveKeyMoves();
            }}
            onBlur={saveKeyMoves}
            onEdgesChange={(changes) =>
              onEdgesChange(
                readOnly ? changes.filter((c) => c.type === 'select') : changes,
              )
            }
            onConnect={onConnect}
            onNodeClick={clickStep}
            onSelectionChange={onSelectionChange}
            onEdgeClick={clickEdge}
            onPaneClick={() => {
              selectNode(null);
            }}
            // Steps go as in the steps view: what led to them leads on, and
            // more than the chosen ones goes only after a question.
            onBeforeDelete={async ({ nodes: chosen, edges: doomedEdges }) => {
              // React Flow listens on the document, including inside our dialogs.
              if (readOnly || document.querySelector('[aria-modal="true"]')) return false;
              // Selecting every End (or Start) at once keeps one, with its edges
              // unless they were selected too.
              const doomed = new Set(chosen.map((n) => n.id));
              const spared = sparedAnchors(workflow, doomed);
              const ids = [...doomed].filter((id) => !spared.has(id));
              if (ids.length === 0)
                return {
                  nodes: [],
                  edges: doomedEdges.filter(
                    (e) =>
                      e.selected === true ||
                      (!spared.has(e.source) && !spared.has(e.target)),
                  ),
                };
              const deletion = await askToDelete(
                now,
                ids,
                new Set(
                  doomedEdges
                    .filter((e) => !doomed.has(e.source) && !doomed.has(e.target))
                    .map((e) => e.id),
                ),
              );
              if (deletion === null) return false;
              const { workflow: updated, gone } = deletion;
              updateActiveWorkflow(updated);
              revalidate(updated);
              if (selectedNodeId !== null && gone.has(selectedNodeId)) selectNode(null);
              // Never leave a highlight pointing at a deleted node.
              const still = (id: string | null): string | null =>
                id !== null && gone.has(id) ? null : id;
              setHoveredNodeId(still);
              setFocusedNodeId(still);
              return false;
            }}
            // Only connections come here.
            onDelete={({ edges: deleted }) => {
              if (readOnly) return;
              const updated = removeFromWorkflow(
                workflow,
                new Set(),
                new Set(deleted.map((e) => e.id)),
              );
              updateActiveWorkflow(updated);
              revalidate(updated);
            }}
            onNodeDragStop={(_, node, movedNodes) => {
              if (!canMove) return;
              placeSteps(
                new Map(
                  (movedNodes.length ? movedNodes : [node]).map((moved) => [
                    moved.id,
                    moved.position,
                  ]),
                ),
              );
            }}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            nodesDraggable={canMove}
            nodesConnectable={!readOnly}
            edgesReconnectable={!readOnly}
            // The steps view deletes by itself, and connects what is left.
            deleteKeyCode={
              readOnly ||
              asSteps ||
              toolsOpen ||
              picker ||
              (compact && compact.panel !== 'map')
                ? null
                : ['Backspace', 'Delete']
            }
            defaultEdgeOptions={edgeOptions}
            connectionRadius={32}
            // Restored viewports arrive synchronously; otherwise the graph opens
            // with a measurement-aware centered fit (empty graphs stay put).
            fitView={savedViewport === null && workflow.nodes.length > 0}
            {...(savedViewport === null ? {} : { defaultViewport: savedViewport })}
            fitViewOptions={
              narrow && focusStep
                ? focusOptions(focusStep.id)
                : { padding: fitPadding, maxZoom: 1, duration: 0 }
            }
            minZoom={VIEWPORT_MIN_ZOOM}
            colorMode="system"
            attributionPosition="bottom-right"
          >
            <Background />
            <Controls
              orientation={narrow ? 'horizontal' : 'vertical'}
              showInteractive={!readOnly && !narrow}
              fitViewOptions={{ padding: fitPadding, maxZoom: 1 }}
              onZoomIn={markTouched}
              onZoomOut={markTouched}
              onFitView={markTouched}
            >
              {narrow ? (
                focusStep && (
                  <ControlButton
                    className="focus-step"
                    aria-label="Focus step"
                    title="Focus selected step or Start"
                    onClick={() =>
                      void flowInstance.current?.fitView(focusOptions(focusStep.id))
                    }
                  >
                    <Icon name="target" size={17} />
                  </ControlButton>
                )
              ) : (
                <ControlButton
                  className="minimap-toggle"
                  aria-label="Minimap"
                  aria-pressed={showMap}
                  title={showMap ? 'Hide minimap' : 'Show minimap'}
                  onClick={() => {
                    writeLocal('orchevia.canvas.minimap', showMap ? 'hidden' : 'visible');
                    setShowMap(!showMap);
                  }}
                >
                  <Icon name="workflows" size={16} />
                </ControlButton>
              )}
              {narrow && !readOnly && (
                <ControlButton
                  className="move-steps"
                  aria-label="Move steps"
                  aria-pressed={moving}
                  title={moving ? 'Finish moving steps' : 'Drag steps to reposition them'}
                  onClick={() => setMoving(!moving)}
                >
                  {moving ? 'Done' : 'Move'}
                </ControlButton>
              )}
            </Controls>
            {!narrow && showMap && (
              <MiniMap
                pannable
                zoomable
                style={compactMap ? COMPACT_MAP_SIZE : MAP_SIZE}
              />
            )}
          </ReactFlow>
        </AddAfter.Provider>
      </Routes.Provider>
    </div>
  );
}
