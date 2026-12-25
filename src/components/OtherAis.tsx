import { useCallback, useEffect, useRef, useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  appSetups,
  MOST_PER_DAY,
  unasked,
  type AiProgram,
  type AiTool,
  type OtherAis,
} from '../lib/other-ais';
import { touchLine } from '../lib/touch';
import type { StoredWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Switch } from './Switch';
import { TouchList } from './TouchLabel';
import './OtherAis.css';

const GUIDE = 'https://github.com/iazaran/orchevia/blob/main/docs/use-from-other-ais.md';
const UNASKED =
  'An AI can start this without asking you first, and it sends or changes something. Add an approval step before that, and you decide each time.';
/** How many workflows show before the person asks for all. */
const FIRST = 5;

interface Shown {
  all: OtherAis | null;
  error: string | null;
  /** The workflow whose switch is being saved. */
  saving: string | null;
  change: (saving: string, work: () => Promise<OtherAis>) => Promise<boolean>;
}

/** What other AIs may start. It is read again when a workflow changes. */
function useOtherAis(): Shown {
  const workflows = useAppStore((s) => s.workflows);
  const [all, setAll] = useState<OtherAis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  // An answer that was asked for before a later look or change is old.
  const turn = useRef(0);
  // One change after the other, so the last answer knows all of them.
  const before = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let alive = true;
    const look = (): void => {
      const own = ++turn.current;
      const isLast = (): boolean => alive && own === turn.current;
      getBackend()
        .otherAis()
        .then(
          (found) => {
            if (isLast()) setAll(found);
          },
          (problem: unknown) => {
            if (isLast()) setError(errorMessage(problem));
          },
        );
    };
    look();
    // Another device can switch one on or off, which changes no workflow.
    window.addEventListener('orchevia-refresh-view', look);
    return () => {
      alive = false;
      window.removeEventListener('orchevia-refresh-view', look);
    };
  }, [workflows]);
  const change = useCallback(
    async (what: string, work: () => Promise<OtherAis>): Promise<boolean> => {
      setSaving(what);
      setError(null);
      try {
        const mine = before.current.then(() => {
          turn.current++;
          return work();
        });
        before.current = mine.catch(() => undefined);
        const next = await mine;
        turn.current++;
        setAll(next);
        return true;
      } catch (problem) {
        setError(errorMessage(problem));
        return false;
      } finally {
        setSaving((now) => (now === what ? null : now));
      }
    },
    [],
  );
  return { all, error, saving, change };
}

/**
 * One workflow: its switch, and what the switch means for it. In a list, the
 * warning of a workflow that is off waits until somebody switches it on.
 */
function ToolCard({
  workflow,
  tool,
  shown,
  alone = false,
}: {
  workflow: Pick<StoredWorkflow, 'id' | 'name'>;
  tool: AiTool;
  shown: Shown;
  alone?: boolean;
}): React.JSX.Element {
  const { on, whyNot, reach } = tool;
  const line = touchLine(reach);
  const warns = whyNot === undefined && unasked(reach).length > 0;
  const turn = async (next: boolean): Promise<void> => {
    if (next && warns && !alone) {
      const sure = await confirmDialog({
        title: `Let other AIs start “${workflow.name}”?`,
        message: UNASKED,
        confirmLabel: 'Switch it on',
      });
      if (!sure) return;
    }
    await shown.change(workflow.id, () => getBackend().switchOtherAi(workflow.id, next));
  };
  return (
    <div className="tool-card other-ai">
      <div className="other-ai-head">
        <h3 className="card-title" dir="auto">
          {workflow.name}
        </h3>
        <Switch
          checked={on}
          onChange={(next) => {
            void turn(next);
          }}
          label={`Let other AIs use “${workflow.name}”`}
          onText="On"
          offText="Off"
          disabled={whyNot !== undefined && !on}
          busy={shown.saving === workflow.id}
        />
      </div>
      {whyNot !== undefined && <p className="other-ai-text">{whyNot}</p>}
      {on && (
        <p className="other-ai-text">
          Other AIs know it as <code>{tool.tool}</code>.
          {tool.hides && ' Personal data is hidden in what they get back.'}
        </p>
      )}
      {warns && (on || alone) && (
        <p className="other-ai-text other-ai-warning">{UNASKED}</p>
      )}
      <details className="touch-details">
        <summary>
          What it can touch <span className="field-hint">{line}</span>
        </summary>
        <TouchList label={reach} />
      </details>
    </div>
  );
}

/** Settings › Apps › Let other AIs use your workflows. */
export function OtherAisSection(): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const shown = useOtherAis();
  const { all, error } = shown;
  const [everything, setEverything] = useState(false);
  const rows = workflows.flatMap((workflow) => {
    const tool = all?.tools.find((one) => one.workflowId === workflow.id);
    return tool === undefined ? [] : [{ workflow, tool }];
  });
  // Those that are on come first, and always show.
  const on = rows.filter(({ tool }) => tool.on);
  const off = rows.filter(({ tool }) => !tool.on);
  const visible = [
    ...on,
    ...(everything ? off : off.slice(0, Math.max(0, FIRST - on.length))),
  ];
  return (
    <section id="apps-other-ais" aria-labelledby="apps-other-ais-title" tabIndex={-1}>
      <h2 id="apps-other-ais-title" className="section-title">
        Let other AIs use your workflows
      </h2>
      <p className="field-hint section-hint">
        Claude Desktop, Codex, Cursor and other apps with an AI can start the workflows
        that you switch on here, and get their results. All are off at first. Another AI
        can never approve a step, answer a question or change a workflow.{' '}
        <button
          type="button"
          className="btn btn-ghost btn-inline"
          onClick={() => {
            void getBackend()
              .openExternalUrl(GUIDE)
              .catch(() => undefined);
          }}
        >
          How it works
        </button>
      </p>
      {error !== null && (
        <Notice variant="error" inline>
          <span>{error}</span>
        </Notice>
      )}
      {all !== null && rows.length === 0 && (
        <div className="empty-inline">
          No workflows yet. Make one first, then switch it on here.
        </div>
      )}
      {all !== null && rows.length > 0 && (
        <>
          <ul className="other-ai-list">
            {visible.map(({ workflow, tool }) => (
              <li key={workflow.id}>
                <ToolCard workflow={workflow} tool={tool} shown={shown} />
              </li>
            ))}
          </ul>
          {visible.length < rows.length && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setEverything(true);
              }}
            >
              Show all {String(rows.length)} workflows
            </button>
          )}
          <Limit key={all.perDay} all={all} shown={shown} />
          <AddToApp program={all.program} />
        </>
      )}
    </section>
  );
}

/** How often other AIs may start something in a day. */
function Limit({ all, shown }: { all: OtherAis; shown: Shown }): React.JSX.Element {
  const [text, setText] = useState(String(all.perDay));
  const save = (): void => {
    const times = Number(text);
    if (times === all.perDay) return;
    void shown
      .change('limit', () => getBackend().saveOtherAiLimit(times))
      .then((saved) => {
        if (!saved) setText(String(all.perDay));
      });
  };
  return (
    <div className="other-ai-limit">
      <label htmlFor="other-ais-limit">Most starts by other AIs in a day</label>
      <input
        id="other-ais-limit"
        className="input"
        type="number"
        inputMode="numeric"
        min={1}
        max={MOST_PER_DAY}
        value={text}
        aria-describedby="other-ais-limit-hint"
        disabled={shown.saving === 'limit'}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save();
        }}
      />
      <span id="other-ais-limit-hint" className="field-hint">
        {String(all.today)} today. While 2 of these runs work, no new one starts. A run
        that you say yes to goes on at once.
      </span>
    </div>
  );
}

/** What to paste in another app. Orchevia never changes its settings. */
function AddToApp({ program }: { program: AiProgram }): React.JSX.Element {
  const setups = appSetups(program);
  const [chosen, setChosen] = useState('claude-desktop');
  const setup = setups.find(({ id }) => id === chosen);
  return (
    <div className="other-ai-setup">
      <h3 className="card-title">Add Orchevia to another app</h3>
      <p className="field-hint">
        Do this once in each app that may use your workflows
        {pairedBrowser() !== null && ', on the computer where Orchevia is installed'}.
        Orchevia only shows the text and never changes another app itself.
      </p>
      {program.moves !== undefined && (
        <Notice inline>
          <span>{program.moves}</span>
        </Notice>
      )}
      {setup === undefined ? (
        <p>
          Orchevia cannot tell where it is installed, because the path is not plain text.
          Install it in another folder, then look here again.
        </p>
      ) : (
        <>
          <div className="other-ai-choice">
            <label htmlFor="other-ais-app">App</label>
            <select
              id="other-ais-app"
              className="input"
              value={chosen}
              onChange={(event) => {
                setChosen(event.target.value);
              }}
            >
              {setups.map(({ id, name }) => (
                <option key={id} value={id}>
                  {id === 'other' ? 'Another app' : name}
                </option>
              ))}
            </select>
          </div>
          <p>{setup.before}</p>
          <div className="other-ai-text-box">
            {/* It scrolls sideways, so the keyboard has to reach it. */}
            <pre
              dir="ltr"
              tabIndex={0}
              role="region"
              aria-label={`Text for ${setup.name}`}
            >
              <code>{setup.text}</code>
            </pre>
            <CopyButton key={setup.id} text={setup.text} label="Copy the text" />
          </div>
          <p>{setup.after}</p>
        </>
      )}
    </div>
  );
}

/** From the menu of a workflow: the same switch, for this one. */
export function OtherAiDialog({
  workflow,
  onClose,
}: {
  workflow: Pick<StoredWorkflow, 'id' | 'name'>;
  onClose: () => void;
}): React.JSX.Element {
  const shown = useOtherAis();
  const setView = useAppStore((s) => s.setView);
  const tool = shown.all?.tools.find((one) => one.workflowId === workflow.id);
  return (
    <Modal
      label="Let other AIs use it"
      onClose={onClose}
      onBackdrop={onClose}
      maxWidth={560}
    >
      <h2 className="modal-title">Let other AIs use it</h2>
      <div className="modal-body">
        <p>
          Claude Desktop, Codex, Cursor and other apps with an AI can then start this
          workflow and get its result. They can never approve a step, answer a question or
          change the workflow.
        </p>
        {shown.error !== null && (
          <Notice variant="error" inline>
            <span>{shown.error}</span>
          </Notice>
        )}
        {shown.all !== null && tool === undefined && (
          <p>Save this workflow first, then open this again.</p>
        )}
        {tool !== undefined && (
          <ToolCard workflow={workflow} tool={tool} shown={shown} alone />
        )}
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn"
          onClick={() => {
            onClose();
            setView('apps');
          }}
        >
          Add Orchevia to another app
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
