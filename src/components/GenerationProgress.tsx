import { useRef, useState, useEffect } from 'react';
import { getBackend } from '../lib/backend';
import type {
  GenerationStage,
  GenerationEvent,
  GenerationControl,
} from '../lib/generation';
import { errorMessage } from '../lib/errors';

const stages: Record<GenerationStage, string> = {
  context: 'Preparing context',
  tools: 'Checking connected apps',
  model: 'Waiting for the AI',
  validating: 'Validating the draft',
  correcting: 'Asking the AI to correct its draft',
};

interface Attempt {
  requestId: string;
  stage: GenerationStage;
  started: number;
  changed: number;
  activity: number;
  output: boolean;
  cancelled: boolean;
  outcome?: 'Cancelled' | 'Failed' | 'Completed';
  durations: Partial<Record<GenerationStage, number>>;
  elapsed: number;
}

function advance(attempt: Attempt, next: GenerationStage, now: number): void {
  const { stage, durations, changed } = attempt;
  durations[stage] = (durations[stage] ?? 0) + now - changed;
  attempt.changed = now;
  attempt.stage = next;
}

interface GenerationHandle {
  control: GenerationControl;
  cancelled: () => boolean;
  finish: (success: boolean) => void;
}

export function useGenerationProgress(): {
  begin: () => GenerationHandle;
  live: Attempt | null;
  history: Attempt[];
  problem: string;
  reset: () => void;
  cancel: () => void;
} {
  const active = useRef<Attempt | null>(null);
  const [live, setLive] = useState<Attempt | null>(null);
  const [history, setHistory] = useState<Attempt[]>([]);
  const [problem, setProblem] = useState('');
  const stop = (attempt: Attempt): void => {
    void getBackend()
      .cancelGeneration(attempt.requestId)
      .catch((error: unknown) => {
        if (active.current !== attempt) return;
        attempt.cancelled = false;
        setLive({ ...attempt });
        setProblem(errorMessage(error));
      });
  };
  useEffect(
    () => () => {
      const attempt = active.current;
      if (attempt) {
        attempt.cancelled = true;
        void getBackend()
          .cancelGeneration(attempt.requestId)
          .catch(() => {});
      }
    },
    [],
  );
  const begin = (): GenerationHandle => {
    const started = performance.now();
    const attempt: Attempt = {
      requestId: crypto.randomUUID(),
      stage: 'context',
      started,
      changed: started,
      activity: started,
      output: false,
      cancelled: false,
      durations: {},
      elapsed: 0,
    };
    active.current = attempt;
    setProblem('');
    setLive({ ...attempt });
    const onProgress = (event: GenerationEvent): void => {
      if (active.current !== attempt) return;
      // The first event confirms native registration, even if Cancel was
      // pressed while the Tauri invocation was still being prepared.
      if (attempt.cancelled) {
        if (event === 'context') stop(attempt);
        return;
      }
      const now = performance.now();
      if (event === 'output') attempt.output = true;
      else if (event !== attempt.stage) advance(attempt, event, now);
      attempt.activity = now;
      setLive({ ...attempt });
    };
    return {
      control: { requestId: attempt.requestId, onProgress },
      cancelled: () => attempt.cancelled,
      finish: (success: boolean) => {
        if (active.current !== attempt) return;
        active.current = null;
        const now = performance.now();
        advance(attempt, attempt.stage, now);
        attempt.elapsed = now - started;
        attempt.outcome = attempt.cancelled
          ? 'Cancelled'
          : success
            ? 'Completed'
            : 'Failed';
        setHistory((previous) => [...previous.slice(-9), attempt]);
        setLive(null);
      },
    };
  };
  return {
    begin,
    live,
    problem,
    history,
    reset: () => setHistory([]),
    cancel: () => {
      const attempt = active.current;
      if (!attempt || attempt.cancelled) return;
      attempt.cancelled = true;
      setProblem('');
      setLive({ ...attempt });
      stop(attempt);
    },
  };
}

function seconds(ms: number): string {
  return String(Math.max(0, Math.floor(ms / 1000))) + 's';
}

export function GenerationProgress({
  attempt,
  cancel,
  problem,
}: {
  attempt: Attempt;
  cancel: () => void;
  problem: string;
}): React.JSX.Element {
  const [tick, setTick] = useState(attempt.started);
  useEffect(() => {
    const timer = setInterval(() => setTick(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const now = Math.max(tick, attempt.activity);
  const asking = attempt.stage === 'model' || attempt.stage === 'correcting';
  const silent = asking && now - attempt.activity >= 30_000;
  return (
    <div className="generation-progress">
      <span className="generation-spinner" aria-hidden="true" />
      <div>
        <strong>Drafting your workflow · {seconds(now - attempt.started)}</strong>
        <p role="status">
          {attempt.cancelled
            ? 'Stopping generation…'
            : silent
              ? 'Waiting for the AI. A careful one can think for many minutes before it answers.'
              : stages[attempt.stage]}
        </p>
        <small>
          {asking && attempt.output ? 'Last answer' : 'Last activity'}{' '}
          {seconds(now - attempt.activity)} ago
        </small>
        {problem && <span className="draft-warning">{problem}</span>}
      </div>
      <button className="btn" disabled={attempt.cancelled} onClick={cancel}>
        Cancel generation
      </button>
    </div>
  );
}

export function GenerationTimings({
  history,
}: {
  history: Attempt[];
}): React.JSX.Element | null {
  if (!history.length) return null;
  return (
    <details className="preview-details">
      <summary>How long the AI took</summary>
      {history.map((a, i) => (
        <p key={a.requestId}>
          <strong>
            {i ? 'Retry ' + String(i) : 'First attempt'} · {a.outcome} ·{' '}
            {seconds(a.elapsed)}
          </strong>
          <br />
          {Object.entries(a.durations)
            .map(
              ([key, ms]) =>
                stages[key as GenerationStage] + ' ' + String(Math.round(ms)) + ' ms',
            )
            .join(' · ')}
        </p>
      ))}
    </details>
  );
}
