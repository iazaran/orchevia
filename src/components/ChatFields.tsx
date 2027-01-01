// Which messages start the workflow: the connection, whose messages and where
// (v1.5.0).
import { useEffect, useEffectEvent, useId, useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import {
  businessApp,
  hasMessages,
  MESSAGE_APPS,
  type AppConnection,
  type BusinessApp,
} from '../lib/business-apps';
import { hasRooms, needsReceiver, serviceName, type ChatRoom } from '../lib/chats';
import { errorMessage } from '../lib/errors';
import type { ChatRule, Watcher } from '../lib/scheduler';
import { useAppStore } from '../store';
import { AppConnect } from './AppConnect';
import { startingNote } from './AppConnections';
import { AppTiles } from './AppPicker';
import { MessageReceiver } from './MessageReceiver';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { useAppConnections } from './useAppConnections';
import './Messages.css';

const keyOf = ({ app, account }: Pick<ChatRule, 'app' | 'account'>): string =>
  `${app}\n${account}`;

/** What a bot of this service gets to read. */
function choicesFor(app: string): { value: ChatRule['from']; label: string }[] {
  // A number of WhatsApp has only private conversations.
  if (app.startsWith('whatsapp')) return [];
  return [
    { value: 'direct', label: 'Only private messages' },
    { value: 'mentions', label: 'Private messages, and where somebody names the bot' },
    // Microsoft brings the others to no bot.
    ...(app === 'teams'
      ? []
      : [{ value: 'all' as const, label: 'Every message that the bot can read' }]),
  ];
}

const usualFrom = (app: string): ChatRule['from'] =>
  app.startsWith('whatsapp') ? 'direct' : 'mentions';

/** The channels of a connection. A list that cannot be read says why. */
function Rooms({
  rule,
  onChange,
}: {
  rule: ChatRule;
  onChange: (rule: ChatRule) => void;
}): React.JSX.Element {
  const id = useId();
  const about = keyOf(rule);
  const [read, setRead] = useState<{
    about: string;
    rooms: ChatRoom[];
    error: string | null;
  } | null>(null);
  const { app, account } = rule;
  useEffect(() => {
    let shown = true;
    getBackend()
      .chatRooms(app, account)
      .then((rooms) => {
        if (shown) setRead({ about, rooms, error: null });
      })
      .catch((err: unknown) => {
        if (shown) setRead({ about, rooms: [], error: errorMessage(err) });
      });
    return () => {
      shown = false;
    };
  }, [about, app, account]);
  const now = read?.about === about ? read : null;
  const rooms = now?.rooms ?? [];
  const known = rooms.some((room) => room.id === rule.channel);
  const pick = (channel: string): void => {
    const { channel: _channel, channelName: _name, ...rest } = rule;
    const room = rooms.find((one) => one.id === channel);
    onChange(
      room === undefined
        ? rest
        : {
            ...rest,
            // In one channel nothing is private.
            from: rest.from === 'direct' ? 'mentions' : rest.from,
            channel: room.id,
            channelName: room.name,
          },
    );
  };
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        Channel
      </label>
      <select
        id={id}
        className="input"
        value={rule.channel ?? ''}
        onChange={(e) => pick(e.target.value)}
      >
        <option value="">Everywhere</option>
        {rule.channel !== undefined && !known && (
          <option value={rule.channel} dir="auto">
            {rule.channelName ?? rule.channel}
          </option>
        )}
        {rooms.map((room) => (
          <option key={room.id} value={room.id} dir="auto">
            {room.name}
          </option>
        ))}
      </select>
      {now === null && (
        <span className="field-hint" role="status">
          Reading the channels…
        </span>
      )}
      {now !== null && now.error !== null && (
        <span className="field-hint">The channels could not be read. {now.error}</span>
      )}
      {app === 'slack' && now?.error === null && (
        <span className="field-hint">
          A channel is missing? Write /invite @Orchevia in it.
        </span>
      )}
    </div>
  );
}

/** Chooses a service and connects it, without leaving the form. */
export function ConnectService({
  connections,
  onClose,
  onConnected,
}: {
  connections: readonly AppConnection[];
  onClose: () => void;
  onConnected: (connection: AppConnection) => void;
}): React.JSX.Element {
  const [app, setApp] = useState<BusinessApp | null>(null);
  if (app !== null)
    return (
      <AppConnect
        app={app}
        connections={connections}
        onClose={onClose}
        onConnected={onConnected}
      />
    );
  const title = 'Where do people write to you?';
  return (
    <Modal label={title} onClose={onClose} closeLabel="Close" maxWidth={760}>
      <h3 className="modal-title">{title}</h3>
      <div className="modal-body">
        <AppTiles
          apps={MESSAGE_APPS}
          connections={connections}
          more={startingNote}
          onOpen={setApp}
        />
      </div>
    </Modal>
  );
}

export function ChatFields({
  rule,
  onChange,
  onPreset = onChange,
}: {
  rule: Watcher['chat'];
  onChange: (rule: ChatRule) => void;
  /** The form chose the connection, not the person. */
  onPreset?: (rule: ChatRule) => void;
}): React.JSX.Element {
  const id = useId();
  const { connections, reload } = useAppConnections();
  const [connecting, setConnecting] = useState(false);
  const source = useAppStore((s) => s.messageSource);
  const own = (connections ?? []).filter((one) => {
    const app = businessApp(one.app);
    return app !== undefined && hasMessages(app);
  });
  const ruleFor = (app: string, account: string): ChatRule => ({
    app,
    account,
    from: usualFrom(app),
  });
  const take = (app: string, account: string): void => onChange(ruleFor(app, account));
  // The one that the person came from, or the only one there is.
  const preset = useEffectEvent((): void => {
    if (rule !== undefined) return;
    const from = own.find(
      (one) => one.app === source?.app && one.name === source.account,
    );
    const found = from ?? (own.length === 1 ? own[0] : undefined);
    if (found !== undefined) onPreset(ruleFor(found.app, found.name));
    useAppStore.getState().setMessageSource(null);
  });
  const ready = connections !== null;
  useEffect(() => {
    if (ready) preset();
  }, [ready]);
  const gone =
    rule !== undefined &&
    connections !== null &&
    !own.some((one) => one.app === rule.app && one.name === rule.account);
  const app = businessApp(rule?.app ?? '');
  const choices = choicesFor(rule?.app ?? '');
  const local = !pairedBrowser();
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={id}>
          Messages from
        </label>
        <div className="step-row">
          {(own.length > 0 || rule !== undefined) && (
            <select
              id={id}
              className="input"
              value={rule === undefined ? '' : keyOf(rule)}
              onChange={(e) => {
                const next = own.find(
                  (one) => keyOf({ app: one.app, account: one.name }) === e.target.value,
                );
                if (next !== undefined) take(next.app, next.name);
              }}
            >
              {rule === undefined && <option value="">Choose a connection…</option>}
              {gone && (
                <option value={keyOf(rule)}>{rule.account} (no longer there)</option>
              )}
              {own.map((one) => (
                <option
                  key={`${one.app}/${one.name}`}
                  value={keyOf({ app: one.app, account: one.name })}
                >
                  {one.name === serviceName(one.app)
                    ? one.name
                    : `${one.name} (${serviceName(one.app)})`}
                </option>
              ))}
            </select>
          )}
          {local && (
            <button
              id={own.length > 0 || rule !== undefined ? undefined : id}
              type="button"
              className={own.length === 0 ? 'btn btn-primary' : 'btn'}
              onClick={() => setConnecting(true)}
            >
              {own.length === 0 ? 'Connect a service' : 'Connect another one'}
            </button>
          )}
        </div>
        {connections !== null && own.length === 0 && (
          <span className="field-hint">
            {local
              ? 'Slack, WhatsApp, Telegram, Discord or Microsoft Teams. It takes a few minutes, once.'
              : 'Connect Slack, WhatsApp, Telegram, Discord or Teams in the desktop app first.'}
          </span>
        )}
      </div>
      {rule !== undefined && !gone && (
        <div className="automation-fields">
          {choices.length > 0 && (
            <div className="field">
              <label className="field-label" htmlFor={`${id}-from`}>
                Which ones?
              </label>
              <select
                id={`${id}-from`}
                className="input"
                value={rule.from}
                onChange={(e) =>
                  onChange({ ...rule, from: e.target.value as ChatRule['from'] })
                }
              >
                {choices
                  .filter(({ value }) => rule.channel === undefined || value !== 'direct')
                  .map(({ value, label }) => (
                    <option key={value} value={value}>
                      {rule.channel !== undefined && value === 'mentions'
                        ? 'Where somebody names the bot'
                        : label}
                    </option>
                  ))}
              </select>
              {rule.from === 'all' && rule.app === 'telegram' && (
                <span className="field-hint">
                  In groups, a bot of Telegram reads everything only after you turn off
                  its privacy mode: send /setprivacy to BotFather.
                </span>
              )}
            </div>
          )}
          {hasRooms(rule.app) && (
            <Rooms key={keyOf(rule)} rule={rule} onChange={onChange} />
          )}
        </div>
      )}
      {app !== undefined && !gone && local && needsReceiver(app) && (
        <MessageReceiver onlyMissing connections={own} />
      )}
      {gone && (
        <Notice inline variant="warn">
          The connection “{rule.account}” is not there any more. Choose another one.
        </Notice>
      )}
      {connecting && (
        <ConnectService
          connections={connections ?? []}
          onClose={() => setConnecting(false)}
          onConnected={(made) => {
            setConnecting(false);
            void reload();
            take(made.app, made.name);
          }}
        />
      )}
    </>
  );
}
