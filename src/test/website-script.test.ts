import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import source from '../../src-tauri/src/web_export/website.js?raw';

// The script that looks at a website in the window of Orchevia. The walk through a
// made-up shop (scripts/app-walk/website.mjs) proves it in the real window. Here a
// browser without a screen reads small pages, so what that browser lacks is made up:
// which elements can be seen, and the text of them.

interface Thing {
  name: string;
  on: boolean | null;
  holds: string | null;
}
interface List {
  kind: string;
  name: string;
  shape: string;
  headers: string[];
  rows: string[][];
  total: number;
  this: boolean;
}
interface Look {
  changes: number;
  views: number;
  events: { type: string; act?: unknown }[];
}
type Website = (secret: string, name: string, value: unknown) => string | undefined;

const seen = (el: Element): boolean => {
  for (let at: Element | null = el; at; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
};
const textOf = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data;
  if (!(node instanceof Element) || !seen(node)) return '';
  const inside = [...node.childNodes].map(textOf).join('');
  return /^(a|b|span|label|button|select|option)$/.test(node.localName)
    ? inside
    : `${inside}\n`;
};

beforeAll(() => {
  Object.defineProperties(HTMLElement.prototype, {
    checkVisibility: {
      configurable: true,
      value(this: Element) {
        return seen(this);
      },
    },
    innerText: {
      configurable: true,
      get(this: HTMLElement) {
        return seen(this) ? textOf(this) : this.textContent;
      },
    },
    scrollIntoView: { configurable: true, value: () => undefined },
  });
  // Only a real hand presses there. Here a test is the hand, and it has no window.
  const script = source
    .replace('view: window,', '')
    .replaceAll('event.isTrusted', 'true')
    .replaceAll('__SECRET__', 'secret');
  window.eval(script);
});

/** What the app asks the page for. */
function ask(name: string, value: unknown): unknown {
  const website = (window as unknown as { __website: Website }).__website;
  const answer = JSON.parse(website('secret', name, value) ?? '{}') as {
    answer?: unknown;
    problem?: string;
    tooLong?: boolean;
  };
  if (answer.tooLong) throw new Error('too long');
  if (answer.problem !== undefined) throw new Error(answer.problem);
  return answer.answer;
}
const look = (mode = 'still'): Look =>
  ask('look', { mode, bar: { text: 'Point at it' } }) as Look;
const things = (tag: string, name = ''): Thing[] =>
  ask('things', { tag, name }) as Thing[];
const lists = (most = 100, shape = ''): List[] =>
  ask('lists', { kind: shape === '' ? null : 'cards', shape, most }) as List[];
const act = (at: number, what: object): unknown => ask('act', { at, act: what });
const settled = (): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, 0);
  });

function page(html: string): void {
  document.body.innerHTML = html;
}

beforeEach(async () => {
  page('');
  look('browse');
  await settled();
});

const invoices = `
  <style>.only-open .paid { display: none }</style>
  <h1>Invoices</h1>
  <table id="invoices">
    <thead><tr><th>Number</th><th>State</th></tr></thead>
    <tbody>
      <tr class="paid"><td>1</td><td>Paid</td></tr>
      <tr><td>2</td><td>Open</td></tr>
      <tr class="paid"><td>3</td><td>Paid</td></tr>
      <tr><td>4</td><td>Open</td></tr>
      <tr><td>5</td><td>Open</td></tr>
    </tbody>
  </table>`;

test('a row that nobody can see is no row of the list', () => {
  page(invoices);
  expect(lists()[0]?.total).toBe(5);
  document.getElementById('invoices')?.classList.add('only-open');
  const [table] = lists();
  expect(table?.rows).toEqual([
    ['2', 'Open'],
    ['4', 'Open'],
    ['5', 'Open'],
  ]);
  expect(table?.total).toBe(3);
  // Hidden rows do not use up the limit either.
  expect(lists(2)[0]?.rows).toEqual([
    ['2', 'Open'],
    ['4', 'Open'],
  ]);
});

test('a hidden head names nothing, and a row without a box of its own still counts', () => {
  page(`<table>
    <thead><tr><th>Number</th><th>State</th></tr>
    <tr style="display: none"><th>No.</th><th>St.</th></tr></thead>
    <tbody><tr><td>1</td><td>Open</td></tr></tbody></table>
    <div role="table"><div role="row"><span role="columnheader">Name</span></div>
    <div role="row" id="bare"><span role="cell">Lamp</span></div></div>`);
  // A row with `display: contents` has no box, and its cells do.
  const bare = document.getElementById('bare');
  Object.defineProperty(bare, 'checkVisibility', { value: () => false });
  const [table, other] = lists();
  expect(table?.headers).toEqual(['Number', 'State']);
  expect(table?.rows).toEqual([['1', 'Open']]);
  expect(other?.rows).toEqual([['Lamp']]);
});

test('says what a field holds, also when the page stays as it is', async () => {
  page(`<label>State <select><option>All</option><option>Open</option></select></label>
    <label>From <input type="date"></label>
    <label><input type="checkbox"> Late</label>
    <label>Search <input type="search" value="Ada Moss"></label>
    <button>Apply</button>`);
  await settled();
  const before = look();
  expect(things('select')[0]?.holds).toBe('All');
  expect(act(0, { type: 'choose', text: 'Open' })).toBe('done');
  expect(things('select')[0]?.holds).toBe('Open');
  expect(things('input:date')[0]?.holds).toBe('');
  act(0, { type: 'date', value: '2026-12-01' });
  expect(things('input:date')[0]?.holds).toBe('2026-12-01');
  things('input:checkbox');
  act(0, { type: 'turn', on: true });
  expect(things('input:checkbox')[0]?.on).toBe(true);
  // What a person typed stays in the page.
  expect(things('input:search')[0]?.holds).toBeNull();
  await settled();
  const after = look();
  expect(after.changes).toBe(before.changes);
  expect(after.views).toBe(before.views);
});

test('notices that a press only hid something', async () => {
  page(`${invoices}<button id="filter">Unpaid only</button><button>Nothing</button>`);
  document.getElementById('filter')?.addEventListener('click', () => {
    document.getElementById('invoices')?.classList.toggle('only-open');
  });
  await settled();
  const before = look();
  things('button');
  act(1, { type: 'press' });
  await settled();
  expect(look().views).toBe(before.views);
  things('button');
  act(0, { type: 'press' });
  await settled();
  const after = look();
  expect(after.views).toBe(before.views + 1);
  expect(after.changes).toBe(before.changes);
  // Once, and not again with every look.
  expect(look().views).toBe(after.views);
});

test('a button that stays pressed is turned on, not pressed', () => {
  page('<button aria-pressed="false">Open</button><button>Apply</button>');
  look('show');
  const [chip, apply] = document.querySelectorAll('button');
  chip?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  apply?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  expect(look('show').events.map((event) => event.act)).toEqual([
    { type: 'turn', on: true },
    { type: 'press' },
  ]);
});

const key = (name: string): boolean =>
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, composed: true }),
  );
const items = (tag: string): string =>
  ['Lamp', 'Cup', 'Bowl'].map((name) => `<${tag}>${name}</${tag}>`).join('');

test.each([
  ['article', `<article>${items('p')}</article>`],
  ['aside', `<aside>${items('p')}</aside>`],
  ['a list of the website itself', `<order-list>${items('order-row')}</order-list>`],
  ['the page itself', items('p')],
  ['a menu', `<nav><ul>${items('li')}</ul></nav>`],
])('the keyboard reaches what the mouse reaches: %s', (_, html) => {
  const rows = [['Lamp'], ['Cup'], ['Bowl']];
  const chosen = (): string[][] | undefined => {
    expect(look('list').events).toEqual([{ type: 'list' }]);
    return lists().find((list) => list.this)?.rows;
  };
  page(html);
  look('list');
  key('Tab');
  key('Enter');
  expect(chosen()).toEqual(rows);
  look('browse');
  look('list');
  const cup = [...document.body.querySelectorAll('*')].find(
    (el) => el.childElementCount === 0 && el.textContent === 'Cup',
  );
  cup?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  expect(chosen()).toEqual(rows);
});

test('a page without a list says so to the keyboard', () => {
  page('<p>Nothing here</p>');
  look('list');
  for (const name of ['Tab', 'Enter']) {
    key(name);
    expect(look('list').events).toEqual([{ type: 'noList' }]);
  }
});

test('too many things on a page are never a part of them', () => {
  page('<a href="/x">x</a>'.repeat(5001));
  expect(() => things('a', 'Next')).toThrow('too long');
});

vi.setConfig({ testTimeout: 20_000 });
