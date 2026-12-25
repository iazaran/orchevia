import { describe, expect, it } from 'vitest';
import {
  CODE,
  DRAFT,
  FACTS,
  FAIR_DRAFT,
  InvoiceDemo,
  NEW_FACTS,
  TABLE_LOCKED,
  checkReply,
  lookOnPage,
  postComment,
  readAgain,
  replyProblem,
  startReview,
  triedOrders,
  whyStopped,
} from './catch-demos';

describe('a comment about old code', () => {
  it('is posted once when nothing changed', () => {
    const done = postComment(startReview());
    expect(done.state).toBe('posted');
    expect(postComment(done).posted).toHaveLength(1);
  });

  it('is stopped when the code changed, and not needed any more', () => {
    const stopped = postComment({ ...startReview(), now: 'b' });
    expect(stopped).toMatchObject({ state: 'stopped', posted: [] });
    expect(whyStopped(stopped)).toContain(`${CODE.a.commit} is now ${CODE.b.commit}`);
    expect(readAgain(stopped)).toMatchObject({ state: 'nothingLeft', posted: [] });
  });

  it('is looked for after a lost answer, and never posted twice', () => {
    const lost = postComment({ ...startReview(), cut: true });
    expect(lost.state).toBe('unknown');
    const pressedAgain = postComment(lost);
    expect(pressedAgain.posted).toHaveLength(1);
    expect(lookOnPage(pressedAgain)).toMatchObject({ state: 'found' });
    expect(postComment(lookOnPage(pressedAgain)).posted).toHaveLength(1);
  });

  it('tries 99, 100 and 101 with both versions', () => {
    const wrong = (revision: 'a' | 'b'): number[] =>
      triedOrders(CODE[revision])
        .filter(({ right }) => !right)
        .map(({ total }) => total);
    expect(wrong('a')).toEqual([100]);
    expect(wrong('b')).toEqual([]);
    expect(triedOrders(CODE.b).map(({ free }) => free)).toEqual([false, true, true]);
  });
});

describe('invoices for a table', () => {
  it('adds what is clear and asks about the rest', () => {
    const demo = new InvoiceDemo();
    expect(demo.arrive()).toBe('3 added, 1 was already there, 2 need a look.');
    expect(demo.rows().map((row) => row[3])).toEqual(['120.00', '120.00', '1250.50']);
    expect(demo.waiting().map(({ outcome }) => outcome)).toEqual([
      'incomplete',
      'revised',
    ]);
  });

  it('adds nothing when the same mail comes again', () => {
    const demo = new InvoiceDemo();
    demo.arrive();
    demo.arrive();
    expect(demo.rows()).toHaveLength(3);
    expect(demo.waiting()).toHaveLength(2);
  });

  it('writes nothing while the table is open elsewhere, and everything once after', () => {
    const demo = new InvoiceDemo();
    expect(() => demo.arrive(true)).toThrow(TABLE_LOCKED);
    expect(demo.rows()).toEqual([]);
    demo.arrive();
    expect(demo.rows()).toHaveLength(3);
  });

  it('takes a typed total and replaces a row only on the yes of the person', () => {
    const demo = new InvoiceDemo();
    demo.arrive();
    const [missing, revised] = demo.waiting();
    if (missing === undefined || revised === undefined) throw new Error('two wait');
    expect(demo.tried(missing, 'about 80').can).not.toContain('add');
    expect(demo.decide({ do: 'add' }, missing, '80')).toBeNull();
    expect(demo.decide({ do: 'replace' }, revised)).toBeNull();
    expect(demo.waiting()).toEqual([]);
    expect(
      demo
        .rows()
        .map((row) => row[3])
        .sort(),
    ).toEqual(['120.00', '1250.50', '135.00', '80']);
  });
});

describe('a reply to a customer', () => {
  it('finds the discount that nobody confirmed', () => {
    expect(replyProblem(checkReply(DRAFT, FACTS))).toContain('20%');
    expect(replyProblem(checkReply(FAIR_DRAFT, FACTS))).toBeNull();
  });

  it('holds the reply back when a price changed after it was written', () => {
    expect(replyProblem(checkReply(FAIR_DRAFT, NEW_FACTS))).toContain('9 EUR');
  });
});
