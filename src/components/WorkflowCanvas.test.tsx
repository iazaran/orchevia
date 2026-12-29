import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmHost } from './ConfirmDialog';
import { readWorkflowViewport, toFlowEdges, WorkflowCanvas } from './WorkflowCanvas';
import { createEmptyWorkflow, type WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';

const originalUpdate = useAppStore.getState().updateActiveWorkflow;
afterEach(() => {
  vi.unstubAllGlobals();
  useAppStore.setState({ updateActiveWorkflow: originalUpdate });
  localStorage.removeItem('orchevia.canvas.minimap');
  localStorage.removeItem('orchevia.canvasViewport.v1');
});
it('changes arrangement only after Arrange and preserves connections/config', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  // Not in jsdom: the steps are measured again when their dots move.
  vi.stubGlobal(
    'DOMMatrixReadOnly',
    class {
      m22 = 1;
    },
  );
  const wf = createEmptyWorkflow('Layout');
  const update = vi.fn();
  useAppStore.setState({
    selectedNodeId: null,
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  const pan = { x: 18, y: 39, zoom: 0.85 };
  localStorage.setItem(
    'orchevia.canvasViewport.v1',
    JSON.stringify({ [wf.id]: pan, other: pan }),
  );
  const canvas = render(<WorkflowCanvas workflow={wf} />);
  const user = userEvent.setup();
  expect(readWorkflowViewport(wf.id)).toEqual(pan);
  await user.selectOptions(screen.getByLabelText('Arrange direction'), 'horizontal');
  expect(update).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '⤢ Arrange' }));
  expect(update).toHaveBeenCalledTimes(1);
  const changed = update.mock.calls[0]?.[0] as typeof wf;
  expect(readWorkflowViewport(wf.id)).toBeNull();
  expect(readWorkflowViewport('other')).toEqual(pan);
  canvas.rerender(<WorkflowCanvas key={changed.id} workflow={changed} />);
  await user.click(screen.getByRole('button', { name: '⤢ Arrange' }));
  expect(update).toHaveBeenCalledTimes(1);
  expect(changed.edges).toEqual(wf.edges);
  expect(changed.nodes.map((n) => n.config)).toEqual(wf.nodes.map((n) => n.config));
  expect(changed.nodes[1]?.position.x).toBeGreaterThan(changed.nodes[0]?.position.x ?? 0);
  expect(document.querySelectorAll('.react-flow__handle-left')).toHaveLength(2);
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
});

it('opens a workflow in the direction it was arranged in', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const workflow = createEmptyWorkflow('Beside');
  const nodes = workflow.nodes.map((node, index) => ({
    ...node,
    position: { x: index * 340, y: 60 },
  }));
  render(<WorkflowCanvas workflow={{ ...workflow, nodes }} />);
  expect(screen.getByLabelText('Arrange direction')).toHaveValue('horizontal');
  expect(document.querySelectorAll('.react-flow__handle-left')).toHaveLength(2);
});

it('pans over compact steps until Move is enabled and keeps snapshots locked', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const workflow = createEmptyWorkflow('Phone');
  const compact = { panel: 'map' as const, show: vi.fn() };
  const update = vi.fn();
  useAppStore.setState({ updateActiveWorkflow: update });
  const view = render(<WorkflowCanvas workflow={workflow} compact={compact} />);
  const node = (): Element | null => view.container.querySelector('.react-flow__node');
  expect(node()).toBeInTheDocument();
  expect(node()).not.toHaveClass('draggable');
  const user = userEvent.setup();
  const move = screen.getByRole('button', { name: 'Move steps' });
  await user.click(move);
  expect(node()).toHaveClass('draggable');
  expect(move).toHaveAttribute('aria-pressed', 'true');
  await user.click(move);
  expect(node()).not.toHaveClass('draggable');
  expect(update).not.toHaveBeenCalled();
  view.rerender(<WorkflowCanvas workflow={workflow} compact={compact} readOnly />);
  expect(screen.queryByRole('button', { name: 'Move steps' })).toBeNull();
  expect(node()).not.toHaveClass('draggable');
});

it('saves a step that the arrow keys moved, as one change for a long press', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const workflow = createEmptyWorkflow('Keys');
  const [first, second] = workflow.nodes as [WorkflowNode, WorkflowNode];
  const update = vi.fn();
  useAppStore.setState({ updateActiveWorkflow: update, selectedNodeId: first.id });
  render(<WorkflowCanvas workflow={workflow} />);
  const step = document.querySelector<HTMLElement>(`[data-id="${first.id}"]`);
  if (step === null) throw new Error('no step');
  act(() => step.focus());
  for (let press = 0; press < 4; press += 1)
    fireEvent.keyDown(step, { key: 'ArrowRight' });
  expect(update).not.toHaveBeenCalled();
  fireEvent.keyUp(step, { key: 'ArrowRight' });
  expect(update).toHaveBeenCalledTimes(1);
  const { x, y } = first.position;
  const moved = update.mock.calls[0]?.[0] as typeof workflow;
  expect(moved.nodes.map((node) => node.position)).toEqual([
    { x: x + 20, y },
    second.position,
  ]);
  expect(moved.edges).toEqual(workflow.edges);
  // Leaving the step with the key still down keeps the move too.
  fireEvent.keyDown(step, { key: 'ArrowDown' });
  act(() => step.blur());
  expect(update).toHaveBeenCalledTimes(2);
  fireEvent.keyUp(step, { key: 'ArrowDown' });
  expect(update).toHaveBeenCalledTimes(2);
});

it('disables graph mutations while inspecting a run snapshot', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  render(<WorkflowCanvas workflow={createEmptyWorkflow('Snapshot')} readOnly />);
  expect(screen.getByRole('button', { name: '⤢ Arrange' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '+ Add a step' })).toBeDisabled();
  expect(screen.getByLabelText('Arrange direction')).toBeDisabled();
});

it('synchronizes added, removed and repositioned nodes from JSON edits', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const wf = createEmptyWorkflow('External edit');
  const { rerender, container } = render(<WorkflowCanvas workflow={wf} />);
  const next = structuredClone(wf);
  next.nodes.push({
    id: 'added',
    type: 'command',
    label: 'Added by JSON',
    position: { x: 300, y: 400 },
    config: { executable: 'echo', args: ['hello'] },
  });
  next.nodes = next.nodes.filter((n) => n.type !== 'end');
  if (next.nodes[0]) next.nodes[0].position = { x: 100, y: 200 };
  rerender(<WorkflowCanvas workflow={next} />);
  expect(await screen.findByText('Added by JSON')).toBeInTheDocument();
  expect(screen.queryByText('End')).toBeNull();
  expect(container.querySelector(`[data-id="${wf.nodes[0]?.id ?? ''}"]`)).toHaveStyle({
    transform: 'translate(100px,200px)',
  });
});

it('selects a duplicated step for React Flow too, so Delete removes the copy', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const wf = createEmptyWorkflow('Duplicate then delete');
  wf.nodes.push({
    id: 'a',
    type: 'command',
    label: 'Original',
    position: { x: 100, y: 300 },
    config: { executable: 'echo' },
  });
  const update = vi.fn();
  useAppStore.setState({
    selectedNodeId: 'a',
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  const { container, rerender } = render(<WorkflowCanvas workflow={wf} />);
  expect(container.querySelector('[data-id="a"]')).toHaveClass('selected');
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Duplicate/ }));
  const duplicated = update.mock.calls.at(-1)?.[0] as typeof wf;
  const copy = duplicated.nodes.find((n) => n.label === 'Original copy');
  expect(copy).toBeDefined();
  // The store saves the copy, as the app does.
  rerender(<WorkflowCanvas workflow={duplicated} />);
  expect(useAppStore.getState().selectedNodeId).toBe(copy?.id);
  expect(container.querySelector('[data-id="a"]')).not.toHaveClass('selected');
  expect(container.querySelector(`[data-id="${copy?.id ?? ''}"]`)).toHaveClass(
    'selected',
  );
});

it('makes no second Start', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const wf = createEmptyWorkflow('One start');
  useAppStore.setState({
    selectedNodeId: wf.nodes[0]?.id ?? '',
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
  });
  render(<WorkflowCanvas workflow={wf} />);
  expect(screen.getByRole('button', { name: /Duplicate/ })).toBeDisabled();
  act(() => useAppStore.setState({ selectedNodeId: wf.nodes[1]?.id ?? '' }));
  expect(screen.getByRole('button', { name: /Duplicate/ })).toBeEnabled();
});

it('can shrink and hide the minimap on small canvases without editing a snapshot', async () => {
  let measure: (() => void) | undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(el: Element): void {
        if (el.classList.contains('canvas-wrap')) measure = this.callback;
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const update = vi.fn();
  useAppStore.setState({ updateActiveWorkflow: update });
  const wf = createEmptyWorkflow('Small');
  const user = userEvent.setup();
  const first = render(<WorkflowCanvas workflow={wf} readOnly />);
  const toggle = screen.getByRole('button', { name: 'Minimap' });
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(first.container.querySelector('.react-flow__minimap-svg')).toHaveAttribute(
    'width',
    '120',
  );
  const wrapper = first.container.querySelector('.canvas-wrap');
  if (!wrapper || !measure) throw new Error('Expected canvas resize observer');
  for (const [width, height, expected] of [
    [720, 610, 200],
    [719, 610, 120],
    [960, 660, 200],
    [960, 609, 120],
  ] as const) {
    Object.defineProperties(wrapper, {
      clientWidth: { value: width, configurable: true },
      clientHeight: { value: height, configurable: true },
    });
    act(() => measure?.());
    expect(first.container.querySelector('.react-flow__minimap-svg')).toHaveAttribute(
      'width',
      String(expected),
    );
  }
  await user.click(toggle);
  expect(first.container.querySelector('.react-flow__minimap')).toBeNull();
  first.unmount();
  render(<WorkflowCanvas workflow={wf} />);
  expect(screen.getByRole('button', { name: 'Minimap' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await user.click(screen.getByRole('button', { name: 'Minimap' }));
  expect(update).not.toHaveBeenCalled();
});

it('marks steps with problems while editing, not in a read-only version', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const workflow = createEmptyWorkflow('Marks');
  const nodeId = workflow.nodes[0]?.id ?? '';
  useAppStore.setState({
    validation: [{ code: 'x', severity: 'error', message: 'Broken', nodeId }],
  });
  const marks = (readOnly: boolean): number => {
    const view = render(<WorkflowCanvas workflow={workflow} readOnly={readOnly} />);
    const count = view.container.querySelectorAll('.issue-error').length;
    view.unmount();
    return count;
  };
  expect(marks(true)).toBe(0);
  expect(marks(false)).toBe(1);
  useAppStore.setState({ validation: [] });
});

it('closes the gap when Delete takes a step out of the steps view or the map', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const wf = createEmptyWorkflow('Steps');
  const [start, end] = wf.nodes;
  const step = (id: string, y: number): (typeof wf.nodes)[number] => ({
    id,
    type: 'command',
    label: id,
    position: { x: 100, y },
    config: { executable: 'echo' },
  });
  wf.nodes.push(step('A', 200), step('B', 300));
  wf.edges = [
    { id: '1', source: start?.id ?? '', target: 'A' },
    { id: '2', source: 'A', target: 'B' },
    { id: '3', source: 'B', target: end?.id ?? '' },
  ];
  const update = vi.fn();
  useAppStore.setState({
    selectedNodeId: 'A',
    selectedEdgeId: null,
    validation: [{ code: 'x', severity: 'error', message: 'Broken', nodeId: 'A' }],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  const wide = { look: 'steps' as const, show: vi.fn() };
  const { rerender } = render(<WorkflowCanvas workflow={wf} wide={wide} />);
  const plan = (): HTMLElement => screen.getByRole('group', { name: 'Workflow steps' });
  expect(within(plan()).getByText('Broken')).toBeInTheDocument();
  await userEvent.setup().keyboard('{Delete}');
  expect(update).toHaveBeenCalledTimes(1);
  const after = update.mock.calls[0]?.[0] as typeof wf;
  expect(after.edges.map(({ source, target }) => `${source} > ${target}`)).toEqual([
    `${start?.id ?? ''} > B`,
    `B > ${end?.id ?? ''}`,
  ]);
  // On the map the same key does the same.
  update.mockClear();
  rerender(<WorkflowCanvas workflow={wf} wide={{ ...wide, look: 'map' }} />);
  for (const key of ['Delete', 'Backspace']) {
    act(() => useAppStore.setState({ selectedNodeId: 'A' }));
    await userEvent.setup().keyboard(`{${key}}`);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[0]).toEqual(after);
    expect(useAppStore.getState().selectedNodeId).toBeNull();
    update.mockClear();
  }
  // An older version or a run is not judged by the steps of today.
  rerender(<WorkflowCanvas workflow={wf} wide={wide} readOnly />);
  expect(within(plan()).queryByText('Broken')).toBeNull();
  useAppStore.setState({ validation: [], selectedNodeId: null });
});

it('asks on the map as in the steps view before more than the chosen step goes', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const wf = createEmptyWorkflow('Letter');
  const [start, end] = wf.nodes;
  const at = { x: 100, y: 200 };
  wf.nodes.push(
    { id: 'Write', type: 'agent', label: 'Write', position: at, config: {} },
    { id: 'Good?', type: 'condition', label: 'Good?', position: at, config: {} },
    { id: 'Send', type: 'command', label: 'Send', position: at, config: {} },
    { id: 'Note', type: 'command', label: 'Note', position: at, config: {} },
  );
  wf.edges = [
    { id: '1', source: start?.id ?? '', target: 'Write' },
    { id: '2', source: 'Write', target: 'Good?' },
    { id: '3', source: 'Good?', target: 'Send', label: 'true' },
    { id: '4', source: 'Good?', target: 'Note', label: 'false' },
    { id: '5', source: 'Note', target: 'Write' },
    { id: '6', source: 'Send', target: end?.id ?? '' },
  ];
  const update = vi.fn();
  useAppStore.setState({
    selectedNodeId: 'Good?',
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  render(
    <>
      <WorkflowCanvas workflow={wf} wide={{ look: 'map', show: vi.fn() }} />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  await user.keyboard('{Delete}');
  let asked = await screen.findByRole('alertdialog', { name: 'Delete “Good?”?' });
  expect(asked).toHaveTextContent('The way back to “Write” goes too.');
  expect(asked).toHaveTextContent('One more step goes too');
  expect(asked).toHaveTextContent('Note');
  await user.click(within(asked).getByRole('button', { name: 'Cancel' }));
  expect(update).not.toHaveBeenCalled();
  await user.keyboard('{Delete}');
  asked = await screen.findByRole('alertdialog', { name: 'Delete “Good?”?' });
  await user.click(within(asked).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  const after = update.mock.calls[0]?.[0] as typeof wf;
  expect(after.nodes.map(({ id }) => id)).toEqual([start?.id, end?.id, 'Write', 'Send']);
  expect(after.edges.map(({ source, target }) => `${source} > ${target}`)).toEqual([
    `${start?.id ?? ''} > Write`,
    'Write > Send',
    `Send > ${end?.id ?? ''}`,
  ]);
  useAppStore.setState({ selectedNodeId: null });
});

it('adds a step that runs a workflow, and names the chosen one on the step', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const wf = createEmptyWorkflow('Top');
  wf.nodes.push({
    id: 'run',
    type: 'workflow',
    label: 'Each',
    position: { x: 0, y: 200 },
    config: { workflowId: 'leaf', forEach: '{{input.list}}' },
  });
  const update = vi.fn();
  useAppStore.setState({
    workflows: [
      {
        id: 'leaf',
        name: 'Leaf',
        definition: createEmptyWorkflow('Leaf'),
        createdAt: '',
        updatedAt: '',
      },
    ],
    selectedNodeId: null,
    selectedEdgeId: null,
    validation: [],
    overlayResults: [],
    profiles: [],
    updateActiveWorkflow: update,
  });
  render(<WorkflowCanvas workflow={wf} />);
  expect(screen.getByText('Leaf · for each item')).toBeInTheDocument();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '+ Add a step' }));
  await user.click(screen.getByRole('button', { name: /^Run another workflow/ }));
  const changed = update.mock.calls[0]?.[0] as typeof wf;
  expect(changed.nodes.at(-1)).toMatchObject({ type: 'workflow', config: {} });
});

it('names steps and connections for people who hear the map', () => {
  const wf = createEmptyWorkflow('Heard');
  const [start, end] = wf.nodes as [WorkflowNode, WorkflowNode];
  wf.nodes = [
    start,
    {
      id: 'ask',
      type: 'condition',
      label: 'Is it urgent?',
      position: { x: 0, y: 100 },
      config: {},
    },
    { ...end, label: 'Done' },
  ];
  wf.edges = [
    { id: 'a', source: start.id, target: 'ask' },
    { id: 'b', source: 'ask', target: end.id, label: 'true' },
    { id: 'c', source: 'ask', target: end.id, label: 'false' },
    { id: 'd', source: 'ask', target: end.id, label: 'failure' },
  ];
  expect(toFlowEdges(wf, null, null).map((edge) => edge.ariaLabel)).toEqual([
    'From “Start” to “Is it urgent?”',
    'From “Is it urgent?” to “Done”, if yes',
    'From “Is it urgent?” to “Done”, if no',
    'From “Is it urgent?” to “Done”, if it does not work',
  ]);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const { rerender } = render(<WorkflowCanvas workflow={wf} readOnly />);
  const step = document.querySelector('[data-id="ask"]');
  expect(step).toHaveAttribute('aria-label', 'Is it urgent?');
  expect(step).toHaveAttribute('aria-roledescription', 'step');
  expect(screen.getByText('Press Enter to open this step.')).toBeInTheDocument();
  expect(screen.queryByText(/Delete removes it/)).toBeNull();
  // A new name is heard, and so is a new step.
  const renamed = {
    ...wf,
    nodes: [
      ...wf.nodes.map((node) =>
        node.id === 'ask' ? { ...node, label: 'Can it wait?' } : node,
      ),
      { ...end, id: 'new', type: 'agent' as const, label: ' Answer ' },
    ],
  };
  rerender(<WorkflowCanvas workflow={renamed} readOnly />);
  const heard = (id: string): Element | null =>
    document.querySelector(`[data-id="${id}"]`);
  expect(heard('ask')).toHaveAttribute('aria-label', 'Can it wait?');
  expect(heard('new')).toHaveAttribute('aria-label', 'Answer');
  expect(heard('new')).toHaveAttribute('aria-roledescription', 'step');
});
