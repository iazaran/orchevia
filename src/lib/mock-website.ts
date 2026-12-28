/**
 * Website exports without the app: a made-up shop with 23 orders on 3 pages.
 * The person in it is quick, so each look at the showing is one step further.
 * An address with `signed-out` or `changed` in it stops as a real one would. One
 * with `sso` leads to another website to sign in, one with `robot` has a check
 * that nobody is a robot, and one with `refuses` does not accept the window.
 */

import {
  exportProblems,
  type LastRead,
  type ReadOutcome,
  type ShowingAction,
  type ShowingNow,
  type WebsiteColumn,
  type WebsiteDraft,
  type WebsiteExportInfo,
  type WebsiteReading,
  type WebsiteShowing,
  type WebsiteStop,
} from './web-export';

/** Where the preview keeps them, in the place of a table. */
export const WEBSITES_SETTING = 'websites.list';

const PER_PAGE = 10;
const COLUMNS: WebsiteColumn[] = [
  { source: 'Order', name: 'Order', kind: 'number', read: true },
  { source: 'Customer', name: 'Customer', kind: 'text', read: true },
  { source: 'Date', name: 'Date', kind: 'date', read: true },
  { source: 'Amount', name: 'Amount', kind: 'amount', read: true },
  { source: '#5', name: 'Column 5', kind: 'empty', read: false },
];
const PEOPLE = ['Ada Moss', 'Ben Carter', 'Cleo Park', '=1+1'];
const ORDERS = Array.from({ length: 23 }, (_, at) => [
  String(1001 + at),
  PEOPLE[at % PEOPLE.length] ?? '',
  `2026-12-${String((at % 20) + 1).padStart(2, '0')}`,
  `€ ${String(12 + at * 3)}.50`,
  '',
]);
const STEPS = ['Press “Orders”', 'Choose “Open” in “Status”'];

/** An export as the preview stores it. */
export interface StoredWebsite extends WebsiteExportInfo {
  sources: string[];
  onePage: boolean;
}

interface Live extends WebsiteShowing {
  ended: string | null;
  /** What it still asks for. */
  wants: { site: string; robotCheck: boolean } | null;
}

const siteName = (address: string): string => {
  const url = new URL(address);
  return url.host;
};

/** Mirrors Rust `typed_address`. */
export function typedAddress(typed: string): string {
  const text = typed.trim();
  const full = text.includes('://')
    ? text
    : `${/^(localhost|127\.0\.0\.1)/.test(text) ? 'http' : 'https'}://${text}`;
  let url: URL;
  try {
    url = new URL(full);
  } catch {
    throw new Error(NO_ADDRESS);
  }
  const here = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!/^https?:$/.test(url.protocol) || !(here || url.hostname.includes('.')))
    throw new Error(NO_ADDRESS);
  if (url.protocol === 'http:' && !here)
    throw new Error(
      'This address starts with http://, so others could read along. Orchevia opens only encrypted websites here: use https://.',
    );
  if (url.username !== '' || url.password !== '')
    throw new Error(
      'Leave the user name and the password out of the address. You sign in on the website itself.',
    );
  return url.href;
}
const NO_ADDRESS = 'Enter the address of the website, such as https://www.example.com.';

const CLOSED = 'The window with the website is closed.';

export class MockWebsites {
  private live: Live | null = null;

  constructor(
    private readonly load: () => StoredWebsite[],
    private readonly store: (all: StoredWebsite[]) => void,
  ) {}

  list(): WebsiteExportInfo[] {
    return this.load()
      .map(({ sources: _sources, onePage: _onePage, ...info }) => info)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private checkName(id: string, name: string): string {
    const text = name.trim();
    const [problem] = exportProblems({
      name: text,
      columns: COLUMNS,
      maxPages: 1,
      maxRows: 1,
    });
    if (problem !== undefined) throw new Error(problem);
    const taken = this.load().some(
      (other) => other.id !== id && other.name.toLowerCase() === text.toLowerCase(),
    );
    if (taken)
      throw new Error(
        `There is already an export called “${text}”. Choose another name.`,
      );
    return text;
  }

  rename(id: string, name: string): void {
    const text = this.checkName(id, name);
    if (!this.load().some((one) => one.id === id))
      throw new Error('This website export is not saved any more.');
    this.store(this.load().map((one) => (one.id === id ? { ...one, name: text } : one)));
  }

  delete(id: string): void {
    this.store(this.load().filter((one) => one.id !== id));
  }

  /** What the app reads from the website. */
  read(id: string): ReadOutcome {
    const all = this.load();
    const found = all.find((one) => one.id === id);
    if (found === undefined)
      throw new Error('This website export is not saved any more.');
    const outcome = readShop(found);
    const at = new Date().toISOString();
    const last: LastRead =
      'reading' in outcome
        ? { at, rows: outcome.reading.rows.length, pages: outcome.reading.pages }
        : { at, rows: 0, pages: 0, stopped: outcome.stopped };
    this.store(all.map((one) => (one.id === id ? { ...one, last } : one)));
    return outcome;
  }

  start(address: string | null, id: string | null, signIn: boolean): WebsiteShowing {
    const saved = this.load().find((one) => one.id === id);
    if (id !== null && saved === undefined)
      throw new Error('This website export is not saved any more.');
    if (address === null && saved === undefined)
      throw new Error('Enter the address of the website.');
    const start = typedAddress(address ?? `https://${saved?.site ?? ''}`);
    const site = new URL(start).origin;
    this.live = {
      id: id ?? crypto.randomUUID(),
      name: saved?.name ?? null,
      onlySignIn: signIn && saved !== undefined,
      stage: 'browse',
      site,
      page: `${site}/`,
      start: null,
      steps: [],
      asks: null,
      robotCheck: false,
      refused: site.includes('refuses'),
      parts: [],
      signIn: false,
      note: null,
      preview: null,
      maxPages: saved?.maxPages ?? 5,
      maxRows: saved?.maxRows ?? 1000,
      ended: null,
      wants: site.includes('sso')
        ? { site: 'https://login.example.org', robotCheck: false }
        : site.includes('robot')
          ? { site: 'https://challenges.cloudflare.com', robotCheck: true }
          : null,
    };
    return this.view(this.live);
  }

  private view({ ended: _ended, wants: _wants, ...view }: Live): WebsiteShowing {
    return view;
  }

  now(): ShowingNow | null {
    const { live } = this;
    if (live === null) return null;
    if (live.stage === 'browse' && live.wants !== null) {
      live.asks = live.wants.site;
      live.robotCheck = live.wants.robotCheck;
    } else if (live.stage === 'showing' && live.steps.length < STEPS.length) {
      live.steps = STEPS.slice(0, live.steps.length + 1);
      live.page = `${live.site}/orders`;
    } else if (live.stage === 'choosing') {
      live.stage = 'chosen';
      live.preview = {
        kind: 'table',
        name: 'Orders',
        columns: COLUMNS,
        rows: ORDERS.slice(0, 8),
        total: PER_PAGE,
        next: 'Next',
      };
    } else if (live.stage === 'next' && live.preview !== null) {
      live.stage = 'chosen';
      live.preview = { ...live.preview, next: 'Next' };
    }
    return { showing: this.view(live), ended: live.ended };
  }

  act(action: ShowingAction): void {
    const { live } = this;
    if (live === null || live.ended !== null) throw new Error(CLOSED);
    if (action === 'begin' || action === 'again') {
      if (live.onlySignIn) {
        live.ended = 'signedIn';
        return;
      }
      live.stage = 'showing';
      live.refused = false;
      live.note = null;
      live.steps = [];
      live.preview = null;
      live.start = {
        address: `${live.site}/?view=all`,
        query: [{ name: 'view', value: 'all' }],
        leftOut: ['sid'],
      };
    } else if (action === 'list') live.stage = 'choosing';
    else if (action === 'next') live.stage = 'next';
    else if (action === 'keepNext') live.stage = 'chosen';
    else if (action === 'onePage' && live.preview !== null) {
      live.stage = 'chosen';
      live.preview = { ...live.preview, next: null };
    } else if (typeof action === 'object') {
      if ('allowPart' in action) {
        live.parts = live.parts.filter((part) => part !== action.allowPart);
        return;
      }
      const allowed = 'allow' in action;
      // An answer about another website says nothing.
      if (live.asks !== (allowed ? action.allow : action.refuse)) return;
      const { asks, robotCheck } = live;
      live.asks = null;
      live.robotCheck = false;
      live.wants = null;
      live.note = null;
      if (allowed && robotCheck)
        live.note =
          'The page was loaded again with the check. If the check never ends, this website does not accept this window, and Orchevia cannot read it.';
      else if (!allowed && robotCheck) live.parts = [...live.parts, asks];
      // It led there at once, so nothing is open without it.
      else if (!allowed)
        live.ended = `${siteName(live.site)} leads to ${siteName(asks)} at once, and you did not want to open that. So there is nothing to show.`;
    }
  }

  save(draft: WebsiteDraft): WebsiteExportInfo {
    const { live } = this;
    if (live === null) throw new Error(CLOSED);
    if (live.preview === null) throw new Error('Choose the list first.');
    const [problem] = exportProblems(draft);
    if (problem !== undefined) throw new Error(problem);
    const name = this.checkName(live.id, draft.name);
    const read = draft.columns.filter((column) => column.read);
    const saved: StoredWebsite = {
      id: live.id,
      name,
      site: siteName(live.site),
      columns: read.map((column) => column.name.trim()),
      steps: live.steps,
      maxPages: draft.maxPages,
      maxRows: draft.maxRows,
      updatedAt: new Date().toISOString(),
      sources: read.map((column) => column.source),
      onePage: live.preview.next === null,
    };
    this.store([...this.load().filter((one) => one.id !== saved.id), saved]);
    this.live = null;
    const { sources: _sources, onePage: _onePage, ...info } = saved;
    return info;
  }

  stop(): void {
    this.live = null;
  }
}

function readShop(one: StoredWebsite): ReadOutcome {
  const stopped = (why: WebsiteStop['why'], message: string): ReadOutcome => ({
    stopped: { why, message },
  });
  if (one.site.includes('signed-out'))
    return stopped('signIn', 'The website asks you to sign in again.');
  if (one.site.includes('changed'))
    return stopped(
      'changed',
      'The column “Amount” is no longer on the page. There is a new one called “Total”. Perhaps it got a new name.',
    );
  const places = one.sources.map((source) =>
    COLUMNS.findIndex((column) => column.source === source),
  );
  const most = one.onePage ? 1 : one.maxPages;
  const shown = ORDERS.slice(0, most * PER_PAGE);
  const notes: string[] = [];
  if (shown.length > one.maxRows)
    notes.push(
      `It stopped after ${String(one.maxRows)} rows, as you set. The list has more.`,
    );
  else if (!one.onePage && shown.length < ORDERS.length)
    notes.push(
      `It stopped after ${most === 1 ? '1 page' : `${String(most)} pages`}, as you set. The list has more.`,
    );
  const rows = shown.slice(0, one.maxRows);
  const reading: WebsiteReading = {
    columns: one.columns,
    rows: rows.map((row) => places.map((at) => row[at] ?? '')),
    pages: Math.max(1, Math.ceil(rows.length / PER_PAGE)),
    notes,
  };
  return { reading };
}
