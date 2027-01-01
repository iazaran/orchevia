/**
 * Outlook and Microsoft 365 (mirror of `orchevia-core` `outlook.rs`): the
 * connected mailboxes and the reply drafts that a step writes there. What
 * opens a mailbox stays in the credential store of the computer and never
 * comes here.
 */
import { cleanHost } from './keys';
import { shown } from './language';
import type { NodeConfig, Workflow, WorkflowInput } from './workflow';

/** The registration that a company made itself (**Advanced**). */
export interface OutlookApp {
  clientId: string;
  /** Only for a registration that takes the accounts of one company. */
  tenant: string;
}

export interface OutlookSetup {
  canSignIn: boolean;
  /** This build has the application ID of Orchevia. */
  builtIn: boolean;
  own: OutlookApp;
}

export interface OutlookAccount {
  id: string;
  name: string;
  address: string;
  connectedAt: string;
  /** Outlook.com, Hotmail and Live, not one of a company or a school. */
  personal: boolean;
  /** What the person has to do before it works again. */
  problem?: string;
  /** What it allows besides mail, for steps in Excel, OneDrive and others. */
  more?: string[];
}

export interface OutlookFolder {
  /** Empty for the inbox. */
  id: string;
  /** With the folders above it, such as `Inbox / Orders`. */
  name: string;
}

/** What a **Send a message** step says when it writes a draft instead. */
export interface ReplyDraft {
  /** The id of a connected mailbox, or `{{input.mailAccount}}`. */
  account: string;
  /** The mail that it answers, such as `{{input.mailId}}`. */
  replyTo: string;
  /** Also to everyone else who got the mail. */
  all?: boolean;
}

/** A draft as Microsoft has it: `message.draft` of the result. */
export interface WrittenDraft {
  account: string;
  id: string;
  thread: string;
  /** Opens it in Outlook on the web. Empty when Microsoft gave none. */
  link: string;
  subject: string;
  to: string[];
}

export type DraftState = 'waiting' | 'changed' | 'sent' | 'gone';

export interface DraftNow {
  state: DraftState;
  /** Null when it is gone. */
  draft: WrittenDraft | null;
}

/** The longest text of a draft, in characters. */
export const MAX_REPLY = 50_000;

/** What an automation with an Outlook mailbox gives to a run. */
export const DRAFT_ACCOUNT = '{{input.mailAccount}}';
export const DRAFT_MAIL = '{{input.mailId}}';

/** Where the person takes the permission away again. */
export const outlookAccessPage = (
  account: Pick<OutlookAccount, 'personal'>,
): { url: string; how: string } =>
  account.personal
    ? {
        url: 'https://account.microsoft.com/privacy/app-access',
        how: 'Choose Orchevia there and remove it.',
      }
    : {
        url: 'https://myapplications.microsoft.com/',
        how: 'Open the menu “…” of Orchevia there, then “Manage your application” and “Revoke permissions”. When your administrator gave the permission, only they can take it away.',
      };

const isNumber = (id: string): boolean =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

/** What is wrong with a registration. Mirrors `App::problem`. */
export function outlookAppProblem(app: OutlookApp): string | null {
  const clientId = app.clientId.trim();
  const tenant = app.tenant.trim();
  if (clientId === '') return tenant === '' ? null : 'Enter the application ID too.';
  if (!isNumber(clientId))
    return 'The application ID looks like 00001111-aaaa-2222-bbbb-3333cccc4444.';
  return tenant === '' ||
    isNumber(tenant) ||
    (/^[^*].*\./.test(tenant) && cleanHost(tenant) === tenant.toLowerCase())
    ? null
    : 'The directory ID looks like 00001111-aaaa-2222-bbbb-3333cccc4444, or like example.com.';
}

/** An id as Microsoft makes them. Mirrors `is_id`. */
export const isOutlookId = (text: string): boolean =>
  text.length <= 1000 && /^[\w=+/.][\w=+/.-]*$/.test(text) && /[^.]/.test(text);

/** What is wrong with a reply draft. Mirrors `ReplyDraft::problems`. */
export function replyDraftProblems(draft: ReplyDraft, config: NodeConfig): string[] {
  const problems: string[] = [];
  if (draft.account.trim() === '') problems.push('Choose the mailbox for the draft.');
  if (draft.replyTo.trim() === '')
    problems.push('Choose the mail that the draft answers.');
  if ((config.subject ?? config.sendTo) !== undefined)
    problems.push(
      'A reply draft has the title and the people of the mail that it answers. Remove the title and the service.',
    );
  return problems;
}

/** What this computer lacks for the draft. Mirrors `reply_draft::missing`. */
export function replyDraftSetupProblem(
  draft: ReplyDraft,
  accounts: readonly OutlookAccount[],
): string | null {
  const id = draft.account.trim();
  // Only the mail that starts the run says which one.
  if (id.includes('{{')) return null;
  const account = accounts.find((one) => one.id === id);
  if (account === undefined)
    return 'The mailbox for the draft is not connected on this computer. Connect it in Settings under Apps, or choose another one in the step.';
  return account.problem === undefined ? null : `${account.address}: ${account.problem}`;
}

/** How a sentence names the mailbox of a draft. */
export function draftPlace(
  draft: ReplyDraft,
  accounts: readonly OutlookAccount[] | undefined,
): string {
  const id = draft.account.trim();
  if (id.includes('{{')) return shown('the Outlook mailbox that the mail came to');
  return (
    accounts?.find((one) => one.id === id)?.address ??
    shown('an Outlook mailbox that you choose')
  );
}

/** One line about a step that writes a draft. */
export const replyDraftText = (
  draft: ReplyDraft,
  accounts?: readonly OutlookAccount[],
): string =>
  `Writes a reply draft${draft.all === true ? ' to everyone' : ''} into ${draftPlace(draft, accounts)}`;

const FROM_WATCHER =
  'An automation that waits for new mails in Outlook fills this in. Leave it empty.';

/** What a step that writes a draft reads, when nobody typed something else. */
const DRAFT_INPUTS: readonly WorkflowInput[] = [
  { name: 'mailId', label: 'Mail in Outlook', description: FROM_WATCHER },
  { name: 'mailAccount', label: 'Mailbox in Outlook', description: FROM_WATCHER },
];

/**
 * The workflow with the inputs that its reply drafts read. The person chooses
 * "the mail that started the run" and never sees that this is an input.
 */
export function withDraftInputs(workflow: Workflow): Workflow {
  const texts = workflow.nodes
    .flatMap(({ type, config: { draft } }) =>
      type === 'message' && draft !== undefined ? [draft.account, draft.replyTo] : [],
    )
    .join('\n');
  const known = new Set((workflow.inputs ?? []).map(({ name }) => name));
  const missing = DRAFT_INPUTS.filter(
    ({ name }) => !known.has(name) && texts.includes(`{{input.${name}}}`),
  );
  return missing.length === 0
    ? workflow
    : { ...workflow, inputs: [...(workflow.inputs ?? []), ...missing] };
}

/** It writes its answers as drafts of Outlook, so its mails come from there. */
export const needsOutlook = (workflow: Workflow): boolean =>
  workflow.nodes.some(
    ({ type, config: { draft } }) =>
      type === 'message' && draft?.replyTo.includes(DRAFT_MAIL) === true,
  );

/**
 * Why the reply drafts of a workflow do not fit the mailbox that starts it, or
 * null. A mail can only be answered where it is.
 */
export function draftMismatch(workflow: Workflow, account: string): string | null {
  const drafts = workflow.nodes.flatMap(({ type, config: { draft } }) =>
    type === 'message' && draft?.replyTo.includes(DRAFT_MAIL) === true ? [draft] : [],
  );
  if (drafts.length === 0) return null;
  if (account === '')
    return 'This workflow writes reply drafts in Outlook, so it needs an Outlook mailbox here.';
  return drafts.every(
    (draft) => draft.account.includes('{{') || draft.account === account,
  )
    ? null
    : 'A step of this workflow writes its draft into another mailbox. It can only answer mails of that one. Choose the same mailbox in both places.';
}

const isText = (value: unknown): value is string => typeof value === 'string';

/** The draft in the data of a step's result, or null. */
export function draftOf(structured: string | undefined): WrittenDraft | null {
  try {
    const data = JSON.parse(structured ?? '') as { message?: { draft?: unknown } } | null;
    const draft = data?.message?.draft as Partial<WrittenDraft> | undefined;
    if (!isText(draft?.id) || !isText(draft.account) || !isText(draft.thread))
      return null;
    return {
      account: draft.account,
      id: draft.id,
      thread: draft.thread,
      link: isText(draft.link) && draft.link.startsWith('https://') ? draft.link : '',
      subject: isText(draft.subject) ? draft.subject : '',
      to: Array.isArray(draft.to) ? draft.to.filter(isText) : [],
    };
  } catch {
    return null;
  }
}

/** What became of a draft, in one sentence. */
export const DRAFT_STATES: Record<DraftState, string> = {
  waiting: 'The draft waits for you in Outlook, as it was written.',
  changed: 'The draft waits for you in Outlook. Somebody changed its text.',
  sent: 'It was sent.',
  gone: 'The draft is no longer there. Somebody deleted it, or sent it.',
};
