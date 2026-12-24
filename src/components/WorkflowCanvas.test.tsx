import { afterEach, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkflowCanvas } from './WorkflowCanvas';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';

const originalUpdate = useAppStore.getState().updateActiveWorkflow;
afterEach(() => {
  vi.unstubAllGlobals();
  useAppStore.setState({ updateActiveWorkflow: originalUpdate });
  localStorage.removeItem('orchevia.canvas.minimap');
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
  render(<WorkflowCanvas workflow={wf} />);
  const user = userEvent.setup();
  await user.selectOptions(screen.getByLabelText('Arrange direction'), 'horizontal');
  expect(update).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '⤢ Arrange' }));
  expect(update).toHaveBeenCalledTimes(1);
  const changed = update.mock.calls[0]?.[0] as typeof wf;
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
  const compact = { panel: 'graph' as const, show: vi.fn() };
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
