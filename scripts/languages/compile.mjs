// Turns the texts of a component into calls of the small runtime in
// `src/lib/language.ts`. The source stays plain English:
//
//   <p>Save {n} files in <strong>{name}</strong>.</p>
//   <p>{t("Save {0} files in <1>{1}</1>.", [n, name], [(c) => <strong>{c}</strong>])}</p>
//
// Only what React writes into the page is translated. Texts that travel as
// values stay English until then, and `shown()` looks them up there.
import ts from 'typescript';
import {
  bare,
  buildsText,
  chain,
  forms,
  hasWord,
  isPlus,
  message,
  parse,
  question,
  textForm,
} from './shape.mjs';
import { technical } from './words.mjs';

const K = ts.SyntaxKind;

/** Attributes that people read or hear. */
export const READ_ATTRIBUTES = new Set([
  'title',
  'placeholder',
  'alt',
  'label',
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'aria-placeholder',
]);
/** Parts of a sentence, such as a bold word. */
const INLINE = new Set(
  'a abbr b bdi bdo br cite code del dfn em i ins kbd mark q s samp small span strong sub sup time u var wbr'.split(
    ' ',
  ),
);
/** These can stand in the middle of a sentence, but are no part of it at its ends. */
const BETWEEN = new Set(
  'button img input label meter output progress select svg'.split(' '),
);
/** What stands here is code or a value, never words of the app. */
const FIELDS = new Set(['input', 'textarea', 'select']);
const TECHNICAL = new Set(['code', 'pre', 'kbd', 'samp', 'style', 'script']);

/**
 * Names of properties that hold what a person, a file or another program gave.
 * They are shown as they are, also when they equal a word of the app.
 */
const GIVEN =
  /^(?:(?:own|user|file|folder|repo|branch|node|step|workflow|channel|model|tool|server|profile|agent|service|key|project|host)?Names?|name|paths?|\w*Path|folder|dir|\w*Dir|file|url|\w*Url|address|host|email|query|goal|task|branch|subject|from|to|version|id|\w*Id|nameOf|\w*NameOf|workflowName|runWorkflowName|stepLabel|rowLabel|labelOf|titleOf|stepName|profileName|code|command|output|input|value|answer|default|draft|excerpt|cron)$/;
/** Lists of such names, shown with `join`. */
const GIVEN_LISTS =
  /^(?:\w*[nN]ames|users|hosts|columns|running|waiting|nodes|steps|contacts|who|where|workflows|affected|skills|plugins|instructions|files|folders|published|mayPublish|publishes|to|sources|args|options)$/;
/** What these return is a number, a date or a name in the right language already. */
const READY =
  /^(?:toLocale\w*|format(?:Time|Date|Number|Count|Compact|Bytes)?|toFixed|String|Number|size|length|count|index|t|shown|own)$/;

const quote = (text) => JSON.stringify(text).replace(/[\u007f-\uffff]/g, (c) => c);

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  hellip: '…',
  middot: '·',
  mdash: '—',
  ndash: '–',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  times: '×',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  bull: '•',
  copy: '©',
  check: '✓',
  shy: '\u00ad',
};
function decode(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, name) => {
    if (name[0] !== '#') {
      if (ENTITIES[name] === undefined)
        throw new Error(`Write the character instead of ${all}`);
      return ENTITIES[name];
    }
    const hex = name[1].toLowerCase() === 'x';
    return String.fromCodePoint(parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10));
  });
}
/** The text that JSX keeps: lines are trimmed and joined with one space. */
function jsxText(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  return decode(
    lines
      .map((line, at) => {
        let out = line.replace(/\t/g, ' ');
        if (at > 0) out = out.replace(/^ +/, '');
        if (at < lines.length - 1) out = out.replace(/ +$/, '');
        return out;
      })
      .filter((line) => line !== '')
      .join(' '),
  );
}

/** Whether an expression gives elements, not a text. */
function givesElements(node) {
  const at = bare(node);
  if (ts.isJsxElement(at) || ts.isJsxSelfClosingElement(at) || ts.isJsxFragment(at))
    return true;
  if (ts.isConditionalExpression(at))
    return givesElements(at.whenTrue) || givesElements(at.whenFalse);
  if (ts.isBinaryExpression(at) && !isPlus(at)) return givesElements(at.right);
  if (ts.isCallExpression(at)) {
    let found = false;
    const look = (one) => {
      if (found) return;
      if (
        ts.isJsxElement(one) ||
        ts.isJsxSelfClosingElement(one) ||
        ts.isJsxFragment(one)
      )
        found = true;
      else ts.forEachChild(one, look);
    };
    at.arguments.forEach(look);
    return found;
  }
  return false;
}

/** The last name of an expression: `workflow.name` is `name`, `label()` is `label`. */
export function lastName(node) {
  const at = bare(node);
  if (ts.isIdentifier(at)) return at.text;
  if (ts.isPropertyAccessExpression(at)) return at.name.text;
  if (ts.isCallExpression(at)) return lastName(at.expression);
  return '';
}

/**
 * Whether an expression needs no look-up. Everything else that can be a text
 * goes through `shown()`.
 */
function settled(node) {
  const at = bare(node);
  switch (at.kind) {
    case K.NumericLiteral:
    case K.NullKeyword:
    case K.TrueKeyword:
    case K.FalseKeyword:
    case K.PrefixUnaryExpression:
      return true;
    default:
  }
  if (ts.isBinaryExpression(at))
    return ![
      K.PlusToken,
      K.BarBarToken,
      K.QuestionQuestionToken,
      K.AmpersandAmpersandToken,
    ].includes(at.operatorToken.kind);
  if (ts.isIdentifier(at) && at.text === 'undefined') return true;
  const name = lastName(at);
  if (name === 'children') return true;
  if (name === 'join' && ts.isCallExpression(at)) {
    let list = bare(at.expression.expression);
    // `files.slice(0, 5).join(', ')`, `today.map(nameOf).join(', ')`
    if (ts.isCallExpression(list)) {
      if (['map', 'slice'].includes(lastName(list)) && list.arguments.length > 0) {
        if (settled(list.arguments[0]) && lastName(list) === 'map') return true;
        list = bare(list.expression.expression);
      } else return false;
    }
    return GIVEN_LISTS.test(lastName(list));
  }
  if (ts.isCallExpression(at))
    return (
      READY.test(name) ||
      (GIVEN.test(name) &&
        /(?:name|label|title)of$|(?:workflow|step|row)(?:name|label)$/i.test(name))
    );
  // The name of a step, not the label of a setting.
  if (name === 'label' && ts.isPropertyAccessExpression(at))
    return /^(?:node|step|n|target|source|entry|failed|one\.node)$/.test(
      lastName(at.expression),
    );
  if (name === 'name' && ts.isPropertyAccessExpression(at) && ofTheApp(at.expression))
    return false;
  return GIVEN.test(name) || (ts.isPropertyAccessExpression(at) && READY.test(name));
}

/** `KINDS[kind].name`, `deed.name`: a list in the source, so the app gave the name. */
function ofTheApp(node) {
  const at = bare(node);
  if (/^(?:deed|kind|preset|setup)$/.test(lastName(at))) return true;
  return (
    ts.isElementAccessExpression(at) &&
    ts.isIdentifier(at.expression) &&
    /^[A-Z][A-Z\d_]+$/.test(at.expression.text)
  );
}

/**
 * Compile one file. `found(message, about)` gets every message with where it
 * stands; `asked(expression, about)` every value that is looked up while the
 * app runs. The result has as many lines as the source.
 */
export function compile(code, file, { runtime, found = () => {}, asked = () => {} }) {
  const source = parse(code, file);
  const used = new Set();
  const fromPackages = new Set();
  for (const one of source.statements)
    if (ts.isImportDeclaration(one) && !one.moduleSpecifier.text.startsWith('.')) {
      const clause = one.importClause;
      if (clause?.name) fromPackages.add(clause.name.text);
      const names = clause?.namedBindings;
      if (names && ts.isNamedImports(names))
        names.elements.forEach((e) => fromPackages.add(e.name.text));
    }

  const slice = (start, end, edits) => {
    let out = '';
    let at = start;
    for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
      out += code.slice(at, edit.start) + edit.text;
      at = edit.end;
    }
    return out + code.slice(at, end);
  };
  const codeOf = (node, edits) => slice(node.getStart(source), node.getEnd(), edits);
  /** Replace a range and keep its number of lines, so that errors name the right one. */
  const replace = (start, end, text) => {
    const lines = (one) => one.split('\n').length - 1;
    const missing = lines(code.slice(start, end)) - lines(text);
    const close = text.endsWith('}') ? '}' : '';
    const body = close ? text.slice(0, -1) : text;
    return { start, end, text: body + '\n'.repeat(Math.max(0, missing)) + close };
  };

  /** Everything below a node that is no text by itself. */
  function walk(node, here) {
    if (
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node)
    )
      return element(node, here);
    const edits = [];
    ts.forEachChild(node, (child) => {
      edits.push(...walk(child, here));
    });
    return edits;
  }

  const tagOf = (node) => (ts.isJsxElement(node) ? node.openingElement : node);
  const nameOf = (node) =>
    ts.isJsxFragment(node) ? '' : tagOf(node).tagName.getText(source);
  const isPage = (name) => /^[a-z]/.test(name) || fromPackages.has(name.split('.')[0]);

  /** What the element says about the texts in it. */
  function within(node, here) {
    if (ts.isJsxFragment(node)) return here;
    const next = { ...here, where: nameOf(node) };
    for (const one of tagOf(node).attributes.properties) {
      if (!ts.isJsxAttribute(one)) continue;
      const name = one.name.getText(source);
      const value =
        one.initializer && ts.isStringLiteral(one.initializer) && one.initializer.text;
      if (name === 'dir' && value === 'auto') next.given = true;
      if (name === 'translate' && value === 'no') next.off = true;
      if (name === 'translate' && value === 'yes')
        return { ...next, given: false, off: false };
    }
    if (TECHNICAL.has(next.where)) next.off = true;
    // What stands in `bdi` came from a person or from another program.
    if (next.where === 'textarea' || next.where === 'bdi') next.given = true;
    return next;
  }

  function element(node, here) {
    const inside = within(node, here);
    // Code stays as it is. What its box is called is a word of the app.
    if (!here.off && ts.isJsxElement(node) && TECHNICAL.has(inside.where))
      return attributes(node.openingElement, { ...inside, off: false, given: true });
    if (inside.off) return [];
    if (ts.isJsxSelfClosingElement(node)) return attributes(node, inside);
    if (ts.isJsxFragment(node)) return children(node.children, inside);
    return [
      ...attributes(node.openingElement, inside),
      ...children(node.children, inside),
    ];
  }

  function attributes(tag, inside) {
    const page = isPage(tag.tagName.getText(source));
    const edits = [];
    for (const one of tag.attributes.properties) {
      if (ts.isJsxSpreadAttribute(one)) {
        const below = walk(one.expression, inside);
        if (!page || inside.given) edits.push(...below);
        else {
          used.add('shownProps');
          edits.push(
            replace(
              one.getStart(source),
              one.getEnd(),
              `{...__shownProps(${codeOf(one.expression, below)})}`,
            ),
          );
        }
        continue;
      }
      if (!one.initializer) continue;
      const name = one.name.getText(source);
      const reads = page && READ_ATTRIBUTES.has(name);
      const value = one.initializer;
      // The app names its fields, also those with the words of a person in them.
      const names = FIELDS.has(inside.where) && /^(?:aria-label|placeholder)$/.test(name);
      const here = { ...inside, where: name, given: inside.given && !names };
      if (ts.isJsxExpression(value)) {
        if (!value.expression) continue;
        if (reads) edits.push(...shownEdits(value.expression, here));
        else edits.push(...walk(value.expression, inside));
      } else if (reads && ts.isStringLiteral(value) && hasWord(value.text))
        edits.push(
          replace(
            value.getStart(source),
            value.getEnd(),
            `{${fixed(decode(value.text), here)}}`,
          ),
        );
    }
    return edits;
  }

  /** The call for a text without parts. */
  function fixed(text, here) {
    return call(message([text]), here);
  }
  function call({ text, start, end, args, tags }, here) {
    if (!hasWord(text.replace(/\{\d+\}|<\/?\d+\/?>/g, ''))) {
      // Nothing to translate: only the parts, one after the other.
      if (tags.length > 0) throw new Error('A text without words has no tags');
      const parts = (start + text + end).split(/\{(\d+)\}/);
      return `\`${parts.map((part, at) => (at % 2 ? `\${${args[Number(part)].code}}` : part.replace(/[`\\$]/g, '\\$&'))).join('')}\``;
    }
    if (!technical(text))
      found(text, {
        where: here.where,
        parts: args.map((one) => one.from),
        tags: tags.map((one) => one.name),
      });
    used.add('t');
    const list = [quote(start + text + end)];
    if (args.length > 0 || tags.length > 0)
      list.push(`[${args.map((one) => one.code).join(', ')}]`);
    if (tags.length > 0) list.push(`[${tags.map((one) => one.code).join(', ')}]`);
    return `__t(${list.join(', ')})`;
  }

  /** The code for a list of forms: a choice for each question in them. */
  function choose(list, here) {
    const first = list.find((one) => one.when.size > 0);
    if (!first) return call(filled(list[0].parts, here), here);
    const [ask, about] = [...first.when][0];
    const side = (yes) =>
      list
        .filter((one) => !one.when.has(ask) || one.when.get(ask).yes === yes)
        .map((one) => ({
          ...one,
          when: new Map([...one.when].filter(([key]) => key !== ask)),
        }));
    const [yes, no] = about.turned ? [false, true] : [true, false];
    const condition = oneLine(codeOf(about.node, walk(about.node, here)));
    return `((${condition}) ? ${choose(side(yes), here)} : ${choose(side(no), here)})`;
  }

  /** A part can come in more than one form, so it takes one line where it can. */
  const oneLine = (text) =>
    text.includes('\n') && !/`|\/[/*]/.test(text) ? text.replace(/\s*\n\s*/g, ' ') : text;

  /** The message of a form, with the code of its parts. */
  function filled(parts, here) {
    const made = message(parts);
    for (const arg of made.args) {
      const inside = arg.here ?? here;
      const isTag = ts.isJsxElement(arg.node) || ts.isJsxSelfClosingElement(arg.node);
      const own = isTag && arg.node.getText(source).replace(/\s+/g, ' ');
      arg.from = isTag
        ? TECHNICAL.has(nameOf(arg.node)) && own.length < 60
          ? own
          : `<${nameOf(arg.node)}>`
        : arg.node.getText(source).replace(/\s+/g, ' ');
      arg.code = oneLine(
        arg.element || arg.number
          ? codeOf(arg.node, walk(arg.node, inside))
          : shownCode(arg.node, arg.quoted ? { ...inside, given: true } : inside),
      );
    }
    return made;
  }

  /** The code of an expression that people read. */
  function shownCode(node, here) {
    return codeOf(node, shownEdits(node, here));
  }
  function shownEdits(node, here) {
    if (here.off) return [];
    if (node !== bare(node)) return shownEdits(bare(node), here);
    if (
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node)
    )
      return element(node, here);
    if (buildsText(node)) {
      const list = forms(node);
      const words = list.some(({ parts }) =>
        parts.some((one) => typeof one === 'string' && hasWord(one)),
      );
      // A text without words can still hold parts that have some.
      if (
        !words &&
        list.length === 1 &&
        list[0].parts.every((one) => typeof one === 'string')
      )
        return [];
      return [replace(node.getStart(source), node.getEnd(), choose(list, here))];
    }
    if (ts.isConditionalExpression(node))
      return [
        ...walk(node.condition, here),
        ...shownEdits(node.whenTrue, here),
        ...shownEdits(node.whenFalse, here),
      ];
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if (kind === K.AmpersandAmpersandToken)
        return [...walk(node.left, here), ...shownEdits(node.right, here)];
      if (kind === K.BarBarToken || kind === K.QuestionQuestionToken)
        return [...shownEdits(node.left, here), ...shownEdits(node.right, here)];
    }
    const below = walk(node, here);
    if (givesElements(node) || settled(node)) return below;
    if (here.given) return below;
    asked(node, here);
    used.add('shown');
    return [
      replace(node.getStart(source), node.getEnd(), `__shown(${codeOf(node, below)})`),
    ];
  }

  /** The children of an element, as items that can form a sentence. */
  function itemsOf(nodes, here) {
    const items = [];
    for (const node of nodes) {
      if (ts.isJsxText(node)) {
        const text = jsxText(node.text);
        if (text !== '') items.push({ kind: 'text', text, node });
      } else if (ts.isJsxExpression(node)) {
        const value = node.expression && bare(node.expression);
        if (!value) continue;
        if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))
          items.push({ kind: 'text', text: value.text, node });
        else if (givesElements(value)) items.push({ kind: 'part', node, value });
        else items.push({ kind: 'value', node, value });
      } else {
        const name = nameOf(node);
        const below = within(node, here);
        const own = ts.isJsxElement(node) ? itemsOf(node.children, below) : [];
        const sentence = own.length > 0 && own.every((one) => one.kind !== 'block');
        if (below.off) items.push({ kind: 'part', node, value: node });
        else if (INLINE.has(name) && (sentence || own.length === 0))
          items.push({ kind: 'inline', node, name, items: own, here: below });
        else if (/^[a-z]/.test(name) && !BETWEEN.has(name) && !INLINE.has(name))
          items.push({ kind: 'block', node, value: node });
        else if (
          sentence &&
          wordy(own) &&
          name !== '' &&
          name !== 'svg' &&
          name !== 'select'
        )
          // A link or button of our own: a tag inside a sentence, else on its own.
          items.push({ kind: 'part', node, value: node, name, items: own, here: below });
        else items.push({ kind: 'part', node, value: node });
      }
    }
    return items;
  }
  const wordy = (items) =>
    items.some(
      (one) =>
        (one.kind === 'text' && hasWord(one.text)) ||
        one.kind === 'value' ||
        (one.items && wordy(one.items)),
    );
  /** The character at the end of an item: 'x' for a value, '' for nothing. */
  const edge = (item, last) => {
    if (item.kind === 'text') return last ? item.text.at(-1) : item.text[0];
    if (item.kind === 'value') return 'x';
    if (item.kind === 'inline' && item.items.length > 0)
      return edge(last ? item.items.at(-1) : item.items[0], last);
    return '';
  };
  const solid = (item) => item.kind === 'text' || item.kind === 'value';
  /** Whether two neighbours can belong to one sentence. */
  function connected(left, right) {
    if (left.kind === 'block' || right.kind === 'block') return false;
    if (solid(left) && solid(right)) return true;
    const [a, b] = [edge(left, true), edge(right, false)];
    if (a === '' || b === '') return true;
    if (/\s/.test(a) || /\s/.test(b)) return true;
    // Without a space, two words are two texts next to each other.
    return !(/[\p{L}\d]/u.test(a) && /[\p{L}\d]/u.test(b));
  }
  const blank = (item) =>
    item.kind === 'part' ||
    item.kind === 'block' ||
    (item.kind === 'text' && item.text.trim() === '') ||
    (item.kind === 'inline' && !wordy(item.items));

  function children(nodes, here) {
    const items = itemsOf(nodes, here);
    const edits = [];
    let run = [];
    const flush = () => {
      edits.push(...sentence(run, here));
      run = [];
    };
    for (const item of items) {
      if (run.length > 0 && !connected(run.at(-1), item)) flush();
      run.push(item);
    }
    flush();
    return edits;
  }

  function alone(item, here) {
    if (item.kind === 'text') {
      if (!hasWord(item.text)) return [];
      const range = [item.node.getFullStart(), item.node.getEnd()];
      return [replace(...range, `{${fixed(item.text, here)}}`)];
    }
    if (item.kind === 'value') return shownEdits(item.value, here);
    if (ts.isJsxExpression(item.node)) return shownEdits(item.value, here);
    return element(item.node, here);
  }

  function sentence(run, here) {
    let from = 0;
    let to = run.length;
    const edits = [];
    while (from < to && blank(run[from])) edits.push(...alone(run[from++], here));
    while (to > from && blank(run[to - 1])) edits.push(...alone(run[--to], here));
    const items = run.slice(from, to);
    const words = items.some((one) => one.kind === 'text' && hasWord(one.text));
    if (!words || items.length === 1) {
      // A value next to a text that belongs to it is one message, all others are alone.
      for (const item of items) edits.push(...alone(item, here));
      return edits;
    }
    const list = formsOf(items, here);
    const start = items[0].node.getFullStart();
    const end = items.at(-1).node.getEnd();
    edits.push(replace(start, end, `{${choose(list, here)}}`));
    return edits;
  }

  function formsOf(items, here) {
    const flat = [];
    const add = (list, inside) => {
      for (const item of list) {
        if (item.kind === 'text') flat.push(item.text);
        else if (item.kind === 'value') flat.push({ value: item.value, here: inside });
        else if (item.items && item.items.length > 0) {
          const tag = item.node.openingElement;
          const name = nameOf(item.node);
          const code = `(__c) => ${codeOf(tag, attributes(tag, item.here))}{__c}${item.node.closingElement.getText(source)}`;
          flat.push({ part: { open: { name, code } } });
          add(item.items, item.here);
          flat.push({ part: { close: true } });
        } else if (item.kind === 'inline') {
          const name = nameOf(item.node);
          flat.push({
            part: {
              empty: {
                name,
                code: `() => ${codeOf(item.node, element(item.node, inside))}`,
              },
            },
          });
        } else flat.push({ part: { node: item.value, element: true, here: inside } });
      }
    };
    add(items, here);
    const lists = flat.map((one) => {
      if (typeof one === 'string') return textForm(one);
      if (one.part) return [{ when: new Map(), parts: [one.part] }];
      const value = bare(one.value);
      const place = (list) =>
        list.map((form) => ({ ...form, parts: placed(form.parts, one.here) }));
      const and =
        ts.isBinaryExpression(value) &&
        value.operatorToken.kind === K.AmpersandAmpersandToken &&
        buildsText(value.right);
      if (!and) return place(forms(value, true));
      const { ask, yes } = question(value.left);
      const when = (is) => new Map([[ask, { yes: is, node: value.left, turned: !yes }]]);
      return [
        ...place(forms(value.right)).map((form) => ({
          ...form,
          when: new Map([...when(yes), ...form.when]),
        })),
        { when: when(!yes), parts: [] },
      ];
    });
    return chain(lists, (at) => ({ node: flat[at].value, here: flat[at].here }));
  }
  const placed = (parts, here) =>
    parts.map((part) =>
      typeof part === 'string' ? part : { ...part, here: part.here ?? here },
    );

  const start = { given: false, off: false, where: '' };
  const edits = walk(source, start);
  if (edits.length === 0) return null;
  const names = [...used].map((name) => `${name} as __${name}`).join(', ');
  const head = names === '' ? '' : `import { ${names} } from ${quote(runtime)};`;
  // On the first line, so that all others stay where they are.
  return head + slice(0, code.length, edits);
}
