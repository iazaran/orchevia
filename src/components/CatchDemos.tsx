// Three demos to try with made-up data (v1.2.0): what the ready-made workflows
// do when something goes wrong. The website shows the same ones.
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import {
  CODE,
  DRAFT,
  FACTS,
  FAIR_DRAFT,
  INVOICES,
  InvoiceDemo,
  NEW_FACTS,
  QUESTION,
  RULE,
  TABLE,
  checkReply,
  lookOnPage,
  postComment,
  readAgain,
  replyProblem,
  startReview,
  triedOrders,
  whyStopped,
  type DemoId,
  type ReviewDemo,
} from '../lib/catch-demos';
import { errorMessage } from '../lib/errors';
import type { RecordEntry } from '../lib/record-review';
import { FactsChecked } from './FactsChecked';
import { Segmented } from './Segmented';
import './CatchDemos.css';

const DEMOS: readonly { value: DemoId; label: string }[] = [
  { value: 'reply', label: 'A reply to a customer' },
  { value: 'invoices', label: 'Invoices for a table' },
  { value: 'review', label: 'A review of code' },
];

type Tone = 'good' | 'stop' | 'ask';

/** What happened, for the eye and for a screen reader. */
/** What had the keyboard last. Many buttons go when they are pressed, and then
 * what came of it gets the keyboard. */
const Pressed = createContext<{ current: Element | null }>({ current: null });

function Outcome({
  tone,
  title,
  children,
}: {
  tone: Tone;
  title: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  const pressedRef = useContext(Pressed);
  const own = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pressedRef.current?.isConnected !== false) return;
    pressedRef.current = null;
    if (document.activeElement === document.body) own.current?.focus();
  });
  return (
    <div className={`demo-outcome is-${tone}`} role="status" ref={own} tabIndex={-1}>
      <strong>{title}</strong>
      {children}
    </div>
  );
}

function Mishap({
  checked,
  onChange,
  children,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <label className="check-row">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

function ReviewOutcome({
  demo,
  onDemo,
}: {
  demo: ReviewDemo;
  onDemo: (demo: ReviewDemo) => void;
}): React.JSX.Element | null {
  switch (demo.state) {
    case 'waiting':
      return null;
    case 'declined':
      return (
        <Outcome tone="good" title="Nothing was posted.">
          <p>You said no, so the comment stays here.</p>
        </Outcome>
      );
    case 'stopped':
      return (
        <Outcome tone="stop" title="Stopped. Nothing was posted.">
          <p>{whyStopped(demo)} Your yes was for the old code.</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onDemo(readAgain(demo))}
          >
            Check the new code
          </button>
        </Outcome>
      );
    case 'nothingLeft':
      return (
        <Outcome tone="good" title="The problem is gone, so there is nothing to post.">
          <p>The new code was tried with 99, 100 and 101 before saying so.</p>
        </Outcome>
      );
    case 'posted':
      return (
        <Outcome tone="good" title="Posted once, with exactly these words.">
          <p>The AI was not asked again after your yes.</p>
        </Outcome>
      );
    case 'unknown':
      return (
        <Outcome tone="ask" title="The connection broke. Did the comment arrive?">
          <p>Orchevia does not know yet, so it does not send it a second time.</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onDemo(lookOnPage(demo))}
          >
            Look on the page
          </button>
        </Outcome>
      );
    case 'found':
      return (
        <Outcome tone="good" title="It is there. Nothing was sent twice.">
          <p>The comment was found on the page, and the run goes on after it.</p>
        </Outcome>
      );
  }
}

function ReviewCatch(): React.JSX.Element {
  const id = useId();
  const [demo, setDemo] = useState(startReview);
  const started = demo.state !== 'waiting';
  const orders = triedOrders(CODE[demo.read]);
  return (
    <>
      <p>
        Two AIs read a change of a shop. One finds nothing. The other one finds a mistake
        and writes a comment. It waits for your yes.
      </p>
      <div className="demo-sides">
        <section className="demo-side" aria-label="The change">
          <h4>The change, #42</h4>
          <p>{RULE}</p>
          <pre className="demo-code" dir="ltr">
            {CODE[demo.read].line}
          </pre>
          <ul className="demo-tries" aria-label="Orders that were tried">
            {orders.map(({ total, free, right }) => (
              <li key={total} className={right ? 'is-right' : 'is-wrong'}>
                <span>
                  An order of {total} {free ? 'ships for free' : 'pays for shipping'}
                </span>
                <strong>{right ? 'Right' : 'Wrong'}</strong>
              </li>
            ))}
          </ul>
        </section>
        <section className="demo-side" aria-label="The comment">
          <h4>The comment that would be posted</h4>
          <label className="sr-only" htmlFor={id}>
            Text of the comment
          </label>
          <textarea
            id={id}
            className="textarea prose"
            rows={4}
            value={demo.comment}
            disabled={started}
            onChange={(event) => setDemo({ ...demo, comment: event.target.value })}
          />
          <p className="field-hint">
            Comments on the page of the change: <strong>{demo.posted.length}</strong>
          </p>
        </section>
      </div>
      <fieldset className="demo-mishaps" disabled={started}>
        <legend>Let something go wrong</legend>
        <Mishap
          checked={demo.now === 'b'}
          onChange={(on) => setDemo({ ...demo, now: on ? 'b' : 'a' })}
        >
          Somebody corrects the code while you read the comment
        </Mishap>
        <Mishap checked={demo.cut} onChange={(cut) => setDemo({ ...demo, cut })}>
          The connection breaks while the comment is sent
        </Mishap>
      </fieldset>
      {demo.state === 'waiting' && (
        <div className="demo-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={demo.comment.trim() === ''}
            onClick={() => setDemo(postComment(demo))}
          >
            Approve and post
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setDemo({ ...demo, state: 'declined' })}
          >
            Do not post it
          </button>
        </div>
      )}
      <ReviewOutcome demo={demo} onDemo={setDemo} />
    </>
  );
}

function WaitingInvoice({
  entry,
  demo,
  onDone,
}: {
  entry: RecordEntry;
  demo: InvoiceDemo;
  onDone: (problem: string | null) => void;
}): React.JSX.Element {
  const id = useId();
  const [amount, setAmount] = useState('');
  const revised = entry.outcome === 'revised';
  const tried = amount.trim() === '' ? entry : demo.tried(entry, amount);
  const why =
    tried.problems.map((one) => one.why).join(' ') ||
    tried.differences
      .map((one) => `“${one.field}” is ${one.old} in the table, and ${one.new} here.`)
      .join(' ');
  return (
    <li className="demo-waits">
      <strong>{entry.title}</strong>
      {why !== '' && <p>{why}</p>}
      {!revised && (
        <div className="field">
          <label className="field-label" htmlFor={id}>
            Total on the invoice
          </label>
          <input
            id={id}
            className="input"
            inputMode="decimal"
            value={amount}
            placeholder="80.00"
            onChange={(event) => setAmount(event.target.value)}
          />
        </div>
      )}
      <div className="demo-actions">
        {revised ? (
          <>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onDone(demo.decide({ do: 'replace' }, entry))}
            >
              Replace the old row
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => onDone(demo.decide({ do: 'keep' }, entry))}
            >
              Keep the old row
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!tried.can.includes('add')}
              onClick={() => onDone(demo.decide({ do: 'add' }, entry, amount))}
            >
              Add it
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => onDone(demo.decide({ do: 'skip' }, entry))}
            >
              Leave it out
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function InvoiceCatch(): React.JSX.Element {
  const [demo] = useState(() => new InvoiceDemo());
  const [locked, setLocked] = useState(false);
  const [times, setTimes] = useState(0);
  const [said, setSaid] = useState<{ text: string; problem: boolean } | null>(null);
  const rows = demo.rows();
  const waiting = demo.waiting();
  const arrive = (): void => {
    try {
      setSaid({ text: demo.arrive(locked), problem: false });
      setTimes(times + 1);
    } catch (error) {
      setSaid({ text: errorMessage(error), problem: true });
      setLocked(false);
    }
  };
  return (
    <>
      <p>
        One mail brings six invoices. One comes twice, one has no total, and one is a
        corrected version of another.
      </p>
      <div className="demo-sides">
        <section className="demo-side" aria-label="The mail">
          <h4>In the mail</h4>
          <ul className="demo-files">
            {INVOICES.map(({ file, supplier, number, amount }) => (
              <li key={file}>
                <span>{file}</span>
                <span className="field-hint">
                  {supplier}, {number}, {amount === '' ? 'no total' : `EUR ${amount}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section className="demo-side" aria-label="Your table">
          <h4>{TABLE}</h4>
          {rows.length === 0 ? (
            <p className="field-hint">The table is still empty.</p>
          ) : (
            <div className="demo-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Supplier</th>
                    <th scope="col">Number</th>
                    <th scope="col">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.join()}>
                      <td>{row[0]}</td>
                      <td>{row[1]}</td>
                      <td>
                        {row[4]} {row[3]}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      {times === 0 && (
        <fieldset className="demo-mishaps">
          <legend>Let something go wrong</legend>
          <Mishap checked={locked} onChange={setLocked}>
            The table is open in another program
          </Mishap>
        </fieldset>
      )}
      <div className="demo-actions">
        <button
          type="button"
          className={`btn${times === 0 ? ' btn-primary' : ''}`}
          onClick={arrive}
        >
          {said?.problem === true
            ? 'Close it there, and go on'
            : times === 0
              ? 'Fill the table'
              : 'Send the same mail again'}
        </button>
      </div>
      {said !== null && (
        <Outcome
          tone={said.problem ? 'stop' : waiting.length > 0 ? 'ask' : 'good'}
          title={said.text}
        >
          {times > 1 && !said.problem && (
            <p>The same mail came again. No row was added twice.</p>
          )}
        </Outcome>
      )}
      {waiting.length > 0 && (
        <ul className="demo-waiting" aria-label="Waiting for you">
          {waiting.map((entry) => (
            <WaitingInvoice
              key={entry.id}
              entry={entry}
              demo={demo}
              onDone={(problem) =>
                setSaid(
                  problem === null
                    ? { text: 'Done, as you decided.', problem: false }
                    : { text: problem, problem: true },
                )
              }
            />
          ))}
        </ul>
      )}
    </>
  );
}

function ReplyCatch(): React.JSX.Element {
  const id = useId();
  const [draft, setDraft] = useState(DRAFT);
  const [changed, setChanged] = useState(false);
  const [sent, setSent] = useState(false);
  const facts = changed ? NEW_FACTS : FACTS;
  const check = checkReply(draft, facts);
  const problem = replyProblem(check);
  return (
    <>
      <p>
        An AI wrote an answer to a guest. Before you see it, every price, time and promise
        in it is compared with what you told Orchevia. No second AI is needed for that.
      </p>
      <div className="demo-sides">
        <section className="demo-side" aria-label="The mail and your facts">
          <h4>The mail</h4>
          <blockquote>{QUESTION}</blockquote>
          <h4>What you tell your guests</h4>
          <blockquote>{facts}</blockquote>
        </section>
        <section className="demo-side" aria-label="The answer">
          <h4>The answer, ready to change</h4>
          <label className="sr-only" htmlFor={id}>
            Text of the answer
          </label>
          <textarea
            id={id}
            className="textarea prose"
            rows={9}
            value={draft}
            disabled={sent}
            onChange={(event) => setDraft(event.target.value)}
          />
        </section>
      </div>
      <fieldset className="demo-mishaps" disabled={sent}>
        <legend>Let something go wrong</legend>
        <Mishap checked={changed} onChange={setChanged}>
          You raise the price of breakfast after the answer was written
        </Mishap>
      </fieldset>
      {sent ? (
        <Outcome tone="good" title="This is the text that would go to your drafts.">
          <p>Orchevia never sends an answer to a customer by itself.</p>
        </Outcome>
      ) : (
        <>
          <Outcome
            tone={problem === null ? 'good' : 'stop'}
            title={
              problem === null
                ? 'Everything in the answer has a source.'
                : 'Held back. Somebody has to look at this first.'
            }
          />
          <FactsChecked checks={[check]} />
          <div className="demo-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={problem !== null}
              onClick={() => setSent(true)}
            >
              Use this answer
            </button>
            {problem !== null && (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  setDraft(changed ? FAIR_DRAFT.replace('9 EUR', '11 EUR') : FAIR_DRAFT)
                }
              >
                Correct it for me
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

const PLAYED = { review: ReviewCatch, invoices: InvoiceCatch, reply: ReplyCatch };

export function CatchDemos({
  first = 'reply',
  onOpen,
}: {
  first?: DemoId;
  /** The way to the ready-made workflow of the demo. */
  onOpen?: (demo: DemoId) => void;
}): React.JSX.Element {
  const [shown, setShown] = useState(first);
  const [round, setRound] = useState(0);
  const Demo = PLAYED[shown];
  const pressed = useRef<Element | null>(null);
  return (
    <div className="catch-demos">
      <Segmented
        label="Choose a demo"
        value={shown}
        options={DEMOS}
        onChange={(next) => {
          setShown(next);
          setRound(round + 1);
        }}
      />
      <Pressed.Provider value={pressed}>
        <div
          className="demo-stage"
          key={`${shown} ${String(round)}`}
          onFocusCapture={(event) => {
            pressed.current = event.target;
          }}
        >
          <Demo />
        </div>
      </Pressed.Provider>
      <div className="demo-foot">
        <p className="field-hint">
          Made-up data and the real rules of the app. Nothing here is sent.
        </p>
        <div className="demo-actions">
          <button type="button" className="btn" onClick={() => setRound(round + 1)}>
            Start again
          </button>
          {onOpen !== undefined && (
            <button type="button" className="btn" onClick={() => onOpen(shown)}>
              Use this workflow
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
