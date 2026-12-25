// The yes to "Work alongside me": where new things come from, where the person's
// own work can be seen, and then exactly what they agree to.
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_DAYS,
  DEFAULT_WAIT_HOURS,
  MAX_ATTEMPTS,
  type AlongsidePlan,
  type AlongsideTerms,
  type Asked,
  type Compare,
  type Glance,
  type Tell,
} from '../lib/alongside';
import {
  countLine,
  DAY_CHOICES,
  daysText,
  endLine,
  hoursText,
  TELLS,
  WAIT_CHOICES,
} from '../lib/alongside-words';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { olderComputer } from '../lib/lookout';
import { mailServiceAt } from '../lib/mail-services';
import {
  automationTriggerInputs,
  normalizeWatcher,
  type Watcher,
  type WatcherKind,
} from '../lib/scheduler';
import { formatUsd } from '../lib/usage';
import { isOutlookMailbox } from '../lib/watch';
import { completeAddress, KINDS } from '../lib/watch-kinds';
import { isOwnId, usesArrival } from '../lib/watch-use';
import type { StoredWorkflow, Workflow } from '../lib/workflow';
import { AttemptEstimate } from './AttemptEstimate';
import { DirPicker } from './DirPicker';
import { Icon, type IconName } from './Icon';
import type { MailWay } from './Mailboxes';
import { Notice } from './Notice';
import {
  ArrivalNotice,
  formProblems,
  MailFields,
  PlaceFields,
  TextField,
  TryWatcher,
  WebFields,
} from './WatcherEditor';
import { WorkflowInputFields } from './WorkflowInputFields';

type Source = Extract<WatcherKind, 'folderChanged' | 'newMail' | 'newEntry'> | 'paste';
type Known = Partial<Watcher> & Pick<Watcher, 'kind'>;

const SOURCES: { id: Source; title: string; help: string; icon: IconName }[] = [
  {
    id: 'folderChanged',
    title: 'A folder',
    help: 'New and changed files',
    icon: 'folder',
  },
  {
    id: 'newMail',
    title: 'A mailbox',
    help: 'New mails in one folder. They stay unread.',
    icon: 'inbox',
  },
  {
    id: 'newEntry',
    title: 'A site or feed',
    help: 'New entries',
    icon: 'megaphone',
  },
  {
    id: 'paste',
    title: 'I paste texts',
    help: 'For everything that Orchevia cannot see',
    icon: 'pen',
  },
];
const isSource = (kind: WatcherKind | undefined): kind is Exclude<Source, 'paste'> =>
  SOURCES.some(({ id }) => id === kind);

const older = (err: unknown): string => {
  const message = errorMessage(err);
  return olderComputer(message)
    ? 'The computer has an older version of Orchevia. Update it there to use this.'
    : message;
};

/** What the workflow reads says where its things come from. */
function firstSource(
  workflow: Workflow,
  known: Known | undefined,
  paste?: string,
): Source | null {
  if (isSource(known?.kind)) return known.kind;
  if (paste !== undefined) return 'paste';
  const fits = SOURCES.flatMap(({ id }) =>
    id !== 'paste' && usesArrival(workflow, id) ? [id] : [],
  );
  if (fits.length === 1) return fits[0] ?? null;
  return fits.length === 0 && (workflow.inputs ?? []).length > 0 ? 'paste' : null;
}

/** The name that most mailboxes give to the folder with sent mails. */
export const sentName = (host: string | undefined): string =>
  mailServiceAt(host ?? '')?.host === 'imap.gmail.com' ? '[Gmail]/Sent Mail' : 'Sent';

export function BeginAlongside({
  stored,
  known,
  paste,
  again = false,
  before,
  onClose,
  onBegun,
}: {
  stored: StoredWorkflow;
  known?: Known | undefined;
  paste?: string | undefined;
  /** Go on with the choices of before, and show at once what that means. */
  again?: boolean;
  /** A comparison of this workflow that is there already. */
  before?: Glance | undefined;
  onClose: () => void;
  onBegun: (glance: Glance) => void;
}): React.JSX.Element {
  const workflow = stored.definition;
  const old = before?.observation.plan;
  const [plan, setPlan] = useState<AlongsidePlan | null>(again ? (old ?? null) : null);
  const [draft, setDraft] = useState<Draft>(() =>
    draftOf(workflow, known ?? old?.watcher, paste ?? old?.paste, old),
  );
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(plan);
  useEffect(() => {
    // The button that was used is gone with its part.
    if (shown.current !== plan) title.current?.focus();
    shown.current = plan;
  }, [plan]);
  return (
    <>
      <h2 className="modal-title" ref={title} tabIndex={-1}>
        {plan === null ? 'Work alongside me' : 'Before it begins'}
      </h2>
      {plan === null ? (
        <Choose
          workflow={workflow}
          draft={draft}
          onDraft={setDraft}
          onCancel={onClose}
          onNext={setPlan}
        />
      ) : (
        <Consent
          workflow={workflow}
          plan={plan}
          onBack={() => setPlan(null)}
          onBegun={onBegun}
        />
      )}
    </>
  );
}

// -- The choices ---------------------------------------------------------------

interface Draft {
  source: Source | null;
  form: Watcher;
  mailWay: MailWay;
  paste: string;
  inputs: Record<string, string>;
  sent: boolean;
  sentFolder: string | null;
  folder: string | null;
  table: string | null;
  days: number;
  waitHours: number;
  attempts: string;
  usd: string;
  tell: Tell;
}

function draftOf(
  workflow: Workflow,
  known: Known | undefined,
  paste: string | undefined,
  old: AlongsidePlan | undefined,
): Draft {
  const source = firstSource(workflow, known, paste);
  const kind = source === null || source === 'paste' ? 'folderChanged' : source;
  const names = (workflow.inputs ?? []).map(({ name }) => name);
  const usual = ['text', 'mailText', 'entryText'].find((name) => names.includes(name));
  const { sent, folder, table } = old?.compare ?? {};
  return {
    source,
    form: {
      ...fresh(workflow.id, kind),
      ...(known?.kind === kind ? known : {}),
      id: 'alongside',
      workflowId: workflow.id,
      enabled: false,
    },
    mailWay: isOutlookMailbox(known?.mailbox) ? 'outlook' : 'imap',
    paste: paste ?? usual ?? names[0] ?? '',
    inputs: old?.inputs ?? known?.inputs ?? {},
    sent: sent !== undefined,
    sentFolder: sent?.folder ?? null,
    folder: folder ?? null,
    table: table ?? null,
    days: old?.days ?? DEFAULT_DAYS,
    waitHours: old?.waitHours ?? DEFAULT_WAIT_HOURS,
    attempts: String(old?.maxAttempts ?? 100),
    usd: old?.maxUsd === undefined ? '' : String(old.maxUsd),
    tell: old?.tell ?? 'end',
  };
}

const fresh = (workflowId: string, kind: WatcherKind): Watcher => ({
  id: 'alongside',
  name: KINDS[kind].name,
  workflowId,
  kind,
  repoDir: '',
  enabled: false,
  checkIntervalSecs: KINDS[kind].every,
});

/** The draft as a plan, or what it still needs. */
function planOf(workflow: Workflow, draft: Draft): AlongsidePlan | string {
  const { source, form, folder, table } = draft;
  if (source === null) return 'Choose where new things come from.';
  const watcher = normalizeWatcher({
    ...form,
    address: completeAddress(form.address ?? ''),
    inputs: draft.inputs,
  });
  if (source !== 'paste') {
    const [problem] = formProblems(watcher, true, draft.mailWay);
    if (problem !== undefined) return problem;
  } else if (draft.paste === '')
    return 'This workflow has no input for a text. Add one to its Start step first.';
  const compare: Compare = {};
  if (source === 'newMail' && draft.sent) {
    const outlook = isOutlookMailbox(watcher.mailbox);
    const name = (draft.sentFolder ?? sentName(watcher.mailbox?.host)).trim();
    if (!outlook && name === '')
      return 'Enter the name of the folder with your sent mails.';
    compare.sent = outlook ? { folder: '', name: 'Sent Items' } : { folder: name };
  }
  if (folder !== null) {
    if (folder.trim() === '') return 'Choose the folder with your results.';
    compare.folder = folder.trim();
  }
  if (table !== null) {
    if (table.trim() === '') return 'Choose the table with your rows.';
    compare.table = table.trim();
  }
  const maxAttempts = Number(draft.attempts);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS)
    return `Enter how many questions to an AI are allowed, from 1 to ${String(MAX_ATTEMPTS)}.`;
  const maxUsd = draft.usd.trim() === '' ? undefined : Number(draft.usd);
  if (maxUsd !== undefined && !(maxUsd > 0 && Number.isFinite(maxUsd)))
    return 'Enter the highest cost as a number, such as 5 or 2.50. Or leave it empty.';
  return {
    workflowId: workflow.id,
    ...(source === 'paste' ? { paste: draft.paste } : { watcher }),
    inputs: draft.inputs,
    compare,
    days: draft.days,
    waitHours: draft.waitHours,
    maxAttempts,
    ...(maxUsd !== undefined && { maxUsd }),
    tell: draft.tell,
  };
}

function Choose({
  workflow,
  draft,
  onDraft,
  onCancel,
  onNext,
}: {
  workflow: Workflow;
  draft: Draft;
  onDraft: (change: (draft: Draft) => Draft) => void;
  onCancel: () => void;
  onNext: (plan: AlongsidePlan) => void;
}): React.JSX.Element {
  const [missing, setMissing] = useState<string | null>(null);
  const set = (patch: Partial<Draft>): void => {
    setMissing(null);
    onDraft((now) => ({ ...now, ...patch }));
  };
  const setForm = (patch: Partial<Watcher>): void => {
    setMissing(null);
    onDraft((now) => ({ ...now, form: { ...now.form, ...patch } }));
  };
  const { source, form } = draft;
  const inputs = workflow.inputs ?? [];
  const [picked, setPicked] = useState<Record<string, string>>({});
  const trigger =
    source === null || source === 'paste'
      ? { [draft.paste]: undefined }
      : automationTriggerInputs(workflow, form);
  const asked = inputs.filter(
    (input) => !Object.hasOwn(trigger, input.name) && !isOwnId(input),
  );
  const pick = (next: Source): void =>
    set({
      source: next,
      ...(next !== 'paste' &&
        next !== form.kind && { form: fresh(workflow.id, next), mailWay: 'imap' }),
    });
  const next = (): void => {
    const plan = planOf(workflow, draft);
    if (typeof plan === 'string') setMissing(plan);
    else onNext(plan);
  };
  return (
    <>
      <div className="modal-body alongside">
        <p className="alongside-lead">
          For a while, “<bdi>{workflow.name}</bdi>” prepares in private what it would do.
          You go on working as always, and then you compare. It sends and changes nothing.
        </p>
        <section aria-labelledby="alongside-from">
          <h3 id="alongside-from" className="section-title">
            Where do new things come from?
          </h3>
          <div className="choice-grid">
            {SOURCES.filter(({ id }) => id !== 'paste' || inputs.length > 0).map(
              ({ id, title, help, icon }) => (
                <button
                  key={id}
                  type="button"
                  className="choice-card"
                  aria-pressed={source === id}
                  onClick={() => pick(id)}
                >
                  <span className="choice-card-icon">
                    <Icon name={icon} />
                  </span>
                  <span className="choice-card-text">
                    <strong>{title}</strong>
                    <span>{help}</span>
                  </span>
                </button>
              ),
            )}
          </div>
          {source === 'folderChanged' ? (
            <PlaceFields form={form} set={setForm} shared={false} />
          ) : source === 'newMail' ? (
            <MailFields
              form={form}
              set={setForm}
              shared={false}
              files={false}
              workflow={undefined}
              way={draft.mailWay}
              onWay={(mailWay) => set({ mailWay, sentFolder: null })}
            />
          ) : source === 'newEntry' ? (
            <WebFields form={form} set={setForm} />
          ) : (
            source === 'paste' &&
            inputs.length > 1 && (
              <div className="field">
                <label className="field-label" htmlFor="alongside-paste">
                  A pasted text is for
                </label>
                <select
                  id="alongside-paste"
                  className="input"
                  value={draft.paste}
                  onChange={(e) => set({ paste: e.target.value })}
                >
                  {inputs.map(({ name, label }) => (
                    <option key={name} value={name}>
                      {label ?? name}
                    </option>
                  ))}
                </select>
              </div>
            )
          )}
          {(source === 'newEntry' || source === 'newMail') && <TryWatcher form={form} />}
          {source !== null && source !== 'paste' && (
            <ArrivalNotice form={form} workflow={workflow} />
          )}
        </section>
        {source !== null && (
          <section aria-labelledby="alongside-see">
            <h3 id="alongside-see" className="section-title">
              Where can it see what you did yourself? (optional)
            </h3>
            <p className="field-hint">
              It looks only in the places that you choose here. Without one, you say it
              yourself for each item, with one click.
            </p>
            {source === 'newMail' && (
              <>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={draft.sent}
                    onChange={(e) => set({ sent: e.target.checked })}
                  />
                  In my sent mails of the same mailbox
                </label>
                {draft.sent && draft.mailWay === 'imap' && (
                  <TextField
                    id="alongside-sent"
                    label="Folder with sent mails"
                    value={draft.sentFolder ?? sentName(form.mailbox?.host)}
                    onChange={(sentFolder) => set({ sentFolder })}
                    hint="As your mailbox calls it, such as Sent, Gesendet or Envoyés."
                  />
                )}
              </>
            )}
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.folder !== null}
                onChange={(e) => set({ folder: e.target.checked ? '' : null })}
              />
              In the files that I save in a folder
            </label>
            {draft.folder !== null && (
              <DirPicker
                id="alongside-folder"
                label="Folder with your results"
                example="results"
                value={draft.folder}
                onChange={(folder) => set({ folder })}
              />
            )}
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.table !== null}
                onChange={(e) => set({ table: e.target.checked ? '' : null })}
              />
              In the rows that I add to a table
            </label>
            {draft.table !== null && (
              <DirPicker
                id="alongside-table"
                label="Table (a .csv or .tsv file)"
                example="orders.csv"
                pick="file"
                value={draft.table}
                onChange={(table) => set({ table })}
              />
            )}
          </section>
        )}
        {source !== null && asked.length > 0 && (
          <section className="automation-inputs" aria-label="Workflow inputs">
            <h3 className="section-title">What the workflow asks for</h3>
            <WorkflowInputFields
              workflow={workflow}
              fields={asked}
              inputs={draft.inputs}
              picked={picked}
              setPicked={setPicked}
              setInput={(name, value) =>
                onDraft((now) => ({ ...now, inputs: { ...now.inputs, [name]: value } }))
              }
            />
          </section>
        )}
        {source !== null && <HowLong draft={draft} set={set} />}
      </div>
      <div className="modal-footer">
        {missing !== null && (
          <p className="form-error" role="alert">
            {missing}
          </p>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={source === null}
          onClick={next}
        >
          See what you agree to
        </button>
      </div>
    </>
  );
}

function HowLong({
  draft,
  set,
}: {
  draft: Draft;
  set: (patch: Partial<Draft>) => void;
}): React.JSX.Element {
  const choices = (
    all: readonly { value: number; label: string }[],
    now: number,
    text: (value: number) => string,
  ): React.JSX.Element[] =>
    [
      ...all,
      ...(all.some(({ value }) => value === now)
        ? []
        : [{ value: now, label: text(now) }]),
    ].map(({ value, label }) => (
      <option key={value} value={value}>
        {label}
      </option>
    ));
  return (
    <details className="alongside-more">
      <summary>
        How long, and how much: {daysText(draft.days)}, at most {draft.attempts} questions
        to an AI
      </summary>
      <div className="automation-fields">
        <div className="field">
          <label className="field-label" htmlFor="alongside-days">
            It ends after
          </label>
          <select
            id="alongside-days"
            className="input"
            value={draft.days}
            onChange={(e) => set({ days: Number(e.target.value) })}
          >
            {choices(DAY_CHOICES, draft.days, daysText)}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="alongside-wait">
            Nothing from you counts as “I did nothing” after
          </label>
          <select
            id="alongside-wait"
            className="input"
            value={draft.waitHours}
            onChange={(e) => set({ waitHours: Number(e.target.value) })}
          >
            {choices(WAIT_CHOICES, draft.waitHours, hoursText)}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="alongside-attempts">
            Most questions to an AI, in all
          </label>
          <input
            id="alongside-attempts"
            className="input"
            type="number"
            min={1}
            max={MAX_ATTEMPTS}
            value={draft.attempts}
            onChange={(e) => set({ attempts: e.target.value })}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="alongside-usd">
            Highest cost in USD (optional)
          </label>
          <input
            id="alongside-usd"
            className="input"
            inputMode="decimal"
            value={draft.usd}
            placeholder="no limit of its own"
            onChange={(e) => set({ usd: e.target.value.replace(',', '.') })}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="alongside-tell">
            What you hear from it
          </label>
          <select
            id="alongside-tell"
            className="input"
            value={draft.tell}
            onChange={(e) =>
              set({
                tell: TELLS.find(({ value }) => value === e.target.value)?.value ?? 'end',
              })
            }
          >
            {TELLS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
    </details>
  );
}

// -- The yes -------------------------------------------------------------------

export function Consent({
  workflow,
  plan,
  onBack,
  onBegun,
}: {
  workflow: Workflow;
  plan: AlongsidePlan;
  onBack?: (() => void) | undefined;
  onBegun: (glance: Glance) => void;
}): React.JSX.Element {
  const [terms, setTerms] = useState<AlongsideTerms | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState(true);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let current = true;
    getBackend()
      .alongsideTerms(plan)
      .then((found) => {
        if (current) setTerms(found);
      })
      .catch((err: unknown) => {
        if (current) setError(older(err));
      });
    return () => {
      current = false;
    };
  }, [plan, again]);
  const begin = (): void => {
    if (terms === null || busy) return;
    setBusy(true);
    setError(null);
    getBackend()
      .startAlongside(terms.plan, terms.fingerprint, terms.before !== undefined && keep)
      .then(onBegun)
      .catch((err: unknown) => {
        // What they read is not what would happen now: show it anew.
        setError(older(err));
        setTerms(null);
        setAgain((count) => count + 1);
        setBusy(false);
      });
  };
  const refused = terms !== null && terms.problems.length > 0;
  // As the terms know it: only that one is what the yes is about.
  const before = terms?.before;
  return (
    <>
      <div className="modal-body alongside" aria-busy={terms === null && error === null}>
        {error !== null && (
          <Notice inline variant="error">
            <span dir="auto">{error}</span>
          </Notice>
        )}
        {terms === null ? (
          error === null && <p className="field-hint">Looking at the workflow…</p>
        ) : (
          <Terms workflow={workflow} terms={terms} />
        )}
        {before !== undefined && !refused && (
          <fieldset className="alongside-before">
            <legend>There is a comparison from before</legend>
            <label className="check-row">
              <input
                type="radio"
                name="alongside-keep"
                checked={keep}
                onChange={() => setKeep(true)}
              />
              <span>
                Go on with it. {countLine(before.counts)}{' '}
                {before.observation.stage === 'changed' &&
                  'What the workflow suggested before the change is marked and counts apart.'}
              </span>
            </label>
            <label className="check-row">
              <input
                type="radio"
                name="alongside-keep"
                checked={!keep}
                onChange={() => setKeep(false)}
              />
              <span>Start anew. The comparison from before is deleted for good.</span>
            </label>
          </fieldset>
        )}
      </div>
      <div className="modal-footer">
        {onBack !== undefined && (
          <button type="button" className="btn" disabled={busy} onClick={onBack}>
            Back
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={terms === null || refused || busy}
          onClick={begin}
        >
          {busy ? 'Beginning…' : 'Yes, work alongside me'}
        </button>
      </div>
    </>
  );
}

function Terms({
  workflow,
  terms,
}: {
  workflow: Workflow;
  terms: AlongsideTerms;
}): React.JSX.Element {
  const { plan, reads, asks, steps, marked, held, notes, problems } = terms;
  if (problems.length > 0)
    return (
      <Notice inline variant="error">
        It cannot begin yet.
        <ul>
          {problems.map((problem) => (
            <li key={problem} dir="auto">
              {problem}
            </li>
          ))}
        </ul>
      </Notice>
    );
  return (
    <>
      <p className="alongside-lead">
        Nothing is read before you say yes. It sends nothing, saves nothing and changes
        nothing.
      </p>
      <dl className="alongside-terms">
        <div>
          <dt>It reads</dt>
          <dd>
            <ul>
              {reads.map((line) => (
                <li key={line} dir="auto">
                  {line}
                </li>
              ))}
              <li>Nothing else. Not your screen, your keyboard or other apps.</li>
            </ul>
          </dd>
        </div>
        <div>
          <dt>It asks</dt>
          <dd>
            {asks.length === 0 ? (
              'No AI. Everything is worked out on this computer, and it costs nothing.'
            ) : (
              <>
                <ul>
                  {asks.map((one, at) => (
                    <li key={at} dir="auto">
                      <AskLine one={one} />
                    </li>
                  ))}
                </ul>
                <p>
                  At most {String(plan.maxAttempts)} questions in all
                  {plan.maxUsd !== undefined && `, and about ${formatUsd(plan.maxUsd)}`}.
                  Then it stops asking. This is for one item:
                </p>
                <AttemptEstimate workflow={workflow} />
              </>
            )}
          </dd>
        </div>
        {steps.length > 0 && (
          <div>
            <dt>It really does</dt>
            <dd>
              <p dir="auto">
                {steps.map((step) => `“${step}”`).join(', ')}. Such a step only reads.
              </p>
              {marked.map((step) => (
                <p key={step} dir="auto">
                  Orchevia cannot see that for “{step}”. You said in its settings that it
                  only reads.
                </p>
              ))}
            </dd>
          </div>
        )}
        <div>
          <dt>It holds back</dt>
          <dd dir="auto">
            {held.length === 0
              ? 'The workflow has no step that sends or changes something. You compare its result.'
              : `${held.map((step) => `“${step}”`).join(', ')}. You see what it would have sent or changed, word for word.`}
          </dd>
        </div>
        <div>
          <dt>Its end</dt>
          <dd>
            {endLine(plan)} When you do nothing with an item for{' '}
            {hoursText(plan.waitHours)}, it counts as “you did nothing”.
          </dd>
        </div>
        <div>
          <dt>Where it stays</dt>
          <dd>
            On this computer, and in no backup, export or shared copy. You can delete all
            of it at any time.
          </dd>
        </div>
      </dl>
      {notes.map((note) => (
        <p key={note} className="field-hint">
          {note}
        </p>
      ))}
      <p className="field-hint">
        This is no permission to act, also not later. When you turn the workflow on, it
        asks you anew.
      </p>
    </>
  );
}

function AskLine({ one }: { one: Asked }): React.JSX.Element {
  return (
    <>
      “{one.step}” asks {one.profile} ({one.service}).{' '}
      {one.here
        ? 'The text stays on this computer.'
        : one.place === ''
          ? 'That program decides where the text goes.'
          : `The text goes to ${one.place}.`}
    </>
  );
}
