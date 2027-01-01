// Setting up what starts a workflow by itself: first what happens, then only
// the fields that this needs (v1.2.0).
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { shown as inWords } from '../lib/language';
import { changeStored } from '../lib/stored-workflow';
import {
  isMicrosoftMail,
  mailRefused,
  mailServiceAt,
  mailServiceOf,
} from '../lib/mail-services';
import { draftMismatch, needsOutlook } from '../lib/outlook';
import {
  automationTriggerInputs,
  followsRuns,
  isGithubKind,
  isWebKind,
  minWatcherInterval,
  normalizeWatcher,
  prepareWatcherSave,
  recordsFirst,
  validateWatcher,
  workflowConsumesInput,
  workflowConsumesPrNumber,
  type Watcher,
  type WatcherKind,
} from '../lib/scheduler';
import { offersMessages } from '../lib/business-apps';
import { isOutlookMailbox, type Mailbox, type WatchLook } from '../lib/watch';
import {
  completeAddress,
  everyText,
  intervalChoices,
  KIND_GROUPS,
  KINDS,
} from '../lib/watch-kinds';
import {
  arrivals,
  firstAgentStep,
  usesArrival,
  withArrival,
  withArrivalInputs,
} from '../lib/watch-use';
import {
  pathInputProblem,
  sameContent,
  setWorkflowDefaults,
  type Workflow,
} from '../lib/workflow';
import { useAppStore } from '../store';
import {
  AutomationInputs,
  useNestedRisks,
  withApproval,
  withOverrides,
} from './AutomationForm';
import { ChatFields } from './ChatFields';
import { DirPicker } from './DirPicker';
import { FormError, useSubmitValidation } from './FormValidation';
import { Icon } from './Icon';
import { KeyPicker } from './KeyPicker';
import {
  MailboxFolder,
  MailboxPicker,
  MailWays,
  useMailboxes,
  type MailWay,
} from './Mailboxes';
import { Notice } from './Notice';
import { StartCheck } from './Preflight';
import { TouchDetails } from './TouchLabel';
import { useUnsaved } from './useUnsaved';

export type Change = (patch: Partial<Watcher>) => void;

/** The computer of a paired browser can be too old for messages. */
const offered = (kind: WatcherKind): boolean => kind !== 'newMessage' || offersMessages();

/** What should start the workflow? One click answers. */
export function KindChoice({
  value,
  onPick,
  onTime,
}: {
  value?: WatcherKind | undefined;
  onPick: (kind: WatcherKind) => void;
  /** Opens the form for a time instead. */
  onTime?: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <>
      {onTime !== undefined && (
        <section className="watch-group" aria-label="Time">
          <h4>Time</h4>
          <div className="choice-grid">
            <button type="button" className="choice-card" onClick={onTime}>
              <span className="choice-card-icon">
                <Icon name="clock" />
              </span>
              <span className="choice-card-text">
                <strong>At a time</strong>
                <span>Once, every day, on some days or again and again.</span>
              </span>
            </button>
          </div>
        </section>
      )}
      {KIND_GROUPS.map((group) => (
        <section key={group.title} className="watch-group" aria-label={group.title}>
          <h4>{group.title}</h4>
          <div className="choice-grid">
            {group.kinds.filter(offered).map((kind) => {
              const { title, help, icon } = KINDS[kind];
              return (
                <button
                  key={kind}
                  type="button"
                  className="choice-card"
                  aria-pressed={value === undefined ? undefined : value === kind}
                  onClick={() => onPick(kind)}
                >
                  <span className="choice-card-icon">
                    <Icon name={icon} />
                  </span>
                  <span className="choice-card-text">
                    <strong>{title}</strong>
                    <span>{help}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}

export function TextField({
  id,
  label,
  value,
  onChange,
  onBlur,
  placeholder,
  hint,
  required = false,
}: {
  id: string;
  label: string;
  value: string | undefined;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  hint?: React.ReactNode;
  /** Save goes there while it is empty. */
  required?: boolean;
}): React.JSX.Element {
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="input"
        value={value ?? ''}
        placeholder={placeholder}
        aria-required={required || undefined}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      {hint !== undefined && <span className="field-hint">{hint}</span>}
    </div>
  );
}

export function WebFields({
  form,
  set,
}: {
  form: Watcher;
  set: Change;
}): React.JSX.Element {
  const entry = form.kind === 'newEntry';
  return (
    <div className="automation-fields">
      <TextField
        id="watch-address"
        required
        label={entry ? 'Address of the site or channel' : 'Address of the page'}
        value={form.address}
        placeholder={entry ? 'https://blog.example.com' : 'https://example.com/prices'}
        onChange={(address) => set({ address })}
        onBlur={() => set({ address: completeAddress(form.address ?? '') })}
        hint={
          entry
            ? 'Copy it from your browser. Orchevia finds the list of new entries by itself.'
            : 'Pages that need a sign-in cannot be read.'
        }
      />
      <TextField
        id="watch-words"
        label="Only with one of these words (optional)"
        value={form.words}
        placeholder={entry ? 'e.g. release, price' : 'e.g. sold out, 2 rooms'}
        onChange={(words) => set({ words })}
      />
    </div>
  );
}

/** The template put the same folder into the workflow (`TemplatesView.tsx`). */
const SAME_FOLDER = 'The workflow works in this folder too.';

const NO_MAILBOX = { host: '', user: '', key: '' };

/** What the person wrote, without what the form completes or chooses itself. */
function asWritten(watcher: Watcher, isNew: boolean): Watcher {
  const { mailbox, ...rest } = normalizeWatcher({
    ...watcher,
    address: completeAddress(watcher.address ?? ''),
  });
  const chosen =
    isNew && mailbox !== undefined && !mailbox.host && !mailbox.user && !mailbox.key;
  return mailbox === undefined || chosen ? rest : { ...rest, mailbox };
}

export function MailFields({
  form,
  set,
  shared,
  files = true,
  words = true,
  workflow,
  way,
  onWay,
}: {
  form: Watcher;
  set: Change;
  shared: boolean;
  /** Ask where attached files go. */
  files?: boolean;
  /** Ask for words that a mail must have. */
  words?: boolean;
  workflow: Workflow | undefined;
  way: MailWay;
  onWay: (way: MailWay) => void;
}): React.JSX.Element {
  const box: Mailbox = form.mailbox ?? NO_MAILBOX;
  const { mailboxes } = useMailboxes();
  const first = mailboxes?.[0]?.id;
  const pick = (next: MailWay): void => {
    onWay(next);
    // A folder has a name in one of them and an id in the other.
    const { host, user, key } = box;
    set({
      mailbox: {
        host,
        user,
        key,
        ...(next === 'outlook' && first !== undefined ? { account: first } : {}),
      },
    });
  };
  // Who connected Outlook most likely means it.
  const preset = useEffectEvent((account: string) => {
    if (form.mailbox !== undefined) return;
    onWay('outlook');
    set({ mailbox: { ...NO_MAILBOX, account } });
  });
  useEffect(() => {
    if (first !== undefined) preset(first);
  }, [first]);
  const outlook = way === 'outlook';
  const mismatch =
    workflow === undefined
      ? null
      : draftMismatch(workflow, outlook ? (box.account ?? first ?? '') : '');
  const change = (patch: Partial<typeof box>): void =>
    set({ mailbox: { ...box, ...patch } });
  const known = mailServiceOf(box.user);
  // The server of the address, until the person writes another one.
  const [ownHost, setOwnHost] = useState(
    box.host !== '' && box.host !== mailServiceOf(box.user)?.host,
  );
  const service = mailServiceAt(box.host);
  const refused = mailRefused(box.user, box.host);
  const showHost = ownHost || (box.user.includes('@') && known === undefined);
  const pushUiNotice = useAppStore((s) => s.pushUiNotice);
  const server = (
    <>
      <div className="automation-fields">
        <TextField
          id="watch-mail-user"
          required
          label="Your email address"
          value={box.user}
          placeholder="ana@gmail.com"
          onChange={(user) => {
            const host = mailServiceOf(user)?.host;
            change(ownHost ? { user } : { user, host: host ?? '' });
          }}
          hint={
            !showHost ? (
              <>
                {service !== undefined && `${service.name} (${service.host}). `}
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  onClick={() => setOwnHost(true)}
                >
                  Use another server
                </button>
              </>
            ) : undefined
          }
        />
        {showHost && (
          <TextField
            id="watch-mail-host"
            required
            label="Server for incoming mail"
            value={box.host}
            placeholder="imap.example.com"
            onChange={(host) => {
              setOwnHost(true);
              change({ host });
            }}
            hint="Your provider calls it the IMAP server. With Google Workspace it is imap.gmail.com."
          />
        )}
      </div>
      {refused !== null ? (
        <Notice inline variant="warn">
          {refused}{' '}
          {isMicrosoftMail(box.user, box.host) && (
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              onClick={() => pick('outlook')}
            >
              Use Outlook
            </button>
          )}
        </Notice>
      ) : (
        <>
          <KeyPicker
            label="Password for programs"
            value={box.key}
            onChange={(key) => change({ key })}
            host={box.host.trim() === '' ? null : box.host.trim()}
            suggestedName="mail"
            empty="Choose a saved password"
            password
            required
          />
          {service?.how !== undefined && (
            <p className="field-hint">
              {service.page !== undefined && (
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  onClick={() => {
                    void getBackend()
                      .openLink(service.page ?? '')
                      .catch((err: unknown) =>
                        pushUiNotice({ content: errorMessage(err), variant: 'error' }),
                      );
                  }}
                >
                  Open the {service.name} settings
                </button>
              )}{' '}
              {service.how}
            </p>
          )}
        </>
      )}
    </>
  );
  return (
    <>
      <MailWays value={way} onPick={pick} />
      {outlook ? (
        <div className="automation-fields">
          <MailboxPicker
            label="Mailbox"
            value={box.account ?? ''}
            required
            onChange={(account) => set({ mailbox: { ...NO_MAILBOX, account } })}
          />
          {isOutlookMailbox(box) && (
            <MailboxFolder
              account={box.account}
              value={box.folder ?? ''}
              name={box.folderName}
              onChange={({ id, name }) =>
                set({
                  mailbox: {
                    ...NO_MAILBOX,
                    account: box.account,
                    ...(id === '' ? {} : { folder: id, folderName: name }),
                  },
                })
              }
            />
          )}
        </div>
      ) : (
        server
      )}
      {mismatch !== null && (
        <Notice inline variant="warn">
          {mismatch}
        </Notice>
      )}
      <div className="automation-fields">
        {words && (
          <TextField
            id="watch-words"
            label="Only with one of these words (optional)"
            value={form.words}
            placeholder="e.g. invoice, order, ben@example.com"
            onChange={(next) => set({ words: next })}
            hint="In the sender or the subject."
          />
        )}
        {!outlook && (
          <TextField
            id="watch-mail-folder"
            label="Folder of the mailbox (optional)"
            value={box.folder}
            placeholder="blank = inbox"
            onChange={(folder) => change({ folder })}
          />
        )}
      </div>
      {files && (
        <DirPicker
          id="watch-dir"
          label="Save attached files in (optional)"
          example="folder"
          value={form.repoDir}
          onChange={(repoDir) => set({ repoDir })}
        />
      )}
      {shared && <p className="field-hint">{SAME_FOLDER}</p>}
      <p className="field-hint">
        This only reads. Mails stay unread, and nothing is moved or deleted.
        {files && ' Programs, scripts and documents with macros are not saved.'}
      </p>
    </>
  );
}

function RunFields({ form, set }: { form: Watcher; set: Change }): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const others = workflows.filter((one) => one.id !== form.workflowId);
  const gone =
    form.afterWorkflow !== undefined &&
    !workflows.some((one) => one.id === form.afterWorkflow);
  return (
    <div className="field">
      <label className="field-label" htmlFor="watch-after">
        Which workflow?
      </label>
      <select
        id="watch-after"
        className="input"
        value={form.afterWorkflow ?? ''}
        onChange={(e) =>
          set({ afterWorkflow: e.target.value === '' ? undefined : e.target.value })
        }
      >
        <option value="">Any other workflow</option>
        {gone && <option value={form.afterWorkflow}>Deleted workflow</option>}
        {others.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function PlaceFields({
  form,
  set,
  shared,
}: {
  form: Watcher;
  set: Change;
  shared: boolean;
}): React.JSX.Element {
  const folder = form.kind === 'folderChanged';
  return (
    <div className="automation-fields">
      <DirPicker
        id="watch-dir"
        label={folder ? 'Folder to watch' : 'Folder of the repository'}
        example={folder ? 'folder' : 'repo'}
        value={form.repoDir}
        required
        onChange={(repoDir) => set({ repoDir })}
      />
      {shared && <p className="field-hint">{SAME_FOLDER}</p>}
      {folder && (
        <TextField
          id="watch-detail"
          label="File names (optional)"
          value={form.pattern}
          placeholder="e.g. *.pdf, *.docx"
          onChange={(pattern) => set({ pattern })}
        />
      )}
      {form.kind === 'checksFailed' && (
        <TextField
          id="watch-detail"
          label="Branch (optional)"
          value={form.branch}
          placeholder="blank = your open PRs"
          onChange={(branch) => set({ branch })}
        />
      )}
      {form.kind === 'newIssue' && (
        <TextField
          id="watch-detail"
          label="Label (optional)"
          value={form.label}
          placeholder="blank = every new issue"
          onChange={(label) => set({ label })}
        />
      )}
      {!recordsFirst(form.kind) && (
        <div className="field">
          <label className="field-label" htmlFor="watch-pr">
            Number of the pull request
            {form.kind === 'reviewRequested' ? ' (optional)' : ''}
          </label>
          <input
            id="watch-pr"
            className="input"
            type="number"
            aria-required={form.kind === 'reviewRequested' ? undefined : true}
            placeholder={
              form.kind === 'reviewRequested' ? 'blank = all requested reviews' : '123'
            }
            value={form.prNumber ?? ''}
            onChange={(e) =>
              set({
                prNumber: e.target.value === '' ? undefined : Number(e.target.value),
              })
            }
          />
        </div>
      )}
    </div>
  );
}

/** Look once at the site or mailbox. Nothing starts and nothing is recorded. */
export function TryWatcher({ form }: { form: Watcher }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<{
    of: string;
    look: WatchLook | string;
  } | null>(null);
  const about = JSON.stringify([form.kind, form.address, form.words, form.mailbox]);
  const current = found?.of === about ? found.look : null;
  const look = (): void => {
    setBusy(true);
    getBackend()
      .tryWatcher({ ...form, address: completeAddress(form.address ?? '') })
      .then((got) => setFound({ of: about, look: got }))
      .catch((err: unknown) => setFound({ of: about, look: errorMessage(err) }))
      .finally(() => setBusy(false));
  };
  return (
    <div className="watch-try">
      <button type="button" className="btn" disabled={busy} onClick={look}>
        {busy ? 'Looking…' : 'Try it now'}
      </button>
      {current === null ? (
        <span className="field-hint">Looks once. Nothing starts.</span>
      ) : typeof current === 'string' ? (
        <Notice inline variant="error">
          {current}
        </Notice>
      ) : (
        <Notice inline>
          {current.text}
          {current.items.length > 0 && (
            <ul>
              {current.items.map((item, at) => (
                <li key={at}>{item}</li>
              ))}
            </ul>
          )}
        </Notice>
      )}
    </div>
  );
}

/** A workflow that does not read what arrives does the same every time. */
export function ArrivalNotice({
  form,
  workflow,
}: {
  form: Watcher;
  workflow: Workflow;
}): React.JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [told, setTold] = useState<{ id: string; added: boolean } | null>(null);
  if (told?.id === workflow.id && usesArrival(workflow, form.kind))
    return (
      <Notice inline>
        {told.added
          ? 'Added to the end of the task of that step. You can change it in the workflow.'
          : 'This workflow changed a moment ago, on another device. A step of it reads what arrives now, so nothing was added here.'}
      </Notice>
    );
  if (usesArrival(workflow, form.kind)) return null;
  const step = firstAgentStep(workflow);
  const names = arrivals(form.kind);
  const offered = withArrivalInputs(workflow, form.kind) === workflow;
  /** Without an AI step, the steps get it to pick from. */
  const add = (stepId?: string): void => {
    setBusy(true);
    setError(null);
    changeStored(workflow.id, (stored) => {
      if (usesArrival(stored, form.kind)) return null;
      if (stepId === undefined) {
        const next = withArrivalInputs(stored, form.kind);
        return next === stored ? null : next;
      }
      const next = withArrival(stored, form.kind, stepId);
      if (next === null)
        throw new Error('This step was changed elsewhere. Look which one is meant now.');
      return next;
    })
      .then(async (added) => {
        if (!added) await useAppStore.getState().refreshWorkflows();
        setTold({ id: workflow.id, added });
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        return useAppStore.getState().refreshWorkflows();
      })
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  return (
    <Notice inline variant="warn">
      This workflow does not read what arrives, so every run would do the same.{' '}
      {step === undefined && offered ? (
        <>
          Open the workflow, choose the step that needs it, and pick it under “Insert a
          result or input”: {names.map(({ label }) => label).join(', ')}.
        </>
      ) : (
        <button
          type="button"
          className="btn btn-ghost btn-inline"
          disabled={busy}
          onClick={() => add(step?.id)}
        >
          {step === undefined
            ? 'Let its steps use it'
            : `Give it to the step “${step.label}”`}
        </button>
      )}
      {error !== null && <> {error}</>}
    </Notice>
  );
}

/** When this watcher starts a run and what the run gets. */
function WatcherHint({
  form,
  workflow,
}: {
  form: Watcher;
  workflow: Workflow | undefined;
}): React.JSX.Element {
  if (!recordsFirst(form.kind))
    return (
      <p className="field-hint">
        {form.kind !== 'reviewRequested' ||
        (workflow !== undefined && workflowConsumesPrNumber(workflow))
          ? 'Every new state of a pull request starts one run. At most two run at the same time.'
          : 'This workflow does not use the number of the pull request, so all requested reviews start one run together.'}{' '}
        The first check comes right after saving.
      </p>
    );
  const reads = (name: string): boolean =>
    workflow !== undefined && workflowConsumesInput(workflow, name);
  const what: Partial<Record<WatcherKind, string>> = {
    checksFailed:
      'One run for each commit whose checks fail, once the other checks are done. After three runs without passing checks it waits until they pass.',
    newIssue: 'One run for each new issue, one after the other.',
    folderChanged: reads('filePath')
      ? 'One run for each file, one after the other. A file counts when it stays the same for one check. Hidden files, unfinished downloads and tool folders are left out.'
      : 'One run for all files found together. A file counts when it stays the same for one check. Hidden files, unfinished downloads and tool folders are left out.',
    newEntry: reads('entries')
      ? 'One run for all new entries found together.'
      : 'One run for each new entry, one after the other.',
    pageChanged:
      'One run with the text that is new on the page. Text that only disappears starts nothing.',
    newMail: 'One run for each new mail, one after the other.',
    newMessage:
      'One run for each conversation that has something new. Messages that come right after each other go together. While you answer somebody yourself, nothing starts for that conversation.',
    workflowFailed: 'One run for each failure, one after the other.',
    workflowFinished: 'One run for each result, one after the other.',
  };
  return (
    <p className="field-hint">
      {what[form.kind]}{' '}
      {form.kind === 'newMessage'
        ? 'Only what comes after saving counts.'
        : form.startWithNewest === true &&
            (isWebKind(form.kind) || form.kind === 'newMail')
          ? 'The first check comes right after saving.'
          : 'The first check comes right after saving and only records what is already there.'}
    </p>
  );
}

/** The names of the inputs that come from what happened. */
function runGets(workflow: Workflow, form: Watcher): string[] {
  return Object.keys(automationTriggerInputs(workflow, form)).filter(
    (name) => !name.startsWith('automation') && name !== 'watcherKind',
  );
}

export function formProblems(
  form: Watcher,
  hasWorkflows: boolean,
  way: MailWay,
): string[] {
  if (form.name.trim() === '') return ['Automation name must not be empty.'];
  if (!hasWorkflows || form.workflowId.trim() === '')
    return ['Pick the workflow this automation runs.'];
  if (
    form.repoDir.trim() === '' &&
    (isGithubKind(form.kind) || form.kind === 'folderChanged')
  )
    return [
      `${form.kind === 'folderChanged' ? 'A folder to watch' : 'The folder of the repository'} is required (Browse… or type it).`,
    ];
  const outlook = isOutlookMailbox(form.mailbox);
  if (form.kind === 'newMail' && way === 'outlook' && !outlook)
    return ['Connect or choose your Outlook mailbox.'];
  const refused =
    form.kind === 'newMail' && !outlook
      ? mailRefused(form.mailbox?.user ?? '', form.mailbox?.host)
      : null;
  if (refused !== null) return [refused];
  // A detail of another trigger is not shown, so it must not block either.
  return validateWatcher(normalizeWatcher(form));
}

export function WatcherEditor({
  initial,
  isNew,
  kindKnown = false,
  onCancel,
  onSave,
  onTime,
  onAlongside,
}: {
  initial: Watcher;
  /** Asks first what should start the workflow. */
  isNew: boolean;
  /** Another page knows already what starts it. */
  kindKnown?: boolean;
  onCancel: () => void;
  onSave: (watcher: Watcher) => Promise<void>;
  /** A time should start it instead of something that happens. */
  onTime?: (() => void) | undefined;
  /** Compare it with the own work first, instead of turning it on. */
  onAlongside?: ((watcher: Watcher) => void) | undefined;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const [choosing, setChoosing] = useState(isNew && !kindKnown);
  const [chosen, setChosen] = useState(!isNew || kindKnown);
  const [form, setForm] = useState<Watcher>({ ...initial });
  // What the form looked like before the person wrote anything in it.
  const [begun, setBegun] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Until the person chooses, the mailbox is of the kind that the workflow needs.
  const [chosenWay, setMailWay] = useState<MailWay | null>(
    isOutlookMailbox(initial.mailbox)
      ? 'outlook'
      : isNew && !(initial.mailbox?.user ?? '')
        ? null
        : 'imap',
  );
  const set: Change = (patch) => {
    setSaveError(null);
    setForm((f) => ({ ...f, ...patch }));
  };
  const changed = !sameContent(asWritten(form, isNew), asWritten(begun, isNew));
  useUnsaved(changed);
  // The pressed button is gone with its page, so the keyboard goes on at the
  // top of the next one.
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(choosing);
  useEffect(() => {
    if (shown.current !== choosing) title.current?.focus();
    shown.current = choosing;
  }, [choosing]);
  const changeKind = (kind: WatcherKind): void => {
    setChoosing(false);
    setChosen(true);
    if (kind === form.kind && chosen) return;
    // How often to look and the name follow, unless the person changed them.
    const before = KINDS[form.kind];
    const kept = form.checkIntervalSecs !== before.every;
    const checkIntervalSecs =
      kept && form.checkIntervalSecs >= minWatcherInterval(kind)
        ? form.checkIntervalSecs
        : KINDS[kind].every;
    const untouched = Object.values(KINDS).some(
      ({ name }) => name === form.name || inWords(name) === form.name,
    );
    // The folder of a repository is no place for the files of mails.
    const place = (of: WatcherKind): string =>
      isGithubKind(of) ? 'repository' : of === 'folderChanged' ? 'watched' : of;
    const patch: Partial<Watcher> = {
      kind,
      checkIntervalSecs,
      ...(place(kind) === place(form.kind) ? {} : { repoDir: '' }),
      name: untouched || form.name === '' ? inWords(KINDS[kind].name) : form.name,
    };
    // Only choosing what starts it is quickly done again.
    if (isNew && !changed) setBegun({ ...form, ...patch });
    set(patch);
  };
  const workflow = workflows.find((item) => item.id === form.workflowId)?.definition;
  const mailWay: MailWay =
    chosenWay ?? (workflow !== undefined && needsOutlook(workflow) ? 'outlook' : 'imap');
  /** Those that work with what arrives come first. */
  const fitting = workflows.filter(({ definition }) => {
    const reads = usesArrival(definition, form.kind);
    return form.kind === 'newMail' && form.mailbox?.account === undefined
      ? reads && (chosenWay !== 'imap' || !needsOutlook(definition))
      : reads;
  });
  const others = workflows.filter((one) => !fitting.includes(one));
  // As it is saved: completing an address must not count as another change,
  // which would check again and switch the button off under the pointer.
  const ready = useMemo(
    () => normalizeWatcher({ ...form, address: completeAddress(form.address ?? '') }),
    [form],
  );
  const errors = formProblems(ready, workflow !== undefined, mailWay);
  const nested = useNestedRisks(workflow);
  const checked = useMemo(() => withApproval(ready, nested.risks), [ready, nested.risks]);
  const placed =
    form.repoDir.trim() !== '' ||
    !(isGithubKind(form.kind) || form.kind === 'folderChanged');
  const scopeKey =
    form.enabled && placed && form.workflowId.trim() !== '' && !nested.waiting
      ? JSON.stringify({ watcher: checked, definition: workflow })
      : null;
  const [scopeResult, setScopeResult] = useState<{
    key: string;
    issues: string[];
  } | null>(null);
  const checkingScope = scopeKey !== null && scopeResult?.key !== scopeKey;
  useEffect(() => {
    if (scopeKey === null) return;
    let active = true;
    const timer = setTimeout(() => {
      void getBackend()
        .watcherScopeIssues(checked)
        .then((issues) => {
          if (active) setScopeResult({ key: scopeKey, issues });
        })
        .catch((err: unknown) => {
          if (active) setScopeResult({ key: scopeKey, issues: [errorMessage(err)] });
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [checked, scopeKey]);
  const path =
    workflow === undefined
      ? null
      : pathInputProblem(workflow, withOverrides(ready, workflow).inputs ?? {});
  const validation = useSubmitValidation([
    ...errors,
    ...(path === null ? [] : [path]),
    ...(scopeResult?.key === scopeKey ? scopeResult.issues : []),
  ]);
  // A new workflow from a template got its folder a moment ago. Another one
  // here is meant for both, or its files would still go to the first one.
  const [begunIn, setBegunIn] = useState(initial.repoDir);
  // Until the person has read that another device chose a folder of its own.
  const [agreed, setAgreed] = useState(
    isNew &&
      kindKnown &&
      initial.repoDir !== '' &&
      workflow?.defaults?.repoDir === initial.repoDir,
  );
  const oneFolder =
    agreed && form.kind === initial.kind && form.workflowId === initial.workflowId;
  const sharesFolder = oneFolder && workflow?.defaults?.repoDir === begunIn;
  const save = (): void => {
    setSaving(true);
    setSaveError(null);
    const move = (from: string, to: string): Promise<boolean> =>
      changeStored(form.workflowId, (stored) =>
        stored.defaults?.repoDir === from
          ? setWorkflowDefaults(stored, to, stored.defaults.branch ?? '')
          : null,
      );
    void (async () => {
      const folder = ready.repoDir.trim();
      let moved = false;
      try {
        if (oneFolder && folder !== '') {
          moved = folder !== begunIn && (await move(begunIn, folder));
          if (!moved) {
            // Another device can have chosen one too. The same folder is fine.
            const now = (await getBackend().getWorkflow(form.workflowId))?.definition
              .defaults?.repoDir;
            if (now !== folder) {
              await useAppStore.getState().refreshWorkflows();
              setAgreed(false);
              throw new Error(
                `The workflow now works in ${now === undefined || now === '' ? 'a folder of its own' : now}. Look at the folder here, then save again.`,
              );
            }
          }
        }
        await onSave(withApproval(withOverrides(ready, workflow), nested.risks));
      } catch (err: unknown) {
        // Without the watcher, the workflow keeps the folder that it had.
        if (moved) await move(folder, begunIn).catch(() => setBegunIn(folder));
        setSaveError(errorMessage(err));
        setSaving(false);
      }
    })();
  };

  if (choosing)
    return (
      <>
        <h3 className="modal-title" ref={title} tabIndex={-1}>
          What should start the workflow?
        </h3>
        <div className="modal-body">
          <KindChoice
            value={chosen ? form.kind : undefined}
            onPick={changeKind}
            onTime={isNew && !kindKnown ? onTime : undefined}
          />
        </div>
        <div className="modal-footer">
          <button
            className="btn btn-ghost"
            onClick={() => (chosen ? setChoosing(false) : onCancel())}
          >
            {chosen ? 'Back' : 'Cancel'}
          </button>
        </div>
      </>
    );

  const { title: kindTitle, icon } = KINDS[form.kind];
  const web = isWebKind(form.kind);
  const mail = form.kind === 'newMail';
  const message = form.kind === 'newMessage';
  // Only the first check can start with the newest one.
  const firstCheck =
    isNew || prepareWatcherSave(ready, initial).lastCheckedAt === undefined;
  return (
    <>
      <h3 className="modal-title" ref={title} tabIndex={-1}>
        {isNew ? 'New automation' : 'Automation'}
      </h3>
      <div className="modal-body">
        <div className="watch-when">
          <span className="choice-card-icon">
            <Icon name={icon} />
          </span>
          <span>
            <span className="field-label">Start when</span>
            <strong>{kindTitle}</strong>
          </span>
          <button type="button" className="btn" onClick={() => setChoosing(true)}>
            Change
          </button>
        </div>
        {web ? (
          <WebFields form={form} set={set} />
        ) : mail ? (
          <MailFields
            form={form}
            set={set}
            shared={sharesFolder}
            workflow={workflow}
            way={mailWay}
            onWay={setMailWay}
          />
        ) : message ? (
          <>
            <ChatFields
              rule={form.chat}
              onChange={(chat) => set({ chat })}
              onPreset={(chat) => {
                setBegun((before) => ({ ...before, chat }));
                set({ chat });
              }}
            />
            <TextField
              id="watch-words"
              label="Only with one of these words (optional)"
              value={form.words}
              placeholder="e.g. order, price, booking"
              onChange={(words) => set({ words })}
              hint="For the first message. Once a workflow has answered, the next messages of that conversation count too."
            />
          </>
        ) : followsRuns(form.kind) ? (
          <RunFields form={form} set={set} />
        ) : (
          <PlaceFields form={form} set={set} shared={sharesFolder} />
        )}
        {(web || (mail && (mailWay === 'imap' || isOutlookMailbox(form.mailbox)))) && (
          <TryWatcher form={form} />
        )}
        <div className="automation-fields">
          <div className="field">
            <label className="field-label" htmlFor="watch-wf">
              Workflow to run
            </label>
            <select
              id="watch-wf"
              className="input"
              value={form.workflowId}
              onChange={(e) =>
                set({
                  workflowId: e.target.value,
                  inputs: {},
                  ...(form.afterWorkflow === e.target.value
                    ? { afterWorkflow: undefined }
                    : {}),
                })
              }
            >
              {workflow === undefined && (
                <option value={form.workflowId}>
                  {form.workflowId === '' ? 'Choose a workflow…' : 'Deleted workflow'}
                </option>
              )}
              {fitting.length === 0 || others.length === 0 ? (
                workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))
              ) : (
                <>
                  <optgroup label="Work with what arrives">
                    {fitting.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Other workflows">
                    {others.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </optgroup>
                </>
              )}
            </select>
          </div>
          {!message && (
            <div className="field">
              <label className="field-label" htmlFor="watch-interval">
                Look every
              </label>
              <select
                id="watch-interval"
                className="input"
                value={form.checkIntervalSecs}
                onChange={(e) => set({ checkIntervalSecs: Number(e.target.value) })}
              >
                {intervalChoices(form.kind, form.checkIntervalSecs).map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {everyText(seconds)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {workflow !== undefined && <ArrivalNotice form={form} workflow={workflow} />}
        <TextField
          id="watch-name"
          required
          label="Name"
          value={form.name}
          onChange={(name) => set({ name })}
        />
        {workflow !== undefined && (
          <AutomationInputs
            key={form.workflowId}
            form={form}
            workflow={workflow}
            onChange={(inputs) =>
              setForm((current) =>
                current.workflowId === form.workflowId ? { ...current, inputs } : current,
              )
            }
          />
        )}
        <div className="watch-checks">
          {(web || mail) && firstCheck && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={form.startWithNewest === true}
                onChange={(e) => set({ startWithNewest: e.target.checked })}
              />
              Also start once now with the newest one, to see the result
            </label>
          )}
          <label className="check-row">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => set({ enabled: e.target.checked })}
            />
            On: the workflow starts by itself
          </label>
        </div>
        {onAlongside !== undefined &&
          ['folderChanged', 'newMail', 'newEntry'].includes(form.kind) && (
            <p className="field-hint">
              Not sure yet? It can first only prepare suggestions, and you compare them
              with what you do yourself.{' '}
              <button
                type="button"
                className="btn btn-inline"
                onClick={() => onAlongside(form)}
              >
                Work alongside me
              </button>
            </p>
          )}
        {workflow !== undefined && (
          <StartCheck
            workflow={workflow}
            by={{ kind: 'watcher', watcher: withOverrides(checked, workflow) }}
            inForm
            unsaved={JSON.stringify(form) !== JSON.stringify(initial)}
            onLeave={onCancel}
          />
        )}
        {workflow !== undefined && <TouchDetails workflow={workflow} open />}
        {nested.notice}
        <WatcherHint form={form} workflow={workflow} />
        {workflow !== undefined && (
          <details className="field-hint">
            <summary>What a run gets</summary>
            {runGets(workflow, form).map((name) => (
              <span key={name}>
                <code>{`{{input.${name}}}`}</code>{' '}
              </span>
            ))}
          </details>
        )}
      </div>
      <div className="modal-footer">
        <FormError error={validation.error ?? saveError} />
        <button className="btn btn-ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          disabled={checkingScope || nested.waiting || saving}
          onClick={(e) =>
            validation.attempt(save, e.currentTarget.closest('.modal-card'))
          }
        >
          {saving ? 'Saving…' : 'Save automation'}
        </button>
      </div>
    </>
  );
}
