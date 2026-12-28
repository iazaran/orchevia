import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { WorkflowCanvas } from './WorkflowCanvas';
import type { Edge, Node } from '@xyflow/react';

const { flow } = vi.hoisted(() => ({
  flow: {
    current: null as null | {
      nodes: Node[];
      edges: Edge[];
      onNodeMouseEnter?: (event: unknown, node: { id: string }) => void;
      onNodeMouseLeave?: () => void;
      onDelete?: (deleted: { nodes: { id: string }[]; edges: { id: string }[] }) => void;
      onBeforeDelete?: (doomed: {
        nodes: { id: string }[];
        edges: { id: string; source: string; target: string; selected?: boolean }[];
      }) => Promise<boolean | { nodes: { id: string }[]; edges: { id: string }[] }>;
    },
  },
}));

vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  function Flow(props: {
    nodes: Node[];
    edges: Edge[];
    onNodeMouseEnter?: (event: unknown, node: { id: string }) => void;
    onNodeMouseLeave?: () => void;
    onDelete?: (deleted: { nodes: { id: string }[]; edges: { id: string }[] }) => void;
    onBeforeDelete?: (doomed: {
      nodes: { id: string }[];
      edges: { id: string; source: string; target: string; selected?: boolean }[];
    }) => Promise<boolean | { nodes: { id: string }[]; edges: { id: string }[] }>;
  }): React.JSX.Element {
    flow.current = props;
    // React Flow puts keyboard focus on a wrapper outside the custom node.
    return (
      <div>
        {props.nodes.map((node) => (
          <div key={node.id} className="react-flow__node" data-id={node.id} tabIndex={0}>
            <div className="orchevia-node">{node.id}</div>
          </div>
        ))}
      </div>
    );
  }
  return { ...actual, ReactFlow: Flow };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function hoverWorkflow(): ReturnType<typeof createEmptyWorkflow> {
  const wf = createEmptyWorkflow('Hover');
  const start = wf.nodes[0]?.id ?? '';
  const end = wf.nodes[1]?.id ?? '';
  wf.nodes.push({
    id: 'middle',
    type: 'command',
    label: 'Middle',
    position: { x: 200, y: 200 },
    config: { executable: 'echo' },
  });
  wf.edges = [
    { id: 'e-start', source: start, target: 'middle' },
    { id: 'e-end', source: 'middle', target: end },
  ];
  return wf;
}

function edges(): Edge[] {
  const props = flow.current;
  if (!props) throw new Error('canvas props missing');
  return props.edges;
}

it('highlights incoming and outgoing edges on hover and restores on exit', () => {
  useAppStore.setState({
    selectedNodeId: null,
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: vi.fn(),
  });
  render(<WorkflowCanvas workflow={hoverWorkflow()} />);
  expect(edges().filter((e) => e.className === 'edge-connected')).toHaveLength(0);
  act(() => flow.current?.onNodeMouseEnter?.({}, { id: 'middle' }));
  const highlighted = edges().filter((e) => e.className === 'edge-connected');
  expect(highlighted.map((e) => e.id).sort()).toEqual(['e-end', 'e-start']);
  act(() => flow.current?.onNodeMouseLeave?.());
  expect(edges().filter((e) => e.className === 'edge-connected')).toHaveLength(0);
});

it('draws only what changed, so a map with many steps stays quick', () => {
  useAppStore.setState({
    selectedNodeId: null,
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: vi.fn(),
  });
  const wf = hoverWorkflow();
  const { rerender } = render(<WorkflowCanvas workflow={wf} />);
  const before = { ...flow.current };
  const same = (): void => {
    // A new handler would draw every step and connection again.
    expect(flow.current?.onNodeMouseEnter).toBe(before.onNodeMouseEnter);
    expect(flow.current?.onNodeMouseLeave).toBe(before.onNodeMouseLeave);
  };
  const start = wf.nodes[0]?.id ?? '';
  act(() => flow.current?.onNodeMouseEnter?.({}, { id: start }));
  same();
  expect(flow.current?.nodes).toBe(before.nodes);
  const [lit, other] = edges();
  expect(lit?.className).toBe('edge-connected');
  expect(other).toBe(before.edges?.[1]);
  act(() => flow.current?.onNodeMouseLeave?.());

  // Another name for one step leaves the others as they are.
  const named = wf.nodes.map((n) =>
    n.id === 'middle' ? { ...n, label: 'New name' } : n,
  );
  rerender(<WorkflowCanvas workflow={{ ...wf, nodes: named }} />);
  same();
  const at = named.findIndex(({ id }) => id === 'middle');
  expect(flow.current?.nodes[at]?.data).toMatchObject({ label: 'New name' });
  flow.current?.nodes.forEach((node, index) => {
    if (index !== at) expect(node).toBe(before.nodes?.[index]);
  });
});

it('composes the highlight with selection instead of overwriting it', () => {
  const wf = hoverWorkflow();
  useAppStore.setState({
    selectedNodeId: 'middle',
    selectedEdgeId: 'e-start',
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: vi.fn(),
  });
  render(<WorkflowCanvas workflow={wf} />);
  act(() => flow.current?.onNodeMouseEnter?.({}, { id: 'middle' }));
  const start = edges().find((e) => e.id === 'e-start');
  expect(start?.selected).toBe(true);
  expect(start?.className).toBe('edge-connected');
  // The unrelated edge keeps its label and gains no highlight.
  const end = edges().find((e) => e.id === 'e-end');
  expect(end?.label).toBeUndefined();
  expect(end?.className).toBe('edge-connected');
  act(() => flow.current?.onNodeMouseLeave?.());
  expect(edges().find((e) => e.id === 'e-start')?.selected).toBe(true);
  expect(edges().find((e) => e.id === 'e-start')?.className).toBeUndefined();
});

it('clears a stale hover after the hovered node is deleted', async () => {
  const select = vi.fn();
  useAppStore.setState({
    selectedNodeId: null,
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: vi.fn(),
    selectNode: select,
  });
  const wf = hoverWorkflow();
  render(<WorkflowCanvas workflow={wf} />);
  act(() => flow.current?.onNodeMouseEnter?.({}, { id: 'middle' }));
  expect(edges().filter((e) => e.className === 'edge-connected')).toHaveLength(2);
  await act(async () => {
    await flow.current?.onBeforeDelete?.({ nodes: [{ id: 'middle' }], edges: [] });
  });
  expect(edges().filter((e) => e.className === 'edge-connected')).toHaveLength(0);
});

it.each([false, true])(
  'highlights the focused node wrapper in readOnly=%s',
  (readOnly) => {
    useAppStore.setState({
      selectedNodeId: null,
      selectedEdgeId: null,
      validation: [],
      overlayResults: [],
      profiles: [],
      updateActiveWorkflow: vi.fn(),
    });
    const { container } = render(
      <WorkflowCanvas workflow={hoverWorkflow()} readOnly={readOnly} />,
    );
    const wrapper = container.querySelector('.react-flow__node[data-id="middle"]');
    if (!wrapper) throw new Error('node wrapper missing');
    fireEvent.focus(wrapper);
    expect(
      edges()
        .filter((e) => e.className === 'edge-connected')
        .map((e) => e.id)
        .sort(),
    ).toEqual(['e-end', 'e-start']);
    // Pointer exit does not discard a keyboard-focused node's highlight.
    act(() => flow.current?.onNodeMouseLeave?.());
    expect(edges().filter((e) => e.className === 'edge-connected')).toHaveLength(2);
    fireEvent.blur(wrapper);
    expect(edges().filter((e) => e.className === 'edge-connected')).toHaveLength(0);
  },
);

it('keeps the only Start and End and deletes a step with an edge in one update', async () => {
  const update = vi.fn();
  useAppStore.setState({
    selectedNodeId: null,
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  const wf = hoverWorkflow();
  wf.nodes.push({
    id: 'review',
    type: 'agent',
    label: 'Review',
    position: { x: 200, y: 300 },
    config: { prompt: 'Review', contextRefs: ['middle'], contextMaxChars: 4000 },
  });
  wf.edges.push({ id: 'e-review', source: wf.nodes[0]?.id ?? '', target: 'review' });
  render(<WorkflowCanvas workflow={wf} />);
  const deletable = Object.fromEntries(
    (flow.current?.nodes ?? []).map((node) => [node.id, node.deletable]),
  );
  const [start, end] = wf.nodes;
  expect(deletable[start?.id ?? '']).toBe(false);
  expect(deletable[end?.id ?? '']).toBe(false);
  expect(deletable.middle).toBe(true);
  // A step and an unrelated edge selected together both go, and the step
  // that read the deleted one's context forgets it.
  const chosen = { selected: true, source: start?.id ?? '', target: 'review' };
  await act(async () => {
    const flowDeletes = await flow.current?.onBeforeDelete?.({
      nodes: [{ id: 'middle' }],
      edges: [
        { id: 'e-review', ...chosen },
        // A box around the step chooses its connections, too.
        ...wf.edges.slice(0, 2).map((edge) => ({ ...edge, selected: true })),
      ],
    });
    expect(flowDeletes).toBe(false);
  });
  expect(update).toHaveBeenCalledTimes(1);
  const saved = update.mock.calls[0]?.[0] as typeof wf;
  expect(saved.nodes.map((n) => n.id)).not.toContain('middle');
  // What led to the step leads on.
  expect(saved.edges).toEqual([{ id: 'e-start', source: start?.id, target: end?.id }]);
  const review = saved.nodes.find((n) => n.id === 'review');
  expect(review?.config.contextRefs).toBeUndefined();
  expect(review?.config.contextMaxChars).toBeUndefined();
});

it('ignores canvas deletion shortcuts behind a modal workflow picker', async () => {
  render(
    <>
      <WorkflowCanvas
        workflow={hoverWorkflow()}
        compact={{ panel: 'map', show: vi.fn() }}
      />
      <div role="dialog" aria-modal="true" aria-label="Choose workflow" />
    </>,
  );
  expect(
    await flow.current?.onBeforeDelete?.({ nodes: [{ id: 'middle' }], edges: [] }),
  ).toBe(false);
});

it('keeps one End when both Ends are selected for deletion', async () => {
  const update = vi.fn();
  useAppStore.setState({
    selectedNodeId: null,
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  const wf = hoverWorkflow();
  const end = wf.nodes[1];
  if (end === undefined) throw new Error('missing end');
  wf.nodes.push({ ...end, id: 'end-2' });
  render(<WorkflowCanvas workflow={wf} />);
  await act(async () => {
    await flow.current?.onBeforeDelete?.({
      nodes: [{ id: end.id }, { id: 'end-2' }],
      edges: [{ id: 'e-end', source: 'middle', target: end.id, selected: true }],
    });
  });
  const saved = update.mock.calls[0]?.[0] as typeof wf;
  expect(saved.nodes.map(({ id }) => id)).toEqual([wf.nodes[0]?.id, end.id, 'middle']);
  expect(saved.edges).toEqual(wf.edges);
});

it('lets an End go as soon as there is a second one', () => {
  const wf = hoverWorkflow();
  const end = wf.nodes[1];
  if (end === undefined) throw new Error('missing end');
  const { rerender } = render(<WorkflowCanvas workflow={wf} />);
  const canGo = (): (boolean | undefined)[] =>
    (flow.current?.nodes ?? [])
      .filter((node) => node.data.kind === 'end')
      .map(({ deletable }) => deletable);
  expect(canGo()).toEqual([false]);
  rerender(
    <WorkflowCanvas
      workflow={{ ...wf, nodes: [...wf.nodes, { ...end, id: 'end-2' }] }}
    />,
  );
  expect(canGo()).toEqual([true, true]);
  rerender(<WorkflowCanvas workflow={{ ...wf, nodes: [...wf.nodes] }} />);
  expect(canGo()).toEqual([false]);
});

it('deletes only the connection when only that is chosen', async () => {
  const update = vi.fn();
  useAppStore.setState({
    selectedNodeId: null,
    selectedEdgeId: 'e-start',
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  const wf = hoverWorkflow();
  render(<WorkflowCanvas workflow={wf} />);
  const [chosen] = wf.edges;
  if (chosen === undefined) throw new Error('missing connection');
  const edges = [{ ...chosen, selected: true }];
  expect(await flow.current?.onBeforeDelete?.({ nodes: [], edges })).toEqual({
    nodes: [],
    edges,
  });
  act(() => flow.current?.onDelete?.({ nodes: [], edges }));
  const saved = update.mock.calls[0]?.[0] as typeof wf;
  expect(saved.nodes).toEqual(wf.nodes);
  expect(saved.edges.map(({ id }) => id)).toEqual(['e-end']);
});

it('deletes on the map from the workflow that is there after the question', async () => {
  const update = vi.fn();
  useAppStore.setState({
    selectedNodeId: null,
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  const wf = hoverWorkflow();
  const [start, end] = wf.nodes;
  if (start === undefined || end === undefined) throw new Error('missing ends');
  wf.nodes.push({ ...end, id: 'ask', type: 'condition', label: 'Ask' });
  wf.edges = [
    { id: 'a', source: start.id, target: 'ask' },
    { id: 'b', source: 'ask', target: 'middle', label: 'true' },
    { id: 'c', source: 'ask', target: end.id, label: 'false' },
    { id: 'd', source: 'middle', target: end.id },
  ];
  const { rerender } = render(<WorkflowCanvas workflow={wf} />);
  render(<ConfirmHost />);
  const deleted = flow.current?.onBeforeDelete?.({ nodes: [{ id: 'ask' }], edges: [] });
  const asked = await screen.findByRole('alertdialog', { name: 'Delete “Ask”?' });
  rerender(<WorkflowCanvas workflow={{ ...wf, name: 'Changed elsewhere' }} />);
  fireEvent.click(within(asked).getByRole('button', { name: 'Delete' }));
  await act(async () => {
    await deleted;
  });
  const saved = update.mock.calls[0]?.[0] as typeof wf;
  expect(saved.name).toBe('Changed elsewhere');
  expect(saved.nodes.map(({ id }) => id)).toEqual([start.id, end.id]);
});
