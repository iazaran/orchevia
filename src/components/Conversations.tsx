// The page Conversations: who wrote to the business, what the workflows
// answered, and the place to answer oneself (v1.5.0).
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { getBackend, lookAgain, mayEdit, mayRun, pairedBrowser } from '../lib/backend';
import {
  CHATS_AT_ONCE,
  chatName,
  serviceName,
  takesFiles,
  waitingChats,
  type Chat,
  type ChatFile,
  type ChatMessage,
  type OpenedChat,
} from '../lib/chats';
import { errorMessage } from '../lib/errors';
import { entryWords } from '../lib/language';
import { formatDate, formatRelative, formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { BrandIcon } from './BrandIcon';
import { BrowseButton, canBrowse } from './DirPicker';
import { confirmDialog } from './ConfirmDialog';
import { HelpMark } from './HelpMark';
import { Icon } from './Icon';
import { LinkedText } from './LinkedText';
import { MenuButton } from './Menu';
import { MessageStart } from './MessageStart';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import './Messages.css';

/** How many messages of a conversation show first, and at most. */
const FIRST = 60;
const MOST = 10_000;

/** What the list says about a conversation besides its last message. */
function StatePill({ chat }: { chat: Chat }): React.JSX.Element | null {
  if (chat.waits)
    return <span className="status-pill status-paused">Needs your yes</span>;
  if (chat.runId !== undefined)
    return <span className="status-pill status-running">Being answered</span>;
  if (chat.state === 'person')
    return chat.needsYou ? (
      <span className="status-pill status-paused">Waits for you</span>
    ) : (
      <span className="status-pill">You answer</span>
    );
  return null;
}

function ChatRow({
  chat,
  open,
  onOpen,
}: {
  chat: Chat;
  open: boolean;
  onOpen: () => void;
}): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        className={`chat-row${chat.unread > 0 ? ' is-new' : ''}`}
        aria-current={open ? 'true' : undefined}
        onClick={onOpen}
      >
        <BrandIcon kind="mcp" id={chat.app} name={serviceName(chat.app)} size={30} />
        <span className="chat-row-text">
          <span className="chat-row-top">
            <strong dir="auto">{chatName(chat)}</strong>
            <time className="field-hint" dateTime={chat.lastAt}>
              {formatRelative(chat.lastAt)}
            </time>
          </span>
          <span className="chat-row-last">
            {chat.lastWay === 'out' && <>Answer: </>}
            {chat.lastText === '' ? 'A file' : <span dir="auto">{chat.lastText}</span>}
          </span>
          <StatePill chat={chat} />
        </span>
        {chat.unread > 0 && (
          <span className="chat-row-count">
            {chat.unread}
            <span className="sr-only"> new</span>
          </span>
        )}
      </button>
    </li>
  );
}

const sizeText = (bytes: number): string =>
  bytes < 1_000_000
    ? `${String(Math.max(1, Math.round(bytes / 1_000)))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;

function FileLine({
  file,
  onOpen,
}: {
  file: ChatFile;
  onOpen?: ((reveal: boolean) => void) | undefined;
}): React.JSX.Element {
  return (
    <span className="chat-file">
      <Icon name="file" size={15} />
      <span dir="auto">{file.name}</span>
      {file.size !== undefined && file.size > 0 && (
        <span className="field-hint">{sizeText(file.size)}</span>
      )}
      {onOpen !== undefined && (
        <>
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            aria-label={`Open ${file.name}`}
            onClick={() => onOpen(false)}
          >
            Open
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            aria-label={`Show ${file.name} in its folder`}
            onClick={() => onOpen(true)}
          >
            Show in folder
          </button>
        </>
      )}
    </span>
  );
}

function Bubble({
  message,
  group,
  onFile,
  onRun,
}: {
  message: ChatMessage;
  /** Several people can write here, so each one is named. */
  group: boolean;
  onFile?: ((place: number, reveal: boolean) => void) | undefined;
  onRun: (run: string) => void;
}): React.JSX.Element {
  const { way, runId } = message;
  if (way === 'note')
    return (
      <p className="chat-note">
        <Icon name="users" size={15} />{' '}
        <span dir="auto">{entryWords('chat', message.text)}</span>{' '}
        <time className="field-hint" title={formatTime(message.at)}>
          {formatRelative(message.at)}
        </time>
      </p>
    );
  return (
    <div className={`chat-bubble is-${way}`}>
      <div className="chat-words">
        {way === 'in' && group && message.sender !== '' && (
          <strong className="chat-sender" dir="auto">
            {message.sender}
          </strong>
        )}
        {message.text !== '' && (
          <div className="chat-text" dir="auto">
            <LinkedText text={message.text} />
          </div>
        )}
        {message.files.map((file, place) => (
          <FileLine
            key={`${String(place)}/${file.name}`}
            file={file}
            onOpen={
              way === 'in' && onFile !== undefined
                ? (reveal) => onFile(place, reveal)
                : undefined
            }
          />
        ))}
      </div>
      <span className="chat-when field-hint">
        {way === 'out' && (
          <>
            {runId === undefined ? (
              'You'
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-inline"
                onClick={() => onRun(runId)}
              >
                A workflow
              </button>
            )}
            {' · '}
          </>
        )}
        <time dateTime={message.at} title={formatTime(message.at)}>
          {formatRelative(message.at)}
        </time>
      </span>
    </div>
  );
}

/** The own answer. Sending takes the conversation over. What is not sent yet is
 * in the store, so another conversation or page does not lose it. */
function Answer({
  opened: { chat, closed },
  onSent,
}: {
  opened: OpenedChat;
  onSent: () => Promise<void>;
}): React.JSX.Element {
  const id = useId();
  const text = useAppStore((s) => s.chatDrafts[chat.id]?.text ?? '');
  const file = useAppStore((s) => s.chatDrafts[chat.id]?.file ?? null);
  const setChatDraft = useAppStore((s) => s.setChatDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  if (closed !== undefined)
    return (
      <Notice inline variant="warn">
        {closed}
      </Notice>
    );
  const send = (): void => {
    if (busy || (text.trim() === '' && file === null)) return;
    setBusy(true);
    setError(null);
    // The field is free for the next answer while this one goes out.
    setChatDraft(chat.id, null);
    field.current?.focus();
    getBackend()
      .answerChat(chat.id, text.trim(), file)
      .then(onSent, (err: unknown) => {
        // It comes back, with what was written since below it.
        const { chatDrafts, pushUiNotice } = useAppStore.getState();
        const since = chatDrafts[chat.id];
        setChatDraft(chat.id, {
          text: [text, since?.text ?? ''].filter((one) => one !== '').join('\n'),
          file: since?.file ?? file,
        });
        if (here.current) setError(errorMessage(err));
        else
          pushUiNotice({
            content: `There is a problem with your answer to ${chatName(chat)}: ${errorMessage(err)}`,
            variant: 'error',
          });
      })
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="chat-answer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <label className="sr-only" htmlFor={id}>
        Your answer
      </label>
      <textarea
        ref={field}
        id={id}
        className="input"
        dir="auto"
        rows={3}
        value={text}
        placeholder="Write your answer…"
        aria-describedby={`${id}-help`}
        onChange={(event) => setChatDraft(chat.id, { text: event.target.value, file })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            send();
          }
        }}
      />
      {file !== null && (
        <span className="chat-file">
          <Icon name="file" size={15} />
          <span dir="auto">{file.split(/[\\/]/).at(-1)}</span>
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => setChatDraft(chat.id, { text, file: null })}
          >
            Remove the file
          </button>
        </span>
      )}
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      <div className="chat-answer-row">
        <span className="field-hint" id={`${id}-help`}>
          {chat.state === 'person'
            ? 'You answer here. Workflows wait until you give the conversation back.'
            : 'When you answer, the conversation is yours until you give it back.'}
        </span>
        {takesFiles(chat.app) && pairedBrowser() === null && canBrowse() && (
          <BrowseButton
            pick="file"
            className="btn btn-ghost"
            text="Attach a file"
            label="Attach a file"
            disabled={busy}
            onPicked={(picked) => setChatDraft(chat.id, { text, file: picked })}
          />
        )}
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || (text.trim() === '' && file === null)}
        >
          {busy ? 'Sending…' : 'Send'}
        </button>
      </div>
    </form>
  );
}

/** On a phone the list is away while a conversation is open. */
function Back({ onBack }: { onBack: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      className="btn btn-ghost chat-back"
      aria-label="Back to the conversations"
      onClick={onBack}
    >
      <span aria-hidden="true">←</span>
    </button>
  );
}

function OpenedConversation({
  id,
  onBack,
  onError,
}: {
  id: string;
  onBack: () => void;
  onError: (problem: string) => void;
}): React.JSX.Element {
  const [opened, setOpened] = useState<OpenedChat | null | undefined>(undefined);
  /** Why it could not be read the last time. */
  const [problem, setProblem] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [most, setMost] = useState(FIRST);
  const [busy, setBusy] = useState(false);
  const refreshChats = useAppStore((s) => s.refreshChats);
  const openRunInRuns = useAppStore((s) => s.openRunInRuns);
  const title = useRef<HTMLHeadingElement>(null);
  const end = useRef<HTMLDivElement>(null);
  /** The list of the page says when something new came. */
  const version = useAppStore((s) => {
    const chat = s.chats.find((one) => one.id === id);
    return chat === undefined
      ? ''
      : `${chat.lastAt} ${String(chat.newest ?? chat.unread)} ${chat.state} ${chat.runId ?? ''} ${String(chat.waits)}`;
  });
  const read = useCallback(async (): Promise<void> => {
    setOpened(await getBackend().openChat(id, most));
    setProblem(null);
  }, [id, most]);
  useEffect(() => {
    let shown = true;
    getBackend()
      .openChat(id, most)
      .then((found) => {
        if (!shown) return;
        setOpened(found);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (shown) setProblem(errorMessage(err));
      });
    return () => {
      shown = false;
    };
  }, [id, most, version, tries]);
  // Only what stands on the page counts as read. What came in the meantime makes
  // another version, and shows first.
  useEffect(() => {
    if (!opened || opened.chat.unread === 0 || !mayRun()) return;
    const last = opened.messages.reduce((most, one) => Math.max(most, one.id), 0);
    getBackend()
      .chatSeen(id, last)
      .then(refreshChats)
      .catch((err: unknown) => onError(errorMessage(err)));
  }, [opened, id, refreshChats, onError]);
  const newest = opened?.messages.at(-1)?.id;
  useEffect(() => {
    if (newest !== undefined) end.current?.scrollIntoView({ block: 'end' });
  }, [newest]);
  const isThere = opened !== undefined && opened !== null;
  useEffect(() => {
    if (isThere) title.current?.focus({ preventScroll: true });
  }, [isThere, id]);

  const again = (): void => {
    setProblem(null);
    setTries((before) => before + 1);
  };
  if (opened === undefined)
    return problem === null ? (
      <div className="chat-head">
        <Back onBack={onBack} />
        <p className="field-hint" role="status">
          Loading…
        </p>
      </div>
    ) : (
      <div className="empty-state">
        <h2>The conversation could not be read</h2>
        <p role="alert">{problem}</p>
        <div className="chat-failed">
          <button type="button" className="btn btn-primary" onClick={again}>
            Try again
          </button>
          <button type="button" className="btn" onClick={onBack}>
            Back to the conversations
          </button>
        </div>
      </div>
    );
  if (opened === null)
    return (
      <div className="empty-state">
        <h2>This conversation is not there any more</h2>
        <button type="button" className="btn" onClick={onBack}>
          Back to the conversations
        </button>
      </div>
    );
  const { chat, messages } = opened;
  const act = (work: () => Promise<unknown>): void => {
    setBusy(true);
    work()
      .then(() => Promise.all([read(), refreshChats()]))
      .catch((err: unknown) => onError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  const remove = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: 'Delete this conversation?',
      message:
        'It is removed from this computer with all its messages. It stays in the service and with the other person. Runs that answered it keep what they got, and its lines in the Inbox stay. Files that came with it stay in the folders called Conversations: in your workspace, and where your workflows work.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await getBackend().deleteChat(chat.id);
      useAppStore.getState().setChatDraft(chat.id, null);
      onBack();
      await refreshChats();
    } catch (err) {
      onError(errorMessage(err));
    }
  };
  const openRun = (run: string): void => {
    openRunInRuns(run).catch((err: unknown) => onError(errorMessage(err)));
  };
  return (
    <section className="chat-open" aria-label="Conversation">
      <header className="chat-head">
        <Back onBack={onBack} />
        <BrandIcon kind="mcp" id={chat.app} name={serviceName(chat.app)} size={34} />
        <div className="chat-who">
          <h2 ref={title} tabIndex={-1} dir="auto">
            {chatName(chat)}
          </h2>
          <span className="field-hint">
            {serviceName(chat.app)}
            {chat.account === serviceName(chat.app) ? '' : ` · ${chat.account}`}
          </span>
        </div>
        {mayRun() &&
          (chat.state === 'person' ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => act(() => getBackend().setChatState(chat.id, 'open'))}
            >
              Give it back to the workflow
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => act(() => getBackend().setChatState(chat.id, 'person'))}
            >
              I answer myself
            </button>
          ))}
        {mayEdit() && (
          <MenuButton
            label="More for this conversation"
            items={[
              {
                id: 'delete',
                label: 'Delete this conversation',
                icon: 'trash',
                danger: true,
                onSelect: () => void remove(),
              },
            ]}
          />
        )}
      </header>
      {chat.state === 'person' && (chat.reason ?? '') !== '' && (
        <p className="chat-reason">
          <strong>Why you:</strong>{' '}
          <span dir="auto">{entryWords('chat', chat.reason ?? '')}</span>
        </p>
      )}
      <div className="chat-scroll">
        {opened.more && most < MOST && (
          <button
            type="button"
            className="btn btn-ghost chat-older"
            onClick={() => setMost(Math.min(most * 3, MOST))}
          >
            Show older messages
          </button>
        )}
        <ol className="chat-messages">
          {messages.map((message, at) => {
            const day = formatDate(message.at);
            const before = messages[at - 1];
            return (
              <li key={message.id} className="chat-line">
                {(before === undefined || formatDate(before.at) !== day) && (
                  <p className="chat-day">{day}</p>
                )}
                <Bubble
                  message={message}
                  group={!chat.direct}
                  onRun={openRun}
                  onFile={
                    pairedBrowser() === null
                      ? (place, reveal) => {
                          getBackend()
                            .openChatFile(chat.id, message.id, place, reveal)
                            .catch((err: unknown) => onError(errorMessage(err)));
                        }
                      : undefined
                  }
                />
              </li>
            );
          })}
        </ol>
        <div ref={end} className="chat-end" />
      </div>
      {problem !== null && (
        <Notice inline variant="error">
          {problem}{' '}
          <button type="button" className="btn btn-inline" onClick={again}>
            Try again
          </button>
        </Notice>
      )}
      {chat.runId !== undefined && (
        <Notice inline variant={chat.waits ? 'warn' : 'info'}>
          {chat.waits
            ? 'A workflow prepared the next step and waits for your yes.'
            : 'A workflow works on this conversation now.'}{' '}
          <button
            type="button"
            className="btn btn-inline"
            onClick={() => openRun(chat.runId ?? '')}
          >
            {chat.waits ? 'Look at it' : 'Open the run'}
          </button>
        </Notice>
      )}
      {mayRun() && (
        <Answer
          key={chat.id}
          opened={opened}
          onSent={async () => {
            const shown = read().catch((err: unknown) => setProblem(errorMessage(err)));
            await Promise.all([shown, refreshChats()]);
          }}
        />
      )}
    </section>
  );
}

/** Nobody has written yet. Says what is missing for that. */
function NoneYet(): React.JSX.Element {
  const reads = useAppStore((s) =>
    s.watchers.some((one) => one.kind === 'newMessage' && one.enabled),
  );
  const setView = useAppStore((s) => s.setView);
  return (
    <div className="empty-state">
      <h2>{reads ? 'Nobody has written yet' : 'No messages arrive yet'}</h2>
      <p>
        {reads
          ? 'As soon as somebody writes to you, the conversation is here, with every answer of your workflows.'
          : 'Connect Slack, WhatsApp, Telegram, Discord or Teams. Then a workflow can answer your customers, and you can step in at any time.'}
      </p>
      {!reads && mayEdit() && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            useAppStore.getState().setPendingSettingsSection('settings-messages');
            setView('apps');
          }}
        >
          Set up messages
        </button>
      )}
    </div>
  );
}

function ConversationList(): React.JSX.Element {
  const chats = useAppStore((s) => s.chats);
  const most = useAppStore((s) => s.chatsMost);
  const setMost = useAppStore((s) => s.setChatsMost);
  const refreshChats = useAppStore((s) => s.refreshChats);
  const openId = useAppStore((s) => s.openChat);
  const setOpenChat = useAppStore((s) => s.setOpenChat);
  const [wantsMine, setWantsMine] = useState(false);
  const [query, setQuery] = useState('');
  /** What the computer found for these words, in all conversations and in every
   * message. Null: it could not look. */
  const [found, setFound] = useState<{ words: string; chats: Chat[] | null } | null>(
    null,
  );
  const [read, setRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    const look = (): void => {
      void refreshChats().then(() => {
        if (shown) setRead(true);
      });
    };
    look();
    // A browser asks the computer over the internet, so it asks less often.
    const stop = lookAgain(look, pairedBrowser() === null ? 2_500 : 15_000);
    return () => {
      shown = false;
      stop();
      setMost(CHATS_AT_ONCE);
    };
  }, [refreshChats, setMost]);
  const fail = useCallback((problem: string) => setError(problem), []);
  const words = query.trim();
  useEffect(() => {
    if (words === '') return undefined;
    let shown = true;
    const timer = setTimeout(() => {
      getBackend()
        .listChats(most, words)
        .then((hits) => {
          if (shown) setFound({ words, chats: hits });
        })
        .catch((err: unknown) => {
          if (!shown) return;
          setFound({ words, chats: null });
          setError(errorMessage(err));
        });
    }, 250);
    return () => {
      shown = false;
      clearTimeout(timer);
    };
    // A new message can bring another conversation that fits.
  }, [words, most, chats]);

  if (chats.length === 0 && openId === '')
    return read ? (
      <NoneYet />
    ) : (
      <p className="field-hint" role="status">
        Loading…
      </p>
    );
  const mine = waitingChats(chats);
  // Once the last one is answered there is nothing to choose between.
  const only = wantsMine && mine > 0 ? 'mine' : 'all';
  const wanted = words.toLowerCase();
  const searching = words !== '' && found?.words !== words;
  // Until the computer answers, those that are here and fit.
  const fitting =
    words !== '' && !searching && found?.chats
      ? found.chats
      : chats.filter((chat) =>
          `${chat.name} ${chat.title} ${chat.lastText} ${serviceName(chat.app)}`
            .toLowerCase()
            .includes(wanted),
        );
  const list = fitting.filter(
    (chat) => only === 'all' || chat.needsYou || chat.id === openId,
  );
  const more =
    only === 'all' && !searching && (words === '' ? chats : fitting).length >= most;
  const isOpen = openId !== '';
  return (
    <>
      {error !== null && (
        <Notice variant="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}
      <div className={`chats${isOpen ? ' is-open' : ''}`}>
        <div className="chat-list" data-help="conversations-list">
          {(mine > 0 || chats.length > 6 || query !== '') && (
            <div className="chat-filter">
              {mine > 0 && (
                <Segmented
                  label="Which conversations"
                  size="small"
                  value={only}
                  onChange={(next) => setWantsMine(next === 'mine')}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'mine', label: `Waits for you (${String(mine)})` },
                  ]}
                />
              )}
              {(chats.length > 6 || query !== '') && (
                <input
                  type="search"
                  className="input"
                  aria-label="Search conversations"
                  placeholder="Search a name or a word…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}
            </div>
          )}
          {list.length === 0 ? (
            <p className="field-hint" role="status">
              {searching ? 'Searching…' : 'No conversation fits.'}
            </p>
          ) : (
            <ul>
              {list.map((chat) => (
                <ChatRow
                  key={chat.id}
                  chat={chat}
                  open={chat.id === openId}
                  onOpen={() => {
                    setError(null);
                    setOpenChat(chat.id);
                  }}
                />
              ))}
            </ul>
          )}
          {more && (
            <button
              type="button"
              className="btn btn-ghost chat-more"
              onClick={() => {
                setMost(most + CHATS_AT_ONCE);
                void refreshChats();
              }}
            >
              Show more conversations
            </button>
          )}
        </div>
        <div className="chat-pane">
          {isOpen ? (
            <OpenedConversation
              key={openId}
              id={openId}
              onBack={() => setOpenChat('')}
              onError={fail}
            />
          ) : (
            <p className="field-hint chat-none">
              Choose a conversation to read it and to answer.
            </p>
          )}
        </div>
      </div>
    </>
  );
}

/** Nothing new comes in while no workflow starts with a message. */
function NobodyAnswers(): React.JSX.Element | null {
  const late = useAppStore((s) => !s.automationsCurrent);
  const known = useAppStore((s) => s.watchers.some((one) => one.kind === 'newMessage'));
  const on = useAppStore((s) =>
    s.watchers.some((one) => one.kind === 'newMessage' && one.enabled),
  );
  const last = useAppStore((s) => s.chats[0]);
  const setView = useAppStore((s) => s.setView);
  const [choosing, setChoosing] = useState(false);
  if (late || last === undefined || on) return null;
  return (
    <Notice inline variant="warn">
      {known
        ? 'The automation that reads your messages is paused, so nothing new arrives here.'
        : 'No automation reads your messages now, so nothing new arrives here.'}{' '}
      {known || !mayEdit() ? (
        <button
          type="button"
          className="btn btn-inline"
          onClick={() => setView('automations')}
        >
          Open Automations
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-inline"
          onClick={() => setChoosing(true)}
        >
          Choose what happens
        </button>
      )}
      {choosing && (
        <MessageStart
          source={{ app: last.app, account: last.account }}
          onClose={() => setChoosing(false)}
        />
      )}
    </Notice>
  );
}

/** Everybody who wrote to the business, whoever answers them. */
export function ConversationsView(): React.JSX.Element {
  const mine = useAppStore((s) => waitingChats(s.chats));
  const setView = useAppStore((s) => s.setView);
  return (
    <>
      <div className="topbar">
        <h1>Conversations</h1>
        <HelpMark />
        <span className="topbar-sub">
          {mine === 0
            ? null
            : mine === 1
              ? '1 waits for you.'
              : `${String(mine)} wait for you.`}{' '}
          What people write to you, and every answer.
        </span>
        <div className="topbar-actions">
          {mayEdit() && (
            <button
              type="button"
              className="btn btn-ghost"
              data-help="conversations-services"
              onClick={() => {
                useAppStore.getState().setPendingSettingsSection('settings-messages');
                setView('apps');
              }}
            >
              Connected services <span aria-hidden="true">→</span>
            </button>
          )}
        </div>
      </div>
      <div className="view">
        <NobodyAnswers />
        <ConversationList />
      </div>
    </>
  );
}
