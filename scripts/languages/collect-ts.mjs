// Finds the texts in `src` that people can see, also those that travel as
// values: labels in a list, messages of `confirmDialog`, errors.
import ts from 'typescript';
import { compile, READ_ATTRIBUTES } from './compile.mjs';
import { bare, buildsText, forms, message, parse } from './shape.mjs';
import { isCode, isPhrase, isSentence, isWord, technical } from './words.mjs';

const K = ts.SyntaxKind;

/** Properties and attributes that never hold a text for people. */
const NEVER =
  /^(?:className|class|id|\w*Id|key|kind|type|variant|icon|src|href|url|\w*Url|command|args?|cmd|argv|program|prompt|promptTemplate|instructions?|systemPrompt|script|body(?:Template)?|pattern|expression|regex|selector|viewBox|d|path|style|display|color|accent|width|height|transform|role|scope|inputMode|autoComplete|rel|target|method|accept|format|adapter|cron|timezone|env|keywords?|data-\w+|aria-(?:live|current|controls|labelledby|describedby|haspopup|keyshortcuts)|input|output|expected|goal|sampleText|answer|given|before|after|html|markdown|json|jq|sql|source|code)$/;
/** Properties and attributes that always do. */
const ALWAYS =
  /^(?:\w*[lL]abel|\w*[tT]itle|\w*[hH]int|\w*[hH]elp|\w*[tT]ext|\w*[mM]essage|\w*[nN]ote|description|summary|name|word|words|what|why|about|does|blurb|bestFor|problem|error|placeholder|confirm|cancel|heading|detail|advice|allows|needs|empty|group|question|header|shown|says|reason|start|again|use|short|long|one|many|how|purpose|explanation|unit|tone|fix|risk|yes|no|more|caption)$/;
/** Functions whose texts are ids, code or parts of other programs. */
const QUIET =
  /^(?:querySelector(?:All)?|getElementById|closest|matches|includes|startsWith|endsWith|indexOf|lastIndexOf|split|join|replace(?:All)?|test|exec|match(?:All)?|invoke|call|addEventListener|removeEventListener|dispatchEvent|Event|CustomEvent|RegExp|getItem|setItem|removeItem|readLocal|writeLocal|scopeStorage|getAttribute|setAttribute|removeAttribute|toggle|createElement|getSetting|setSetting|log|warn|debug|info|localeCompare|import|Set|has|get|delete|toLocale\w*|DateTimeFormat|NumberFormat|supportedValuesOf|append|fetch|URL|URLSearchParams|Blob|TextDecoder|listen|useState|parse|padStart|padEnd|concat|slice|trim|stringify)$/;

/** Functions that show or say the word they get. */
const SAYS =
  /^(?:set\w*(?:Message|Error|Note|Notice|Msg)|on\w*Message|field\w*|text|link|press|limitHint|keyField|say|tell|answer)$/;

/** Where a text goes: its property, attribute, variable or function. */
function place(node) {
  let at = node;
  let listed = false;
  for (;;) {
    const up = at.parent;
    // `['a', 'b'].join(' · ')` and `text.trim()` give the same text on.
    if (
      ts.isPropertyAccessExpression(up) &&
      ts.isCallExpression(up.parent) &&
      /^(?:filter|join|map|flatMap|trim|concat|slice|find|at)$/.test(up.name.text)
    ) {
      listed ||= /^(?:map|flatMap)$/.test(up.name.text);
      at = up.parent;
      continue;
    }
    const passes =
      ts.isParenthesizedExpression(up) ||
      ts.isAsExpression(up) ||
      ts.isSatisfiesExpression(up) ||
      ts.isSpreadElement(up) ||
      ts.isArrayLiteralExpression(up) ||
      (ts.isConditionalExpression(up) && up.condition !== at) ||
      (ts.isBinaryExpression(up) &&
        ([K.BarBarToken, K.QuestionQuestionToken].includes(up.operatorToken.kind) ||
          (up.operatorToken.kind === K.AmpersandAmpersandToken && up.right === at)));
    if (!passes) return { at, up, listed };
    at = up;
  }
}

const nameText = (name) =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name)
    ? name.text
    : name.getText();

function about(node) {
  const { at, up, listed } = place(node);
  // `{[['a', 'Text'], ['b', 'Other text']].map(…)}`: the page shows what the
  // function makes of it, so the texts travel as values.
  if (listed && ts.isJsxExpression(up)) return { how: 'variable', name: 'list' };
  // `Held back. ${why ?? 'It waits for its turn.'}`: it goes where the whole goes.
  if (ts.isTemplateSpan(up)) {
    const whole = about(up.parent);
    return whole.how === 'page' ? { how: 'variable', name: 'part' } : whole;
  }
  if (ts.isJsxExpression(up) || ts.isJsxAttribute(up)) {
    const attribute = ts.isJsxAttribute(up) ? up : up.parent;
    if (!ts.isJsxAttribute(attribute)) return { how: 'page', name: '' };
    const name = attribute.name.getText();
    const tag = attribute.parent.parent.tagName.getText();
    if (READ_ATTRIBUTES.has(name) && /^[a-z]/.test(tag)) return { how: 'page', name };
    return { how: 'attribute', name };
  }
  if (ts.isPropertyAssignment(up) || ts.isPropertyDeclaration(up)) {
    if (up.name === at) return { how: 'never', name: 'name' };
    return { how: 'property', name: nameText(up.name) };
  }
  if (ts.isVariableDeclaration(up)) return { how: 'variable', name: nameText(up.name) };
  if (ts.isReturnStatement(up) || ts.isArrowFunction(up))
    return { how: 'return', name: '' };
  if (ts.isCallExpression(up) || ts.isNewExpression(up)) {
    if (up.expression === at) return { how: 'never', name: '' };
    const called = up.expression;
    const name = ts.isPropertyAccessExpression(called)
      ? called.name.text
      : called.getText();
    return { how: 'call', name };
  }
  if (ts.isBinaryExpression(up)) {
    if (up.operatorToken.kind === K.EqualsToken && up.right === at)
      return {
        how: 'variable',
        name: ts.isPropertyAccessExpression(up.left)
          ? up.left.name.text
          : up.left.getText(),
      };
    if (up.operatorToken.kind === K.PlusEqualsToken)
      return { how: 'variable', name: up.left.getText() };
    return { how: 'never', name: '' };
  }
  if (ts.isBindingElement(up) || ts.isParameter(up))
    return { how: 'variable', name: up.name.getText() };
  return { how: 'never', name: '' };
}

/** The functions, classes and constants around a text, from the inside out. */
function around(node) {
  const out = [];
  for (let at = node.parent; at; at = at.parent) {
    const name = at.name;
    if (
      name &&
      (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name))
    )
      out.push(name.text);
  }
  return out;
}

/**
 * What an expression that is shown is called: the function, the table of words
 * or the variable that gives it. Their texts are for people, also single words.
 */
export function shownBy(node) {
  const at = bare(node);
  if (ts.isCallExpression(at)) {
    if (ts.isPropertyAccessExpression(at.expression))
      return shownBy(at.expression.expression);
    return ts.isIdentifier(at.expression) ? at.expression.text : '';
  }
  if (ts.isElementAccessExpression(at)) return shownBy(at.expression);
  if (ts.isIdentifier(at)) return at.text;
  return '';
}

/** Functions such as `many(n, 'example')`: the number and one of two words. */
const COUNTED = new Set(['many', 'times', 'plural', 'counted', 'count']);
const isText = (node) =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

/**
 * All texts of one file. `found(text, about)` gets the messages, `left(text,
 * about)` what was not taken, for the report. `shows` has the names that
 * `shownBy` gave for this file, `everywhere` those of all files.
 */
export function collectTs(code, file, options) {
  const {
    found,
    left = () => {},
    skip = [],
    names = [],
    shows = new Set(),
    everywhere = new Set(),
  } = options;
  if (file.endsWith('.tsx')) compile(code, file, { runtime: '', found });
  const source = parse(code, file);

  const take = (list, where) => {
    for (const { parts } of list) {
      const made = message(parts);
      if (technical(made.text)) continue;
      found(made.text, {
        where: where.name || where.how,
        parts: made.args.map((one) => one.node.getText(source).replace(/\s+/g, ' ')),
        tags: [],
      });
    }
  };

  const fits = (text, where, inside) => {
    if (where.how === 'never' || technical(text)) return false;
    if ([where.name, ...inside].some((one) => names.includes(one)) && !/[.?]$/.test(text))
      return false;
    // `<Icon name="search">`
    if (where.how === 'attribute' && /^(?:name|tone)$/.test(where.name))
      return isPhrase(text) || isSentence(text);
    // A function or table by its name, a variable only in its own file.
    if (where.how === 'return' && everywhere.has(inside[0])) return true;
    if (
      where.how === 'property' &&
      /^[A-Z][A-Z_]+$/.test(inside[1]) &&
      everywhere.has(inside[1])
    )
      return true;
    if (where.how === 'variable' && shows.has(where.name)) return true;
    if (where.how === 'property' && isCode(text, where.name))
      return where.name === 'label' && everywhere.has('label');
    // Before and after a change there is data, but also what to do before it.
    const asks = /^(?:before|after)$/.test(where.name) && /^\p{Lu}[^]*[.:]/u.test(text);
    const listed = (where.how === 'call' ? QUIET : NEVER).test(where.name);
    if (listed && !asks) return false;
    if (isSentence(text)) return true;
    if (where.how === 'call') return SAYS.test(where.name) && isWord(text);
    if (isPhrase(text)) return true;
    return isWord(text) || (where.how !== 'variable' && ALWAYS.test(where.name));
  };

  const look = (node) => {
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isTypeNode(node)
    )
      return;
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return;
    if (ts.isCallExpression(node) && COUNTED.has(node.expression.getText(source))) {
      const [number, one, more] = node.arguments;
      if (one && isText(one)) {
        const where = { where: 'count', parts: [number.getText(source)], tags: [] };
        found(`{0} ${one.text}`, where);
        found(`{0} ${more && isText(more) ? more.text : `${one.text}s`}`, where);
        look(number);
        return;
      }
    }
    // `t('Run {0}', [name])` is a message that is written out by hand.
    if (ts.isCallExpression(node) && node.expression.getText(source) === 't') {
      const [text, values] = node.arguments;
      if (text && isText(text)) {
        const parts =
          values && ts.isArrayLiteralExpression(values) ? values.elements : [];
        const wordy = /\p{L}{2}/u.test(text.text);
        const take = wordy ? found : () => {};
        take(text.text, {
          where: 't',
          parts: parts.map((one) => one.getText(source).replace(/\s+/g, ' ')),
          tags: [],
        });
        parts.forEach(look);
        return;
      }
    }
    if (!buildsText(node)) {
      ts.forEachChild(node, look);
      return;
    }
    const where = about(node);
    const inside = around(node);
    const list = forms(node);
    const texts = list.map(({ parts }) => message(parts).text);
    if (where.how !== 'page' && texts.some((text) => /\p{L}{2}/u.test(text))) {
      const skipped = skip.some((name) => inside.includes(name) || name === where.name);
      const looked = where.how === 'call' && /^(?:shown|findable)$/.test(where.name);
      if (looked || (!skipped && texts.some((text) => fits(text, where, inside))))
        take(list, where);
      else if (!skipped)
        for (const text of texts) left(text, { ...where, inside: inside[0] ?? '' });
    }
    // What comes in can have texts of its own.
    const below = new Set();
    for (const { parts, when } of list) {
      for (const part of parts) if (typeof part !== 'string') below.add(part.node);
      for (const one of when.values()) below.add(one.node);
    }
    below.forEach((one) => {
      if (one !== node) look(one);
    });
  };
  look(source);
}
