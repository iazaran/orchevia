import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import cases from '../test/outlook.json';
import { MockOutlook } from './mock-outlook';
import {
  DRAFT_ACCOUNT,
  DRAFT_MAIL,
  draftOf,
  isOutlookId,
  outlookAccessPage,
  outlookAppProblem,
  replyDraftProblems,
  replyDraftSetupProblem,
  withDraftInputs,
  type OutlookAccount,
  type ReplyDraft,
} from './outlook';
import { insertStep } from './add-step';
import { STEP_CHOICES } from './step-choices';
import { touchLabel, touchLine } from './touch';
import {
  createEmptyWorkflow,
  stepMeta,
  validateWorkflowLocal,
  type NodeConfig,
} from './workflow';

/** The desktop core reads the same cases (`outlook/tests.rs`). */
describe('shared rules for Outlook', () => {
  it('says the same problems with the same words', () => {
    for (const [app, problem] of cases.apps as [
      { clientId: string; tenant: string },
      string | null,
    ][])
      expect([app, outlookAppProblem(app)]).toEqual([app, problem]);
    for (const [config, problems] of cases.drafts as [
      NodeConfig & { draft: ReplyDraft },
      string[],
    ][])
      expect(replyDraftProblems(config.draft, config)).toEqual(problems);
  });

  it('knows an id of Microsoft', () => {
    expect(cases.ids.filter((id) => !isOutlookId(id))).toEqual([]);
    expect(cases.badIds.filter(isOutlookId)).toEqual([]);
  });
});

const ADA: OutlookAccount = {
  id: 'outlook-1',
  name: 'Ada',
  address: 'ada@example.com',
  connectedAt: '2026-12-24T08:00:00Z',
  personal: true,
};

describe('a step that writes a reply draft', () => {
  const choice = STEP_CHOICES.find(({ id }) => id === 'reply-draft');
  const config = choice?.config({ text: 'Hi', name: 'x', verdict: false, failed: null });
  if (choice === undefined || config === undefined) throw new Error('no such choice');

  it('works as soon as it is added, without a word about inputs', () => {
    const { workflow } = insertStep(
      createEmptyWorkflow('Mails'),
      { kind: choice.kind, label: choice.label, config },
      null,
      { x: 0, y: 0 },
    );
    const missing = (of: typeof workflow): string[] =>
      validateWorkflowLocal(of)
        .filter(({ code }) => code === 'step-variable-unknown')
        .map(({ message }) => message);
    expect(missing(workflow)).toHaveLength(2);
    const ready = withDraftInputs(workflow);
    expect(missing(ready)).toEqual([]);
    expect(ready.inputs?.map(({ name, required }) => [name, required])).toEqual([
      ['mailId', undefined],
      ['mailAccount', undefined],
    ]);
    // Nothing to add changes nothing, so the canvas is not dirty.
    expect(withDraftInputs(ready)).toBe(ready);
  });

  it('is named with its mailbox and does not count as sending', () => {
    const workflow = createEmptyWorkflow('Mails');
    const label = (draft: ReplyDraft): ReturnType<typeof touchLabel> =>
      touchLabel(
        {
          ...workflow,
          nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
            {
              id: 'a',
              type: 'message',
              position: { x: 0, y: 0 },
              config: { message: 'Hi', draft },
            },
          ],
          edges: [{ id: 'e', source: 'start', target: 'a' }],
        },
        { profiles: [], mailboxes: [ADA], lookup: () => undefined },
      );
    const mine = label({ account: ADA.id, replyTo: DRAFT_MAIL });
    expect(mine.touches).toMatchObject([
      {
        group: 'sends',
        what: 'Writes reply drafts, which only you can send, into',
        where: ['ada@example.com'],
      },
    ]);
    expect(touchLine(mine)).toBe('Writes drafts into your mailbox');
    expect(
      label({ account: DRAFT_ACCOUNT, replyTo: DRAFT_MAIL }).touches[0]?.where,
    ).toEqual(['the Outlook mailbox that the mail came to']);
  });

  it('says what this computer lacks', () => {
    const problem = (account: string, all: OutlookAccount[]): string | null =>
      replyDraftSetupProblem({ account, replyTo: DRAFT_MAIL }, all);
    // Only the mail that starts the run says which one.
    expect(problem(DRAFT_ACCOUNT, [])).toBeNull();
    expect(problem(DRAFT_ACCOUNT, [ADA])).toBeNull();
    expect(problem('outlook-2', [ADA])).toMatch(/choose another one in the step/);
    expect(problem(ADA.id, [{ ...ADA, problem: 'Sign in again.' }])).toBe(
      'ada@example.com: Sign in again.',
    );
  });

  it('reads a written draft and trusts no odd link', () => {
    const draft = { account: 'a', id: 'b', thread: 'c', link: 'https://x.example/' };
    const text = (more: object): string =>
      JSON.stringify({ message: { draft: { ...draft, ...more } } });
    expect(draftOf(text({ subject: 'Re: Hi', to: ['ben@example.org', 7] }))).toEqual({
      ...draft,
      subject: 'Re: Hi',
      to: ['ben@example.org'],
    });
    expect(draftOf(text({ link: 'javascript:alert(1)' }))?.link).toBe('');
    for (const none of [undefined, '', 'null', '{}', '{"message":{"sentTo":["Inbox"]}}'])
      expect(draftOf(none)).toBeNull();
  });
});

it('leads to the page where the permission is taken away', () => {
  expect(outlookAccessPage({ personal: true }).url).toContain('account.microsoft.com');
  expect(outlookAccessPage({ personal: false }).how).toContain('administrator');
});

describe('the mailboxes of the preview', () => {
  const kept = new Map<string, string>();
  const make = (): MockOutlook =>
    new MockOutlook({
      get: (key) => kept.get(key),
      set: (key, value) => kept.set(key, value),
    });
  beforeEach(() => {
    kept.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const signIn = async (
    outlook: MockOutlook,
    again?: string,
  ): Promise<OutlookAccount | null> => {
    expect(outlook.begin(again)).toBe('');
    const done = outlook.finish();
    await vi.runAllTimersAsync();
    return done;
  };

  it('signs in, twice, and again to the same mailbox', async () => {
    const outlook = make();
    const first = await signIn(outlook);
    const second = await signIn(outlook);
    if (first === null || second === null) throw new Error('not signed in');
    expect(outlook.accounts()).toEqual([first, second]);
    outlook.revoke(first.id);
    expect(() => outlook.open(first.id)).toThrow(/sign in again/);
    expect((await signIn(outlook, first.id))?.id).toBe(first.id);
    expect(outlook.open(first.id).problem).toBeUndefined();
    outlook.disconnect(first.id);
    expect(() => outlook.folders(first.id)).toThrow(/not connected/);
  });

  it('connects nothing when the sign-in is cancelled', async () => {
    const outlook = make();
    outlook.begin();
    const done = outlook.finish();
    outlook.cancel();
    expect(await done).toBeNull();
    expect(outlook.accounts()).toEqual([]);
    await expect(outlook.finish()).rejects.toThrow('No sign-in is going on.');
  });

  it('cannot sign in without an application ID, and can with one', () => {
    const outlook = make();
    outlook.builtIn = false;
    expect(outlook.setup().canSignIn).toBe(false);
    expect(() => outlook.begin()).toThrow(/cannot sign in to Microsoft yet/);
    expect(() => outlook.saveApp({ clientId: 'x', tenant: '' })).toThrow(/looks like/);
    const own = { clientId: '00001111-AAAA-2222-bbbb-3333cccc4444 ', tenant: '' };
    expect(outlook.saveApp(own)).toEqual({
      canSignIn: true,
      builtIn: false,
      own: { clientId: '00001111-aaaa-2222-bbbb-3333cccc4444', tenant: '' },
    });
  });

  it('writes a draft with its text as it is, and sees what became of it', async () => {
    const outlook = make();
    const account = (await signIn(outlook))?.id ?? '';
    const message = 'Grüße 🙂 שלום <b>5 &lt; 6</b>';
    const config = { message, draft: { account: DRAFT_ACCOUNT, replyTo: DRAFT_MAIL } };
    const vars = {
      'input.mailAccount': account,
      'input.mailId': 'AAMk1',
      'input.mailSubject': 'Question',
      'input.mailFrom': 'ben@example.org',
    };
    const { text, ...draft } = outlook.write(config, vars);
    expect(text).toBe(message);
    expect(draft).toMatchObject({ subject: 'Re: Question', to: ['ben@example.org'] });
    expect(outlook.look(draft, text).state).toBe('waiting');
    expect(outlook.look(draft, 'Other words').state).toBe('changed');
    expect(outlook.look({ ...draft, id: 'gone' }, text)).toEqual({
      state: 'gone',
      draft: null,
    });
    expect(() => outlook.write(config, { ...vars, 'input.mailId': '' })).toThrow(
      /There is no mail to answer/,
    );
    expect(() => outlook.write({ ...config, message: ' ' }, vars)).toThrow(
      /The reply is empty/,
    );
  });
});

it('calls a step that writes a draft by what it does', () => {
  const message = { type: 'message' as const };
  expect(stepMeta({ ...message, config: { message: 'Hi' } }).label).toBe(
    'Send a message',
  );
  const draft = { account: 'outlook-1', replyTo: 'AAMk1' };
  expect(stepMeta({ ...message, config: { message: 'Hi', draft } })).toMatchObject({
    label: 'Prepare a reply draft',
    description: expect.stringContaining('You send it yourself') as string,
  });
});
