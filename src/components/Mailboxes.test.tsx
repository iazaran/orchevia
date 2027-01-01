import { queries, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as backendModule from '../lib/backend';
import { withDraftInputs, type OutlookAccount } from '../lib/outlook';
import type { Watcher } from '../lib/scheduler';
import { createEmptyWorkflow, type NodeConfig, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { AutomationsView } from './AutomationsView';
import { ConfirmHost } from './ConfirmDialog';
import { AppsView } from './EnvironmentView';
import { MessageStepEditor } from './PlainStepEditors';
import { WrittenReplyDraft } from './ReplyDraft';

type Mock = ReturnType<typeof backendModule.__setMockBackendForTests>;

let backend: Mock;
let user: UserEvent;

/** The preview takes a moment, as a person in a browser does. */
const SOON = { timeout: 3000 };
const PAGE = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1';

async function connect(): Promise<OutlookAccount> {
  await backend.beginOutlookSignIn();
  const account = await backend.finishOutlookSignIn();
  if (account === null) throw new Error('not connected');
  return account;
}

/** A workflow whose only step writes a draft. */
function drafting(draft: NodeConfig['draft']): Workflow {
  const workflow = createEmptyWorkflow('Answer mails');
  const start = workflow.nodes.find((node) => node.type === 'start');
  workflow.nodes.push({
    id: 'reply',
    type: 'message',
    label: 'Reply draft',
    position: { x: 0, y: 0 },
    config: { message: 'Thank you.', ...(draft === undefined ? {} : { draft }) },
  });
  workflow.edges.push({ id: 'e', source: start?.id ?? '', target: 'reply' });
  return withDraftInputs(workflow);
}

const FROM_MAIL = { account: '{{input.mailAccount}}', replyTo: '{{input.mailId}}' };

beforeEach(() => {
  localStorage.clear();
  backend = backendModule.__setMockBackendForTests();
  user = userEvent.setup();
  useAppStore.setState({
    workflows: [],
    watchers: [],
    schedules: [],
    notifications: [],
    pendingAutomation: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('mailboxes in the settings', () => {
  const show = (): HTMLElement =>
    render(
      <>
        <AppsView />
        <ConfirmHost />
      </>,
    ).container;

  it('connects Outlook on the page of Microsoft and says what it may do', async () => {
    const begin = backend.beginOutlookSignIn.bind(backend);
    vi.spyOn(backend, 'beginOutlookSignIn').mockImplementation(async (account) => {
      await begin(account);
      return PAGE;
    });
    const opened = vi.spyOn(backend, 'openLink').mockResolvedValue(undefined);
    const container = show();
    // Both ways are side by side.
    const ways = await screen.findByRole('group', { name: 'Which mailbox?' });
    expect(within(ways).getAllByRole('button')).toHaveLength(2);
    await expectNoAxeViolations(container);
    await user.click(
      within(ways).getByRole('button', { name: /Outlook or Microsoft 365/ }),
    );
    const dialog = within(
      screen.getByRole('dialog', { name: 'Connect Outlook or Microsoft 365' }),
    );
    expect(await dialog.findByText(/never sees your password/)).toBeVisible();
    // The honest part about the permission.
    expect(dialog.getByText(/could also change and delete mails/)).toBeVisible();
    expect(opened).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Sign in at Microsoft' }));
    expect(await dialog.findByText(/Go on in your browser/)).toBeVisible();
    expect(opened).toHaveBeenCalledWith(PAGE);
    await user.click(dialog.getByRole('button', { name: 'Open the page again' }));
    expect(opened).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('ada@example.com', undefined, SOON)).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByText('Reads mail and writes drafts. Orchevia never sends.'),
    ).toBeVisible();
  });

  it('stops waiting, and closing the window ends the sign-in too', async () => {
    const cancel = vi.spyOn(backend, 'cancelOutlookSignIn');
    show();
    const pick = async (): Promise<void> => {
      await user.click(await screen.findByRole('button', { name: /Outlook or/ }));
      await user.click(
        await screen.findByRole('button', { name: 'Sign in at Microsoft' }),
      );
      await screen.findByText(/Go on in your browser/);
    };
    await pick();
    await user.click(screen.getByRole('button', { name: 'Stop waiting' }));
    expect(screen.getByRole('button', { name: 'Sign in at Microsoft' })).toBeEnabled();
    expect(cancel).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    // An ended one is not ended twice.
    expect(cancel).toHaveBeenCalledTimes(1);
    await pick();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(await backend.listOutlookAccounts()).toEqual([]);
  });

  it('says plainly when this version cannot sign in, and what works', async () => {
    vi.spyOn(backend, 'outlookSetup').mockResolvedValue({
      canSignIn: false,
      builtIn: false,
      own: { clientId: '', tenant: '' },
    });
    const save = vi
      .spyOn(backend, 'saveOutlookApp')
      .mockImplementation((app) =>
        Promise.resolve({ canSignIn: true, builtIn: false, own: app }),
      );
    show();
    await user.click(await screen.findByRole('button', { name: /Outlook or/ }));
    const dialog = within(screen.getByRole('dialog'));
    expect(await dialog.findByText(/cannot sign in to Microsoft yet/)).toBeVisible();
    expect(dialog.getByText('Forward the mails')).toBeVisible();
    expect(dialog.getByText('Put files into a folder.')).toBeVisible();
    expect(dialog.queryByRole('button', { name: 'Sign in at Microsoft' })).toBeNull();
    // A company with its own registration can go on.
    await user.click(dialog.getByText(/^Advanced/));
    const number = dialog.getByLabelText('Application ID');
    await user.type(number, 'orchevia');
    await user.click(dialog.getByRole('button', { name: 'Save these numbers' }));
    expect(dialog.getByText(/The application ID looks like/)).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    await user.clear(number);
    await user.type(number, '00001111-aaaa-2222-bbbb-3333cccc4444');
    await user.click(dialog.getByRole('button', { name: 'Save these numbers' }));
    expect(await dialog.findByText(/next sign-in uses this registration/)).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Sign in at Microsoft' })).toBeEnabled();
  });

  it('tells how a revoked mailbox comes back, and signs in to the same one', async () => {
    const account = await connect();
    await connect();
    vi.spyOn(backend, 'checkOutlookAccount').mockRejectedValueOnce(
      new Error('Microsoft asks you to sign in again.'),
    );
    const list = vi.spyOn(backend, 'listOutlookAccounts');
    show();
    const check = await screen.findByRole('button', { name: `Check ${account.address}` });
    list.mockResolvedValueOnce([{ ...account, problem: 'Sign in again.' }]);
    await user.click(check);
    expect(await screen.findByText(/nothing is read or written here/)).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: `Sign in again to ${account.address}` }),
    );
    const begin = vi.spyOn(backend, 'beginOutlookSignIn');
    await user.click(await screen.findByRole('button', { name: 'Sign in at Microsoft' }));
    expect(begin).toHaveBeenCalledWith(account.id);
    await waitFor(
      () => expect(screen.queryByText(/nothing is read or written here/)).toBeNull(),
      SOON,
    );
    expect(await backend.listOutlookAccounts()).toHaveLength(2);
  });

  it('names who uses a mailbox and leads to the page that removes the access', async () => {
    const account = await connect();
    const workflow = await backend.saveWorkflow(
      drafting({ account: account.id, replyTo: '{{input.mailId}}' }),
    );
    useAppStore.setState({ workflows: [workflow] });
    const opened = vi.spyOn(backend, 'openLink').mockResolvedValue(undefined);
    show();
    expect(await screen.findByText('Used by Answer mails')).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: `Disconnect ${account.address}` }),
    );
    const ask = await screen.findByRole('alertdialog');
    expect(ask).toHaveTextContent(/drafts stay in Outlook.*Answer mails/);
    await user.click(within(ask).getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText(/Microsoft remembers your permission/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Open Microsoft’s page' }));
    expect(opened).toHaveBeenCalledWith(
      'https://account.microsoft.com/privacy/app-access',
    );
    expect(await backend.listOutlookAccounts()).toEqual([]);
  });

  it('shows the mailboxes in a paired browser, but never a way to sign in', async () => {
    const account = await connect();
    vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue(
      {} as backendModule.PairedBrowser,
    );
    show();
    expect(await screen.findByText(account.address)).toBeVisible();
    expect(screen.getByRole('button', { name: /^Check/ })).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Which mailbox?' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Disconnect/ })).toBeNull();
    expect(screen.getByText(/stay on the paired computer. Connect/)).toBeVisible();
  });

  it('leads the other way to the automation that reads the mailbox', async () => {
    const workflow = await backend.saveWorkflow(createEmptyWorkflow('Bills'));
    useAppStore.setState({ workflows: [workflow] });
    show();
    await user.click(await screen.findByRole('button', { name: /Another mailbox/ }));
    expect(useAppStore.getState().view).toBe('automations');
    render(<AutomationsView />);
    expect(await screen.findByLabelText('Your email address')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    // Nothing was saved, so nothing is told about it.
    expect(screen.queryByText(/is saved/)).toBeNull();
  });
});

describe('an automation with an Outlook mailbox', () => {
  const dialog = (): ReturnType<typeof within<typeof queries>> =>
    within(screen.getByRole('dialog', { name: 'Automation editor' }));
  const open = async (workflow: Workflow, watchers: Watcher[] = []): Promise<void> => {
    const stored = await backend.saveWorkflow(workflow);
    useAppStore.setState({
      workflows: [stored],
      watchers: watchers.map((one) => ({ ...one, workflowId: stored.id })),
    });
    render(<AutomationsView />);
    const name = watchers.length === 0 ? '+ New automation' : 'Edit';
    await user.click(screen.getAllByRole('button', { name })[0]!);
    if (watchers.length === 0)
      await user.click(dialog().getByRole('button', { name: /A mail arrives/ }));
  };
  const save = async (): Promise<Watcher | undefined> => {
    const button = dialog().getByRole('button', { name: 'Save automation' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    return (await backend.listWatchers())[0];
  };

  it('uses the connected mailbox at once and lets the person pick a folder', async () => {
    const account = await connect();
    await open(drafting(FROM_MAIL));
    const mailbox = await dialog().findByRole('combobox', { name: 'Mailbox' });
    await waitFor(() => expect(mailbox).toHaveDisplayValue(account.address));
    expect(dialog().queryByLabelText('Your email address')).toBeNull();
    const folder = dialog().getByRole('combobox', { name: 'Folder' });
    await within(folder).findByRole('option', { name: 'Inbox / Orders' });
    await user.selectOptions(folder, 'Inbox / Orders');
    await user.click(dialog().getByRole('button', { name: 'Try it now' }));
    expect(await dialog().findByText('Sample shop: Your invoice')).toBeVisible();
    // The run gets what a reply needs.
    expect(dialog().getByText('{{input.mailId}}')).toBeInTheDocument();
    expect(dialog().getByText('{{input.mailThread}}')).toBeInTheDocument();
    expect(dialog().getByText('{{input.mailAccount}}')).toBeInTheDocument();
    expect(await save()).toMatchObject({
      kind: 'newMail',
      mailbox: {
        host: '',
        user: '',
        key: '',
        account: account.id,
        folder: 'sample-folder-orders',
        folderName: 'Inbox / Orders',
      },
    });
    expect(
      await screen.findByText(`${account.address} · Inbox / Orders`),
    ).toBeInTheDocument();
  });

  it('changes from one way to the other without mixing them', async () => {
    await open(createEmptyWorkflow('Bills'));
    await user.type(dialog().getByLabelText('Your email address'), 'me@outlook.com');
    // The refusal leads on.
    await user.click(dialog().getByRole('button', { name: 'Use Outlook' }));
    expect(dialog().getByRole('button', { name: /^Outlook or/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(dialog().queryByRole('button', { name: 'Try it now' })).toBeNull();
    const button = dialog().getByRole('button', { name: 'Save automation' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await dialog().findByRole('alert')).toHaveTextContent(
      'Connect or choose your Outlook mailbox.',
    );
    expect(dialog().getByRole('combobox', { name: 'Mailbox' })).toHaveFocus();
    // Connected from here, it is chosen.
    await user.click(await dialog().findByRole('button', { name: 'Connect Outlook' }));
    await user.click(await screen.findByRole('button', { name: 'Sign in at Microsoft' }));
    await waitFor(
      () =>
        expect(dialog().getByRole('combobox', { name: 'Mailbox' })).toHaveDisplayValue(
          'ada@example.com',
        ),
      SOON,
    );
    await user.click(dialog().getByRole('button', { name: /Another mailbox/ }));
    expect(dialog().getByLabelText('Your email address')).toBeVisible();
    expect(dialog().queryByRole('combobox', { name: 'Mailbox' })).toBeNull();
  });

  it('says when the drafts of the workflow do not fit the mailbox', async () => {
    const account = await connect();
    await open(drafting({ account: 'outlook-other', replyTo: '{{input.mailId}}' }));
    expect(await dialog().findByText(/into another mailbox/)).toBeVisible();
    await user.click(dialog().getByRole('button', { name: /Another mailbox/ }));
    expect(dialog().getByText(/needs an Outlook mailbox here/)).toBeVisible();
    expect(account.id).not.toBe('outlook-other');
  });

  it('keeps the name of a folder that cannot be read now', async () => {
    await open(createEmptyWorkflow('Bills'), [
      {
        id: 'w',
        name: 'Orders',
        workflowId: '',
        kind: 'newMail',
        repoDir: '',
        enabled: true,
        checkIntervalSecs: 300,
        mailbox: {
          host: '',
          user: '',
          key: '',
          account: 'outlook-gone',
          folder: 'AAMk',
          folderName: 'Inbox / Orders',
        },
      },
    ]);
    expect(await dialog().findByText(/The folders could not be read/)).toBeVisible();
    expect(dialog().getByRole('combobox', { name: 'Folder' })).toHaveDisplayValue(
      'Inbox / Orders',
    );
    expect(dialog().getByRole('combobox', { name: 'Mailbox' })).toHaveDisplayValue(
      'A mailbox that is not connected here',
    );
  });
});

describe('a step that prepares a reply', () => {
  it('changes a message into a draft and back, without what does not fit', async () => {
    const stored: { now: NodeConfig } = {
      now: { message: 'Hello', subject: 'Title', sendTo: 'inbox' },
    };
    const workflow = drafting(undefined);
    function Host(): React.JSX.Element {
      const [config, setConfig] = useState(stored.now);
      const node = {
        id: 'reply',
        type: 'message' as const,
        position: { x: 0, y: 0 },
        config,
      };
      return (
        <MessageStepEditor
          workflow={{ ...workflow, nodes: [node] }}
          node={node}
          onChange={(next) => {
            stored.now = next;
            setConfig(next);
          }}
        />
      );
    }
    const { container } = render(<Host />);
    await user.selectOptions(
      screen.getByLabelText('What it does'),
      'Prepare a reply draft in Outlook',
    );
    expect(stored.now).toEqual({ message: 'Hello', draft: FROM_MAIL });
    expect(screen.queryByLabelText('Title (optional)')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Mailbox' })).toHaveDisplayValue(
      'The one that the mail came to',
    );
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('checkbox', { name: /everyone/ }));
    expect(stored.now.draft).toEqual({ ...FROM_MAIL, all: true });
    await user.click(screen.getByRole('checkbox', { name: /everyone/ }));
    expect(stored.now.draft).toEqual(FROM_MAIL);
    await user.selectOptions(screen.getByLabelText('Which mail to answer'), 'other');
    const id = screen.getByLabelText('ID of the mail in Outlook');
    await user.clear(id);
    await user.type(id, 'AAMk1');
    expect(stored.now.draft).toEqual({ ...FROM_MAIL, replyTo: 'AAMk1' });
    await user.selectOptions(screen.getByLabelText('What it does'), 'send');
    expect(stored.now).toEqual({ message: 'Hello' });
  });

  it('writes the draft in a run, shows it there and sees what became of it', async () => {
    const account = await connect();
    const workflow = await backend.saveWorkflow(drafting(FROM_MAIL));
    const { runId } = await backend.runWorkflow(workflow.id, {
      mailId: 'AAMk1',
      mailAccount: account.id,
    });
    await waitFor(async () => {
      expect((await backend.getRun(runId))?.status).toBe('succeeded');
    }, SOON);
    const row = (await backend.getRunResults(runId)).find((r) => r.nodeId === 'reply');
    expect(row?.stdout).toBe('Thank you.');
    const { draft } = (
      JSON.parse(row?.structuredJson ?? '{}') as {
        message: { draft: Parameters<typeof WrittenReplyDraft>[0]['draft'] };
      }
    ).message;
    const link = 'https://outlook.office.com/mail/deeplink?x=1';
    const opened = vi.spyOn(backend, 'openLink').mockResolvedValue(undefined);
    render(
      <WrittenReplyDraft
        runId={runId}
        resultId={row?.id ?? 0}
        draft={{ ...draft, link }}
      />,
    );
    expect(screen.getByText(/Orchevia did not send it/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Open the draft in Outlook' }));
    expect(opened).toHaveBeenCalledWith(link);
    await user.click(screen.getByRole('button', { name: 'Is it still there?' }));
    expect(await screen.findByText(/waits for you in Outlook/)).toBeVisible();
    vi.spyOn(backend, 'lookAtReplyDraft').mockResolvedValueOnce({
      state: 'gone',
      draft: null,
    });
    await user.click(screen.getByRole('button', { name: 'Is it still there?' }));
    expect(await screen.findByText(/no longer there/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Open the draft/ })).toBeNull();
  });

  it('offers no look at Outlook where the browser may only view', () => {
    const draft = { account: 'a', id: 'd', thread: 't', link: '', subject: 'Hi', to: [] };
    const shown = <WrittenReplyDraft runId="run" resultId={1} draft={draft} />;
    const { unmount } = render(shown);
    expect(screen.getByRole('button', { name: 'Is it still there?' })).toBeVisible();
    unmount();
    vi.spyOn(backendModule, 'mayRun').mockReturnValue(false);
    render(shown);
    expect(screen.getByText(/waits as a draft in Outlook/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Is it still there?' })).toBeNull();
  });

  it('only shows the draft in a rehearsal, and needs the mailbox of the mail', async () => {
    const workflow = await backend.saveWorkflow(drafting(FROM_MAIL));
    const inputs = { mailId: 'AAMk1', mailAccount: 'outlook-00000000000000a1' };
    // A mail from somewhere else needs none, so only the step can say it.
    const { runId: without } = await backend.runWorkflow(workflow.id, inputs);
    await waitFor(async () => {
      expect((await backend.getRun(without))?.status).toBe('failed');
    }, SOON);
    const rows = await backend.getRunResults(without);
    const failed = rows.find((r) => r.nodeId === 'reply');
    expect(failed?.error).toMatch(/not connected/);
    await connect();
    const { runId } = await backend.runWorkflow(workflow.id, inputs, {
      rehearsal: true,
    });
    await waitFor(async () => {
      expect((await backend.getRun(runId))?.status).toBe('succeeded');
    }, SOON);
    const row = (await backend.getRunResults(runId)).find((r) => r.nodeId === 'reply');
    expect(JSON.parse(row?.structuredJson ?? '{}')).toMatchObject({
      rehearsed: {
        reason: 'changes',
        what: 'Write a draft of the reply into ada@example.com. Nothing is sent',
        text: 'Thank you.',
      },
    });
    await expect(backend.lookAtReplyDraft(runId, row?.id ?? 0)).rejects.toThrow(
      'This step wrote no draft.',
    );
  });
});
