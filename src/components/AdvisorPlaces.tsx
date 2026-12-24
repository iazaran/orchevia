// Where the advisor may look: every place is off until the person says yes.
import { useId, useState } from 'react';
import type { AdvisorSource, Look, Place } from '../lib/advisor';
import { lookText, SOURCE_NAMES, SOURCE_READS } from '../lib/advisor-text';
import { getBackend, pairedBrowser } from '../lib/backend';
import { formatDate } from '../lib/time';
import type { Watcher } from '../lib/scheduler';
import { isOutlookMailbox } from '../lib/watch';
import { mailRefused } from '../lib/mail-services';
import { AdvisorProcess } from './AdvisorProcess';
import { sentName } from './AlongsideBegin';
import { DirPicker } from './DirPicker';
import { Icon, type IconName } from './Icon';
import type { MailWay } from './Mailboxes';
import { MailFields, TextField } from './WatcherEditor';

const SOURCES: { id: AdvisorSource; icon: IconName; help: string }[] = [
  { id: 'folder', icon: 'folder', help: 'Names, types and dates of files' },
  { id: 'mail', icon: 'inbox', help: 'Who wrote, about what and when' },
  { id: 'table', icon: 'chart', help: 'How many rows were added' },
  { id: 'runs', icon: 'runs', help: 'What you start and correct yourself' },
  { id: 'ai', icon: 'sparkle', help: 'What you ask again and again' },
  { id: 'process', icon: 'pen', help: 'In your own words, step by step' },
];

const EMPTY: Watcher = {
  id: 'advisor',
  name: 'advisor',
  workflowId: '',
  kind: 'newMail',
  repoDir: '',
  enabled: false,
  checkIntervalSecs: 300,
};

export function AdvisorPlaces({
  looks,
  looking,
  onLook,
}: {
  looks: readonly Look[];
  /** The place that is read now. */
  looking: AdvisorSource | null;
  onLook: (place: Place, keep: boolean) => Promise<boolean>;
}): React.JSX.Element {
  const id = useId();
  const [open, setOpen] = useState<AdvisorSource | null>(null);
  const [path, setPath] = useState('');
  const [table, setTable] = useState('');
  const [mail, setMail] = useState<Watcher>(EMPTY);
  const [way, setWay] = useState<MailWay>('imap');
  const [sent, setSent] = useState<string | null>(null);
  const [keep, setKeep] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const here = pairedBrowser() === null;
  const sources = SOURCES.filter((one) => here || one.id !== 'ai');

  const placeOf = (source: AdvisorSource): Place | string => {
    switch (source) {
      case 'folder':
        return path.trim() === '' ? 'Choose a folder first.' : { source, path };
      case 'table':
        return table.trim() === ''
          ? 'Choose a table first.'
          : { source, path: table.trim() };
      case 'mail': {
        const box = mail.mailbox;
        if (isOutlookMailbox(box)) return { source, mailbox: box, sent: '' };
        if (way === 'outlook') return 'Connect or choose your Outlook mailbox.';
        const refused = mailRefused(box?.user ?? '', box?.host);
        if (refused !== null) return refused;
        if (!box || box.host.trim() === '' || box.user.trim() === '')
          return 'Enter your email address first.';
        if (box.key === '') return 'Choose the password for programs of this mailbox.';
        return {
          source,
          mailbox: box,
          sent: (sent ?? sentName(box.host)).trim(),
        };
      }
      case 'process':
        return 'Describe the process first.';
      default:
        return { source };
    }
  };

  const look = (source: AdvisorSource): void => {
    const place = placeOf(source);
    if (typeof place === 'string') {
      setMissing(place);
      return;
    }
    setMissing(null);
    void onLook(place, keep).then((done) => {
      if (done) setOpen(null);
    });
  };

  return (
    <section
      className="advisor-part"
      aria-labelledby={`${id}-title`}
      data-help="advisor-places"
    >
      <h2 id={`${id}-title`}>What may I look at?</h2>
      <p>
        Choose one place at a time. Orchevia opens it only when you say so, reads it once
        and changes nothing in it. Nobody watches it afterwards.
      </p>
      <div className="choice-grid advisor-sources" role="group" aria-label="Places">
        {sources.map((one) => {
          const last = looks.find((look_) => look_.source === one.id);
          return (
            <button
              key={one.id}
              type="button"
              className="choice-card"
              aria-pressed={open === one.id}
              onClick={() => {
                setMissing(null);
                setOpen(open === one.id ? null : one.id);
              }}
            >
              <span className="choice-card-icon">
                <Icon name={one.icon} />
              </span>
              <span className="choice-card-text">
                <strong>{SOURCE_NAMES[one.id]}</strong>
                <span>{one.help}</span>
                {last && <span>Looked on {formatDate(last.at)}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {!here && (
        <p className="field-hint">
          Your questions to an AI can only be looked at on the computer itself.
        </p>
      )}
      {open !== null && (
        <div
          className="settings-card advisor-place"
          role="region"
          aria-label={SOURCE_NAMES[open]}
        >
          <h3>{SOURCE_NAMES[open]}</h3>
          <p>{SOURCE_READS[open]}</p>
          {open === 'folder' && (
            <DirPicker
              id={`${id}-folder`}
              label="Folder"
              example="Documents"
              value={path}
              onChange={setPath}
            />
          )}
          {open === 'table' && (
            <DirPicker
              id={`${id}-table`}
              label="Table"
              example="orders.csv"
              pick="file"
              value={table}
              onChange={setTable}
            />
          )}
          {open === 'mail' && (
            <>
              <MailFields
                form={mail}
                set={(patch) => setMail((now) => ({ ...now, ...patch }))}
                shared={false}
                files={false}
                words={false}
                workflow={undefined}
                way={way}
                onWay={setWay}
              />
              {way === 'imap' && (
                <TextField
                  id={`${id}-sent`}
                  label="Folder with sent mails (optional)"
                  value={sent ?? sentName(mail.mailbox?.host)}
                  onChange={setSent}
                  hint="As your mailbox calls it, such as Sent, Gesendet or Envoyés. It shows how soon you answered. Leave it empty to skip that."
                />
              )}
            </>
          )}
          {open === 'process' ? (
            <AdvisorProcess
              busy={looking !== null}
              onDone={(title, steps) => {
                void onLook({ source: 'process', title, steps }, false).then((done) => {
                  if (done) setOpen(null);
                });
              }}
            />
          ) : (
            <>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={keep}
                  onChange={(event) => setKeep(event.target.checked)}
                />
                <span>
                  Keep the list of evidence
                  <span className="field-hint">
                    Without it, Orchevia keeps the counts and the part of a name or
                    subject that is always the same, such as “Invoice …”. With it, the
                    names, subjects and senders stay on this computer until you forget
                    them.
                  </span>
                </span>
              </label>
              {missing !== null && (
                <p role="alert" className="advisor-missing">
                  {missing}
                </p>
              )}
              <div className="advisor-buttons">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={looking !== null}
                  onClick={() => look(open)}
                >
                  Read it only once, now
                </button>
                <button type="button" className="btn" onClick={() => setOpen(null)}>
                  Do not look there
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {looking !== null && looking !== 'process' && (
        <div className="advisor-looking" role="status">
          <span>Looking at: {SOURCE_NAMES[looking]}. You can go on working.</span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void getBackend()
                .stopAdvisor()
                .catch(() => undefined);
            }}
          >
            Stop
          </button>
        </div>
      )}
      {looks.length > 0 && (
        <ul className="advisor-looks" aria-label="Where it looked">
          {looks.map((one) => (
            <li key={one.id}>
              <strong>{SOURCE_NAMES[one.source]}</strong>, {formatDate(one.at)}:{' '}
              {lookText(one)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
