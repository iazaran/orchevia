/**
 * The places of the preview: a made-up folder and a made-up site where
 * something new comes now and then. It behaves as `orchevia-core`
 * `lookout.rs`; it reads no file and contacts nobody.
 */
import type { Looked, Lookout, Missed, PlaceKind, Repeat, Seen } from './lookout';
import { tellsOnly } from './lookout';
import { isFullPath } from './paths';
import { namesOnly, prepareWatcherSave, type Watcher } from './scheduler';
import { builtinTemplates, instantiateTemplateLocal } from './templates';
import { inYourWords } from './your-words';
import { completeAddress } from './watch-kinds';
import { watchedAddressProblem } from './watch';
import type { StoredWorkflow, Workflow } from './workflow';

interface Item extends Seen {
  /** Its content; a file that is replaced gets another one. */
  stamp: number;
}

interface DemoPlace {
  kind: PlaceKind;
  place: string;
  items: Item[];
  /** What was shown or told, by name. */
  known: Record<string, number>;
  lookedAt: string | null;
  looks: number;
  /** How many of the made-up news came. */
  came: number;
  before: Looked['before'];
  watcherId?: string;
  /** What an automation knows that does more than tell. No look changes it. */
  apart?: Record<string, Record<string, number>>;
}

export interface MockLookoutData {
  places: DemoPlace[];
}

interface Host {
  watchers: Map<string, Watcher>;
  workflows: Map<string, StoredWorkflow>;
  run: (workflowId: string, inputs: Record<string, string>) => void;
  changed: () => void;
}

const HOUR = 3_600_000;
const FILES: [name: string, size: number, hoursAgo: number][] = [
  ['Invoice 2026-118.pdf', 84_213, 3],
  ['Guest list.csv', 2_048, 26],
  ['Menu for Friday.docx', 31_744, 49],
  ['Photos/garden.jpg', 2_411_724, 74],
  ['Rental agreement.pdf', 412_880, 240],
];
const NEW_FILES: [name: string, size: number][] = [
  ['Invoice 2026-119.pdf', 91_022],
  ['Gäste.csv', 1_310],
  ['Notes from the call.txt', 960],
  ['Photos/terrace.jpg', 1_980_113],
];
const HEADLINES = [
  'The market moves to the station square',
  'New opening hours at the library',
  'Swimming pool opens again in January',
];
const NEW_HEADLINES = [
  'Road works on the ring road start on Monday',
  'Volunteers wanted for the winter fair',
  'More night trains from spring',
];
const MAX_KEPT = 20;
const DELETED = 'This automation was deleted.';

const siteOf = (address: string): string => {
  try {
    return new URL(address).hostname.replace(/^www\./, '');
  } catch {
    return address;
  }
};

export class MockLookouts {
  private places: DemoPlace[] = [];
  /** Off: only what a test puts there comes. */
  demo = true;
  /** Places that do not answer, with what the computer says about it. */
  readonly broken = new Map<string, string>();

  constructor(private readonly host: Host) {}

  data(): MockLookoutData {
    return { places: this.places };
  }

  restore(data: MockLookoutData): void {
    this.places = data.places;
  }

  /** Put something there, or a new version of it. */
  add(kind: PlaceKind, place: string, name: string): void {
    const demo = this.at(kind, place);
    this.put(demo, { name, size: 12, date: new Date().toISOString() });
    this.host.changed();
  }

  look(kind: PlaceKind, text: string): Looked {
    const demo = this.at(kind, placeOf(kind, text));
    this.answers(demo.place);
    if (this.demo && demo.looks % 2 === 1) this.arrive(demo);
    const at = new Date().toISOString();
    const repeat = this.repeating(demo);
    const paused = repeat?.onlyTells === true && !repeat.enabled;
    const since = demo.lookedAt;
    const fresh = since === null ? [] : this.unknown(demo);
    const { before } = demo;
    for (const watcher of this.host.watchers.values())
      if (this.of(watcher) === demo) this.knownTo(watcher, demo);
    if (!paused) {
      this.learn(demo);
      if (fresh.length > 0)
        demo.before = { at, count: fresh.length, items: fresh.slice(0, MAX_KEPT) };
    }
    demo.lookedAt = at;
    demo.looks += 1;
    this.host.changed();
    return {
      kind,
      place: demo.place,
      name: nameOf(demo),
      at,
      since,
      total: demo.items.length,
      items: demo.items.map((item) => shown(item)),
      fresh,
      freshCount: fresh.length,
      writing: [],
      writingCount: 0,
      before,
      repeat,
    };
  }

  list(): Lookout[] {
    return this.places
      .flatMap((demo) =>
        demo.lookedAt === null
          ? []
          : [
              {
                kind: demo.kind,
                place: demo.place,
                name: nameOf(demo),
                lookedAt: demo.lookedAt,
                repeat: this.repeating(demo),
              },
            ],
      )
      .sort(
        (a, b) =>
          b.lookedAt.localeCompare(a.lookedAt) ||
          // Two at the same moment keep one order.
          (`${a.kind} ${a.place}` < `${b.kind} ${b.place}` ? -1 : 1),
      );
  }

  forget(kind: PlaceKind, text: string): void {
    const place = placeOf(kind, text);
    this.places = this.places.filter(
      (demo) => demo.kind !== kind || demo.place !== place,
    );
    this.host.changed();
  }

  repeat(kind: PlaceKind, text: string): Repeat {
    const demo = this.at(kind, placeOf(kind, text));
    const there = this.repeating(demo);
    if (there !== null) return there;
    if (demo.lookedAt === null)
      throw new Error(
        'Look at it once first, so that Orchevia knows what is there already.',
      );
    const id = kind === 'folder' ? 'new-files' : 'new-headlines';
    const template = builtinTemplates().find((one) => one.id === id);
    if (template === undefined) throw new Error('The template for this is missing.');
    const { workflow: made } = instantiateTemplateLocal(template, {});
    made.name = `New in ${nameOf(demo)}`;
    for (const node of made.nodes)
      if (node.type === 'message') node.config.subject = made.name;
    const workflow = inYourWords(made);
    const now = new Date().toISOString();
    this.host.workflows.set(workflow.id, {
      id: workflow.id,
      name: workflow.name,
      definition: workflow,
      createdAt: now,
      updatedAt: now,
    });
    const watcher: Watcher = {
      id: `watcher-${crypto.randomUUID()}`,
      name: workflow.name,
      workflowId: workflow.id,
      kind: kind === 'folder' ? 'folderChanged' : 'newEntry',
      repoDir: kind === 'folder' ? demo.place : '',
      ...(kind === 'feed' ? { address: demo.place } : {}),
      enabled: true,
      checkIntervalSecs: kind === 'folder' ? 60 : 900,
      lastCheckedAt: demo.lookedAt,
      lastResult: 'waiting: first check',
    };
    this.host.watchers.set(watcher.id, watcher);
    demo.watcherId = watcher.id;
    this.host.changed();
    return this.shownRepeat(watcher, true);
  }

  missed(id: string): Missed {
    const none = { count: 0, items: [], since: null, problem: null };
    const watcher = this.watcher(id);
    const demo = this.of(watcher);
    if (watcher.enabled || demo === undefined || watcher.lastCheckedAt === undefined)
      return none;
    const since = watcher.lastCheckedAt;
    const problem = this.broken.get(demo.place);
    if (problem !== undefined) return { ...none, since, problem };
    const known = this.knownTo(watcher, demo);
    if (this.demo && this.unknown(demo, known).length === 0) this.arrive(demo);
    const items = this.unknown(demo, known);
    this.host.changed();
    return { count: items.length, items: items.slice(0, MAX_KEPT), since, problem: null };
  }

  resume(id: string, tell: boolean): Watcher {
    const watcher = this.watcher(id);
    if (watcher.enabled) return { ...watcher };
    const demo = this.of(watcher);
    const next =
      demo === undefined
        ? prepareWatcherSave({ ...watcher, enabled: true }, watcher)
        : { ...watcher, enabled: true, lastCheckedAt: new Date().toISOString() };
    this.host.watchers.set(id, next);
    if (demo !== undefined) {
      const known = this.knownTo(watcher, demo);
      const items = this.unknown(demo, known);
      this.learn(demo, known);
      if (tell && items.length > 0)
        this.host.run(
          watcher.workflowId,
          demo.kind === 'folder'
            ? {
                fileNames: items
                  .map(({ name, newVersion }) =>
                    newVersion === true ? `${name} (new version)` : name,
                  )
                  .join('\n'),
              }
            : {
                entryList: items
                  .map(({ name, link }) =>
                    link === undefined ? name : `${name}\n${link}`,
                  )
                  .join('\n\n'),
              },
        );
    }
    this.host.changed();
    return { ...next };
  }

  private watcher(id: string): Watcher {
    const watcher = this.host.watchers.get(id);
    if (watcher === undefined) throw new Error(DELETED);
    return watcher;
  }

  private of(watcher: Watcher): DemoPlace | undefined {
    const place =
      watcher.kind === 'folderChanged'
        ? watcher.repoDir
        : watcher.kind === 'newEntry'
          ? watcher.address
          : undefined;
    const kind = watcher.kind === 'folderChanged' ? 'folder' : 'feed';
    return this.places.find((demo) => demo.kind === kind && demo.place === place);
  }

  private repeating(demo: DemoPlace): Repeat | null {
    let found: Watcher | undefined;
    for (const watcher of this.host.watchers.values()) {
      if (this.of(watcher) !== demo) continue;
      const own = watcher.id === demo.watcherId;
      if (!own && !this.onlyTells(watcher)) continue;
      if (own || found?.enabled !== true) found = watcher;
      if (own) break;
    }
    return found === undefined ? null : this.shownRepeat(found, this.onlyTells(found));
  }

  /** One that only tells has one memory with the looks. */
  private knownTo(watcher: Watcher, demo: DemoPlace): Record<string, number> {
    const { [watcher.id]: own, ...others } = demo.apart ?? {};
    if (this.onlyTells(watcher)) {
      demo.apart = others;
      demo.known = own ?? demo.known;
      return demo.known;
    }
    const known = own ?? { ...demo.known };
    demo.apart = { ...others, [watcher.id]: known };
    // While it is on, it finds what comes by itself. So does its first check.
    if (watcher.enabled || demo.lookedAt === null) this.learn(demo, known);
    return known;
  }

  private onlyTells(watcher: Watcher): boolean {
    const workflow: Workflow | undefined = this.host.workflows.get(
      watcher.workflowId,
    )?.definition;
    return (
      watcher.pattern === undefined &&
      watcher.words === undefined &&
      workflow !== undefined &&
      tellsOnly(workflow) &&
      (watcher.kind !== 'folderChanged' || namesOnly(workflow))
    );
  }

  private shownRepeat(watcher: Watcher, onlyTells: boolean): Repeat {
    return {
      watcherId: watcher.id,
      workflowId: watcher.workflowId,
      enabled: watcher.enabled,
      everySecs: watcher.checkIntervalSecs,
      onlyTells,
    };
  }

  private answers(place: string): void {
    const problem = this.broken.get(place);
    if (problem !== undefined) throw new Error(problem);
  }

  private at(kind: PlaceKind, place: string): DemoPlace {
    const there = this.places.find((demo) => demo.kind === kind && demo.place === place);
    if (there !== undefined) return there;
    const now = Date.now();
    const ago = (hours: number): string => new Date(now - hours * HOUR).toISOString();
    const items: Item[] = !this.demo
      ? []
      : kind === 'folder'
        ? FILES.map(([name, size, hours]) => ({ name, size, date: ago(hours), stamp: 1 }))
        : HEADLINES.map((name, i) => ({
            name,
            link: `https://${siteOf(place)}/news/${String(HEADLINES.length - i)}`,
            date: ago(5 + 20 * i),
            stamp: 1,
          }));
    const demo: DemoPlace = {
      kind,
      place,
      items,
      known: {},
      lookedAt: null,
      looks: 0,
      came: 0,
      before: null,
    };
    this.places = [...this.places, demo];
    return demo;
  }

  /** The next of the made-up news. */
  private arrive(demo: DemoPlace): void {
    const date = new Date().toISOString();
    if (demo.kind === 'folder') {
      const file = NEW_FILES[demo.came];
      if (file !== undefined) this.put(demo, { name: file[0], size: file[1], date });
    } else {
      const name = NEW_HEADLINES[demo.came];
      const link = `https://${siteOf(demo.place)}/news/${String(HEADLINES.length + demo.came + 1)}`;
      if (name !== undefined) this.put(demo, { name, link, date });
    }
    demo.came += 1;
  }

  private put(demo: DemoPlace, seen: Seen): void {
    const old = demo.items.find((item) => item.name === seen.name);
    demo.items = [
      { ...seen, stamp: (old?.stamp ?? 0) + 1 },
      ...demo.items.filter((item) => item !== old),
    ];
  }

  private unknown(demo: DemoPlace, known = demo.known): Seen[] {
    return demo.items
      .filter((item) => known[item.name] !== item.stamp)
      .map((item) => shown(item, known[item.name] !== undefined));
  }

  private learn(demo: DemoPlace, known = demo.known): void {
    for (const item of demo.items) known[item.name] = item.stamp;
  }
}

function shown({ stamp: _, ...seen }: Item, newVersion = false): Seen {
  return newVersion ? { ...seen, newVersion } : seen;
}

function nameOf(demo: DemoPlace): string {
  return demo.kind === 'feed'
    ? siteOf(demo.place)
    : (demo.place.split('/').filter(Boolean).pop() ?? demo.place);
}

function placeOf(kind: PlaceKind, text: string): string {
  if (kind === 'folder') {
    if (!isFullPath(text.trim()))
      throw new Error('Choose a folder, or write its full path.');
    const path = text.trim().replaceAll('\\', '/').replace(/\/+$/, '');
    return path === '' ? '/' : path;
  }
  const address = completeAddress(text);
  if (watchedAddressProblem(address) !== null)
    throw new Error(
      'Write the address of a site or feed, such as https://www.example.com.',
    );
  return address;
}
