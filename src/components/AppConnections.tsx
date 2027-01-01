// Settings › Apps: the apps that are connected, and which workflows use them:
// those for messages (v1.5.0) and the business apps. The accounts of Microsoft
// are listed with the mailboxes (v1.2.0).
import { useEffect, useState } from 'react';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import {
  availableApps,
  businessApp,
  hasMessages,
  isMicrosoftApp,
  isOwnApp,
  offersMessages,
  type AppCompany,
  type AppConnection,
  type BusinessApp,
} from '../lib/business-apps';
import {
  discordInvite,
  needsReceiver,
  type ChatLine,
  type MessageSource,
} from '../lib/chats';
import { errorMessage } from '../lib/errors';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AppConnect, ChooseCompany } from './AppConnect';
import { AppTiles } from './AppPicker';
import { BrandIcon } from './BrandIcon';
import { confirmDialog } from './ConfirmDialog';
import { MessageReceiver } from './MessageReceiver';
import { MessageStart } from './MessageStart';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { WorkspaceLoader } from './WorkspaceLoader';
import './BusinessApps.css';
import './Messages.css';

const uses = (workflow: Workflow, one: AppConnection): boolean =>
  workflow.nodes.some(
    ({ config: { appAction } }) =>
      appAction?.app === one.app &&
      appAction.account.trim().toLowerCase() === one.name.toLowerCase(),
  );

const needsCompany = (app: BusinessApp, { company }: AppConnection): boolean =>
  app.who?.list !== undefined && company === undefined;

/** What to know about a service before choosing it. */
export const startingNote = (app: BusinessApp): string | null =>
  needsReceiver(app)
    ? 'Needs a free receiver'
    : app.id === 'telegram'
      ? 'Easiest to start with'
      : null;

/** How the collecting goes for each connection, as long as the page is open. */
function useChatLines(wanted: boolean): ChatLine[] {
  const [lines, setLines] = useState<ChatLine[]>([]);
  useEffect(() => {
    if (!wanted) return;
    let shown = true;
    const read = (): void => {
      getBackend()
        .chatLines()
        .then((found) => {
          if (shown) setLines(found);
        })
        .catch(() => undefined);
    };
    read();
    const timer = setInterval(read, 5000);
    return () => {
      shown = false;
      clearInterval(timer);
    };
  }, [wanted]);
  return lines;
}

/** The services for messages, or null on a computer that has none. */
export function MessageConnections(props: {
  connections: AppConnection[] | null;
  reload: () => Promise<void>;
}): React.JSX.Element | null {
  return offersMessages() ? <AppConnections {...props} messages /> : null;
}

export function AppConnections({
  connections,
  reload,
  messages = false,
}: {
  connections: AppConnection[] | null;
  reload: () => Promise<void>;
  /** The services for messages instead of the business apps. */
  messages?: boolean;
}): React.JSX.Element {
  const ownApps = availableApps().filter(
    (app) => !isMicrosoftApp(app) && !isOwnApp(app) && hasMessages(app) === messages,
  );
  const workflows = useAppStore((s) => s.workflows);
  const watchers = useAppStore((s) => s.watchers);
  const [starting, setStarting] = useState<MessageSource | null>(null);
  /** The one that was connected a moment ago. */
  const [fresh, setFresh] = useState<{
    app: BusinessApp;
    connection: AppConnection;
  } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [editing, setEditing] = useState<{
    app: BusinessApp;
    connection?: AppConnection;
  } | null>(null);
  const [open, setOpen] = useState<{
    app: BusinessApp;
    connection: AppConnection;
    companies: AppCompany[];
  } | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [message, setMessage, variant, event] = useNoticeMessage();
  const local = !pairedBrowser();
  const own = (connections ?? []).flatMap((connection) => {
    const app = businessApp(connection.app);
    return app === undefined || hasMessages(app) !== messages
      ? []
      : [{ app, connection }];
  });
  const lines = useChatLines(messages && own.length > 0);
  const reads = (one: AppConnection, on = false): string[] =>
    watchers
      .filter(
        ({ chat, enabled }) =>
          chat?.app === one.app && chat.account === one.name && (enabled || !on),
      )
      .map(({ name }) => `${name} (automation)`);
  const openLink = (link: string): void => {
    getBackend()
      .openLink(link)
      .catch((err: unknown) => setMessage(errorMessage(err), 'error'));
  };

  const check = async (app: BusinessApp, connection: AppConnection): Promise<void> => {
    setChecking(`${app.id}/${connection.name}`);
    setMessage(null);
    try {
      const saved = await getBackend().checkAppConnection(app.id, connection.name);
      if (saved.companies.length > 0)
        setOpen({ app, connection: saved.connection, companies: saved.companies });
      else {
        const company = saved.connection.company?.name ?? '';
        setMessage(
          messages && company !== ''
            ? `“${connection.name}” works. It writes as ${company}.`
            : `“${connection.name}” works.${company === '' ? '' : ` It opens ${company}.`}`,
        );
      }
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    }
    setChecking(null);
    await reload();
  };
  const remove = async (
    app: BusinessApp,
    connection: AppConnection,
    users: string[],
  ): Promise<void> => {
    const ok = await confirmDialog({
      title: `Remove “${connection.name}”?`,
      message: messages
        ? `${users.length === 0 ? '' : `These stop working until you choose another connection: ${users.join(', ')}. `}The connection, its key and its conversations are removed from this computer. ${app.name} still knows the key; delete it there too if you no longer need it.`
        : users.length === 0
          ? `The connection and its key are removed from this computer. ${app.name} still knows the key; delete it there too if you no longer need it.`
          : `These stop working until you choose another connection: ${users.join(', ')}. The key is removed from this computer. Delete it in ${app.name} too if you no longer need it.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await getBackend().removeAppConnection(app.id, connection.name);
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    }
    await reload();
  };

  const title = messages ? 'Messages' : 'Business apps';
  const id = messages ? 'settings-messages' : 'settings-business';
  const again = (app: BusinessApp): void => {
    setChoosing(false);
    setEditing({ app });
  };
  const tiles = (
    <AppTiles
      apps={ownApps}
      connections={connections ?? []}
      more={messages ? startingNote : () => null}
      onOpen={again}
    />
  );
  const more = messages ? 'Connect another service' : 'Connect a business app';

  return (
    <section
      id={id}
      className="settings-card"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
    >
      <h2 id={`${id}-title`} className="section-title">
        {title}
      </h2>
      <p className="field-hint">
        {messages ? (
          <>
            People write to you on Slack, WhatsApp, Telegram, Discord or Teams. Their
            messages can start a workflow, and the answer goes back into the same chat.
            You read and answer them under <strong>Conversations</strong> in the menu.
          </>
        ) : (
          <>
            Connect an app once. Your workflows can then look something up in it or
            prepare something there, such as a draft invoice, without AI. You can connect{' '}
            {ownApps.map((app) => app.name).join(', ')}. Excel, OneDrive, SharePoint, the
            calendar and To Do use your Microsoft account under Mailboxes.
          </>
        )}
      </p>
      {message !== null && (
        <Notice variant={variant} eventId={event} onDismiss={() => setMessage(null)}>
          {message}
        </Notice>
      )}
      {fresh !== null && (
        <Notice inline onDismiss={() => setFresh(null)}>
          <strong>“{fresh.connection.name}” is connected.</strong>{' '}
          {messages
            ? fresh.app.id === 'discord'
              ? 'Add the bot to your server, then choose what should happen with new messages.'
              : needsReceiver(fresh.app)
                ? `Two things are left: give ${fresh.app.id === 'teams' ? 'Microsoft' : 'Meta'} the address of your receiver below, and choose what should happen with new messages.`
                : 'Now choose what should happen with new messages.'
            : 'Your workflows can use it now.'}
          <div className="app-links">
            {messages ? (
              <>
                {discordInvite(fresh.connection.company?.id) !== null &&
                  fresh.app.id === 'discord' && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        openLink(discordInvite(fresh.connection.company?.id) ?? '')
                      }
                    >
                      Add the bot to your server
                    </button>
                  )}
                <button
                  type="button"
                  className={`btn${needsReceiver(fresh.app) ? '' : ' btn-primary'}`}
                  onClick={() =>
                    setStarting({ app: fresh.app.id, account: fresh.connection.name })
                  }
                >
                  Choose what happens
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => useAppStore.getState().setAppsOpen(fresh.app.id)}
              >
                Use it in a workflow
              </button>
            )}
          </div>
        </Notice>
      )}
      {connections === null ? (
        <WorkspaceLoader>Reading your connections…</WorkspaceLoader>
      ) : (
        own.length > 0 && (
          <ul className="alert-channels">
            {own.map(({ app, connection }) => {
              const { name, company, problem } = connection;
              const at = `${app.id}/${name}`;
              const users = [
                ...workflows
                  .filter((one) => uses(one.definition, connection))
                  .map((one) => one.name),
                ...(messages ? reads(connection) : []),
              ];
              const silent = messages && reads(connection, true).length === 0;
              const line = lines.find(
                (one) => one.app === app.id && one.account === name,
              );
              const invite = app.id === 'discord' ? discordInvite(company?.id) : null;
              const noCompany = needsCompany(app, connection);
              return (
                <li key={at}>
                  <BrandIcon kind="mcp" id={app.id} name={app.name} size={34} />
                  <div className="alert-channel-name">
                    <strong dir="auto">{name}</strong>
                    <span className="field-hint">
                      {app.name}
                      {company === undefined ? '' : ` · ${company.name}`}
                      {connection.settings.address === undefined
                        ? ''
                        : ` · ${connection.settings.address}`}
                    </span>
                    <span className="field-hint">
                      {users.length === 0
                        ? 'Not used yet'
                        : `Used by ${users.join(', ')}`}
                    </span>
                    {problem !== undefined && problem !== '' && (
                      <span className="alert-channel-error">{problem}</span>
                    )}
                    {line?.problem !== undefined && line.problem !== problem && (
                      <span className="alert-channel-error">{line.problem}</span>
                    )}
                    {silent && (
                      <span className="field-hint">
                        Orchevia does not read its messages yet, because no workflow
                        starts with them.
                      </span>
                    )}
                    {noCompany && (
                      <span className="alert-channel-error">
                        It opens several companies. Choose the one for your steps.
                      </span>
                    )}
                  </div>
                  <div className="alert-channel-actions mailbox-actions">
                    {silent && mayEdit() && (
                      <button
                        className="btn"
                        aria-label={`Choose what happens with messages of ${name}`}
                        onClick={() => setStarting({ app: app.id, account: name })}
                      >
                        Choose what happens
                      </button>
                    )}
                    {invite !== null && local && (
                      <button className="btn btn-ghost" onClick={() => openLink(invite)}>
                        Add to a server
                      </button>
                    )}
                    <button
                      className={noCompany ? 'btn btn-primary' : 'btn btn-ghost'}
                      aria-label={
                        noCompany ? `Choose the company of ${name}` : `Check ${name}`
                      }
                      disabled={checking !== null || (noCompany && !local)}
                      onClick={() => {
                        void check(app, connection);
                      }}
                    >
                      {checking === at
                        ? 'Checking…'
                        : noCompany
                          ? 'Choose the company'
                          : 'Check'}
                    </button>
                    {local && (
                      <>
                        <button
                          className="btn btn-ghost"
                          aria-label={`Change ${name}`}
                          onClick={() => setEditing({ app, connection })}
                        >
                          Change
                        </button>
                        <button
                          className="btn btn-ghost danger-hover"
                          aria-label={`Remove ${name}`}
                          onClick={() => {
                            void remove(app, connection, users);
                          }}
                        >
                          Remove
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )
      )}
      {messages && local && own.some(({ app }) => needsReceiver(app)) && (
        <MessageReceiver connections={own.map(({ connection }) => connection)} />
      )}
      {local ? (
        messages && connections !== null && own.length === 0 ? (
          tiles
        ) : (
          <button
            type="button"
            className="btn app-more"
            onClick={() => setChoosing(true)}
          >
            {more}
          </button>
        )
      ) : (
        <p className="field-hint">
          Connect apps in the desktop app. Their keys stay on that computer.
        </p>
      )}
      {choosing && (
        <Modal
          label={more}
          onClose={() => setChoosing(false)}
          closeLabel="Close"
          maxWidth={760}
        >
          <h3 className="modal-title">{more}</h3>
          <div className="modal-body">{tiles}</div>
        </Modal>
      )}
      {starting !== null && (
        <MessageStart source={starting} onClose={() => setStarting(null)} />
      )}
      {editing !== null && (
        <AppConnect
          app={editing.app}
          connections={connections ?? []}
          {...(editing.connection !== undefined && { existing: editing.connection })}
          onClose={() => setEditing(null)}
          onConnected={(connection) => {
            setEditing(null);
            const again = editing.connection !== undefined;
            setFresh(null);
            setMessage(null);
            if (needsCompany(editing.app, connection))
              setMessage(
                `“${connection.name}” is saved. Choose its company before a step uses it.`,
              );
            else if (again) setMessage(`“${connection.name}” is saved.`);
            else setFresh({ app: editing.app, connection });
            void reload();
          }}
        />
      )}
      {open !== null && (
        <ChooseCompany
          app={open.app}
          connection={open.connection}
          companies={open.companies}
          onClose={() => setOpen(null)}
          onChosen={() => {
            setOpen(null);
            void reload();
          }}
        />
      )}
    </section>
  );
}
