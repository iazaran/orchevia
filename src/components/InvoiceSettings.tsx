// The settings of a step that reads, checks or makes e-invoices, with a way to
// try one at once (v1.2.0).
import { useId, useRef, useState } from 'react';
import { renderPromptStrict } from '../lib/agents';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import example from '../lib/invoice-example.json';
import {
  invoicesOf,
  ONLY_IN_APP,
  OWN_FIELDS,
  type InvoiceForm,
  type InvoiceRules,
  type InvoiceWork,
  type TriedInvoice,
  type TriedNew,
} from '../lib/invoice-step';
import { isAnswerLanguage } from '../lib/answer-language';
import type { Workflow } from '../lib/workflow';
import { DirPicker, isDesktop } from './DirPicker';
import { InsertValue } from './InsertValue';
import { InvoiceCard } from './InvoiceResults';
import { Notice } from './Notice';
import './InvoiceSettings.css';

/** The app reads up to 5 MB in the editor. */
const MOST_BYTES = 5_000_000;

const isPreview = (): boolean => !isDesktop() && pairedBrowser() === null;

/** A file as base64, in parts, because one call cannot take so many letters. */
async function coded(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192)
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}

/** Leaves out what is empty, so that defaults are not stored. */
function kept(work: InvoiceWork): InvoiceWork | undefined {
  const own = Object.fromEntries(
    Object.entries(work.own ?? {}).filter(([, value]) => value.trim() !== ''),
  );
  const next: InvoiceWork = {
    ...(work.rules === 'peppol' && { rules: work.rules }),
    ...((work.earlier ?? '').trim() !== '' && { earlier: work.earlier ?? '' }),
    ...(work.form === 'cii' && { form: work.form }),
    ...(Object.keys(own).length > 0 && { own }),
  };
  return Object.keys(next).length > 0 ? next : undefined;
}

interface Props {
  workflow: Workflow;
  nodeId: string;
  work: InvoiceWork;
  /** What the invoices are compared with, or the data of a new one. */
  text: string;
  onChange: (work: InvoiceWork | undefined) => void;
  onText: (text: string) => void;
}

export function CheckSettings({
  workflow,
  nodeId,
  work,
  text,
  onChange,
  onText,
}: Props): React.JSX.Element {
  const id = useId();
  const rules = work.rules ?? 'auto';
  const set = (patch: InvoiceWork): void => onChange(kept({ ...work, ...patch }));
  return (
    <div className="invoice-settings">
      <div className="field">
        <label className="field-label" htmlFor={`${id}-rules`}>
          Which rules count
        </label>
        <select
          id={`${id}-rules`}
          className="input"
          value={rules}
          onChange={(e) => set({ rules: e.target.value as InvoiceRules })}
        >
          <option value="auto">As the e-invoice says</option>
          <option value="peppol">Always also Peppol</option>
        </select>
        <span className="field-hint">
          The European rules always count. Those of the Peppol network count when the
          e-invoice says that it follows them, or always. National rules are not checked.
        </span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-expected`}>
          Compare with your order or delivery (optional)
        </label>
        <textarea
          id={`${id}-expected`}
          className="textarea"
          rows={2}
          dir="auto"
          value={text}
          onChange={(e) => onText(e.target.value)}
        />
        <InsertValue
          workflow={workflow}
          nodeId={nodeId}
          label="Compare with a result or input…"
          text={text}
          onPick={onText}
        />
        <span className="field-hint">
          A table or JSON from a step before this one, with names such as Order, Supplier,
          Net, Amount and Currency. The step finds the row by the order number and says
          what is different.
        </span>
      </div>
      <DirPicker
        id={`${id}-earlier`}
        label="Table with your earlier invoices (optional)"
        pick="file"
        example="Invoices.csv"
        value={work.earlier ?? ''}
        onChange={(earlier) => set({ earlier: earlier.trim() })}
      />
      <p className="field-hint">
        With it, the step tells you when a supplier has a new bank account. That can be a
        sign of fraud, so ask the supplier before you pay.
      </p>
      <TryReading rules={rules} />
    </div>
  );
}

function TryReading({ rules }: { rules: InvoiceRules }): React.JSX.Element {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState<TriedInvoice | null>(null);
  const read = async (name: string, file: File | null): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (file !== null && file.size > MOST_BYTES)
        throw new Error(
          'To try it, the file must be smaller than 5 MB. A run reads larger ones too.',
        );
      const content = file === null ? null : await coded(file);
      setTried(await getBackend().tryInvoice(name, text, content, rules));
    } catch (err) {
      setTried(null);
      setError(errorMessage(err));
    }
    setBusy(false);
  };
  return (
    <details className="step-more invoice-try">
      <summary>Try it with an e-invoice</summary>
      {isPreview() && (
        <Notice inline variant="info">
          {ONLY_IN_APP}
        </Notice>
      )}
      <div className="field">
        <label className="field-label" htmlFor={`${id}-pasted`}>
          Paste an e-invoice (XML)
        </label>
        <textarea
          id={`${id}-pasted`}
          className="textarea input-mono"
          rows={3}
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <span className="field-hint">
          Leave it empty to see the example that comes with Orchevia. Nothing is saved.
        </span>
      </div>
      <div className="step-row">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            void read('Pasted text', null);
          }}
        >
          {busy
            ? 'Reading…'
            : text.trim() === ''
              ? 'Read the example'
              : 'Read the pasted text'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          Choose a file…
        </button>
        <input
          ref={input}
          type="file"
          accept=".xml,.pdf,application/xml,text/xml,application/pdf"
          hidden
          aria-label="E-invoice to try"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file !== undefined) void read(file.name, file);
            e.target.value = '';
          }}
        />
      </div>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      <div aria-live="polite">
        {tried !== null && (
          <>
            <ul className="invoice-cards" aria-label="What the step reads">
              {invoicesOf(tried.result).map((one, at) => (
                <InvoiceCard key={at} invoice={one} />
              ))}
            </ul>
            <details className="step-more">
              <summary>Everything that later steps get</summary>
              <pre className="step-sample" tabIndex={0} dir="ltr">
                {tried.result}
              </pre>
            </details>
          </>
        )}
      </div>
    </details>
  );
}

export function MakeSettings({
  workflow,
  nodeId,
  work,
  text,
  vars,
  onChange,
  onText,
}: Props & { vars: Readonly<Record<string, string>> }): React.JSX.Element {
  const id = useId();
  const own = work.own ?? {};
  const set = (patch: InvoiceWork): void => onChange(kept({ ...work, ...patch }));
  return (
    <div className="invoice-settings">
      <div className="field">
        <label className="field-label" htmlFor={`${id}-data`}>
          The data of the invoice
        </label>
        <textarea
          id={`${id}-data`}
          className="textarea"
          rows={3}
          dir="auto"
          value={text}
          onChange={(e) => onText(e.target.value)}
        />
        <InsertValue workflow={workflow} nodeId={nodeId} text={text} onPick={onText} />
        <span className="field-hint">
          The result of a step before this one, as JSON or as a table with one row for
          each line. The step works out the sums and the VAT. It says what is missing and
          never makes it up.
        </span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-form`}>
          Kind of e-invoice
        </label>
        <select
          id={`${id}-form`}
          className="input"
          value={work.form ?? 'peppol'}
          onChange={(e) => set({ form: e.target.value as InvoiceForm })}
        >
          <option value="peppol">UBL, as the Peppol network takes it</option>
          <option value="cii">CII, with the European rules</option>
        </select>
      </div>
      <details
        className="step-more"
        open={Object.keys(own).length === 0 ? undefined : true}
      >
        <summary>Your company, the same on each invoice</summary>
        <div className="invoice-own">
          {OWN_FIELDS.map(({ name, label, example: such }) => (
            <div className="field" key={name}>
              <label className="field-label" htmlFor={`${id}-${name}`}>
                {label}
              </label>
              <input
                id={`${id}-${name}`}
                className="input"
                dir="auto"
                autoComplete="off"
                placeholder={such}
                value={own[name] ?? ''}
                onChange={(e) => set({ own: { ...own, [name]: e.target.value } })}
              />
            </div>
          ))}
        </div>
        <p className="field-hint">
          Fill in what you have. A Peppol address is a number of four digits, a colon and
          your company number. The data of an invoice can say the same, and then the data
          counts.
        </p>
      </details>
      <TryMaking
        work={work}
        text={text}
        vars={vars}
        hasLanguage={isAnswerLanguage(workflow.defaults?.language)}
      />
    </div>
  );
}

function TryMaking({
  work,
  text,
  vars,
  hasLanguage,
}: {
  work: InvoiceWork;
  text: string;
  vars: Readonly<Record<string, string>>;
  hasLanguage: boolean;
}): React.JSX.Element {
  const id = useId();
  const rendered = renderPromptStrict(text, vars);
  const known = 'rendered' in rendered ? rendered.rendered.trim() : '';
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<TriedNew | null>(null);
  const sample = typed ?? known;
  const make = async (data: string, own: InvoiceWork): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setMade(await getBackend().tryNewInvoice(data, own, hasLanguage));
    } catch (err) {
      setMade(null);
      setError(errorMessage(err));
    }
    setBusy(false);
  };
  return (
    <details className="step-more invoice-try">
      <summary>Try it with sample data</summary>
      {isPreview() && (
        <Notice inline variant="info">
          This preview cannot make e-invoices. It shows a made-up one instead.
        </Notice>
      )}
      <div className="field">
        <label className="field-label" htmlFor={`${id}-sample`}>
          Sample data
        </label>
        <textarea
          id={`${id}-sample`}
          className="textarea input-mono"
          rows={6}
          spellCheck={false}
          value={sample}
          onChange={(e) => setTyped(e.target.value)}
        />
        <span className="field-hint">Nothing is saved or sent.</span>
      </div>
      <div className="step-row">
        <button
          type="button"
          className="btn"
          disabled={busy || sample.trim() === ''}
          onClick={() => {
            void make(sample, work);
          }}
        >
          {busy ? 'Making…' : 'Make it from the sample'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            const data = JSON.stringify(example.data, null, 2);
            setTyped(data);
            // The company of the example stands in only where the step has none.
            void make(data, { ...work, own: { ...example.own, ...work.own } });
          }}
        >
          Show an example
        </button>
      </div>
      {error !== null && (
        <Notice inline variant="error">
          <span className="invoice-lines">{error}</span>
        </Notice>
      )}
      <div aria-live="polite">
        {made !== null && (
          <>
            <p>
              <strong dir="auto">{made.title}</strong>
            </p>
            {made.notes.length > 0 && (
              <ul aria-label="What to look at">
                {made.notes.map((note) => (
                  <li key={note} dir="auto">
                    {note}
                  </li>
                ))}
              </ul>
            )}
            <details className="step-more">
              <summary>The file</summary>
              <pre className="step-sample" tabIndex={0} dir="ltr">
                {made.xml}
              </pre>
            </details>
          </>
        )}
      </div>
    </details>
  );
}

/** The e-invoice of a step that sends one, on top of its request. */
export function InvoiceToSend({
  workflow,
  nodeId,
  value,
  onChange,
}: {
  workflow: Workflow;
  nodeId: string;
  value: string;
  onChange: (path: string) => void;
}): React.JSX.Element {
  const id = useId();
  return (
    <>
      <DirPicker
        id={`${id}-invoice`}
        label="The e-invoice to send"
        pick="file"
        example="Invoice.xml"
        value={value}
        onChange={(path) => onChange(path.trim())}
      />
      <InsertValue
        workflow={workflow}
        nodeId={nodeId}
        label="Use a file from a result or input…"
        text={value}
        onPick={onChange}
      />
      <p className="field-hint">
        It is checked with the Peppol rules first. One that breaks a rule is not sent, and
        the same file never goes to the same address twice.
      </p>
    </>
  );
}
