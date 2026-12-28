// The command that an AI step starts, for whoever wants to see it.
import { Fragment, useEffect, useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { useAppStore } from '../store';
import { CopyButton } from './CopyButton';
import { Notice } from './Notice';
import './ExactCommand.css';

/** Not at every letter that somebody types into the task. */
const PAUSE = 300;

/** The command with each option in one piece: a line that ends in the middle of
 * `--permission-mode` reads like two options. */
function Command({ text }: { text: string }): React.JSX.Element {
  return (
    <>
      {text.split(/(\s+)/).map((part, at) => {
        const option = /^--?[A-Za-z][\w-]*/.exec(part)?.[0];
        if (option === undefined) return part;
        return (
          <Fragment key={at}>
            <span className="command-option">{option}</span>
            {part.slice(option.length)}
          </Fragment>
        );
      })}
    </>
  );
}

export function ExactCommand({
  profileId,
  prompt,
  workingDir,
}: {
  /** The AI of the step. Empty: none is chosen yet. */
  profileId: string;
  prompt: string;
  workingDir: string | undefined;
}): React.JSX.Element {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<{ command: string } | { problem: string } | null>(
    null,
  );
  // What the command is made of. It is made again when one of them changes.
  const profile = useAppStore((s) => s.profiles.find((one) => one.id === profileId));
  const permissions = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const from = JSON.stringify([profile, permissions, abilities]);
  const asks = open && profileId !== '';
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    if (!asks) return;
    let alive = true;
    const timer = setTimeout(
      () => {
        getBackend()
          .previewAgentCommand(profileId, prompt, workingDir)
          .then(
            ({ preview }) => ({ command: preview }),
            (err: unknown) => ({ problem: errorMessage(err) }),
          )
          .then((next) => {
            if (!alive) return;
            setAsked(true);
            setAnswer(next);
          })
          .catch(() => undefined);
      },
      asked ? PAUSE : 0,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [asks, asked, from, profileId, prompt, workingDir]);

  return (
    <div className="field">
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setOpen((now) => !now);
          setAnswer(null);
          setAsked(false);
        }}
      >
        {open ? 'Hide the exact command' : 'Show the exact command'}
      </button>
      {open && (
        <div id={id} className="exact-command">
          {profileId === '' ? (
            <p className="field-hint">Choose an AI agent first.</p>
          ) : answer === null ? (
            <p className="field-hint" role="status">
              One moment…
            </p>
          ) : 'problem' in answer ? (
            <Notice inline variant="error">
              {answer.problem}
            </Notice>
          ) : (
            <>
              <div className="log-block" dir="ltr">
                <Command text={answer.command} />
              </div>
              <CopyButton text={answer.command} />
              <span className="field-hint">
                For the first try. The names in {'{{…}}'} are filled in when it runs.
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
