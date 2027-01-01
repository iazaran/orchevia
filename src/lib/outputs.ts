/**
 * Files a run made and workspace folders (v0.4.0). Mirrors
 * `crates/core/src/outputs.rs` and `crates/core/src/workspace.rs`.
 */

import { decimals } from './language';
import { isFullPath, joinPath } from './paths';

export type RunFileKind =
  'image' | 'video' | 'audio' | 'pdf' | 'markdown' | 'text' | 'document' | 'other';

export interface RunFile {
  path: string;
  /** The run folder the file was found in. */
  folder: string;
  relPath: string;
  size: number;
  modifiedAt: string;
  kind: RunFileKind;
}

/** Per-run output and preview limits, matching the desktop app. */
export const MAX_RUN_FILES = 300;
export const MAX_TEXT_BYTES = 512 * 1024;
export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

export interface RunFiles {
  folders: string[];
  files: RunFile[];
  truncated: boolean;
  /** Named results that could not be verified when the run finished. */
  missing?: string[];
  /** Where a task that is done once works. `null` when that folder is gone, and for
   * every other run. An older computer does not say it. */
  taskFolder?: string | null;
}

export interface RunFilePreview {
  path: string;
  kind: RunFileKind;
  mime: string;
  size: number;
  text?: string;
  base64?: string;
  /** Text cut at 512 KiB, or media too large to show inline (20 MiB). */
  truncated: boolean;
}

/** Narrow destination grammar shared with Rust requested_paths. */
function fileToken(name: string): boolean {
  return /\.[a-z0-9]{1,16}$/i.test(name) && !/[$}{*?:\\\0\n\r]/.test(name);
}

function declaredPath(name: string): boolean {
  return fileToken(name) || (name.length <= 1024 && /^[\p{L}\p{N}/._-]+$/u.test(name));
}

/** What `changedTask` in `repeated-work.ts` writes around the change and the earlier
 * answer of a task that is done again (the same in `outputs.rs`). Nobody asked for the
 * files that the answer names. A prompt that only has such tags of its own is read in
 * full. */
export const CHANGE_NOTE =
  '\n\nYou did this task before. The person read your answer and wants this to be different:\n\n';
export const ANSWER_NOTE = '\n\nYour answer so far:\n\n<earlier_answer>\n';
export const ANSWER_END = '\n</earlier_answer>\n\nDo the task again with that change.';

function withoutEarlierAnswer(prompt: string): string {
  const change = prompt.indexOf(CHANGE_NOTE);
  const from = change === -1 ? -1 : prompt.indexOf(ANSWER_NOTE, change);
  const to = prompt.lastIndexOf(ANSWER_END);
  return from === -1 || to <= from ? prompt : prompt.slice(0, from) + prompt.slice(to);
}

/** A word without the signs around it. */
const bare = (token: string): string =>
  token
    .replace(/^['"`*,:;()]+|['"`*,:;()]+$/g, '')
    .replace(/\.+$/, '')
    .replace(/^['"`]+|['"`]+$/g, '');

const extensionOf = (name: string): string =>
  (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();

/** The word at a place of a text, and the place of its last part: a name in quotes is
 * one word, also with spaces in it. */
function tokenAt(words: readonly string[], at: number): [string, number] {
  let token = words[at] ?? '';
  const quote = token[0] ?? '';
  if (/^['"`]$/.test(quote)) {
    while (
      !token.slice(1).includes(quote) &&
      token.length < 1024 &&
      at + 1 < words.length
    ) {
      at += 1;
      token += ' ' + (words[at] ?? '');
    }
  }
  return [token, at];
}

/** A file, and not a product, a version or "e.g.". */
const namesFile = (name: string): boolean =>
  fileToken(name) &&
  !['next.js', 'node.js', 'e.g', 'i.e'].includes(name.toLowerCase()) &&
  !/\.\d+$/.test(name);

const NEGATIONS = ["don't", 'never', 'avoid', 'not', 'without', 'no'];

/** All words of a sentence that only gives a file another name, or also says how long
 * it should be. Next to any other word "it" can be something else, such as a chart or
 * a summary. */
const RENAMING = new Set(
  (
    'a and answer as be but call called can change could create document export file from ' +
    "give i i'd in instead into it its just like longer make must name named new now of ok " +
    'please put rename save shorter should simpler so store that the this to under want ' +
    'would write you'
  ).split(' '),
);
/** What can stand between "rename" or "instead of" and the name of a file. */
const BEFORE_A_NAME = new Set('a and as file files from in into it or the to'.split(' '));

/**
 * "Save it as guide.md instead." and "Rename it to guide.md." give a file another
 * name. Gives the names before: nobody misses a file there. It is as narrow as the
 * rest, because a file that is taken for an old name is not missed any more. Either
 * the sentence says which name goes ("rename a.md to b.md", "instead of a.md"), or it
 * does nothing but give another name. Mirrors `renamed_paths` in `outputs.rs`, which
 * also lists such a file when it is there. Nothing in the preview writes one.
 */
function replacedPaths(prompt: string, asked: readonly string[]): Set<string> {
  const replaced = new Set<string>();
  if (!/instead|rename|call it|name it/i.test(prompt)) return replaced;
  let earlier: string[] = [];
  for (const line of prompt.split('\n'))
    for (const sentence of line.match(/(?=\S).*?(?:[.;!?](?=\s)|$)/g) ?? []) {
      const parts = sentence.match(/\S+/g) ?? [];
      const names: string[] = [];
      for (let at = 0; at < parts.length; at += 1) {
        const [token, last] = tokenAt(parts, at);
        names.push(bare(token.replace(/[!?]+$/, '')));
        at = last;
      }
      const words = names.map((name) => name.toLowerCase());
      const has = (...any: string[]): boolean => words.some((word) => any.includes(word));
      const wanted = destinations(sentence);
      const isFile = (at: number): boolean => namesFile(names[at] ?? '');
      const isOld = (name: string): boolean =>
        earlier.includes(name) || (replaced.has(name) && !wanted.includes(name));
      const fresh = names.filter((name, at) => isFile(at) && !isOld(name));
      const name = fresh.at(-1) ?? '';
      const only = words.every((word, at) => isFile(at) || RENAMING.has(word));
      /** Whether "rename", "call it" or "instead of" leads to the name at a place. */
      const ledBy = (at: number): 'rename' | 'instead' | null => {
        for (let to = at - 1; to >= 0; to -= 1) {
          const [before = '', word = ''] = [words[to - 1], words[to]];
          if (word === 'rename' || (word === 'it' && ['call', 'name'].includes(before)))
            return 'rename';
          if (word === 'of' && before === 'instead') return 'instead';
          if (!isFile(to) && !BEFORE_A_NAME.has(word)) return null;
        }
        return null;
      };
      const renames = ledBy(names.lastIndexOf(name)) === 'rename';
      const goes = (old: string, at: number): boolean => {
        if (!isFile(at) || !isOld(old)) return false;
        if (words.slice(0, at).some((word) => NEGATIONS.includes(word))) return false;
        const led = ledBy(at);
        if (led === 'instead')
          return only || renames || fresh.every((path) => wanted.includes(path));
        return (
          ['as', 'to'].includes(words[at + 1] ?? '') &&
          (led === 'rename' || (only && has('instead')))
        );
      };
      let before: string[] = [];
      if (name !== '' && !has('if', 'unless', 'when', 'whenever', 'otherwise')) {
        before = names.filter(goes);
        const it =
          only &&
          names.filter((_, at) => isFile(at)).length === 1 &&
          !words.some((word, at) => word === 'instead' && words[at + 1] === 'of') &&
          (has('instead') ||
            (renames &&
              ['as', 'it', 'to'].includes(words[names.indexOf(name) - 1] ?? '')));
        if (it) {
          // “It” is one file: the last one of this kind. Every other one is still wanted.
          const alike = earlier.filter((path) => extensionOf(path) === extensionOf(name));
          if (alike.length > 0) before = alike.slice(-1);
          else if (renames || wanted.length > 0) before = earlier.slice(-1);
        }
      }
      if (before.length === 0) {
        for (const path of wanted) replaced.delete(path);
        earlier.push(
          ...fresh.filter((path) => asked.includes(path) && !replaced.has(path)),
        );
        continue;
      }
      earlier = [...earlier.filter((path) => !before.includes(path)), ...fresh];
      for (const path of before) replaced.add(path);
      for (const path of fresh) replaced.delete(path);
    }
  return replaced;
}

/** The files that a prompt asks for. Without them something is missing. */
export function requestedRunPaths(prompt: string): string[] {
  const own = withoutEarlierAnswer(prompt);
  const paths = destinations(own);
  const replaced = replacedPaths(own, paths);
  return paths.filter((path) => !replaced.has(path));
}

function destinations(prompt: string): string[] {
  const paths: string[] = [];
  let writing = false;
  let destination = false;
  let negated = false;
  let conditional = false;
  let checking = false;
  const words = prompt.match(/\S+/g) ?? [];
  for (let i = 0; i < words.length; i += 1) {
    const [token, last] = tokenAt(words, i);
    i = last;
    const name = bare(token);
    const word = name.toLowerCase();
    const sentenceEnd = /[.;!?]$/.test(token);
    if (word === 'if' || word === 'unless') {
      conditional ||= !checking;
      writing = false;
    } else if (NEGATIONS.includes(word)) {
      negated = true;
      writing = false;
    } else if (
      [
        'write',
        'save',
        'draw',
        'render',
        'create',
        'generate',
        'export',
        'deliver',
        'return',
        'produce',
        'capture',
        'provide',
        'make',
        'update',
        'append',
      ].includes(word)
    ) {
      writing = !negated && !conditional;
      destination = writing;
    } else if (word === 'copy') {
      writing =
        !negated &&
        !conditional &&
        words.slice(i + 1, i + 4).join(' ') === 'each generated image';
      destination = false;
    } else if (
      [
        'read',
        'open',
        'check',
        'review',
        'use',
        'using',
        'scratch',
        'temporary',
        'intermediate',
        'internal',
        'debug',
      ].includes(word)
    ) {
      writing = false;
    } else if (word === 'in' && !['as', 'into'].includes(words[i + 2] ?? '')) {
      destination = writing;
    } else if (['as', 'named', 'to', 'into', 'called'].includes(word)) {
      destination = writing;
    } else if (!['and', 'then', 'only', 'file', 'files', 'a', 'the'].includes(word)) {
      if (writing && destination && namesFile(name)) {
        const suffix = words
          .slice(i + 1, i + 4)
          .join(' ')
          .toLowerCase();
        if (
          sentenceEnd ||
          ![
            'if ',
            'unless ',
            'for internal ',
            'as scratch',
            'as a temporary',
            'as an intermediate',
            'for debugging',
            'as input',
          ].some((cue) => suffix.startsWith(cue))
        )
          paths.push(name);
      } else destination = false;
    }
    checking =
      ['check', 'verify', 'see', 'determine'].includes(word) && !/[.;!?,]$/.test(token);
    if (sentenceEnd) {
      writing = false;
      negated = false;
      conditional = false;
    } else if (token.endsWith(',') || word === 'then') negated = false;
  }
  return paths;
}

/** Optional numbered outputs declared by older image and chart templates. */
export function creatorSeries(prompt: string, count: number): string[] {
  if (!prompt.includes('end by listing the files you wrote')) return [];
  const names: string[] = [];
  for (const [prefix, ext, limit] of [
    ['image', 'png', Math.min(count, 4)],
    ['image', 'svg', Math.min(count, 4)],
    ['chart', 'png', 3],
  ] as const) {
    if (!prompt.includes(`${prefix}-1.${ext}, ${prefix}-2.${ext} and so on`)) continue;
    for (let n = 1; n <= limit; n++) names.push(`${prefix}-${String(n)}.${ext}`);
  }
  return names;
}

/** Explicit result records, without searching arbitrary CLI activity for files. */
export function returnedRunPaths(
  stdout: string,
  metadata: unknown,
  creator: boolean,
): string[] {
  const paths: string[] = [];
  const collect = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    for (const key of [
      'outputs',
      'outputFiles',
      'deliverables',
      'evidence',
      'outputPath',
      'outputFile',
    ]) {
      const entries = (value as Record<string, unknown>)[key];
      const list: unknown[] = Array.isArray(entries) ? entries : [entries];
      for (const item of list) {
        const path =
          item !== null && typeof item === 'object' && 'path' in item ? item.path : item;
        if (typeof path === 'string' && declaredPath(path)) paths.push(path);
      }
    }
  };
  collect(metadata);
  try {
    collect(JSON.parse(stdout));
    return paths;
  } catch {
    // A text report can mark returned paths on their own lines.
  }
  const soleLine = !stdout.trim().includes('\n');
  let fenced = false;
  for (const raw of stdout.split('\n')) {
    const line = raw.trim().replace(/^[-* ]+/, '');
    if (line.startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    if (fenced || line.length > 1024) continue;
    const marker = /^(?:output|deliverable|evidence|output file)\**:(.*)$/i.exec(
      line,
    )?.[1];
    const result =
      marker ??
      (creator || soleLine || line.startsWith('Wrote cuts/')
        ? /^(?:Wrote|Saved) (.*)$/.exec(line)?.[1]
        : undefined) ??
      (creator && (!line.includes(' ') || line.startsWith('`') || line.startsWith('['))
        ? line
        : undefined);
    if (result === undefined) continue;
    const clean = result
      .replace(/^[ *"'`]+|[ *"'`]+$/g, '')
      .replace(/\.+$/, '')
      .replace(/^`+|`+$/g, '');
    const path = /\]\((.+)\)$/.exec(clean)?.[1] ?? clean;
    if (fileToken(path) || (marker !== undefined && declaredPath(path))) paths.push(path);
  }
  return paths;
}

/** Literal command destinations the mock can simulate without executing a shell. */
export function commandRunPaths(args: string[], runId: string): string[] {
  const messages: string[] = [];
  const named: string[] = [];
  const scoped: string[] = [];
  for (const [index, arg] of args.entries()) {
    const previous = args[index - 1] ?? '';
    const direct = arg.startsWith('--output=')
      ? arg.slice(9)
      : previous === '--output' || (previous === '-o' && arg.startsWith('outputs/'))
        ? arg
        : undefined;
    if (direct !== undefined && declaredPath(direct)) named.push(direct);
    const script = /^-.*c$/.test(previous);
    if (script) {
      for (const match of arg.matchAll(
        /\becho\s+["']?((?:Output:|Deliverable:|Evidence:|Wrote |Saved )[^\n;'"]+)/gi,
      )) {
        messages.push(match[1] ?? '');
      }
    }
    const words = arg.split(/\s+/);
    for (const [i, word] of words.entries()) {
      const file = word.replace(/^["';]+|["';]+$/g, '');
      if (!fileToken(file)) continue;
      if (file.startsWith(`outputs/${runId}/`)) scoped.push(file);
      else if (
        script &&
        ['>', '>>', '--output', '-o'].includes(words[i - 1] ?? '') &&
        file.startsWith('outputs/')
      )
        named.push(file);
    }
  }
  const reported = returnedRunPaths(messages.join('\n'), {}, false);
  return [
    ...scoped,
    ...(reported.length === 0 && scoped.length === 0 ? named : reported),
  ];
}

/**
 * Media and document tools the desktop app detects (mirrors Rust
 * `tools::MEDIA_TOOL_IDS`), with how to install each one.
 */
export const MEDIA_TOOLS = [
  {
    id: 'ffmpeg',
    name: 'FFmpeg',
    use: 'Cut, resize, convert and caption video and audio.',
    install: {
      linux: 'sudo apt install ffmpeg',
      macos: 'brew install ffmpeg',
      windows: 'winget install ffmpeg',
    },
  },
  {
    id: 'imagemagick',
    name: 'ImageMagick',
    use: 'Resize, crop, convert and watermark images.',
    install: {
      linux: 'sudo apt install imagemagick',
      macos: 'brew install imagemagick',
      windows: 'winget install ImageMagick.Q16-HDRI',
    },
  },
  {
    id: 'pandoc',
    name: 'Pandoc',
    use: 'Turn Markdown into Word, PDF, slides or HTML.',
    install: {
      linux: 'sudo apt install pandoc',
      macos: 'brew install pandoc',
      windows: 'winget install --id JohnMacFarlane.Pandoc',
    },
  },
  {
    id: 'python',
    name: 'Python',
    use: 'Lets agents analyze spreadsheets and draw charts.',
    install: {
      linux: 'sudo apt install python3',
      macos: 'brew install python',
      windows: 'python.org/downloads',
    },
  },
] as const;

export type MediaToolId = (typeof MEDIA_TOOLS)[number]['id'];

/** Setting holding an absolute workspace root; blank means the default. */
export const WORKSPACE_ROOT_SETTING = 'workspace.root';

/** Longest saved workspace root, in bytes (mirrors `MAX_ROOT_BYTES`). */
export const MAX_WORKSPACE_ROOT_BYTES = 1024;

/** Blank (the default) or an absolute path on one line, else the reason. */
export function validateWorkspaceRoot(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (
    new TextEncoder().encode(value).length > MAX_WORKSPACE_ROOT_BYTES ||
    /[\0\n\r]/.test(value)
  )
    return 'The workspace folder must be one line of at most 1024 bytes.';
  if (!isFullPath(trimmed)) return 'The workspace folder must be an absolute path.';
  return null;
}

const KINDS: Record<string, RunFileKind> = {};
const assign = (kind: RunFileKind, extensions: string): void => {
  for (const ext of extensions.split(' ')) KINDS[ext] = kind;
};
assign('image', 'png jpg jpeg gif webp svg avif bmp ico');
assign('video', 'mp4 webm mov m4v mkv ogv avi');
assign('audio', 'mp3 wav ogg oga m4a flac aac opus');
assign('pdf', 'pdf');
assign('markdown', 'md markdown mdx');
assign(
  'text',
  'patch diff txt csv tsv json jsonl yaml yml toml xml html htm css js mjs ts tsx jsx py rs go rb java kt swift c h cpp sh sql log ini cfg conf srt vtt tex rst adoc php vue svelte',
);
assign('document', 'docx doc xlsx xls pptx ppt odt ods odp rtf epub key pages numbers');

/** What a file is, by its extension (mirrors Rust `outputs::kind_of`). */
export function fileKindOf(path: string): RunFileKind {
  const name = path.split(/[/\\]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return 'other';
  return KINDS[name.slice(dot + 1).toLowerCase()] ?? 'other';
}

/** Folders never listed (mirrors Rust `SKIPPED_DIRS`). */
const SKIPPED_DIRS = new Set([
  'node_modules',
  'target',
  'dist',
  'build',
  'vendor',
  'venv',
  '__pycache__',
  'coverage',
  'pods',
  'deriveddata',
  'htmlcov',
  '_build',
  'playwright-report',
  'storybook-static',
  'inputs',
  'scratch',
  'cache',
  'tmp',
  'temp',
]);
/** Lock files package managers rewrite on every install. */
const LOCK_FILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'composer.lock',
  'Gemfile.lock',
  'poetry.lock',
  'Pipfile.lock',
  'uv.lock',
  'deno.lock',
  'pubspec.lock',
  'Podfile.lock',
  'mix.lock',
  'flake.lock',
  'gradle.lockfile',
]);
/** Leftovers of editors, downloads and compilers. */
const SCRATCH_EXTENSIONS = new Set([
  'tmp',
  'temp',
  'swp',
  'swo',
  'part',
  'crdownload',
  'pyc',
  'pyo',
]);
const SYSTEM_FILES = new Set(['thumbs.db', 'desktop.ini']);

/** Safe relative paths for named outputs. Bare repositories without the
 * .git suffix require a real filesystem and are checked in Rust. */
export function isListedRunFile(relPath: string): boolean {
  if (relPath.startsWith('/') || relPath.includes('\\')) return false;
  const parts = relPath.split('/').filter((part) => part !== '' && part !== '.');
  const name = parts.pop();
  if (name === undefined || name.startsWith('.')) return false;
  if (
    parts.some(
      (dir) =>
        dir.startsWith('.') ||
        dir.toLowerCase().endsWith('.git') ||
        SKIPPED_DIRS.has(dir.toLowerCase()),
    )
  )
    return false;
  if (
    LOCK_FILES.has(name) ||
    SYSTEM_FILES.has(name.toLowerCase()) ||
    name.endsWith('~') ||
    name.startsWith('~$')
  )
    return false;
  const dot = name.lastIndexOf('.');
  return dot <= 0 || !SCRATCH_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** Kinds the app opens with the default app (scripts never are). */
export function canOpenFile(path: string): boolean {
  const kind = fileKindOf(path);
  if (kind === 'other') return false;
  // SVG can carry scripts, and its default app is often a browser.
  if (kind === 'image') return !path.toLowerCase().endsWith('.svg');
  if (kind !== 'text') return true;
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  // Web pages and XML would open in a browser running their scripts.
  return 'txt csv tsv json yaml yml srt vtt log'.split(' ').includes(ext);
}

/** `1.2 MB`-style size. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${String(Math.max(0, bytes))} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${decimals(value, value >= 10 ? 0 : 1)} ${units[unit] ?? 'GB'}`;
}

/** A `data:` URL for previewed media, or null when there is no content. */
export function previewDataUrl(preview: RunFilePreview): string | null {
  if (preview.base64 === undefined) return null;
  return `data:${preview.mime};base64,${preview.base64}`;
}

/**
 * A PDF's bytes for a `blob:` URL. The content policy refuses `data:` documents,
 * because any markup could carry one. Only the app's own code can make a blob,
 * and the fixed type keeps the bytes from being read as a web page.
 */
export function pdfBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: 'application/pdf' });
}

const FOLDER_NAME_MAX = 80;
const ID_SUFFIX_CHARS = 6;

/**
 * The folder name a workflow gets under the workspace root (mirrors Rust
 * `workspace::folder_name`): separators and control characters become `-`,
 * no leading dots, at most 80 characters, then the last six letters or
 * digits of its id in brackets so same-named workflows never share a folder.
 */
export function workspaceFolderName(name: string, id: string): string {
  const mapped = Array.from(name)
    .map((c) => (/^[\p{Alphabetic}\p{N} \-_.()+]$/u.test(c) ? c : '-'))
    .join('');
  const collapsed = mapped.split(' ').filter(Boolean).join(' ');
  const trimmed = collapsed.replace(/^[. -]+/, '');
  const truncated = Array.from(trimmed).slice(0, FOLDER_NAME_MAX).join('');
  const base = truncated.replace(/[. ]+$/, '') || 'Workflow';
  const alnum = id.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  const suffix = alnum.slice(Math.max(0, alnum.length - ID_SUFFIX_CHARS));
  return suffix === '' ? base : `${base} (${suffix})`;
}

/** `<root>/<Workflow name>`, the folder folderless steps run in. */
export function workspaceFolder(root: string, name: string, id: string): string {
  return joinPath(root, workspaceFolderName(name, id));
}
