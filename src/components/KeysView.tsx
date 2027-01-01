// Settings › Keys: what online services gave the person to sign in with.
import { useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { KeyInfo } from '../lib/keys';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { KeyForm, useKeys } from './KeyPicker';
import { Notice, useNoticeMessage } from './Notice';
import { SettingsHeader } from './SettingsView';
import { useAppConnections } from './useAppConnections';
import { WorkspaceLoader } from './WorkspaceLoader';

const usesKey = (workflow: Workflow, name: string): boolean =>
  workflow.nodes.some((node) => node.config.http?.auth?.key === name);

export function KeysView(): React.JSX.Element {
  const { keys, reload } = useKeys();
  const { connections } = useAppConnections();
  const workflows = useAppStore((s) => s.workflows);
  const servers = useAppStore((s) => s.mcpServers);
  const profiles = useAppStore((s) => s.profiles);
  const watchers = useAppStore((s) => s.watchers);
  const [editing, setEditing] = useState<KeyInfo | 'new' | null>(null);
  const [message, setMessage, variant, event] = useNoticeMessage();
  const local = !pairedBrowser();

  const usedBy = (name: string): string[] => [
    ...(connections ?? [])
      .filter((one) => one.keyName === name)
      .map((one) => `the connection “${one.name}”`),
    ...workflows.filter((w) => usesKey(w.definition, name)).map((w) => w.name),
    ...servers
      .filter((server) => Object.values(server.keys ?? {}).includes(name))
      .map((server) => `${server.name} (app)`),
    ...profiles
      .filter((profile) => profile.connection?.key === name)
      .map((profile) => `${profile.name} (AI)`),
    ...watchers
      .filter((watcher) => watcher.mailbox?.key === name)
      .map((watcher) => `${watcher.name} (automation)`),
  ];

  const remove = async (key: KeyInfo): Promise<void> => {
    const users = usedBy(key.name);
    const ok = await confirmDialog({
      title: `Delete the key ${key.name}?`,
      message:
        users.length === 0
          ? 'It is removed from this computer. The service still knows the key; delete it there too if you no longer need it.'
          : `These stop working until you choose another key: ${users.join(', ')}.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await getBackend().deleteKey(key.name);
      await reload();
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    }
  };

  return (
    <>
      <SettingsHeader
        current="keys"
        actions={
          local ? (
            <button
              className="btn btn-primary"
              data-help="keys-add"
              onClick={() => setEditing('new')}
            >
              Add a key
            </button>
          ) : (
            <span className="only-at-computer">
              Add keys in Orchevia on your computer
            </span>
          )
        }
      />
      <div className="view settings-view">
        {message !== null && (
          <Notice variant={variant} eventId={event} onDismiss={() => setMessage(null)}>
            {message}
          </Notice>
        )}
        <section className="settings-card" aria-labelledby="settings-keys-title">
          <h2 id="settings-keys-title" className="section-title">
            Saved keys
          </h2>
          <p className="field-hint">
            A key is like a password that an online service gives you, so that a program
            can use the service for you. Save it once here and choose it by name in a “Web
            page or service” step, in an app or for an AI service. After that, every run
            uses it by itself. Orchevia keeps keys in this computer’s own password store,
            sends each one only to the websites you allow, and never shows it again.
          </p>
          <p className="field-hint">
            AI programs such as Claude Code and Codex use their own sign-in and need no
            key here.
          </p>
          {keys === null ? (
            <WorkspaceLoader>Reading your keys…</WorkspaceLoader>
          ) : keys.length === 0 ? (
            <p>
              No keys yet. Many websites and services work without one, so add a key only
              when a service asks for it.
            </p>
          ) : (
            <ul className="alert-channels">
              {keys.map((key) => {
                const users = usedBy(key.name);
                return (
                  <li key={key.name}>
                    <div className="alert-channel-name">
                      <strong>{key.name}</strong>
                      <span className="field-hint">
                        {key.hosts.length === 0
                          ? 'Only for apps on this computer'
                          : `Goes to ${key.hosts.join(', ')}`}
                        {key.ending === '' ? '' : ` · ends in ${key.ending}`}
                      </span>
                      <span className="field-hint">
                        {users.length === 0
                          ? 'Not used yet'
                          : `Used by ${users.join(', ')}`}
                      </span>
                    </div>
                    {local && (
                      <div className="alert-channel-actions">
                        <button
                          className="btn btn-ghost"
                          aria-label={`Change ${key.name}`}
                          onClick={() => setEditing(key)}
                        >
                          Change
                        </button>
                        <button
                          className="btn btn-ghost danger-hover"
                          aria-label={`Delete ${key.name}`}
                          onClick={() => {
                            void remove(key);
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {!local && (
            <p className="field-hint">
              For your safety, keys never go to a browser. You add or change them in
              Orchevia on your computer, and your workflows can use them from here too.
            </p>
          )}
        </section>
      </div>
      {editing !== null && (
        <KeyForm
          {...(editing === 'new' ? {} : { existing: editing })}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}
    </>
  );
}
