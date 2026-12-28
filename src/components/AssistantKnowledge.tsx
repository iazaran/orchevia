// What an assistant knows: the text about the business, its facts, a folder,
// and what only this one knows.
import { useState } from 'react';
import { FACTS, type AssistantKind, type Business } from '../lib/assistants';
import { errorMessage } from '../lib/errors';
import { DirPicker } from './DirPicker';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Unsaved } from './useUnsaved';

export function KnowledgeFields({
  kind,
  business,
  extra,
  onBusiness,
  onExtra,
}: {
  kind: AssistantKind;
  business: Business;
  extra: string;
  onBusiness: (business: Business) => void;
  onExtra: (extra: string) => void;
}): React.JSX.Element {
  const asked = FACTS.filter(({ id }) => kind.asks.includes(id));
  // What another assistant asked for is known here too.
  const more = FACTS.filter(
    ({ id }) => !kind.asks.includes(id) && (business.facts[id] ?? '') !== '',
  );
  const fact = ({ id, label, hint }: (typeof FACTS)[number]): React.JSX.Element => (
    <div className="field" key={id}>
      <label className="field-label" htmlFor={`fact-${id}`}>
        {label}
      </label>
      <textarea
        id={`fact-${id}`}
        className="textarea prose"
        dir="auto"
        rows={2}
        value={business.facts[id] ?? ''}
        placeholder={hint}
        onChange={(e) =>
          onBusiness({ ...business, facts: { ...business.facts, [id]: e.target.value } })
        }
      />
    </div>
  );
  return (
    <>
      <p className="field-hint">
        All your assistants share this. When you change it, it counts from the next run of
        every job. Leave out what you do not know: a draft then says that it is missing.
      </p>
      <div className="field">
        <label className="field-label" htmlFor="business-about">
          About your business
        </label>
        <textarea
          id="business-about"
          className="textarea prose"
          dir="auto"
          rows={5}
          value={business.about}
          placeholder="Harbor House is a small hotel with nine rooms in the old town."
          onChange={(e) => onBusiness({ ...business, about: e.target.value })}
        />
      </div>
      <div className="assistant-facts">{asked.map(fact)}</div>
      {more.length > 0 && (
        <details className="assistant-more">
          <summary>What your other assistants know ({more.length})</summary>
          <div className="assistant-facts">{more.map(fact)}</div>
        </details>
      )}
      <DirPicker
        id="business-folder"
        label="Folder with your documents (optional)"
        example="documents"
        value={business.folder}
        onChange={(folder) => onBusiness({ ...business, folder })}
      />
      <p className="field-hint">
        Price lists, house rules or conditions. Facts in a draft are compared with them.
      </p>
      <div className="field">
        <label className="field-label" htmlFor="assistant-extra">
          Only for {kind.name} (optional)
        </label>
        <textarea
          id="assistant-extra"
          className="textarea prose"
          dir="auto"
          rows={3}
          value={extra}
          onChange={(e) => onExtra(e.target.value)}
        />
      </div>
    </>
  );
}

export function KnowledgeWindow({
  kind,
  business: before,
  extra: extraBefore,
  onSave,
  onClose,
}: {
  kind: AssistantKind;
  business: Business;
  extra: string;
  onSave: (business: Business, extra: string) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const [business, setBusiness] = useState(before);
  const [extra, setExtra] = useState(extraBefore);
  const typed = JSON.stringify([business, extra]);
  const [opened] = useState(typed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (): void => {
    setBusy(true);
    setError(null);
    onSave(business, extra).catch((err: unknown) => {
      setError(errorMessage(err));
      setBusy(false);
    });
  };
  return (
    <Modal
      label="What it knows"
      maxWidth={680}
      className="assistant-window"
      onClose={onClose}
    >
      <Unsaved changed={!busy && typed !== opened} />
      <h2 className="modal-title">What it knows</h2>
      <div className="modal-body assistant-form">
        <KnowledgeFields
          kind={kind}
          business={business}
          extra={extra}
          onBusiness={setBusiness}
          onExtra={setExtra}
        />
      </div>
      <div className="modal-footer">
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Modal>
  );
}
