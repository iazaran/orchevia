import type { Beside, ComparedLine } from '../lib/from-n8n';
import { Icon, type IconName } from './Icon';
import './Examples.css';

const WORDS: Record<ComparedLine['result'], { text: string; icon: IconName }> = {
  same: { text: 'Same', icon: 'checkCircle' },
  different: { text: 'Different', icon: 'eye' },
  untested: { text: 'Not tested', icon: 'clock' },
};

function Line({ line, title }: { line: ComparedLine; title: string }): React.JSX.Element {
  const { result, then, now, why } = line;
  const { text, icon } = WORDS[result];
  return (
    <li>
      <div className="beside-head">
        <strong dir="auto">{title}</strong>
        <span className="trial-verdict" data-verdict={result}>
          <Icon name={icon} size={13} />
          {text}
        </span>
      </div>
      {why !== undefined && why !== '' && <p className="field-hint">{why}</p>}
      {result === 'different' && (
        <div className="trial-pair">
          <div data-side="then">
            <small>n8n</small>
            {then === undefined || then === '' ? (
              <em>Nothing</em>
            ) : (
              <pre dir="auto">{then}</pre>
            )}
          </div>
          <div data-side="now">
            <small>Orchevia</small>
            {now === undefined || now === '' ? (
              <em>Nothing</em>
            ) : (
              <pre dir="auto">{now}</pre>
            )}
          </div>
        </div>
      )}
      {result !== 'different' && then !== undefined && then !== '' && (
        <details>
          <summary>What n8n had</summary>
          <pre className="beside-had" dir="auto">
            {then}
          </pre>
        </details>
      )}
    </li>
  );
}

/** What each step did beside what n8n did, and what both ended with. */
export function BesideN8n({ beside }: { beside: Beside }): React.JSX.Element {
  const { steps, end } = beside;
  return (
    <ol className="trial-changes" aria-label="Compared with n8n, step by step">
      {steps.map((line) => (
        <Line key={line.nodeId} line={line} title={line.name} />
      ))}
      <Line line={end} title="The end result" />
    </ol>
  );
}
