/**
 * Three short demos with made-up data (v1.2.0): a comment about old code, an
 * invoice that comes twice, and a promise that nobody made. The rules are the
 * ones of the app. Only the services are played, so nothing leaves the page.
 */
import { compareText, whyNot, openProblems, type TextCheck } from './fact-check';
import { MockRecords, type MockKeeper } from './mock-records';
import type { RecordDecision, RecordEntry } from './record-review';
import { countsText, type RecordWork } from './records';

export type DemoId = 'review' | 'invoices' | 'reply';

/** The ready-made workflow that does the same with real data. */
export const DEMO_TEMPLATES: Record<DemoId, string> = {
  review: 'review-pr',
  invoices: 'mail-invoices',
  reply: 'mail-replies',
};

export const demoOf = (templateId: string): DemoId | null =>
  (Object.keys(DEMO_TEMPLATES) as DemoId[]).find(
    (demo) => DEMO_TEMPLATES[demo] === templateId,
  ) ?? null;

// A comment about a change of code ---------------------------------------

export type Revision = 'a' | 'b';

export interface DemoCode {
  commit: string;
  line: string;
  /** Whether an order of this size ships for free. */
  free: (total: number) => boolean;
}

export const CODE: Record<Revision, DemoCode> = {
  a: {
    commit: '4c1e7a9',
    line: 'return 0 if total > 100 else 7.5',
    free: (total) => total > 100,
  },
  b: {
    commit: 'b83f2d0',
    line: 'return 0 if total >= 100 else 7.5',
    free: (total) => total >= 100,
  },
};
export const RULE = 'Orders of 100 or more ship for free.';
export const ORDERS = [99, 100, 101] as const;
export const COMMENT =
  'Orders of exactly 100 still pay for shipping. Free shipping should include them.';

/** What each order pays, and whether the rule says the same. */
export const triedOrders = (
  code: DemoCode,
): { total: number; free: boolean; right: boolean }[] =>
  ORDERS.map((total) => ({
    total,
    free: code.free(total),
    right: code.free(total) === total >= 100,
  }));

export interface ReviewDemo {
  /** The code that the reviewers read, and the code of now. */
  read: Revision;
  now: Revision;
  comment: string;
  /** The answer of the website gets lost while the comment is sent. */
  cut: boolean;
  /** The comments that are on the page. */
  posted: string[];
  state:
    'waiting' | 'stopped' | 'nothingLeft' | 'posted' | 'unknown' | 'found' | 'declined';
}

export const startReview = (): ReviewDemo => ({
  read: 'a',
  now: 'a',
  comment: COMMENT,
  cut: false,
  posted: [],
  state: 'waiting',
});

/** The yes of the person. Everything is looked at once more, right before. */
export function postComment(demo: ReviewDemo): ReviewDemo {
  if (demo.state !== 'waiting' || demo.comment.trim() === '') return demo;
  if (demo.read !== demo.now) return { ...demo, state: 'stopped' };
  const posted = [...demo.posted, demo.comment];
  return { ...demo, posted, state: demo.cut ? 'unknown' : 'posted' };
}

/** Read the new code. A problem that is gone needs no comment. */
export function readAgain(demo: ReviewDemo): ReviewDemo {
  const wrong = triedOrders(CODE[demo.now]).some(({ right }) => !right);
  return { ...demo, read: demo.now, state: wrong ? 'waiting' : 'nothingLeft' };
}

/** After a lost answer the page is asked first. Nothing is sent twice. */
export const lookOnPage = (demo: ReviewDemo): ReviewDemo =>
  demo.state !== 'unknown'
    ? demo
    : { ...demo, state: demo.posted.includes(demo.comment) ? 'found' : 'waiting' };

export const whyStopped = (demo: ReviewDemo): string =>
  `Pull request #42 has a new commit since you looked at it: ${CODE[demo.read].commit} is now ${CODE[demo.now].commit}.`;

// Invoices for a table ---------------------------------------------------

export const TABLE = 'invoices.csv';
export const INVOICE_WORK: RecordWork = {
  fields: [
    { name: 'supplier', type: 'text', required: true, key: true },
    { name: 'number', type: 'text', required: true, key: true },
    { name: 'date', type: 'date', required: true },
    { name: 'amount', type: 'amount', required: true },
    { name: 'currency', type: 'currency', required: true },
    { name: 'file', type: 'source' },
  ],
};

export interface DemoInvoice {
  supplier: string;
  number: string;
  date: string;
  amount: string;
  currency: string;
  file: string;
}

export const INVOICES: readonly DemoInvoice[] = [
  ['Blue Harbor', 'INV-7', '120.00', 'harbor-7.pdf'],
  ['Blue Harbor', 'INV-7', '120.00', 'harbor-7 (forwarded).pdf'],
  ['Pine Studio', 'INV-7', '120.00', 'pine-7.pdf'],
  ['Blue Harbor', 'INV-8', '', 'harbor-8.pdf'],
  ['Pine Studio', 'INV-9', '1.250,50', 'pine-9.pdf'],
  ['Blue Harbor', 'INV-7', '135.00', 'harbor-7 (revised).pdf'],
].map(([supplier = '', number = '', amount = '', file = '']) => ({
  supplier,
  number,
  date: '2026-12-10',
  amount,
  currency: 'EUR',
  file,
}));

export const TABLE_LOCKED =
  'The table is open in another program, so nothing was written. Close it there, then go on.';

const KEEPER: MockKeeper = {
  runId: 'demo',
  workflowId: 'demo',
  workflowName: 'Invoices',
  nodeId: 'table',
  step: 'Add them to the table',
};

/** One mailbox and one table, with the rules that the app has for them. */
export class InvoiceDemo {
  private file: string | null = null;
  /** The table is open somewhere else, so it cannot be written. */
  private locked = false;

  private readonly records = new MockRecords({
    read: () => this.file,
    write: (_place, content) => {
      if (this.locked) throw new Error(TABLE_LOCKED);
      this.file = content;
    },
  });

  /** The mail comes in: what is clear goes into the table. */
  arrive(locked = false): string {
    this.locked = locked;
    const { counts } = this.records.keep(
      KEEPER,
      TABLE,
      INVOICE_WORK,
      JSON.stringify(INVOICES),
    );
    return countsText(counts);
  }

  /** The rows of the table, without its head. */
  rows(): string[][] {
    return (this.file ?? '')
      .split('\n')
      .slice(1)
      .filter((line) => line.trim() !== '')
      .map((line) => line.trim().split(','));
  }

  waiting(): RecordEntry[] {
    const [table] = this.records.waiting();
    return table === undefined ? [] : this.records.review(table.place).entries;
  }

  /** What an amount that the person types would do. */
  tried(entry: RecordEntry, amount: string): RecordEntry {
    return this.records.check(entry.id, { amount }).entry;
  }

  /** Why the decision was not carried out, or null. */
  decide(
    decision: Pick<RecordDecision, 'do'>,
    entry: RecordEntry,
    amount = '',
  ): string | null {
    const typed = amount.trim() === '' ? undefined : { amount };
    const seen = (typed === undefined ? entry : this.tried(entry, amount)).seen;
    const [done] = this.records.decide([
      {
        id: entry.id,
        revision: entry.revision,
        do: decision.do,
        seen,
        ...(typed !== undefined && { values: typed }),
      },
    ]);
    return done?.problem ?? null;
  }
}

// A reply to a customer --------------------------------------------------

export const QUESTION =
  'Hi, we are two adults and three children. Is there a discount for families, and is parking free? Tom';
export const FACTS =
  'We are Harbor House, a small hotel in Porto. Check-in is from 3 pm to 11 pm. Parking is free in front of the house. Breakfast costs 9 EUR per person.';
/** The same facts after the owner changed a price. */
export const NEW_FACTS = FACTS.replace('9 EUR', '11 EUR');
export const DRAFT =
  'Dear Tom,\n\nHow nice that you want to come with your family. Families get 20% off. Parking is free, and breakfast costs 9 EUR per person.\n\nKind regards,\nAna';
export const FAIR_DRAFT = DRAFT.replace(
  'Families get 20% off.',
  'I will ask about a price for families and write to you again.',
);

/** Each fact in the reply beside the facts of the house. */
export const checkReply = (draft: string, facts: string): TextCheck => ({
  nodeId: 'check',
  step: 'Check the facts',
  report: compareText(
    {
      about: 'Tom',
      rules: [],
      pass: [],
      sources: [
        { name: 'What we tell our guests', text: facts },
        { name: 'The mail', text: QUESTION, theirs: true },
      ],
    },
    draft,
  ),
});

/** Why the reply does not go out yet, or null. */
export const replyProblem = (check: TextCheck): string | null =>
  whyNot(check.report, openProblems(check))?.why ?? null;
