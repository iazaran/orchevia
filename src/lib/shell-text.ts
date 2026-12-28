/**
 * Reads a shell script far enough to name the programs that it starts and the
 * files that it opens. It runs nothing and knows no values.
 *
 * What is not certain is left out, because a missing hint is better than a
 * wrong one: a name that a variable holds, everything after `source` or a new
 * `PATH`, and a whole script that does not read as one.
 */
export interface ShellNeeds {
  /** Programs that it starts, without those that come with every shell. */
  runs: string[];
  /** Programs that it only looks for, such as in `command -v gh`. */
  asks: string[];
  /** Files that have to be there before. */
  reads: string[];
  writes: string[];
  /** The names, without a folder, of all files that it writes. The folder of
   * these can be in a variable. */
  makes: string[];
}

const LONGEST = 200_000;
const DEEPEST = 40;

const words = (list: string): Set<string> => new Set(list.split(/\s+/));
const NONE: ReadonlySet<string> = new Set();

/** What bash, sh and zsh do themselves. */
const BUILTINS = words(
  `. : [ alias autoload bg bind bindkey break builtin caller cd command compdef compgen compinit
  complete compopt continue declare dirs disown echo emulate enable end eval exec exit export
  false fc fg foreach functions getopts hash help history integer jobs kill let local logout mapfile
  noglob popd print printf pushd pwd read readarray readonly rehash repeat return set setopt
  shift shopt source suspend test times trap true type typeset ulimit umask unalias unfunction
  unset unsetopt vared wait whence where which zmodload zstyle`,
);
/** Small programs that are there wherever such a shell is. */
const EVERYWHERE = words(
  `[ awk basename bash cat chgrp chmod chown cmp comm cp cut date dd df diff dirname du egrep env
  expr fgrep find fmt fold grep head hostname id install join ln ls mkdir mkfifo mktemp mv nice
  nl nohup od paste printenv ps readlink realpath rm rmdir sed seq sh sleep sort split stat stty
  tail tee touch tput tr tty uname uniq wc whoami xargs yes`,
);
/** Words of the language that another command follows. */
const BEFORE_A_COMMAND = words(
  '{ } ! if then elif else fi while until do done time coproc',
);
/** Programs that start another one: their options with a value of their own,
 * and how many words stand before the other program. */
interface Starter {
  values: ReadonlySet<string>;
  first: number;
}
const STARTERS = new Map<string, Starter>([
  ['doas', { values: words('-u -C'), first: 0 }],
  ['env', { values: words('-u --unset -C --chdir'), first: 0 }],
  ['exec', { values: words('-a'), first: 0 }],
  ['ionice', { values: words('-c -n --class --classdata'), first: 0 }],
  ['nice', { values: words('-n --adjustment'), first: 0 }],
  ['nohup', { values: NONE, first: 0 }],
  ['setsid', { values: NONE, first: 0 }],
  ['stdbuf', { values: words('-i -o -e --input --output --error'), first: 0 }],
  [
    'sudo',
    {
      values: words('-u -g -h -p -C -D -T -U --user --group --host --prompt --chdir'),
      first: 0,
    },
  ],
  ['timeout', { values: words('-s -k --signal --kill-after'), first: 1 }],
  [
    'xargs',
    {
      values: words(
        '-I -L -n -P -s -d -a -E --max-args --max-procs --max-lines --delimiter --arg-file',
      ),
      first: 0,
    },
  ],
]);
/** Long options of these that stand alone. Another one can have a value. */
const ALONE = words(
  '--foreground --ignore-environment --login --no-run-if-empty --non-interactive --null --preserve-env --preserve-status --verbose',
);
const OUTPUT = words('-o -O --out --outfile --output --output-file');

const PROGRAM = /^(?=.*[A-Za-z])\w[\w.+-]*$/;
const ASSIGNMENT = /^([A-Za-z_]\w*)(?:\[[^\]\n]*\])?\+?=/;
const FILE =
  /^(?:[~./\w:-]+\/)?[\w.-]+\.(?:jsonl?|csv|tsv|xlsx?|txt|md|ya?ml|pdf|zip|html?|xml|png|jpg|mp4|py|m?js|sh|sql)$/i;

const isNeed = (name: string): boolean =>
  PROGRAM.test(name) && !BUILTINS.has(name) && !EVERYWHERE.has(name);

/** The script does not read as one. */
class Unclear extends Error {}

interface Word {
  /** `null` when a part of it is only known in the run. */
  text: string | null;
  /** What is certain at its end, such as `/plan.md` of `"$dir/plan.md"`. */
  end: string;
  /** Without quotes, as the words of the language are. */
  bare: boolean;
  /** The variable that it gives a value, as in `NAME=value`. */
  sets?: string;
  /** `"$@"`, all that a function got. */
  given?: true;
}

/** The files of a command. `path` is `null` when its folder is not known. */
interface Files {
  reads: string[];
  writes: { path: string | null; name: string }[];
}
interface Call extends Files {
  /** `null` when it is only known in the run. */
  name: string | null;
  rest: Word[];
  unsure: boolean;
}

interface Seen {
  calls: Call[];
  runs: Set<string>;
  /** The same in a function, which can also be used after a later `source`. */
  inside: Set<string>;
  asks: Set<string>;
  /** Asked for with `if` or `&&`: the script goes on without it. */
  optional: Set<string>;
  /** Functions and short names that the script makes itself. */
  own: Set<string>;
  /** The function that is read now, and how many words it dropped so far. */
  making: { name: string; dropped: number } | null;
  /** Functions that start what they get, such as `run() { "$@"; }`, with the
   * number of words before the program. */
  start: Map<string, number>;
  /** After `source`, a name can be a function, or a program of another place. */
  unsure: boolean;
  /** A program that it starts has its name in a variable. */
  unnamed: boolean;
  /** After `cd`, a file is not where the step works. */
  elsewhere: boolean;
}

const LATER: Word = { text: null, end: '', bare: false };

class Reader {
  private at = 0;
  private waiting: { until: string; tabs: boolean; plain: boolean }[] = [];

  constructor(
    private readonly text: string,
    private readonly seen: Seen,
    private readonly depth: number,
  ) {
    if (depth > DEEPEST) throw new Unclear();
  }

  private is(next: string): boolean {
    return this.text.startsWith(next, this.at);
  }

  private take(next: string): boolean {
    if (!this.is(next)) return false;
    this.at += next.length;
    return true;
  }

  private get char(): string {
    return this.text[this.at] ?? '';
  }

  /** Spaces, a line that goes on, and a remark up to the end of its line. */
  private blanks(lines = false): void {
    for (;;) {
      const char = this.char;
      if (char === ' ' || char === '\t' || char === '\r') this.at += 1;
      else if (this.take('\\\n') || this.take('\\\r\n')) continue;
      else if (char === '#') {
        const end = this.text.indexOf('\n', this.at);
        this.at = end < 0 ? this.text.length : end;
      } else if (lines && char === '\n') this.newline();
      else return;
    }
  }

  /** The texts that belong to the line that ends here (`<<EOF`). */
  private newline(): void {
    this.at += 1;
    for (const { until, tabs, plain: asItIs } of this.waiting.splice(0)) {
      const from = this.at;
      for (;;) {
        if (this.at >= this.text.length) throw new Unclear();
        const start = this.at;
        const end = this.text.indexOf('\n', start);
        const line = this.text.slice(start, end < 0 ? undefined : end).replace(/\r$/, '');
        this.at = end < 0 ? this.text.length : end + 1;
        if ((tabs ? line.replace(/^\t+/, '') : line) !== until) continue;
        if (!asItIs)
          new Reader(this.text.slice(from, start), this.seen, this.depth + 1).within('');
        break;
      }
    }
  }

  /** Commands up to `end`, or up to the end of the text. */
  list(end: '' | ')'): void {
    /** For each open `case`, that its patterns are read. */
    let cases = 0;
    let call: Word[] = [];
    let files: Files = { reads: [], writes: [] };
    /** Between `if` and `then`: a file that is not there is an answer too. */
    let asking = false;
    /** The open `{`, and how many there were before the one of a function. */
    let braces = 0;
    let around = 0;
    const makes = (name: string): void => {
      this.seen.own.add(name);
      this.seen.making = { name, dropped: 0 };
      around = braces;
    };
    const finish = (next = ''): void => {
      // `[ -f file ] && …` asks for the file, and goes on without it.
      const asks =
        next === '&&' &&
        /^(?:\[|test|command|type|which|hash)$/.test(call[0]?.text ?? '');
      this.command(call, files, asking || asks);
      call = [];
      files = { reads: [], writes: [] };
    };
    const patterns = (): void => {
      this.blanks(true);
      this.take('(');
      for (;;) {
        this.blanks(true);
        const word = this.word();
        if (word.bare && word.text === 'esac') {
          cases -= 1;
          call = [LATER];
          return;
        }
        this.blanks();
        if (this.take(')')) return;
        if (!this.take('|')) throw new Unclear();
      }
    };
    for (;;) {
      this.blanks();
      if (this.at >= this.text.length) {
        if (end !== '' || cases > 0 || this.waiting.length > 0) throw new Unclear();
        finish();
        return;
      }
      if (this.char === '\n') {
        finish();
        this.newline();
      } else if (this.take(';;&') || this.take(';;') || this.take(';&')) {
        if (cases === 0) throw new Unclear();
        finish();
        patterns();
      } else if (this.is('&>')) {
        this.at += 1;
        this.redirect(files);
      } else if (/[;&|]/.test(this.char)) {
        const and = this.take('&&');
        if (!and && !this.take('||') && !this.take('|&')) this.at += 1;
        finish(and ? '&&' : '');
      } else if (this.take(')')) {
        if (end !== ')' || cases > 0) throw new Unclear();
        finish();
        return;
      } else if (this.char === '(') {
        this.at += 1;
        const [name, ...more] = call;
        if (name === undefined) {
          if (this.take('(')) this.sum();
          else this.inner(() => this.list(')'));
          if (braces === around) this.seen.making = null;
          call = [LATER];
        } else {
          this.blanks();
          if (more.length > 0 || name.text === null || !this.take(')'))
            throw new Unclear();
          makes(name.text);
          call = [];
        }
      } else if (
        /[<>]/.test(this.char) &&
        !/^[<>]\(/.test(this.text.slice(this.at, this.at + 2))
      )
        this.redirect(files);
      else {
        const word = this.word();
        // `2>file`
        if (word.bare && /^\d+$/.test(word.text ?? '') && /[<>]/.test(this.char))
          continue;
        if (call.length > 0) {
          call.push(word);
          continue;
        }
        if (word.sets !== undefined) {
          this.newPath([word]);
          continue;
        }
        const text = word.bare ? word.text : null;
        if (text !== null && BEFORE_A_COMMAND.has(text)) {
          if (/^(?:if|elif|while|until)$/.test(text)) asking = true;
          else if (/^(?:then|do)$/.test(text)) asking = false;
          else if (text === '{') braces += 1;
          else if (text === '}') {
            braces -= 1;
            if (braces === around) this.seen.making = null;
          }
        } else if (text === 'for' || text === 'select') {
          this.blanks();
          if (this.take('((')) this.sum();
          call = [LATER];
        } else if (text === 'case') {
          this.blanks();
          this.word();
          this.blanks(true);
          if (this.word().text !== 'in') throw new Unclear();
          cases += 1;
          patterns();
        } else if (text === 'esac') {
          if (cases === 0) throw new Unclear();
          cases -= 1;
          call = [LATER];
        } else if (text === 'function') {
          this.blanks();
          const name = this.word().text;
          if (name === null) throw new Unclear();
          makes(name);
          this.blanks();
          if (this.take('(')) {
            this.blanks();
            if (!this.take(')')) throw new Unclear();
          }
        } else if (text === '[[') {
          this.comparison();
          call = [LATER];
        } else call = [word];
      }
    }
  }

  /** Up to `]]`: here `<`, `&&` and brackets only compare. */
  private comparison(): void {
    for (;;) {
      while (/[\s<>&|();]/.test(this.char)) this.at += 1;
      if (this.at >= this.text.length) throw new Unclear();
      if (this.word().text === ']]') return;
    }
  }

  /** `>file`, `<file`, `2>&1`, `<<EOF` and `<<<text`. */
  private redirect(files: Files): void {
    if (this.take('<<<')) {
      this.blanks();
      this.word();
      return;
    }
    if (this.take('<<')) {
      const tabs = this.take('-');
      this.blanks();
      const found = /^(?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\])+/.exec(
        this.text.slice(this.at, this.at + 200),
      )?.[0];
      if (found === undefined) throw new Unclear();
      this.at += found.length;
      const until = found.replace(/['"\\]/g, '');
      this.waiting.push({ until, tabs, plain: until !== found });
      return;
    }
    const sign = /^(?:[<>]&|>>|>\||<>|[<>])/.exec(this.text.slice(this.at, this.at + 2));
    if (sign === null) throw new Unclear();
    this.at += sign[0].length;
    this.blanks();
    const word = this.word();
    if (sign[0].endsWith('&')) return;
    if (sign[0].startsWith('>')) files.writes.push(...this.made(word));
    else if (sign[0] === '<') files.reads.push(...this.file(word));
  }

  private word(): Word {
    const start = this.at;
    let text = '';
    let known = true;
    let bare = true;
    for (;;) {
      const char = this.char;
      if (char === '' || /[\s;&|)]/.test(char)) break;
      if (/[<>]/.test(char)) {
        if (this.at > start || this.text[this.at + 1] !== '(') break;
        this.at += 2;
        this.inner(() => this.list(')'));
        text = '';
        known = false;
      } else if (char === '(') {
        const before = this.text.slice(start, this.at);
        if (ASSIGNMENT.exec(before)?.[0] === before) this.inner(() => this.values());
        else if (/[@!+?*]$/.test(before)) this.inner(() => this.shape());
        else break;
        text = '';
        known = false;
      } else if (this.take('\\\n') || this.take('\\\r\n')) continue;
      else if (char === '\\') {
        text += this.text[this.at + 1] ?? '';
        bare = false;
        this.at += 2;
      } else if (char === "'") {
        const end = this.text.indexOf("'", this.at + 1);
        if (end < 0) throw new Unclear();
        text += this.text.slice(this.at + 1, end);
        bare = false;
        this.at = end + 1;
      } else if (this.take("$'")) {
        while (this.char !== "'") {
          if (this.char === '') throw new Unclear();
          this.at += this.char === '\\' ? 2 : 1;
        }
        this.at += 1;
        bare = false;
        text = '';
        known = false;
      } else if (this.take('"') || this.take('$"')) {
        const inside = this.within('"');
        text = inside.known ? text + inside.end : inside.end;
        known &&= inside.known;
        bare = false;
      } else if (char === '$' || char === '`') {
        const filled = this.filledIn();
        text = filled ? '' : `${text}$`;
        known &&= !filled;
      } else {
        text += char;
        this.at += 1;
      }
    }
    if (this.at === start) throw new Unclear();
    const source = this.text.slice(start, this.at);
    const sets = ASSIGNMENT.exec(source)?.[1];
    return {
      text: known ? text : null,
      end: text,
      bare: bare && known,
      ...(sets !== undefined && { sets }),
      ...(source === '"$@"' && { given: true }),
    };
  }

  /** A text between double quotes, or one after `<<EOF` up to its end. */
  within(end: '' | '"'): { known: boolean; end: string } {
    let text = '';
    let known = true;
    for (;;) {
      const char = this.char;
      if (char === '') {
        if (end === '') return { known, end: text };
        throw new Unclear();
      }
      if (char === end) {
        this.at += 1;
        return { known, end: text };
      }
      if (char === '\\') {
        text += this.text[this.at + 1] ?? '';
        this.at += 2;
      } else if (char === '$' || char === '`') {
        if (this.filledIn()) {
          known = false;
          text = '';
        } else text += '$';
      } else {
        text += char;
        this.at += 1;
      }
    }
  }

  /** `$name`, `${…}`, `$(…)`, `$((…))` and backticks. `false`: only a sign. */
  private filledIn(): boolean {
    if (this.take('`')) {
      let inner = '';
      while (this.char !== '`') {
        if (this.char === '') throw new Unclear();
        if (this.char === '\\') {
          if (!/[`$\\]/.test(this.text[this.at + 1] ?? '')) inner += '\\';
          this.at += 1;
        }
        inner += this.char;
        this.at += 1;
      }
      this.at += 1;
      new Reader(inner, this.seen, this.depth + 1).list('');
      return true;
    }
    this.at += 1;
    if (this.take('((')) this.sum();
    else if (this.take('(')) this.inner(() => this.list(')'));
    else if (this.take('{')) this.inner(() => this.braces());
    else {
      const name = /^(?:[A-Za-z_]\w*|[\d@*#?$!-])/.exec(
        this.text.slice(this.at, this.at + 200),
      );
      if (name === null) return false;
      this.at += name[0].length;
    }
    return true;
  }

  private nested = 0;
  private inner(read: () => void): void {
    this.nested += 1;
    if (this.nested + this.depth > DEEPEST) throw new Unclear();
    read();
    this.nested -= 1;
  }

  /** The rest of `${name:-…}`. */
  private braces(): void {
    while (!this.take('}')) {
      const char = this.char;
      if (char === '') throw new Unclear();
      if (char === '\\') this.at += 2;
      else if (this.take('"')) this.within('"');
      else if (char === '$' || char === '`') this.filledIn();
      else this.at += 1;
    }
  }

  /** The rest of `((…))`. */
  private sum(): void {
    let open = 0;
    while (open > 0 || !this.take('))')) {
      const char = this.char;
      if (char === '') throw new Unclear();
      if (char === '$' || char === '`') {
        this.filledIn();
        continue;
      }
      if (char === '(') open += 1;
      if (char === ')') open -= 1;
      if (open < 0) throw new Unclear();
      this.at += 1;
    }
  }

  /** `name=(one two)` */
  private values(): void {
    this.at += 1;
    for (;;) {
      this.blanks(true);
      if (this.take(')')) return;
      this.word();
    }
  }

  /** `@(one|two)` in the name of a file. */
  private shape(): void {
    this.at += 1;
    while (!this.take(')')) {
      if (this.take('|')) continue;
      this.word();
    }
  }

  // -- What a command means -----------------------------------------------------

  /** Without a folder of its own, a file is in the one where the step works. */
  private isHere(path: string): boolean {
    if (!FILE.test(path) || path.includes('://')) return false;
    return !this.seen.elsewhere || /^[~/]/.test(path);
  }

  private file({ text }: Word): string[] {
    return text !== null && this.isHere(text) ? [text] : [];
  }

  private made({ text, end }: Word): Files['writes'] {
    const name = (text ?? end).split('/').pop() ?? '';
    // Of `"$name.md"` the name is not known, of `"$folder/plan.md"` it is.
    if (!FILE.test(name) || (text === null && !end.includes('/'))) return [];
    return [{ path: text !== null && this.isHere(text) ? text : null, name }];
  }

  private newPath(given: Word[]): void {
    if (given.some(({ sets }) => /^path$/i.test(sets ?? ''))) this.seen.unsure = true;
  }

  private runs(name: string): void {
    if (this.seen.unsure || !isNeed(name)) return;
    (this.seen.making === null ? this.seen.runs : this.seen.inside).add(name);
  }

  private command(call: Word[], files: Files, asking: boolean): void {
    let rest = call;
    let name: string | null;
    for (;;) {
      const { making } = this.seen;
      if (rest[0]?.given === true && making !== null && !this.seen.start.has(making.name))
        this.seen.start.set(making.name, making.dropped);
      const [first] = rest;
      name = first?.text ?? null;
      rest = rest.slice(1);
      if (name === null) {
        if (first !== undefined && first !== LATER && first.given !== true)
          this.seen.unnamed = true;
        break;
      }
      if (/^(?:command|type|which|where|whence|hash)$/.test(name)) {
        const looks = rest.some(({ text }) => /^-[a-zA-Z]*[vV]/.test(text ?? ''));
        if (name !== 'command' || looks) {
          for (const { text } of rest) {
            if (text === null || !PROGRAM.test(text)) continue;
            this.seen.asks.add(text);
            if (asking) this.seen.optional.add(text);
          }
          break;
        }
        while (/^(?:-p|--)$/.test(rest[0]?.text ?? '')) rest = rest.slice(1);
        continue;
      }
      const starter = STARTERS.get(name);
      if (starter === undefined || rest.length === 0) break;
      this.runs(name);
      rest = this.started(rest, starter);
    }
    if (name !== null) {
      this.runs(name);
      this.newPath(rest);
      if (/^(?:source|\.|eval)$/.test(name)) this.seen.unsure = true;
      if (/^(?:cd|pushd|popd)$/.test(name)) this.seen.elsewhere = true;
      if (name === 'shift' && this.seen.making !== null)
        this.seen.making.dropped += Number(rest[0]?.text ?? 1);
      if (name === 'alias')
        for (const { sets } of rest) if (sets !== undefined) this.seen.own.add(sets);
    }
    const found = this.opened(name, rest);
    this.seen.calls.push({
      name,
      rest,
      unsure: this.seen.unsure,
      // Without the file, a question has another answer, and that is all.
      reads: asking ? [] : [...found.reads, ...files.reads],
      writes: [...found.writes, ...files.writes],
    });
  }

  /** The program that another one starts, with its words. Nothing when it is
   * not certain where that begins. */
  private started(rest: Word[], { values, first }: Starter): Word[] {
    let left = first;
    for (let at = 0; at < rest.length; at += 1) {
      const { text, sets } = rest[at] ?? LATER;
      if (sets !== undefined) this.newPath(rest.slice(at, at + 1));
      else if (text?.startsWith('-') === true) {
        if (values.has(text)) at += 1;
        else if (/^--[^=]+$/.test(text) && !ALONE.has(text)) return [];
      } else if (left > 0) left -= 1;
      else return rest.slice(at);
    }
    return [];
  }

  /** The files among the words after a program. */
  private opened(name: string | null, rest: Word[]): Files {
    const out: Files = { reads: [], writes: [] };
    if (name === null || /^(?:echo|print|printf|rm|rmdir|chmod|alias)$/.test(name))
      return out;
    const before = (at: number): string => rest[at]?.text ?? '';
    rest.forEach((word, at) => {
      if (name === 'test' || name === '[') {
        if (/^-[efrs]$/.test(before(at - 1)) && before(at - 2) !== '!')
          out.reads.push(...this.file(word));
        return;
      }
      // `--output=file`
      const [, option = '', value] = /^(--?[\w-]+)=(.+)$/.exec(word.text ?? '') ?? [];
      const file = value === undefined ? word : { text: value, end: value, bare: true };
      if (
        OUTPUT.has(option) ||
        OUTPUT.has(before(at - 1)) ||
        /^(?:tee|touch)$/.test(name) ||
        (/^(?:cp|mv|install|ln)$/.test(name) && at === rest.length - 1)
      )
        out.writes.push(...this.made(file));
      else out.reads.push(...this.file(file));
    });
    return out;
  }
}

/** `null` for a script that does not read as one. */
function follow(script: string): Seen | null {
  const seen: Seen = {
    calls: [],
    runs: new Set(),
    inside: new Set(),
    asks: new Set(),
    optional: new Set(),
    own: new Set(),
    making: null,
    start: new Map(),
    unsure: false,
    unnamed: false,
    elsewhere: false,
  };
  if (script.length > LONGEST) return null;
  try {
    new Reader(script, seen, 0).list('');
  } catch (error: unknown) {
    if (error instanceof Unclear) return null;
    throw error;
  }
  return seen;
}

/** The commands of a script. Of one that starts another program, such as `env`,
 * it is that program. `null` stands for what is only known in the run. */
export interface ShellCalls {
  calls: { name: string | null; args: (string | null)[] }[];
  /** More can be started there than these. */
  unsure: boolean;
}

export function shellCalls(script: string): ShellCalls {
  const seen = follow(script);
  if (seen === null) return { calls: [], unsure: true };
  let { unsure } = seen;
  const calls = seen.calls.map(({ name, rest }) => {
    const at = seen.own.has(name ?? '') ? seen.start.get(name ?? '') : undefined;
    const words = at === undefined ? rest : rest.slice(at + 1);
    const program = at === undefined ? name : (rest[at]?.text ?? null);
    return { name: program, args: words.map(({ text }) => text) };
  });
  if (seen.unnamed) unsure = true;
  return { calls, unsure };
}

/** The same file has the same path here, as far as its folder is known. */
function plainPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '.' || (part === '' && parts.length > 0)) continue;
    const last = parts.at(-1);
    if (part === '..' && last !== undefined && !/^(?:\.\.|~|)$/.test(last)) parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

/** What this script needs. An unclear one needs nothing that is certain. */
export function readShell(script: string): ShellNeeds {
  const seen = follow(script);
  if (seen === null) return { runs: [], asks: [], reads: [], writes: [], makes: [] };
  const reads = new Set<string>();
  const writes = new Set<string>();
  const makes = new Set<string>();
  /** Files that are there by now: with their path, or only the name of one
   * whose folder is not known. */
  const there = new Set<string>();
  const somewhere = new Set<string>();
  for (const { name, ...call } of seen.calls) {
    // What a function of the script does with a word is not known.
    const own = name !== null && seen.own.has(name);
    const program = own ? call.rest[seen.start.get(name) ?? NaN]?.text : undefined;
    if (!call.unsure && isNeed(program ?? '')) seen.runs.add(program ?? '');
    for (const file of own ? [] : call.reads)
      if (!there.has(plainPath(file)) && !somewhere.has(file.split('/').pop() ?? ''))
        reads.add(file);
    for (const file of call.writes) {
      makes.add(file.name);
      if (file.path === null) somewhere.add(file.name);
      else {
        writes.add(file.path);
        there.add(plainPath(file.path));
      }
    }
  }
  if (!seen.unsure) seen.inside.forEach((name) => seen.runs.add(name));
  const outside = (names: Set<string>): string[] =>
    [...names].filter((name) => !seen.own.has(name));
  return {
    runs: outside(seen.runs).filter((name) => !seen.optional.has(name)),
    asks: outside(seen.asks),
    reads: [...reads],
    writes: [...writes],
    makes: [...makes],
  };
}
