import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackend, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  firstLine,
  inPlainWords,
  PRACTICE_WORDS,
  proofGroups,
  type Evidence,
  type ProofGroup,
  type ProofLine,
} from '../lib/evidence';
import { shown } from '../lib/language';
import { formatRelative, formatTime } from '../lib/time';
import type { StoredRun, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { OutsideLink } from './OutsideLink';
import { Notice } from './Notice';
import { ShareCopy } from './ShareCopy';
import './RunProof.css';

/** Lines of a group before it asks whether to show the others. */
const FEW = 20;

function Line({ line }: { line: ProofLine }): React.JSX.Element {
  return (
    <li className="proof-line">
      <div className="proof-line-head">
        {line.state !== undefined && (
          <span className={`status-pill ${line.state.pill}`}>{line.state.words}</span>
        )}
        <strong dir="auto" title={line.place}>
          {line.ours === true ? (
            shown(line.title)
          ) : line.url === undefined ? (
            line.title
          ) : (
            <OutsideLink url={line.url}>{line.title}</OutsideLink>
          )}
        </strong>
      </div>
      {(line.about.length > 0 || line.at !== undefined) && (
        <p className="proof-about">
          {line.about.map((part, index) => (
            <span key={index}>
              {index > 0 && ' · '}
              <bdi>{part}</bdi>
            </span>
          ))}
          {line.at !== undefined && (
            <>
              {line.about.length > 0 && ' · '}
              <time dateTime={line.at} title={formatTime(line.at)}>
                {formatRelative(line.at)}
              </time>
            </>
          )}
        </p>
      )}
      {line.notes.map(({ words, quote, tone }, index) => (
        <p key={index} className={tone === 'warn' ? 'proof-note is-warn' : 'proof-note'}>
          {words !== '' && <span>{words}</span>}
          {quote !== undefined && (
            <span className="proof-quote" dir="auto">
              {quote}
            </span>
          )}
        </p>
      ))}
    </li>
  );
}

function Group({ group }: { group: ProofGroup }): React.JSX.Element {
  const [all, setAll] = useState(false);
  const { id, title, hint, lines } = group;
  return (
    <details className={`proof-group is-${id}`}>
      <summary>
        <span>{title}</span> <span className="field-hint">{lines.length}</span>
      </summary>
      {hint !== undefined && <p className="field-hint">{hint}</p>}
      <ul className="proof-lines">
        {(all ? lines : lines.slice(0, FEW)).map((line) => (
          <Line key={line.key} line={line} />
        ))}
      </ul>
      {!all && lines.length > FEW && (
        <button type="button" className="btn" onClick={() => setAll(true)}>
          Show all {lines.length}
        </button>
      )}
    </details>
  );
}

/** When an online service was asked last about something of this run. */
const askedAt = (evidence: Evidence): string | undefined =>
  evidence.about
    .flatMap((one) => one.askedAt ?? [])
    .sort()
    .at(-1);

function LookedAt({ evidence }: { evidence: Evidence }): React.JSX.Element {
  const asked = askedAt(evidence);
  return (
    <p className="proof-looked field-hint">
      <span title={formatTime(evidence.lookedAt)}>
        Compared with the files on the computer: {formatRelative(evidence.lookedAt)}.
      </span>
      {asked !== undefined && (
        <>
          {' '}
          <span title={formatTime(asked)}>
            Compared with GitHub: {formatRelative(asked)}.
          </span>
        </>
      )}
      {evidence.canAsk &&
        (mayRun()
          ? asked === undefined
            ? ' GitHub was not asked yet. “Look for changes” asks it too.'
            : ' “Look for changes” asks GitHub too.'
          : ' This browser may only look, so it cannot ask GitHub.')}
      {evidence.hidden > 0 &&
        (evidence.hidden === 1
          ? ' 1 more file changed. This browser may only see the files that a step named as a result.'
          : ` ${String(evidence.hidden)} more files changed. This browser may only see the files that a step named as a result.`)}
      {evidence.leftOut > 0 && ' There is more than this page shows.'}
    </p>
  );
}

/**
 * What is certain about a run: what was checked, what an AI only says, what
 * people decided and what is still open.
 */
export function RunProof({
  run,
  workflow,
  version,
}: {
  run: StoredRun;
  /** The steps as they were in this run. */
  workflow: Workflow | null;
  /** Look again when this changes. */
  version: string;
}): React.JSX.Element | null {
  const [found, setFound] = useState<Evidence | null>(null);
  const evidence = useMemo(
    () => (found === null ? null : inPlainWords(found, workflow)),
    [found, workflow],
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const offline = useAppStore((s) => s.pairedConnection?.online === false);
  const request = useRef(0);
  const look = useCallback(
    (ask: boolean): void => {
      const mine = ++request.current;
      setBusy(true);
      const backend = getBackend();
      (ask ? backend.lookAtEvidenceAgain(run.id) : backend.runEvidence(run.id))
        .then((next) => {
          if (request.current !== mine) return;
          setFound(next);
          setProblem(null);
        })
        .catch((err: unknown) => {
          if (request.current === mine) setProblem(errorMessage(err));
        })
        .finally(() => {
          if (request.current === mine) setBusy(false);
        });
    },
    [run.id],
  );
  // While a step works, its files change all the time.
  const still = run.status !== 'running';
  useEffect(() => {
    if (!still) return;
    const timer = setTimeout(() => look(false), 0);
    const requests = request;
    return () => {
      clearTimeout(timer);
      // What is still on its way belongs to an older look.
      requests.current++;
    };
  }, [look, still, version]);
  if (!still) return null;
  const groups = evidence === null ? [] : proofGroups(evidence);
  const practice =
    evidence?.practice === undefined ? null : PRACTICE_WORDS[evidence.practice];
  return (
    <section className="tool-card run-proof" aria-label="What is certain">
      <div className="run-proof-head">
        <h3>What is certain</h3>
        {practice !== null && (
          <span className="status-pill status-paused">{practice.label}</span>
        )}
      </div>
      <p className="field-hint">
        What Orchevia itself saw in this run, kept apart from what an AI only says.
      </p>
      {evidence === null ? (
        problem === null && <p className="field-hint">Looking at the run…</p>
      ) : (
        <>
          <p className="run-proof-first" role="status">
            {firstLine(evidence)}
          </p>
          {practice !== null && <p className="run-proof-practice">{practice.hint}</p>}
        </>
      )}
      <div className="run-proof-buttons">
        <button
          type="button"
          className="btn"
          disabled={busy || offline}
          onClick={() => look(evidence?.canAsk === true && mayRun())}
        >
          {busy && evidence !== null ? 'Looking…' : 'Look for changes'}
        </button>
        {evidence !== null && (
          <button type="button" className="btn" onClick={() => setSharing(true)}>
            Prepare a copy to share
          </button>
        )}
      </div>
      {evidence !== null && (
        <>
          <div className="proof-groups">
            {groups.map((group) => (
              <Group key={group.id} group={group} />
            ))}
          </div>
          <LookedAt evidence={evidence} />
          {evidence.askProblem !== undefined && evidence.askProblem !== '' && (
            <Notice inline variant="warn">
              GitHub did not answer the last time: {evidence.askProblem}
            </Notice>
          )}
        </>
      )}
      {problem !== null && (
        <Notice inline variant="error">
          What is certain about this run cannot be shown now: {problem}
        </Notice>
      )}
      {sharing && evidence !== null && (
        <ShareCopy evidence={evidence} onClose={() => setSharing(false)} />
      )}
    </section>
  );
}
