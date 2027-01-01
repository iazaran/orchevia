import { fieldOf, referencedVariables } from './agents';
import { withItsRules } from './ai-rules';
import { appActionGives } from './business-apps';
import {
  fileTemplates,
  givesPlace,
  keepsRecords,
  makesInvoice,
  readsInvoices,
  writesFile,
} from './file-step';
import type { WatcherKind } from './scheduler';
import {
  checksFacts,
  programName,
  shellScriptHolds,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/**
 * Texts that somebody else wrote, on their way through a run (mirror of
 * `orchevia-core` `outside.rs`). `src/test/outside.json` holds cases that both
 * test suites read.
 */

/** `told` is what an AI step wrote after it read such a text. */
export type Outside = 'file' | 'link' | 'told' | 'text';

/** What the watchers put into runs and somebody else wrote. Mirrors
 * `OUTSIDE_INPUTS`: names of files, addresses of pages, and words. */
export const OUTSIDE_INPUTS: Readonly<Record<string, Outside>> = {
  filePath: 'file',
  filePaths: 'file',
  // Only the names, to read: any character may be in them.
  fileNames: 'text',
  mailFiles: 'file',
  entryUrl: 'link',
  pageUrl: 'link',
  entryTitle: 'text',
  entryText: 'text',
  entries: 'text',
  entryList: 'text',
  pageChanges: 'text',
  mailFrom: 'text',
  mailSubject: 'text',
  mailText: 'text',
  // Microsoft makes these two, and only their plain letters are let in.
  // `mailAccount` is left out: it is an id of Orchevia itself.
  mailId: 'text',
  mailThread: 'text',
  endedResult: 'text',
  // `chatId` and `chatApp` are left out: they are of Orchevia itself.
  chatFrom: 'text',
  chatText: 'text',
  chatHistory: 'text',
  chatFiles: 'file',
};

/** What a watcher of this kind puts into a run and somebody else wrote.
 * Mirrors `supplied`: the older kinds only give numbers and branch names. */
export function outsideInputsOf(kind: WatcherKind): string[] {
  const start: Partial<Record<WatcherKind, string>> = {
    folderChanged: 'file',
    newEntry: 'entr',
    pageChanged: 'page',
    newMail: 'mail',
    newMessage: 'chat',
    workflowFailed: 'ended',
    workflowFinished: 'ended',
  };
  const wanted = start[kind];
  return wanted === undefined
    ? []
    : Object.keys(OUTSIDE_INPUTS).filter((name) => name.startsWith(wanted));
}

/** The settings of a step in which `{{…}}` is filled in. Mirrors
 * `templates_of`. */
export function templatesOf(node: WorkflowNode): unknown {
  const { config } = node;
  switch (node.type) {
    case 'command':
      return config.args;
    case 'agent':
      return config.prompt;
    case 'approval':
      return config.message;
    case 'mcp':
      return config.mcpArgs;
    case 'ticket':
      return config.ticketKey;
    case 'message':
      return [config.message, config.subject, config.draft];
    case 'http':
      return [config.http, config.appAction?.fields];
    case 'data':
      return config.data;
    case 'file':
      return config.file === undefined ? undefined : fileTemplates(config.file);
    case 'workflow':
      return [config.workflowInputs, config.forEach];
    case 'git':
      return config.gitOp?.op === 'stage' ? undefined : config.gitOp;
    case 'github':
      return config.githubOp?.op === 'listPrs' ? undefined : config.githubOp;
    default:
      return undefined;
  }
}

/** The variables in all texts of a value. */
export function variablesIn(value: unknown): string[] {
  if (typeof value === 'string') return referencedVariables(value);
  if (typeof value === 'object' && value !== null)
    return Object.values(value).flatMap(variablesIn);
  return [];
}

/** Which values of a run hold a text of somebody else, by the name that a
 * template uses. */
export interface Origins {
  /** Every value that is known, without the fields inside a result. */
  readonly kinds: ReadonlyMap<string, Outside>;
  /** The kind of a value. A field is made of the same as its whole result. */
  get(name: string): Outside | undefined;
  has(name: string): boolean;
  /** The steps whose result is the place of a file that they wrote. */
  readonly places: ReadonlySet<string>;
  /** Inputs that a step of the workflow above made up, not the person. */
  readonly made: ReadonlySet<string>;
}

/** Whether the person chose this value, or the app itself. Mirrors `is_own`. */
export function isOwn(origins: Origins, name: string): boolean {
  if (name.startsWith('input.')) return !origins.made.has(name.slice(6));
  return /^(run|workflow)\./.test(name) || name === 'itemIndex';
}

/** The result of a step that wrote a file says where it is (`is_place`). */
export const isPlace = (origins: Origins, name: string): boolean =>
  origins.get(name) === 'file' ||
  (name.startsWith('node.') &&
    origins.places.has(name.slice(5).replace(/\.output$/, '')));

/** Whether a nested run gets a value here that the person did not choose.
 * `list`: the list that the items come from. Mirrors `makes`. */
export function makesValue(origins: Origins, template: string, list = ''): boolean {
  const made = (name: string): boolean =>
    !isOwn(origins, name) && !isPlace(origins, name);
  return referencedVariables(template).some((name) =>
    name === 'item' ? referencedVariables(list).some(made) : made(name),
  );
}

const STRENGTH: readonly Outside[] = ['file', 'link', 'told', 'text'];

/** What the result of a step is made of. Mirrors `Origins::result_of`. */
function resultOf(node: WorkflowNode, origins: Origins): Outside | undefined {
  // `PASS` or `FAIL`.
  if (checksFacts(node)) return undefined;
  if (node.type === 'http') return 'text';
  // Records are the entries that the step got, like changed data.
  if (node.type === 'file' && !keepsRecords(node)) {
    const { file } = node.config;
    // A file can hold words of anybody. Names in a folder are safe.
    if (!writesFile(file)) return file?.action === 'list' ? undefined : 'text';
    return referencedVariables(file?.path ?? '').some((name) => origins.has(name))
      ? 'file'
      : undefined;
  }
  const read = variablesIn(templatesOf(node))
    // Files that the person puts into a folder are theirs.
    .filter((name) => name !== 'input.filePath' && name !== 'input.filePaths')
    .flatMap((name) => origins.get(name) ?? []);
  if (node.type === 'agent') {
    const handed = node.config.contextRefs?.some((id) => origins.has(`node.${id}`));
    return read.length > 0 || handed === true ? 'told' : undefined;
  }
  // These say nothing of their own. The others give back what they got.
  if (['start', 'end', 'condition', 'wait'].includes(node.type) || read.length === 0)
    return undefined;
  // Only what an AI wrote stays its own.
  return read.includes('text') || !read.includes('told') ? 'text' : 'told';
}

/** What a step with e-invoices says about them, besides its result. Mirrors
 * `Origins::told_by`. */
function toldBy(node: WorkflowNode, origins: Origins): Outside | undefined {
  if (readsInvoices(node)) return 'text';
  if (!makesInvoice(node)) return undefined;
  // It names the customer from the data.
  const read = referencedVariables(node.config.file?.text ?? '').flatMap(
    (name) => origins.get(name) ?? [],
  );
  if (read.length === 0) return undefined;
  return read.includes('text') || !read.includes('told') ? 'text' : 'told';
}

/** What the inputs of a start hold. */
export function originsOf(
  workflow: Workflow,
  inputs: readonly string[],
  made: readonly string[] = [],
): Origins {
  return follow(
    workflow,
    inputs.flatMap((name) => {
      const kind = OUTSIDE_INPUTS[name];
      return kind === undefined ? [] : [[name, kind] as const];
    }),
    made,
  );
}

/** For a run that another AI starts with these inputs. A choice has only the
 * words that the person wrote. Mirrors `Origins::of_ai`. */
export function originsOfAi(workflow: Workflow, given: readonly string[]): Origins {
  const told = (workflow.inputs ?? [])
    .filter(({ name, options = [] }) => options.length === 0 && given.includes(name))
    .map(({ name }) => {
      const known = OUTSIDE_INPUTS[name];
      return [name, known === 'text' || known === 'link' ? 'text' : 'told'] as const;
    });
  return follow(workflow, told, given);
}

/** Follow the texts from step to step. Mirrors `Origins::new`. */
function follow(
  workflow: Workflow,
  inputs: ReadonlyArray<readonly [string, Outside]>,
  made: readonly string[],
): Origins {
  const places = new Set(
    workflow.nodes
      .filter((node) => node.type === 'file' && givesPlace(node.config.file))
      .map((node) => node.id),
  );
  const kinds = new Map<string, Outside>();
  const kindOf = (name: string): Outside | undefined =>
    kinds.get(name) ?? kinds.get(`node.${fieldOf(name)?.step ?? ''}`);
  const found: Origins = {
    kinds,
    places,
    made: new Set(made),
    get: kindOf,
    has: (name) => kindOf(name) !== undefined,
  };
  for (const [name, kind] of inputs) kinds.set(`input.${name}`, kind);
  // They quote what was checked and what it was compared with.
  for (const node of workflow.nodes.filter(checksFacts))
    for (const part of ['report', 'claims']) kinds.set(`node.${node.id}.${part}`, 'text');
  for (let changed = true; changed;) {
    changed = false;
    for (const node of workflow.nodes) {
      const result = resultOf(withItsRules(workflow.defaults, node), found);
      const told = toldBy(node, found);
      const names: [string, Outside | undefined][] = [
        [`node.${node.id}`, result],
        [`node.${node.id}.output`, result],
        [`node.${node.id}.summary`, told],
        [`node.${node.id}.details`, told],
      ];
      // The values of an app, and the place where its file is now.
      if (node.config.appAction !== undefined && result !== undefined)
        for (const { name } of appActionGives(node.config.appAction))
          if (name !== 'count')
            names.push([`node.${node.id}.${name}`, name === 'file' ? 'file' : result]);
      for (const [name, kind] of names) {
        if (kind === undefined) continue;
        const known = kinds.get(name);
        if (known !== undefined && STRENGTH.indexOf(known) >= STRENGTH.indexOf(kind))
          continue;
        kinds.set(name, kind);
        changed = true;
      }
    }
  }
  return found;
}

type Takes = 'first' | 'all' | { letters: string; words: readonly string[] };

const after = (letters: string, ...words: string[]): Takes => ({ letters, words });

const TAKES_CODE: ReadonlyArray<readonly [string, Takes]> = [
  ['sh bash zsh dash ksh fish ash su', after('c', '--command')],
  ['python pythonw pypy py ipython', after('c')],
  ['node nodejs bun tsx ts-node', after('ep', '--eval', '--print')],
  ['deno', after('', 'eval')],
  [
    'ruby lua luajit osascript groovy scala swift r rscript elixir ghc',
    after('e', '--eval'),
  ],
  ['perl julia', after('eE', '--eval', '--print')],
  ['php', after('rBRE', '--run')],
  ['psql', after('c', '--command')],
  ['mysql mariadb', after('e', '--execute')],
  ['awk gawk mawk nawk sed gsed', 'first'],
  ['powershell pwsh cmd ssh eval', 'all'],
];

/** How a program takes code as an argument. Mirrors `takes_code`. */
function takesCode(program: string): Takes | undefined {
  // `python3.12`, `node-20`.
  const name = programName(program).replace(/[\d.-]+$/, '');
  return TAKES_CODE.find(([names]) => names.split(' ').includes(name))?.[1];
}

/** The arguments that a program reads as code, also when another one starts
 * it: `env`, `sudo`, `timeout 5`, `uv run`. Mirrors `code_of`. */
export function codeOf(program: string, args: readonly string[]): string[] {
  const found: string[] = [];
  for (const [at, name] of [program, ...args].entries()) {
    const rest = args.slice(at);
    const takes = takesCode(name);
    if (takes === undefined) continue;
    if (takes === 'all') {
      // The person's own command is checked by its rules for scripts.
      if (at > 0 || ['ssh', 'eval'].includes(programName(name))) found.push(...rest);
      continue;
    }
    if (takes === 'first') {
      let wanted = true;
      let code = false;
      let other = false;
      for (const arg of rest) {
        const isOption = arg.startsWith('-') && arg.length > 1;
        if (code || arg.startsWith('--expression=') || (!isOption && wanted && !other)) {
          found.push(arg);
          wanted = false;
        }
        const short = isOption && !arg.startsWith('--');
        // `sed -ne`, and what follows `awk -F` or `sed -f`.
        code = arg === '--expression' || (short && arg.endsWith('e'));
        other = ['-F', '-v', '-l', '-f', '--file'].includes(arg);
        wanted = wanted && !['-f', '--file'].includes(arg);
      }
      continue;
    }
    let option = false;
    for (const [i, arg] of rest.entries()) {
      const short = arg.startsWith('-') && !arg.startsWith('--') ? arg.slice(1) : '';
      if (
        takes.words.includes(arg.split('=')[0] ?? '') ||
        Array.from(short).some((letter) => takes.letters.includes(letter))
      )
        found.push(arg, ...rest.slice(i + 1, i + 2));
      // What follows a script file belongs to the script.
      else if (!arg.startsWith('-') && !option) break;
      option = arg.startsWith('-');
    }
  }
  return found;
}

/** Why a text of others could run as a command in this step. Mirrors
 * `Origins::check_script`. */
export function scriptProblem(node: WorkflowNode, origins: Origins): string | null {
  if (node.type !== 'command') return null;
  const program = node.config.executable ?? '';
  const code = [program, ...codeOf(program, node.config.args ?? [])];
  const used = new Set(
    [program, ...(node.config.args ?? [])].flatMap((text) => referencedVariables(text)),
  );
  for (const name of [...used].sort()) {
    if ([undefined, 'file'].includes(origins.get(name))) continue;
    const holds = (text: string): boolean => referencedVariables(text).includes(name);
    if (code.some(holds) || shellScriptHolds(node, holds) !== null)
      return `The script of this step holds {{${name}}}, a text from somebody else that could run as a command there. Put it after the script as an argument of its own, and read it there, such as "$1" in a shell script.`;
  }
  return null;
}
