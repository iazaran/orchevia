import { createContext, memo, useContext, useEffect, useRef } from 'react';
import {
  Handle,
  Position as FlowPosition,
  useUpdateNodeInternals,
  type NodeProps,
} from '@xyflow/react';
import { statusWords } from '../lib/run-status';
import { KIND_ICONS } from '../lib/node-icons';
import { useLanguage } from '../lib/language';
import { Icon } from './Icon';
import { NODE_KIND_META, type NodeKind } from '../lib/workflow';

export interface CanvasNodeData extends Record<string, unknown> {
  direction?: 'vertical' | 'horizontal';
  label: string;
  kind: NodeKind;
  /** What the step is called, where that says more than its kind. */
  kindLabel?: string;
  detail?: string | undefined;
  selected: boolean;
  /** Latest run status for overlay display (pending/running/succeeded/...). */
  runStatus?: string | undefined;
  /** Validation severity for this node (error/warning). */
  issueSeverity?: 'error' | 'warning' | undefined;
}

/** Opens the picker for a step after this one. Absent where nothing changes. */
export const AddAfter = createContext<((nodeId: string) => void) | null>(null);

function FlowNode({ id, data }: NodeProps): React.JSX.Element {
  const node = data as unknown as CanvasNodeData;
  const addAfter = useContext(AddAfter);
  const meta = NODE_KIND_META[node.kind];
  const measureAgain = useUpdateNodeInternals();
  // Nothing else draws this again when the language changes.
  useLanguage();
  // The connections start and end where the dots are, and a new direction
  // moves those.
  const direction = node.direction ?? 'vertical';
  const measured = useRef(direction);
  useEffect(() => {
    if (measured.current === direction) return;
    measured.current = direction;
    measureAgain(id);
  }, [measureAgain, id, direction]);
  return (
    <div
      className={`orchevia-node${node.selected ? ' selected' : ''}${node.runStatus !== undefined ? ` run-${node.runStatus}` : ''}${node.issueSeverity !== undefined ? ` issue-${node.issueSeverity}` : ''}`}
      style={{ ['--node-accent' as string]: meta.accent }}
    >
      <Handle
        type="target"
        position={node.direction === 'horizontal' ? FlowPosition.Left : FlowPosition.Top}
      />
      <div className="orchevia-node-kind">
        <span className="node-kind-icon" aria-hidden="true">
          {KIND_ICONS[node.kind]}
        </span>
        {node.kindLabel ?? meta.label}
        {node.runStatus !== undefined && (
          <span className={`node-status status-${node.runStatus}`}>
            {statusWords(node.runStatus)}
          </span>
        )}
      </div>
      <div className="orchevia-node-title" dir="auto">
        {node.label}
      </div>
      {node.detail !== undefined && node.detail !== '' && (
        <div className="orchevia-node-detail" title={node.detail}>
          {node.detail}
        </div>
      )}
      <Handle
        type="source"
        position={
          node.direction === 'horizontal' ? FlowPosition.Right : FlowPosition.Bottom
        }
      />
      {addAfter !== null && node.selected && node.kind !== 'end' && (
        <button
          type="button"
          className={`add-after nodrag nopan${node.kind === 'condition' ? ' is-decision' : ''}${node.direction === 'horizontal' ? ' is-beside' : ''}`}
          aria-label={`Add a step after ${node.label}`}
          title="Add a step here"
          onClick={(event) => {
            event.stopPropagation();
            addAfter(id);
          }}
        >
          <Icon name="plus" size={16} />
        </button>
      )}
    </div>
  );
}

export const OrcheviaFlowNode = memo(FlowNode);
