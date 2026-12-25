/**
 * The connected mailboxes of the preview: made-up people, folders and drafts.
 * It behaves as `orchevia-core` `outlook.rs` and contacts nobody.
 */
import {
  MAX_REPLY,
  outlookAppProblem,
  type DraftNow,
  type OutlookAccount,
  type OutlookApp,
  type OutlookFolder,
  type OutlookSetup,
  type WrittenDraft,
} from './outlook';
import type { OutsideAction } from './actions';
import { renderPromptStrict } from './agents';
import type { NodeConfig } from './workflow';

const ACCOUNTS = 'outlook.accounts';
const APP = 'outlook.app';
const DRAFTS = 'outlook.drafts';

export const MOCK_NOT_CONNECTED =
  'This mailbox is not connected on this computer. Connect it in Settings under Apps, or choose another one.';
const MOCK_SIGN_IN_AGAIN =
  'Microsoft asks you to sign in again. Open Settings under Apps and choose “Sign in again”.';

/** Who signs in here, one after the other. */
const PEOPLE = [
  {
    id: 'outlook-00000000000000a1',
    name: 'Ada Sample',
    address: 'ada@example.com',
    personal: true,
  },
  {
    id: 'outlook-00000000000000b2',
    name: 'Sample Office',
    address: 'office@example.org',
    personal: false,
  },
] as const;

const FOLDERS: readonly OutlookFolder[] = [
  { id: '', name: 'Inbox' },
  { id: 'sample-folder-orders', name: 'Inbox / Orders' },
  { id: 'sample-folder-archive', name: 'Archive' },
  { id: 'sample-folder-invoices', name: 'Invoices' },
];

/** The newest mails in the inbox and in every other folder. */
export const mockMails = (folder: string): string[] =>
  folder === ''
    ? ['Sample shop: Your invoice', 'Sample friend: Dinner on Friday?']
    : ['Sample shop: Your invoice'];

interface Kept extends WrittenDraft {
  text: string;
}

interface Store {
  get: (key: string) => string | undefined;
  set: (key: string, value: string) => void;
}

const strict = (text: string, vars: Record<string, string>): string => {
  const result = renderPromptStrict(text, vars);
  if ('error' in result) throw new Error(result.error);
  return result.rendered;
};

/** The text of a draft, and where it goes. Mirrors `text_of` and `place_of`. */
export function mockReply(
  config: NodeConfig,
  vars: Record<string, string>,
): { text: string; account: string; mail: string } {
  const text = strict(config.message ?? '', vars).trim();
  const count = Array.from(text).length;
  if (count === 0) throw new Error('The reply is empty, so there is nothing to write.');
  if (count > MAX_REPLY)
    throw new Error(
      `The reply is longer than ${String(MAX_REPLY)} characters. Make it shorter.`,
    );
  return {
    text,
    account: strict(config.draft?.account ?? '', vars).trim(),
    mail: strict(config.draft?.replyTo ?? '', vars).trim(),
  };
}

export class MockOutlook {
  /** Whether this build has the application ID of Orchevia. */
  builtIn = true;
  private waiting: {
    again: string | null;
    more: readonly string[];
    done: (by: boolean) => void;
  } | null = null;
  private ended: Promise<boolean> | null = null;

  constructor(
    private readonly store: Store,
    /** How long the made-up person takes in their browser. */
    private readonly takes = 700,
  ) {}

  private read<T>(key: string, empty: T): T {
    const text = this.store.get(key);
    return text === undefined ? empty : (JSON.parse(text) as T);
  }

  setup(): OutlookSetup {
    const own = this.read<OutlookApp>(APP, { clientId: '', tenant: '' });
    return { canSignIn: this.builtIn || own.clientId !== '', builtIn: this.builtIn, own };
  }

  saveApp(app: OutlookApp): OutlookSetup {
    const own = {
      clientId: app.clientId.trim().toLowerCase(),
      tenant: app.tenant.trim().toLowerCase(),
    };
    const problem = outlookAppProblem(own);
    if (problem !== null) throw new Error(problem);
    this.store.set(APP, JSON.stringify(own));
    return this.setup();
  }

  accounts(): OutlookAccount[] {
    return this.read<OutlookAccount[]>(ACCOUNTS, []);
  }

  /** The mailbox when it is ready to be used. */
  open(id: string): OutlookAccount {
    const account = this.accounts().find((one) => one.id === id);
    if (account === undefined) throw new Error(MOCK_NOT_CONNECTED);
    if (account.problem !== undefined) throw new Error(account.problem);
    return account;
  }

  /** Empty in place of Microsoft's page: the preview contacts nobody. */
  begin(again?: string, more: readonly string[] = []): string {
    if (!this.setup().canSignIn)
      throw new Error('This version of Orchevia cannot sign in to Microsoft yet.');
    if (again !== undefined && !this.accounts().some((one) => one.id === again))
      throw new Error(MOCK_NOT_CONNECTED);
    this.cancel();
    this.ended = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(true), this.takes);
      this.waiting = {
        again: again ?? null,
        more,
        done: (by) => {
          clearTimeout(timer);
          resolve(by);
        },
      };
    });
    return '';
  }

  /** Null when it was cancelled. */
  async finish(): Promise<OutlookAccount | null> {
    const mine = this.waiting;
    if (mine === null || this.ended === null) throw new Error('No sign-in is going on.');
    const signedIn = await this.ended;
    if (this.waiting === mine) this.waiting = null;
    if (!signedIn) return null;
    const all = this.accounts();
    const person =
      PEOPLE.find(({ id }) =>
        mine.again === null ? !all.some((one) => one.id === id) : id === mine.again,
      ) ?? PEOPLE[0];
    // What it allowed before stays allowed.
    const before = all.find((one) => one.id === person.id)?.more ?? [];
    const allowed = [...new Set([...before, ...mine.more])].sort();
    const account: OutlookAccount = {
      ...person,
      connectedAt: new Date().toISOString(),
      ...(allowed.length > 0 && { more: allowed }),
    };
    this.store.set(
      ACCOUNTS,
      JSON.stringify([...all.filter((one) => one.id !== account.id), account]),
    );
    return account;
  }

  cancel(): void {
    this.waiting?.done(false);
    this.waiting = null;
  }

  disconnect(id: string): void {
    this.store.set(
      ACCOUNTS,
      JSON.stringify(this.accounts().filter((one) => one.id !== id)),
    );
  }

  /** As when the person took the permission away at Microsoft. */
  revoke(id: string): void {
    this.store.set(
      ACCOUNTS,
      JSON.stringify(
        this.accounts().map((one) =>
          one.id === id ? { ...one, problem: MOCK_SIGN_IN_AGAIN } : one,
        ),
      ),
    );
  }

  folders(id: string): OutlookFolder[] {
    this.open(id);
    return [...FOLDERS];
  }

  /** Writes the draft of a step once. `before`: an earlier try wrote it. */
  write(
    config: NodeConfig,
    vars: Record<string, string>,
    approved?: string,
    before?: Pick<OutsideAction, 'externalId' | 'url'>,
  ): Kept {
    const { account, mail, ...made } = mockReply(config, vars);
    const text = approved ?? made.text;
    if (mail === '')
      throw new Error(
        'There is no mail to answer. Start this workflow with an automation that waits for new mails in Outlook.',
      );
    this.open(account);
    const drafts = this.read<Kept[]>(DRAFTS, []);
    const draft: Kept = {
      account,
      id: before?.externalId ?? `sample-draft-${String(drafts.length + 1)}`,
      thread: `sample-thread-${mail}`.slice(0, 200),
      link: before?.url ?? '',
      subject: `Re: ${vars['input.mailSubject'] ?? 'Sample mail'}`,
      to: [
        vars['input.mailFrom'] ?? 'friend@example.net',
        ...(config.draft?.all === true ? ['team@example.net'] : []),
      ],
      text,
    };
    if (before === undefined)
      this.store.set(DRAFTS, JSON.stringify([...drafts, draft].slice(-50)));
    return draft;
  }

  look(draft: WrittenDraft, text: string): DraftNow {
    this.open(draft.account);
    const now = this.read<Kept[]>(DRAFTS, []).find(({ id }) => id === draft.id);
    if (now === undefined) return { state: 'gone', draft: null };
    const { text: written, ...rest } = now;
    return { state: written === text ? 'waiting' : 'changed', draft: rest };
  }
}
