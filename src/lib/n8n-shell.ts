/** Shell commands of n8n: their words, and the calls of AI programs in them. */

/** POSIX single-quote quoting; bare words stay bare. */
export function shellQuote(arg: string): string {
  if (arg !== '' && /^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/**
 * Words of a shell command, and whether it needs a shell: an operator,
 * expansion, glob or comment outside quotes, an expansion inside double
 * quotes, or an inserted value (`{{…}}`) outside single quotes. Null when a
 * quote is never closed.
 */
export function shellTokens(command: string): { words: string[]; shell: boolean } | null {
  const words: string[] = [];
  let current = '';
  let inWord = false;
  let shell = false;
  for (let i = 0; i < command.length; i++) {
    const c = command.charAt(i);
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      current += command.slice(i + 1, end);
      inWord = true;
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < command.length && command.charAt(j) !== '"'; j++) {
        const d = command.charAt(j);
        if (d === '\\' && '$`"\\'.includes(command.charAt(j + 1))) {
          j += 1;
          current += command.charAt(j);
          continue;
        }
        if (d === '$' || d === '`' || (d === '{' && command.charAt(j + 1) === '{'))
          shell = true;
        current += d;
      }
      if (j >= command.length) return null;
      inWord = true;
      i = j;
    } else if (c === '\\' && command.charAt(i + 1) === '\n') {
      // A line continuation joins the two lines.
      i += 1;
    } else if (c === '\\' && i + 1 < command.length) {
      current += command.charAt(i + 1);
      inWord = true;
      i += 1;
    } else if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      // A newline separates commands, as `;` does.
      if (c === '\n' || c === '\r') shell = true;
      if (inWord) words.push(current);
      current = '';
      inWord = false;
    } else {
      if (';&|<>()$`*?[~#!'.includes(c) || (c === '{' && command.charAt(i + 1) === '{'))
        shell = true;
      current += c;
      inWord = true;
    }
  }
  if (inWord) words.push(current);
  return { words, shell };
}

/** Split a POSIX shell command into words (quotes and backslashes). */
export function shellWords(command: string): string[] | null {
  return shellTokens(command)?.words ?? null;
}

/** Builtins and keywords that are not programs Orchevia can start. */
export const SHELL_WORDS = new Set([
  '.',
  ':',
  '!',
  '{',
  '[',
  'alias',
  'builtin',
  'case',
  'cd',
  'command',
  'declare',
  'eval',
  'exec',
  'exit',
  'export',
  'for',
  'function',
  'if',
  'local',
  'read',
  'readonly',
  'return',
  'select',
  'set',
  'shift',
  'source',
  'test',
  'time',
  'trap',
  'typeset',
  'ulimit',
  'umask',
  'unset',
  'until',
  'wait',
  'while',
]);

/**
 * Local agent CLI calls Orchevia itself exports. Only these flags are
 * understood: anything else keeps the command as it is.
 */
const AGENT_CLIS: {
  cmd: string[];
  /** Flags that take a value (the model is recorded). */
  valued: string[];
  /** Flags without a value; one of `required` must appear. */
  bare?: string[];
  required?: string[];
  /** Flags whose value is the prompt; otherwise the prompt is positional. */
  promptFlags?: string[];
}[] = [
  {
    cmd: ['claude'],
    valued: ['--model', '--output-format'],
    bare: ['-p', '--print'],
    required: ['-p', '--print'],
  },
  { cmd: ['codex', 'exec'], valued: ['--model', '-m'] },
  {
    cmd: ['gemini'],
    valued: ['--model', '-m', '--output-format'],
    promptFlags: ['--prompt', '-p'],
  },
  {
    cmd: ['agy'],
    valued: ['--model', '--output-format'],
    promptFlags: ['--print', '-p', '--prompt'],
  },
  { cmd: ['opencode', 'run'], valued: ['--model', '-m'] },
  { cmd: ['muse', 'exec'], valued: ['--model'] },
];

/** The prompt (and model) of an agent CLI call, or null when any word is not understood. */
export function agentCall(words: string[]): { prompt: string; model?: string } | null {
  for (const cli of AGENT_CLIS) {
    if (!cli.cmd.every((w, i) => words[i] === w)) continue;
    const args = words.slice(cli.cmd.length);
    let prompt: string | undefined;
    let model: string | undefined;
    let required = cli.required === undefined;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? '';
      if (arg === '--') {
        if (prompt !== undefined || args.length !== i + 2) return null;
        prompt = args[i + 1];
        break;
      }
      if (cli.promptFlags?.includes(arg) === true) {
        if (prompt !== undefined || i + 1 >= args.length) return null;
        prompt = args[++i];
      } else if (cli.valued.includes(arg)) {
        if (i + 1 >= args.length) return null;
        const flagValue = args[++i];
        if (arg === '--model' || arg === '-m') model = flagValue;
        // Agent steps read text: another output format stays a command.
        else if (arg === '--output-format' && flagValue !== 'text') return null;
      } else if (cli.bare?.includes(arg) === true) {
        if (cli.required?.includes(arg) === true) required = true;
      } else if (
        arg.startsWith('-') ||
        prompt !== undefined ||
        cli.promptFlags !== undefined
      )
        return null;
      else prompt = arg;
    }
    if (!required || prompt === undefined || prompt.trim() === '') return null;
    return model === undefined ? { prompt } : { prompt, model };
  }
  return null;
}
