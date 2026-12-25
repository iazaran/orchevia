/**
 * Whether two paths of a workflow can lead to one file (mirrors `one_place.rs`;
 * `src/test/theirs.json` pins both). The words of a mail stay the words of the mail
 * when a step saves them, however a later step writes the path of the file. When
 * nobody can tell, it counts as one place: then the text confirms nothing.
 */
import { referencedVariables, renderPromptStrict } from './agents';
import { asName, givesPlace, onlyAName } from './file-step';
import type { Origins } from './outside';
import type { RunWorktree } from './run-controls';
import { listedFiles, normalizePathInput, type Workflow } from './workflow';

/** Stands for any text, also with folders in it. */
const ANY = '\u0000';
/** Stands for a part of a name. A text of others never leads to another folder. */
const NAME = '\u0001';
/** The folder of a workflow without a project. */
const HERE = '\u0002';
/** No path is longer. */
const MAX_PATH = 4096;

/** What a run knows about its paths. */
export interface KnownRun {
  /** The values of this moment, by the names that a template uses. */
  values: Readonly<Record<string, string>>;
  origins: Origins;
  /** Its own copy of the project. */
  copy?: RunWorktree | undefined;
}

export interface Places {
  /** What a path in the settings of a step can lead to, to compare. */
  of: (template: string, writes: boolean) => string[];
}

const withSlashes = (path: string): string => path.split('\\').join('/');

const fill = (template: string, valueOf: (name: string) => string): string => {
  const names = referencedVariables(template);
  const values = Object.fromEntries(names.map((name) => [name, valueOf(name)]));
  const done = renderPromptStrict(template, values);
  return 'error' in done ? template : done.rendered;
};

/** `/work`, `~/work`, `C:/work`, or a value in front that can be one of them. */
const isWhole = (path: string): boolean =>
  path === '~' ||
  ['/', '~/', '{{', ANY].some((start) => path.startsWith(start)) ||
  /^[A-Za-z]:/.test(path);

/** A path without `.`, `..` and `//`. What is above a folder that nobody knows can
 * be anything. */
function straight(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    const above = parts.at(-1);
    if (part !== '..') parts.push(part);
    else if (above === undefined) continue;
    else if ([HERE, '~'].includes(above) || above.includes('{{') || above.includes(ANY))
      parts[parts.length - 1] = ANY;
    else parts.pop();
  }
  return (path.startsWith('/') ? '/' : '') + parts.join('/');
}

/** Many disks see no difference between these. */
const plain = (path: string): string =>
  straight(withSlashes(path)).normalize('NFC').toLowerCase();

/** The paths in the settings of a workflow. `run`: what is known while it runs.
 * Without it a value stands for itself: the editor only says what it knows. */
export function placesOf(
  { nodes, defaults }: Pick<Workflow, 'nodes' | 'defaults'>,
  run?: KnownRun,
): Places {
  // The result of a step that wrote a file is the place of this file.
  const saved = new Map(
    nodes.flatMap(({ id, type, config: { file } }) =>
      type === 'file' && file !== undefined && givesPlace(file)
        ? [`node.${id}`, `node.${id}.output`].map((name) => [name, file.path.trim()])
        : [],
    ) as [string, string][],
  );
  const folders = new Set(
    nodes
      .filter(({ type }) => type === 'file' || type === 'data')
      .map(({ config }) => (config.workingDir ?? '').trim())
      .map((own) => (own === '' ? (defaults?.repoDir ?? '').trim() : own))
      .map((folder) => withSlashes(normalizePathInput(folder))),
  );
  const [folder = ''] = folders;
  const known = isWhole(folder) ? folder : `${HERE}/${folder}`;
  // Steps that work in several folders mean several files with one path.
  const base = folders.size > 1 ? ANY : known;
  const copy = [run?.copy?.path, run?.copy?.repo].map((path = '') => plain(path));

  const valueIn = (writes: boolean, name: string): string => {
    if (run === undefined) return `{{${name}}}`;
    // A step can write several files in a loop, one for each value.
    const isSure = !writes || /^(?:input|run|workflow)\./.test(name);
    const value =
      isSure && Object.hasOwn(run.values, name) ? run.values[name] : undefined;
    const work = { action: writes ? 'save' : 'read', path: '' } as const;
    if (onlyAName(work, run.origins, name)) {
      const part = value === undefined ? '' : asName(value);
      if (part !== '') return part;
      return writes ? NAME : ANY;
    }
    const isPath =
      value !== undefined && value.length <= MAX_PATH && !/[\n\r]/.test(value);
    return isPath && !value.includes(ANY) ? value : ANY;
  };
  const texts = (template: string, writes: boolean): string[] => {
    let text = template.trim();
    for (let left = saved.size; left > 0 && text.length <= MAX_PATH; left -= 1)
      text = fill(text, (name) => saved.get(name) ?? `{{${name}}}`);
    if (text === '') return [];
    const only = /^\{\{\s*([^{}]*?)\s*\}\}$/.exec(text)?.[1] ?? '';
    const all = run?.values ?? {};
    const list = !writes && Object.hasOwn(all, only) ? all[only] : undefined;
    const files = listedFiles(list ?? '');
    if (files !== null) return files;
    const filled = fill(text, (name) => valueIn(writes, name));
    // Such a value can also lead out of the folder in front of it.
    return [filled.slice(Math.max(0, filled.lastIndexOf(ANY)))];
  };
  const spelled = (text: string): string => {
    const path = withSlashes(normalizePathInput(text));
    const whole = isWhole(path) ? path : `${base}/${path}`;
    const place = plain(whole);
    const [own = '', project = ''] = copy;
    const isInCopy = own !== '' && (place === own || place.startsWith(`${own}/`));
    return isInCopy ? project + place.slice(own.length) : place;
  };
  return { of: (template, writes) => texts(template, writes).map(spelled) };
}

/** Whether two texts with unknown parts can be the same text. */
function canBeSame(a: string, b: string): boolean {
  const isOpen = (c: string | undefined): boolean => c === ANY || c === NAME;
  if (![ANY, NAME].some((open) => a.includes(open) || b.includes(open))) return a === b;
  const takes = (open: string | undefined, c: string | undefined): boolean =>
    isOpen(open) && c !== undefined && (open === ANY || c !== '/');
  // For each place in `b`: whether the rest of `a` can be the rest of `b`.
  let after: boolean[] = [];
  for (let i = a.length; i >= 0; i -= 1) {
    const now: boolean[] = [];
    for (let j = b.length; j >= 0; j -= 1) {
      const [one, other] = [a[i], b[j]];
      now[j] =
        (one === undefined && other === undefined) ||
        (isOpen(one) && after[j] === true) ||
        (isOpen(other) && now[j + 1] === true) ||
        (takes(one, other) && now[j + 1] === true) ||
        (takes(other, one) && after[j] === true) ||
        (one !== undefined && one === other && after[j + 1] === true);
    }
    after = now;
  }
  return after[0] === true;
}

/** The home folder and the folder of a workflow are full paths, too. Only for two
 * paths from the same one it does not matter which one it is. */
function canBeOne(a: string, b: string): boolean {
  const start = (path: string): string => {
    const first = path.split('/', 1)[0] ?? '';
    return first === HERE || first === '~' ? first : '';
  };
  const open = (path: string): string =>
    start(path) === '' ? path : ANY + path.slice(1);
  return start(a) === start(b) ? canBeSame(a, b) : canBeSame(open(a), open(b));
}

/** `offer (2).txt` can be the file that a step saved as `offer.txt`, when this name
 * was taken. */
function withoutNumber(path: string): string[] {
  const found = /^([^]*) \([0-9]{1,3}\)((?:\.[^./]*)?)$/.exec(path);
  return found === null ? [] : [`${found[1] ?? ''}${found[2] ?? ''}`];
}

/** Whether the file can be this place. */
export const canBe = (place: string, file: string): boolean =>
  [place, ...withoutNumber(place)].some((one) => canBeOne(one, file));

/** Whether the file can be in this folder. */
export const canBeIn = (folder: string, file: string): boolean =>
  canBeOne(`${folder.replace(/\/$/, '')}/${ANY}`, file);
