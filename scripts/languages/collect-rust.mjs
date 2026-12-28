// Finds the texts of the Rust core and the app shell that reach people: errors,
// findings, notes, alerts. It reads tokens, not the whole language: enough to
// see where a text goes and what is put into `format!`.
import { chain, message, textForm } from './shape.mjs';
import { isPhrase, isSentence, isWord, technical } from './words.mjs';

const ESCAPES = { n: '\n', t: '\t', r: '\r', 0: '\0', '\\': '\\', '"': '"', "'": "'" };
const unescape = (text) =>
  text.replace(
    /\\(?:u\{([\da-fA-F_]+)\}|x([\da-fA-F]{2})|\r?\n\s*|(.))/g,
    (all, wide, byte, one) =>
      wide || byte
        ? String.fromCodePoint(parseInt((wide ?? byte).replace(/_/g, ''), 16))
        : one
          ? (ESCAPES[one] ?? one)
          : '',
  );

const TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?:b|c|br|cr|r)?(#*)"|b?'(?:\\(?:u\{[^}]*\}|x..|.)|[^\\'\n])'|'[A-Za-z_]\w*|[A-Za-z_]\w*!?(?!=)|[A-Za-z_]\w*|\d[\w.]*|=>|==|!=|->|::|\.\.=?|&&|\|\||\s+|./gu;

/** Words, marks and texts: `{ kind: 'word' | 'mark' | 'text', text }`. */
export function tokens(code) {
  const out = [];
  TOKEN.lastIndex = 0;
  for (let found = TOKEN.exec(code); found; found = TOKEN.exec(code)) {
    const [text, hashes] = found;
    if (/^\s|^\/[/*]/.test(text)) continue;
    if (/^(?:b|c|br|cr|r)?#*"$/.test(text)) {
      const from = TOKEN.lastIndex;
      let to;
      if (text.includes('r')) {
        const close = `"${hashes}`;
        to = code.indexOf(close, from);
        out.push({ kind: 'text', text: code.slice(from, to) });
        TOKEN.lastIndex = to + close.length;
      } else {
        to = from;
        while (code[to] !== '"') to += code[to] === '\\' ? 2 : 1;
        out.push({ kind: 'text', text: unescape(code.slice(from, to)) });
        TOKEN.lastIndex = to + 1;
      }
    } else if (/^b?'/.test(text) && text.length > 1 && text.endsWith("'"))
      out.push({ kind: 'char', text });
    else out.push({ kind: /^[A-Za-z_\d]/.test(text) ? 'word' : 'mark', text });
  }
  return out;
}

const CLOSE = { '(': ')', '[': ']', '{': '}' };
/** For every opening bracket the place of its closing one. */
function pairs(list) {
  const to = new Map();
  const open = [];
  list.forEach((one, at) => {
    if (one.kind !== 'mark') return;
    if (CLOSE[one.text]) open.push(at);
    else if (/^[)\]}]$/.test(one.text)) to.set(open.pop(), at);
  });
  return to;
}

/** The parts between commas from `from` to `to`, as pairs of places. */
function listed(list, ends, from, to, comma = ',') {
  const out = [];
  let start = from;
  for (let at = from; at < to; at++) {
    if (ends.has(at)) at = ends.get(at);
    else if (list[at].kind === 'mark' && list[at].text === comma) {
      out.push([start, at]);
      start = at + 1;
    }
  }
  if (start < to) out.push([start, to]);
  return out;
}

const spelled = (list, from, to) =>
  list
    .slice(from, to)
    .map((one) => (one.kind === 'text' ? JSON.stringify(one.text) : one.text))
    .join(' ')
    .replace(/ ?(::|\.(?!\.)|[()[\]?!]) ?/g, '$1');

/** Calls whose text is a name, a command, a query or a word to look for. */
const QUIET =
  /^(?:contains(?:_key)?|starts_with|ends_with|strip_(?:prefix|suffix)|r?split\w*|trim_\w+|r?find|matches|replace\w*|eq\w*|get\w*|set_setting|args?|prepare\w*|execute\w*|query\w*|column|column_\w+|expect\w*|vars?|var_os|join|header\w*|env\w*|insert|remove|entry|is_\w+|has_\w+|with_extension|open|create|write_all|read\w*|parse\w*|from_str|bind|method|path|current_dir|program|spawn|which|sql|field|key|kind|pragma\w*|from_static|as_\w+|pointer|with_id|rename|alias|filter|position|any|all|count_of|table|start_element|tag|attribute|local_name|element|child|text_of|named|append|mime|content_type|emit\w*|listen|set)$/;
/** What something is made of or falls back to: a sentence there is for people. */
const HALF_QUIET = /^(?:new|unwrap_\w+|get_or_insert\w*)$/;
const QUIET_MACROS =
  /^(?:eprintln|println|eprint|print|panic|unreachable|todo|unimplemented|(?:debug_)?assert\w*|matches|include\w*|concat|env|option_env|stringify|cfg|params|regex|trace|debug|info|warn|error|log|select|compile_error)!$/;
const NEVER =
  /^(?:id|kind|type|key|name_of|command|program|args?|prompt|instructions?|script|cron|pattern|regex|url|path|icon|model|adapter|source|code|sql|schema|field|method|header|mime|extension|cli|tool|setting|slug|version|host|example|sample\w*|expected|status_code)$/;

/** `count(n, "file", "files")` gives the number and one of two words. */
const COUNTED = /^(?:count|counted|many|plural|times)$/;

/** Functions that give single words to people. */
const WORDS =
  /^(?:kind_name|seen|place_of|service_kind|suggested|folder_name|read_action|check_with_timeout|level_name|category_name|kind_label|words|called|name)$/;

/**
 * All texts of one file. `skip` has names of functions, constants and modules
 * whose texts are for an AI, a program or a test.
 */
export function collectRust(code, file, { found, left = () => {}, skip = [] }) {
  const list = tokens(code);
  const ends = pairs(list);
  /** Values that a function gave a name: `let s = if n == 1 { "" } else { "s" };` */
  const values = [];

  /** The forms of the expression between two places, or `null` for any other value. */
  function formsOf(from, to, scope) {
    while (from < to && list[from].text === '&') from++;
    while (from < to && list[from].text === '(' && ends.get(from) === to - 1) {
      from++;
      to--;
    }
    // `"text".to_string()`, `.into()`
    while (
      to - from > 4 &&
      list[to - 1].text === ')' &&
      list[to - 2].text === '(' &&
      /^(?:to_string|into|to_owned|clone|as_str)$/.test(list[to - 3].text) &&
      list[to - 4].text === '.'
    )
      to -= 4;
    const first = list[from];
    if (from >= to) return null;
    if (first.kind === 'text' && to === from + 1) return textForm(first.text);
    if (first.text === 'String' && list[from + 2]?.text === 'new' && to === from + 5)
      return textForm('');
    if (first.text === 'format!' && ends.get(from + 1) === to - 1)
      return written(from + 2, to - 1, scope);
    if (first.text === 'if') {
      let open = from + 1;
      while (open < to && list[open].text !== '{')
        open = ends.has(open) ? ends.get(open) + 1 : open + 1;
      const close = ends.get(open);
      if (close === undefined || list[close + 1]?.text !== 'else') return null;
      const yes = formsOf(open + 1, close, scope);
      const after = close + 2;
      const no =
        list[after].text === 'if'
          ? formsOf(after, to, scope)
          : ends.get(after) === to - 1
            ? formsOf(after + 1, to - 1, scope)
            : null;
      if (!yes || !no) return null;
      let ask = spelled(list, from + 1, open);
      let is = true;
      if (ask.includes(' != ')) {
        ask = ask.replace(' != ', ' == ');
        is = false;
      }
      return [...marked(yes, ask, is), ...marked(no, ask, !is)];
    }
    if (first.text === 'match') {
      let open = from + 1;
      while (open < to && list[open].text !== '{')
        open = ends.has(open) ? ends.get(open) + 1 : open + 1;
      if (ends.get(open) !== to - 1) return null;
      const ask = spelled(list, from + 1, open);
      const out = [];
      for (const [start, end] of listed(list, ends, open + 1, to - 1)) {
        let arrow = start;
        while (arrow < end && list[arrow].text !== '=>')
          arrow = ends.has(arrow) ? ends.get(arrow) + 1 : arrow + 1;
        let [a, b] = [arrow + 1, end];
        if (list[a]?.text === '{' && ends.get(a) === b - 1) [a, b] = [a + 1, b - 1];
        const one = formsOf(a, b, scope);
        if (!one) return null;
        out.push(...marked(one, ask, spelled(list, start, arrow)));
      }
      return out.length > 0 ? out : null;
    }
    if (first.kind === 'word' && to === from + 1) {
      const value = values.findLast(
        (one) => one.name === first.text && one.scope === scope && one.to < from,
      );
      return value ? value.forms : null;
    }
    return null;
  }
  const marked = (forms, ask, yes) =>
    forms
      .filter(({ when }) => !when.has(ask) || when.get(ask).yes === yes)
      .map((one) => ({ ...one, when: new Map([[ask, { yes }], ...one.when]) }));

  /** `format!` with what is put in. */
  function written(from, to, scope) {
    const [first, ...rest] = listed(list, ends, from, to);
    if (!first || list[first[0]].kind !== 'text' || first[1] !== first[0] + 1)
      return null;
    const named = new Map();
    const inOrder = [];
    for (const [a, b] of rest) {
      if (list[a + 1]?.text === '=' && list[a].kind === 'word')
        named.set(list[a].text, [a + 2, b]);
      else inOrder.push([a, b]);
    }
    let next = 0;
    const lists = [];
    const names = [];
    const text = list[first[0]].text;
    let at = 0;
    const add = (forms, name) => {
      lists.push(forms);
      names.push(name);
    };
    for (const one of text.matchAll(/\{\{|\}\}|\{([^{}]*)\}/g)) {
      add(textForm(text.slice(at, one.index)));
      at = one.index + one[0].length;
      if (one[1] === undefined) {
        add(textForm(one[0][0]));
        continue;
      }
      const [name] = one[1].split(':');
      let place;
      if (name === '') place = inOrder[next++];
      else if (/^\d+$/.test(name)) place = inOrder[Number(name)];
      else place = named.get(name);
      const own = { name: place ? spelled(list, ...place) : name };
      let forms = place ? formsOf(...place, scope) : null;
      if (!place && name !== '') {
        const value = values.findLast(
          (v) => v.name === name && v.scope === scope && v.to < from,
        );
        forms = value ? value.forms : null;
      }
      add(forms ?? [{ when: new Map(), parts: [own] }], own);
    }
    add(textForm(text.slice(at)));
    return chain(lists, (index) => names[index] ?? { name: '…' });
  }

  // --- Walk through the file ------------------------------------------------
  const scopes = [];
  const inside = (name) => scopes.some((one) => one.name === name);
  let quietUntil = -1;
  const done = new Set();

  /** The nearest call, macro or field around a place. */
  function about(at) {
    let deep = 0;
    for (let i = at - 1; i >= 0; i--) {
      const { kind, text } = list[i];
      if (kind !== 'mark') continue;
      if (/^[)\]}]$/.test(text)) deep++;
      else if (CLOSE[text]) {
        if (deep > 0) {
          deep--;
          continue;
        }
        const before = list[i - 1];
        if (text === '(' && before?.kind === 'word') {
          // `Some("…")`, `Err(…)` and `Ok(…)` say nothing about the text.
          if (/^(?:Some|Err|Ok|Box|String|Cow|Borrowed|Owned|from)$/.test(before.text))
            continue;
          return { how: before.text.endsWith('!') ? 'macro' : 'call', name: before.text };
        }
        if (text === '[' && before?.text === 'vec!') continue;
        if (text === '{') return { how: 'block', name: '' };
      } else if (
        text === ':' &&
        deep === 0 &&
        list[i - 1]?.kind === 'word' &&
        list[i + 1]?.text !== ':'
      ) {
        const before = list[i - 2]?.text;
        if (before === '{' || before === ',')
          return { how: 'field', name: list[i - 1].text };
      } else if ((text === ',' || text === ';') && deep === 0) {
        if (text === ';') return { how: 'block', name: '' };
        // Further out it can still be the argument of a call.
      }
    }
    return { how: 'block', name: '' };
  }

  function take(forms, where, from) {
    const texts = [];
    // `\d{2}` stands in patterns, never in a text for people.
    if (
      forms.some(({ parts }) =>
        parts.some((one) => typeof one === 'string' && /\{\d+\}/.test(one)),
      )
    )
      return;
    for (const { parts } of forms) {
      const made = message(parts);
      if (/\p{L}{2}/u.test(made.text)) texts.push(made);
    }
    if (texts.length === 0) return;
    const fits = ({ text }) => {
      if (technical(text)) return false;
      const half = where.how === 'call' && HALF_QUIET.test(where.name);
      if (where.how === 'call' && !half && QUIET.test(where.name)) return false;
      if (where.how === 'macro' && QUIET_MACROS.test(where.name)) return false;
      if (where.how === 'field' && NEVER.test(where.name)) return false;
      if (where.compared) return false;
      if (isSentence(text)) return true;
      if (half) return false;
      if (where.how === 'macro' && where.name === 'json!') return false;
      const small = isPhrase(text) && !/^[A-Z][A-Z_]+$/.test(scopes.at(-1)?.name ?? '');
      return (
        small || (isWord(text) && where.how !== 'call' && WORDS.test(scopes.at(-1)?.name))
      );
    };
    const skipped = skip.some((name) => inside(name) || name === where.name);
    const taken = !skipped && texts.some(fits);
    for (const one of texts) {
      if (taken && !technical(one.text))
        found(one.text, {
          where: where.name.replace('!', '') || scopes.at(-1)?.name || 'text',
          parts: one.args.map((arg) => arg.name),
          tags: [],
        });
      else if (!skipped) left(one.text, { ...where, inside: scopes.at(-1)?.name ?? '' });
    }
    void from;
  }

  for (let at = 0; at < list.length; at++) {
    while (scopes.length > 0 && at > scopes.at(-1).to) scopes.pop();
    const one = list[at];
    if (one.text === '#' && (list[at + 1]?.text === '[' || list[at + 2]?.text === '[')) {
      const open = list[at + 1].text === '[' ? at + 1 : at + 2;
      const close = ends.get(open);
      const inner = spelled(list, open + 1, close);
      // `#[error("…")]` is a message, `#[cfg(test)]` leaves out what follows.
      if (list[open + 1].text === 'error') {
        const forms = written(open + 3, close - 1, '');
        if (forms) take(forms, { how: 'field', name: 'error' }, at);
      } else if (/^cfg\((?:test|all\(test|any\(test\))/.test(inner)) {
        let next = close + 1;
        while (list[next].text === '#') next = ends.get(next + 1) + 1;
        while (list[next].text !== '{' && list[next].text !== ';')
          next = ends.has(next) ? ends.get(next) + 1 : next + 1;
        at = list[next].text === '{' ? ends.get(next) : next;
        continue;
      }
      at = close;
      continue;
    }
    if (
      one.kind === 'word' &&
      /^(?:fn|mod|impl|trait|const|static|enum|struct)$/.test(one.text)
    ) {
      const name = list[at + 1]?.kind === 'word' ? list[at + 1].text : '';
      let next = at + 1;
      const stop = /^(?:const|static)$/.test(one.text) ? ';' : '{';
      while (next < list.length && list[next].text !== stop && list[next].text !== ';')
        next =
          ends.has(next) && list[next].text !== '{'
            ? ends.get(next) + 1
            : ends.has(next) && stop === ';'
              ? ends.get(next) + 1
              : next + 1;
      if (next < list.length && name !== 'fn')
        scopes.push({ name, to: list[next].text === '{' ? ends.get(next) : next });
      continue;
    }
    const scope = scopes.at(-1)?.name ?? '';
    if (
      COUNTED.test(one.text) &&
      list[at + 1]?.text === '(' &&
      list[at - 1]?.text !== 'fn'
    ) {
      const close = ends.get(at + 1);
      const parts = listed(list, ends, at + 2, close);
      const words = parts
        .slice(1)
        .filter(([a, b]) => b === a + 1 && list[a].kind === 'text');
      if (words.length === 2 && parts.length === 3 && !skip.some(inside)) {
        for (const [a] of words) {
          found(`{0} ${list[a].text}`, {
            where: 'count',
            parts: [spelled(list, ...parts[0])],
            tags: [],
          });
          done.add(a);
        }
      }
      continue;
    }
    if (one.text === 'let') {
      const name = list[at + 1].text === 'mut' ? null : list[at + 1].text;
      let is = at + 2;
      while (is < at + 12 && list[is]?.text !== '=' && list[is]?.text !== ';') is++;
      if (name && list[is]?.text === '=') {
        let end = is + 1;
        while (end < list.length && list[end].text !== ';')
          end = ends.has(end) ? ends.get(end) + 1 : end + 1;
        const start = list[is + 1].text;
        const forms =
          start === 'if' || start === 'match' ? formsOf(is + 1, end, scope) : null;
        if (forms && forms.length <= 8) {
          values.push({ name, scope, to: end, forms });
          // A choice between whole texts is looked at below as well.
          const words = forms.some(({ parts }) =>
            isSentence(parts.map((one) => one.name ?? one).join('')),
          );
          if (!words) {
            at = end;
            continue;
          }
        }
      }
      continue;
    }
    if (at < quietUntil || done.has(at)) continue;
    if (
      (one.text === 'format!' || one.text === 'write!' || one.text === 'writeln!') &&
      list[at + 1]?.text === '('
    ) {
      const close = ends.get(at + 1);
      const skipFirst =
        one.text === 'format!' ? null : listed(list, ends, at + 2, close)[0];
      const from = skipFirst ? skipFirst[1] + 1 : at + 2;
      const forms = written(from, close, scope);
      if (forms) {
        const where = about(at);
        take(forms, where, at);
        done.add(from);
        // Texts that this one chooses from belong to it.
        for (const [a, b] of listed(list, ends, from + 2, close)) {
          const start = list[a + 1]?.text === '=' ? a + 2 : a;
          if (formsOf(start, b, scope)) for (let i = start; i < b; i++) done.add(i);
        }
      }
      continue;
    }
    if (one.kind === 'text') {
      const before = list[at - 1]?.text;
      const after = list[at + 1]?.text;
      const compared =
        before === '==' ||
        before === '!=' ||
        after === '==' ||
        after === '!=' ||
        after === '=>' ||
        after === '|' ||
        before === '|';
      take(
        textForm(one.text),
        {
          ...about(at),
          compared:
            compared &&
            !(before === '|' && list[at - 2]?.text !== '|' && after === ')') &&
            !(before === '|'),
        },
        at,
      );
    }
  }
}
