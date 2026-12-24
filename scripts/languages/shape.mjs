// How a text in the source becomes a message. A message is the English text
// with numbers for what changes: "Save {0} files in <1>{1}</1>." The build and
// the list of messages use the same functions, so that both always agree.
import ts from 'typescript';

const K = ts.SyntaxKind;
/** More forms than this, and a choice stays a part of its own. */
const MOST_FORMS = 16;

export const hasWord = (text) => /\p{L}/u.test(text);

export function parse(code, file) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
}

/** The expression without brackets and type words around it. */
export function bare(node) {
  let at = node;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isNonNullExpression(at)
  )
    at = at.expression;
  return at;
}

export const isPlus = (node) =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken;

const isText = (node) =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

/** Whether the expression itself puts a text together. */
export function buildsText(node) {
  const at = bare(node);
  if (isText(at) || ts.isTemplateExpression(at)) return true;
  if (isPlus(at)) return buildsText(at.left) || buildsText(at.right);
  return false;
}

/** The value of a constant that only chooses between fixed texts. */
function constant(name) {
  for (let at = name.parent; at; at = at.parent) {
    if (!ts.isBlock(at) && !ts.isSourceFile(at) && !ts.isCaseClause(at)) {
      if (
        ts.isFunctionLike(at) &&
        at.parameters.some((one) => named(one.name, name.text))
      )
        return null;
      continue;
    }
    for (const statement of at.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const one of statement.declarationList.declarations) {
        if (!named(one.name, name.text)) continue;
        const fixed = statement.declarationList.flags & ts.NodeFlags.Const;
        const value = one.initializer && bare(one.initializer);
        return fixed && value && ts.isConditionalExpression(value) && choosesWords(value)
          ? value
          : null;
      }
    }
  }
  return null;
}

function named(binding, text) {
  if (ts.isIdentifier(binding)) return binding.text === text;
  return binding.elements.some((one) => one.name !== undefined && named(one.name, text));
}

function choosesWords(node) {
  const at = bare(node);
  if (isText(at)) return true;
  return (
    ts.isConditionalExpression(at) &&
    choosesWords(at.whenTrue) &&
    choosesWords(at.whenFalse)
  );
}

/** `n !== 1` asks the same as `n === 1`, the other way round. */
export function question(node) {
  let at = bare(node);
  let yes = true;
  while (ts.isPrefixUnaryExpression(at) && at.operator === K.ExclamationToken) {
    yes = !yes;
    at = bare(at.operand);
  }
  const plain = (one) => one.getText().replace(/\s+/g, ' ');
  if (
    ts.isBinaryExpression(at) &&
    at.operatorToken.kind === K.ExclamationEqualsEqualsToken
  )
    return { ask: `${plain(at.left)} === ${plain(at.right)}`, yes: !yes };
  return { ask: plain(at), yes };
}

const none = new Map();
const joined = (left, right) => {
  const out = [];
  for (const a of left)
    for (const b of right) {
      if (
        [...b.when].some(
          ([ask, one]) => a.when.has(ask) && a.when.get(ask).yes !== one.yes,
        )
      )
        continue;
      out.push({
        when: new Map([...a.when, ...b.when]),
        parts: [...a.parts, ...b.parts],
      });
    }
  return out;
};

export const textForm = (text) => [{ when: none, parts: text === '' ? [] : [text] }];

/**
 * Lists of forms one after the other. With too many, the one with the most
 * forms comes in as a part instead: `single(index)` gives that part.
 */
export function chain(lists, single) {
  const all = [...lists];
  for (;;) {
    let out = textForm('');
    for (const one of all) {
      out = joined(out, one);
      if (out.length > MOST_FORMS * 4) break;
    }
    if (out.length <= MOST_FORMS) return out;
    const most = all.reduce(
      (best, one, at) => (one.length > all[best].length ? at : best),
      0,
    );
    all[most] = [{ when: none, parts: [single(most)] }];
  }
}

/** The forms of texts and expressions one after the other. */
const together = (items) =>
  chain(
    items.map((item) => (typeof item === 'string' ? textForm(item) : forms(item, true))),
    (at) => ({ node: items[at] }),
  );

/**
 * Every form that a text can take: `{ when, parts }`. A part is a fixed text or
 * `{ node }` for what comes in. A choice between words makes whole texts, so
 * that nobody has to translate half a word.
 */
export function forms(node, inside = false) {
  const at = bare(node);
  if (isText(at)) return textForm(at.text);
  if (inside && isNothing(at)) return textForm('');
  if (ts.isTemplateExpression(at))
    return together([
      at.head.text,
      ...at.templateSpans.flatMap((span) => [span.expression, span.literal.text]),
    ]);
  if (isPlus(at) && buildsText(at)) return together([at.left, at.right]);
  if (
    ts.isConditionalExpression(at) &&
    (choosesText(at.whenTrue) || choosesText(at.whenFalse))
  ) {
    const { ask, yes } = question(at.condition);
    const mark = (one, value) =>
      joined(
        [
          {
            when: new Map([[ask, { yes: value, node: at.condition, turned: !yes }]]),
            parts: [],
          },
        ],
        one,
      );
    return [
      ...mark(forms(at.whenTrue, true), yes),
      ...mark(forms(at.whenFalse, true), !yes),
    ];
  }
  if (inside && ts.isIdentifier(at)) {
    const value = constant(at);
    if (value) return forms(value, true);
  }
  // `String(count)` is only there for the type checker.
  if (
    ts.isCallExpression(at) &&
    ts.isIdentifier(at.expression) &&
    at.expression.text === 'String' &&
    at.arguments.length === 1
  )
    return [{ when: none, parts: [{ node: at.arguments[0], number: true }] }];
  return [{ when: none, parts: [{ node: at }] }];
}

const isNothing = (node) =>
  node.kind === K.NullKeyword ||
  node.kind === K.FalseKeyword ||
  (ts.isIdentifier(node) && node.text === 'undefined');

/** A branch that is a text, also through another choice. */
function choosesText(node) {
  const at = bare(node);
  if (buildsText(at)) return true;
  return (
    ts.isConditionalExpression(at) &&
    (choosesText(at.whenTrue) || choosesText(at.whenFalse))
  );
}

const OPENS = /[“‘„«"'`]\s?$/;
const CLOSES = /^\s?[”’“»"'`]/;

/** Signs at the ends are no part of a message: `✓ Saved` is `Saved`. The app does the same. */
export const BEFORE = /^(?:[\s·•→←↑↓✓✗×▸▾▶✦⧉⤢]|\+ )*/;
export const AFTER = /[\s·•→←↑↓✓✗×▸▾▶✦⧉⤢]*$/;

/**
 * The message of one form, with what belongs in its numbers. Two parts that
 * touch are one number. `quoted` says that a part stands in quotes, where the
 * app puts names that people gave.
 */
export function message(parts) {
  let text = '';
  const args = [];
  const tags = [];
  const open = [];
  parts.forEach((part, index) => {
    if (typeof part === 'string') {
      if (/\{\d+\}|<\/?\d+\/?>/.test(part))
        throw new Error(`This text looks like a number of a message: ${part}`);
      text += part;
    } else if (part.open) {
      tags.push(part.open);
      open.push(tags.length);
      text += `<${tags.length}>`;
    } else if (part.close) text += `</${open.pop()}>`;
    else if (part.empty) {
      tags.push(part.empty);
      text += `<${tags.length}/>`;
    } else {
      const before = parts[index - 1];
      const after = parts[index + 1];
      const quoted =
        typeof before === 'string' &&
        typeof after === 'string' &&
        OPENS.test(before) &&
        CLOSES.test(after);
      text += `{${args.length}}`;
      args.push({ ...part, quoted });
    }
  });
  const start = BEFORE.exec(text)[0];
  const end = text.length > start.length ? AFTER.exec(text)[0] : '';
  return {
    text: text.slice(start.length, text.length - end.length),
    start,
    end,
    args,
    tags,
  };
}

/** The fixed words of a message, without its numbers and tags. */
export const wordsOf = (text) => text.replace(/\{\d+\}|<\/?\d+\/?>/g, ' ');
