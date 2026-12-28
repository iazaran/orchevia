// A reply draft in Outlook: its settings in a step, and what became of it in a
// run (v1.2.0).
import { useId, useState } from 'react';
import { getBackend, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  DRAFT_ACCOUNT,
  DRAFT_MAIL,
  DRAFT_STATES,
  type DraftNow,
  type ReplyDraft,
  type WrittenDraft,
} from '../lib/outlook';
import type { Workflow } from '../lib/workflow';
import { InsertValue } from './InsertValue';
import { MailboxPicker } from './Mailboxes';
import { Notice } from './Notice';

/** Where a step writes its draft and which mail it answers. */
export function ReplyDraftFields({
  workflow,
  nodeId,
  draft,
  onChange,
}: {
  workflow: Workflow;
  nodeId: string;
  draft: ReplyDraft;
  onChange: (draft: ReplyDraft) => void;
}): React.JSX.Element {
  const id = useId();
  const [other, setOther] = useState(draft.replyTo.trim() !== DRAFT_MAIL);
  return (
    <>
      <p className="field-hint">
        The reply waits as a draft in the same conversation in Outlook. You read it there
        and send it yourself. Orchevia never sends.
      </p>
      <MailboxPicker
        label="Mailbox"
        value={draft.account}
        onChange={(account) => onChange({ ...draft, account })}
        arriving={{ value: DRAFT_ACCOUNT, label: 'The one that the mail came to' }}
      />
      <div className="field">
        <label className="field-label" htmlFor={`${id}-mail`}>
          Which mail to answer
        </label>
        <select
          id={`${id}-mail`}
          className="input"
          value={other ? 'other' : 'started'}
          onChange={(e) => {
            const own = e.target.value === 'other';
            setOther(own);
            if (!own) onChange({ ...draft, replyTo: DRAFT_MAIL });
          }}
        >
          <option value="started">The mail that started the run</option>
          <option value="other">Another one, by its ID</option>
        </select>
        {!other && (
          <span className="field-hint">
            It comes from an automation “A mail arrives” with an Outlook mailbox.
          </span>
        )}
      </div>
      {other && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-id`}>
            ID of the mail in Outlook
          </label>
          <input
            id={`${id}-id`}
            className="input input-mono"
            value={draft.replyTo}
            spellCheck={false}
            onChange={(e) => onChange({ ...draft, replyTo: e.target.value })}
          />
          <InsertValue
            workflow={workflow}
            nodeId={nodeId}
            text={draft.replyTo}
            onPick={(replyTo) => onChange({ ...draft, replyTo })}
          />
        </div>
      )}
      <label className="check-row reply-draft-all">
        <input
          type="checkbox"
          checked={draft.all === true}
          onChange={(e) => {
            const { account, replyTo } = draft;
            onChange({ account, replyTo, ...(e.target.checked ? { all: true } : {}) });
          }}
        />
        Address it to everyone who got the mail, not only to its sender
      </label>
    </>
  );
}

/** A draft that a step wrote, with a way to it and a look at it. */
export function WrittenReplyDraft({
  runId,
  resultId,
  draft,
}: {
  runId: string;
  resultId: number;
  draft: WrittenDraft;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState<DraftNow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const link = now?.draft?.link || draft.link;
  const gone = now?.state === 'gone';
  return (
    <div className="reply-draft">
      <p>
        {draft.to.length === 0 ? 'A reply' : `A reply to ${draft.to.join(', ')}`} waits as
        a draft in Outlook{draft.subject === '' ? '' : `: “${draft.subject}”`}. Orchevia
        did not send it.
      </p>
      <div className="reply-draft-actions">
        {link !== '' && !gone && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setError(null);
              getBackend()
                .openLink(link)
                .catch((err: unknown) => setError(errorMessage(err)));
            }}
          >
            Open the draft in Outlook
          </button>
        )}
        {mayRun() && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              getBackend()
                .lookAtReplyDraft(runId, resultId)
                .then(setNow)
                .catch((err: unknown) => {
                  setNow(null);
                  setError(errorMessage(err));
                })
                .finally(() => setBusy(false));
            }}
          >
            {busy ? 'Looking…' : 'Is it still there?'}
          </button>
        )}
        <span className="field-hint" role="status">
          {now === null
            ? link === ''
              ? 'You find it in the folder Drafts.'
              : ''
            : DRAFT_STATES[now.state]}
        </span>
      </div>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
    </div>
  );
}
