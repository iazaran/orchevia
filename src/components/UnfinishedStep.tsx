import { shellQuote } from '../lib/n8n-shell';
import {
  finished,
  MAX_UNFINISHED,
  missingIn,
  unfinishedProblem,
  waitingCommand,
} from '../lib/unfinished';
import { commandArgv, type NodeConfig, type WorkflowNode } from '../lib/workflow';
import { Notice } from './Notice';
import './UnfinishedStep.css';

/** What is missing in the chosen step, and the way to say that it is done. */
export function UnfinishedStep({
  node,
  onChange,
}: {
  node: WorkflowNode;
  onChange: (config: NodeConfig) => void;
}): React.JSX.Element | null {
  const missing = missingIn(node);
  if (missing === undefined) return null;
  const problem = unfinishedProblem(node);
  const command = waitingCommand(node);
  const { unfinished: _missing, ...rest } = node.config;
  const done = finished(node).config;
  return (
    <Notice inline variant="warn" role="form" className="unfinished-step">
      <strong>This step is not finished</strong>
      <p>A run stops here and does nothing in this step.</p>
      {missing.trim() !== '' && <p dir="auto">{missing.slice(0, MAX_UNFINISHED)}</p>}
      {problem !== null && <p role="alert">{problem}</p>}
      {command !== null && (
        <>
          <p>This is the command. Read it before you use it: it can change your files.</p>
          <pre className="unfinished-command" dir="ltr" tabIndex={0}>
            {commandArgv(done).map(shellQuote).join(' ')}
          </pre>
        </>
      )}
      <div className="row unfinished-actions">
        {node.type !== 'command' && (
          <button type="button" className="btn" onClick={() => onChange(rest)}>
            It is ready
          </button>
        )}
        {command !== null && (
          <button type="button" className="btn" onClick={() => onChange(done)}>
            Use this command
          </button>
        )}
        {node.type === 'command' && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              const { args: _args, ...empty } = rest;
              onChange(empty);
            }}
          >
            {command === null ? 'Write a command here' : 'Write another command'}
          </button>
        )}
      </div>
      <p className="field-hint">
        {node.type === 'command'
          ? 'You can also add another step and delete this one.'
          : 'Fill in this step first. After this, a run does it.'}
      </p>
    </Notice>
  );
}
