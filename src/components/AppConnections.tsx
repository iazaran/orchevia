// Settings › Apps: the business apps that are connected, and which workflows
// use them. The accounts of Microsoft are listed with the mailboxes (v1.2.0).
import { useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import {
  BUSINESS_APPS,
  businessApp,
  isMicrosoftApp,
  type AppCompany,
  type AppConnection,
  type BusinessApp,
} from '../lib/business-apps';
import { errorMessage } from '../lib/errors';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AppConnect, ChooseCompany } from './AppConnect';
import { AppTiles } from './AppPicker';
import { BrandIcon } from './BrandIcon';
import { confirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { WorkspaceLoader } from './WorkspaceLoader';
import './BusinessApps.css';

const uses = (workflow: Workflow, one: AppConnection): boolean =>
  workflow.nodes.some(
    ({ config: { appAction } }) =>
      appAction?.app === one.app &&
      appAction.account.trim().toLowerCase() === one.name.toLowerCase(),
  );

const needsCompany = (app: BusinessApp, { company }: AppConnection): boolean =>
  app.who?.list !== undefined && company === undefined;

/** The apps that a person can connect with a key or a sign-in of their own. */
const OWN_APPS = BUSINESS_APPS.filter((app) => !isMicrosoftApp(app));

export function AppConnections({
  connections,
  reload,
}: {
  connections: AppConnection[] | null;
  reload: () => Promise<void>;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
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
    return app === undefined ? [] : [{ app, connection }];
  });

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
          `“${connection.name}” works.${company === '' ? '' : ` It opens ${company}.`}`,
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
      message:
        users.length === 0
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

  return (
    <section className="settings-card" aria-labelledby="settings-apps-title">
      <h2 id="settings-apps-title" className="section-title">
        Business apps
      </h2>
      <p className="field-hint">
        Connect an app once. Your workflows can then look something up in it or prepare
        something there, such as a draft invoice, without AI. You can connect{' '}
        {OWN_APPS.map((app) => app.name).join(', ')}. Excel, OneDrive, SharePoint, the
        calendar and To Do use your Microsoft account under Mailboxes.
      </p>
      {message !== null && (
        <Notice variant={variant} eventId={event} onDismiss={() => setMessage(null)}>
          {message}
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
              const users = workflows
                .filter((one) => uses(one.definition, connection))
                .map((one) => one.name);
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
                    {noCompany && (
                      <span className="alert-channel-error">
                        It opens several companies. Choose the one for your steps.
                      </span>
                    )}
                  </div>
                  <div className="alert-channel-actions mailbox-actions">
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
      {local ? (
        <button type="button" className="btn app-more" onClick={() => setChoosing(true)}>
          Connect a business app
        </button>
      ) : (
        <p className="field-hint">
          Connect apps in the desktop app. Their keys stay on that computer.
        </p>
      )}
      {choosing && (
        <Modal
          label="Connect a business app"
          onClose={() => setChoosing(false)}
          closeLabel="Close"
          maxWidth={760}
        >
          <h3 className="modal-title">Connect a business app</h3>
          <div className="modal-body">
            <AppTiles
              apps={OWN_APPS}
              connections={connections ?? []}
              onOpen={(app) => {
                setChoosing(false);
                setEditing({ app });
              }}
            />
          </div>
        </Modal>
      )}
      {editing !== null && (
        <AppConnect
          app={editing.app}
          connections={connections ?? []}
          {...(editing.connection !== undefined && { existing: editing.connection })}
          onClose={() => setEditing(null)}
          onConnected={(connection) => {
            setEditing(null);
            setMessage(
              needsCompany(editing.app, connection)
                ? `“${connection.name}” is saved. Choose its company before a step uses it.`
                : `“${connection.name}” is connected. Use it in a workflow with “Add a step”.`,
            );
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
