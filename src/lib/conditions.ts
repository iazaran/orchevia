/**
 * Constrained condition expressions (TypeScript mirror of
 * `orchevia-core/src/conditions.rs`). Keep the grammar in sync:
 * `<variable> <operator> <literal> [and|or ...]` with double-quoted literals.
 */
import { isVariableName } from './agents';
import type { Language } from './language';
import { formsOfReason } from './reasons';
import { trimLikeRust } from './trim';

export type ConditionLogic = 'and' | 'or';

export type ConditionOp =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'greater'
  | 'less'
  | 'greaterOrEqual'
  | 'lessOrEqual';

export interface ConditionClause {
  left: string;
  op: ConditionOp;
  right: string;
  /** With `equals`: exactly PASS or FAIL, any other text fails the step. */
  strict?: boolean;
}

export interface ConditionConfig {
  logic: ConditionLogic;
  clauses: ConditionClause[];
}

/**
 * What a clause does. `verdictIs` (Rust `ConditionOp::VerdictIs`) is saved as
 * a strict `equals`, which versions before 1.1.0 can still read.
 */
export type ClauseOp = ConditionOp | 'verdictIs';

export const clauseOp = (clause: Pick<ConditionClause, 'op' | 'strict'>): ClauseOp =>
  clause.op === 'equals' && clause.strict === true ? 'verdictIs' : clause.op;

export const isVerdict = (text: string): boolean => text === 'PASS' || text === 'FAIL';

export function withClauseOp(clause: ConditionClause, op: ClauseOp): ConditionClause {
  const { left, right } = clause;
  if (op !== 'verdictIs') return { left, op, right };
  return { left, op: 'equals', right: isVerdict(right) ? right : 'PASS', strict: true };
}

const OP_SYMBOLS: Record<ClauseOp, string> = {
  equals: '==',
  verdictIs: 'verdict',
  notEquals: '!=',
  contains: 'contains',
  notContains: 'not contains',
  greater: '>',
  less: '<',
  greaterOrEqual: '>=',
  lessOrEqual: '<=',
};

const SYMBOL_OPS: Record<string, ClauseOp> = {
  verdict: 'verdictIs',
  verdictis: 'verdictIs',
  '==': 'equals',
  '=': 'equals',
  eq: 'equals',
  equals: 'equals',
  '!=': 'notEquals',
  '<>': 'notEquals',
  ne: 'notEquals',
  not_equals: 'notEquals',
  contains: 'contains',
  'not contains': 'notContains',
  '!contains': 'notContains',
  notcontains: 'notContains',
  not_contains: 'notContains',
  '>': 'greater',
  gt: 'greater',
  '<': 'less',
  lt: 'less',
  '>=': 'greaterOrEqual',
  gte: 'greaterOrEqual',
  greater_or_equal: 'greaterOrEqual',
  '<=': 'lessOrEqual',
  lte: 'lessOrEqual',
  less_or_equal: 'lessOrEqual',
};

export function opSymbol(op: ClauseOp): string {
  return OP_SYMBOLS[op];
}

/** A word of condition text; a quoted one is always a value, never `and`/`or`. */
interface Token {
  text: string;
  quoted: boolean;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let current = '';
  let inQuotes = false;
  let inToken = false;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inQuotes) {
      if (c === '\\' && i + 1 < text.length) {
        current += text[i + 1] as string;
        i++;
      } else if (c === '"') {
        inQuotes = false;
      } else {
        current += c;
      }
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      inToken = true;
      quoted = true;
    } else if (/\s/.test(c)) {
      if (inToken) {
        tokens.push({ text: current, quoted });
        current = '';
        inToken = false;
        quoted = false;
      }
    } else {
      current += c;
      inToken = true;
    }
  }
  if (inQuotes) throw new Error('Condition has an unterminated quote.');
  if (inToken) tokens.push({ text: current, quoted });
  return tokens;
}

function parseClause(tokens: Token[]): ConditionClause {
  // Allow two-word `not contains` operator.
  const normalized: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as Token;
    const next = tokens[i + 1];
    if (
      !token.quoted &&
      token.text.toLowerCase() === 'not' &&
      next !== undefined &&
      !next.quoted &&
      next.text.toLowerCase() === 'contains'
    ) {
      normalized.push('not contains');
      i++;
    } else {
      normalized.push(token.text);
    }
  }
  if (normalized.length < 3) {
    throw new Error(
      `Clause '${normalized.join(' ')}' needs the form \`<variable> <operator> <value>\`.`,
    );
  }
  if (normalized.length > 3) {
    throw new Error(
      `Clause '${normalized.join(' ')}' has extra text. Quote values containing spaces.`,
    );
  }
  const [left = '', opText = '', right = ''] = normalized;
  if (left.startsWith('item.') || !isVariableName(left)) {
    throw new Error(
      `Left side '${left}' must be a variable like node.review1.severity or input.branch.`,
    );
  }
  const op = SYMBOL_OPS[opText.toLowerCase()];
  if (op === undefined) {
    throw new Error(
      `Unknown operator '${opText}'. Use one of ==, !=, contains, not contains, verdict, >, <, >=, <=.`,
    );
  }
  if (op === 'verdictIs') return { left, op: 'equals', right, strict: true };
  return { left, op, right };
}

/** Parse text into a ConditionConfig. Throws with a human message. */
export function parseCondition(text: string): ConditionConfig {
  const tokens = tokenize(text);
  if (tokens.length === 0) throw new Error('Condition must not be empty.');
  const clauses: ConditionClause[] = [];
  let logic: ConditionLogic | null = null;
  let current: Token[] = [];
  const flush = (): void => {
    if (current.length === 0) throw new Error("Condition has a dangling 'and'/'or'.");
    clauses.push(parseClause(current));
    current = [];
  };
  for (const token of tokens) {
    const lower = token.text.toLowerCase();
    if (!token.quoted && (lower === 'and' || lower === 'or')) {
      flush();
      if (logic === null) {
        logic = lower;
      } else if (logic !== lower) {
        throw new Error(
          "Mixing 'and' and 'or' needs explicit grouping, which is not supported.",
        );
      }
      continue;
    }
    current.push(token);
  }
  if (current.length === 0) throw new Error("Condition ends with a dangling 'and'/'or'.");
  clauses.push(parseClause(current));
  return { logic: logic ?? 'and', clauses };
}

function quoteIfNeeded(s: string): string {
  // Quote what the parser would otherwise split or unescape, and a value
  // that reads as a connector.
  if (s === '' || /[\s"\\]/.test(s) || /^(and|or)$/i.test(s))
    return `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
  return s;
}

/** Render canonical text for a ConditionConfig. */
export function renderCondition(config: ConditionConfig): string {
  const joiner = config.logic === 'and' ? ' and ' : ' or ';
  return config.clauses
    .map(
      (c) =>
        `${quoteIfNeeded(c.left)} ${opSymbol(clauseOp(c))} ${quoteIfNeeded(c.right)}`,
    )
    .join(joiner);
}

/** The value that a clause compares with, when it names one: an input or the
 * start of the run. Everything else is a text that stands there as it is.
 * Mirrors Rust `compared_value`. */
export function comparedValue(right: string): string | null {
  const name = /^\{\{([\s\S]*)\}\}$/.exec(trimLikeRust(right))?.[1];
  if (name === undefined) return null;
  const bare = trimLikeRust(name);
  return /^(?:input|run)\./.test(bare) && isVariableName(bare) ? bare : null;
}

/** The minutes of a time such as `8:30`. 24:00 is the end of the day. */
function clock(text: string): number | null {
  const [, hour, minute] = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim()) ?? [];
  if (hour === undefined || minute === undefined) return null;
  const minutes = Number(hour) * 60 + Number(minute);
  return minutes <= 24 * 60 ? minutes : null;
}

/** Evaluate locally (same semantics as the backend). Throws on unknowns.
 * `language`: of the results. With one, a reason of a list step counts in the
 * other languages too (`eval_condition_in`). */
export function evalCondition(
  config: ConditionConfig,
  vars: Record<string, string>,
  language?: Language,
): boolean {
  if (config.clauses.length === 0) throw new Error('Condition has no clauses.');
  const results = config.clauses.map((clause) => {
    const known = (name: string): string => {
      if (!Object.hasOwn(vars, name)) throw new Error(`Unknown variable '${name}'.`);
      return vars[name] as string;
    };
    const left = known(clause.left);
    const named = comparedValue(clause.right);
    const right = named === null ? clause.right : known(named);
    const forms = (): string[] => formsOfReason(right, language);
    switch (clauseOp(clause)) {
      case 'equals':
        return forms().includes(left);
      case 'verdictIs': {
        const verdict = trimLikeRust(left);
        if (!isVerdict(verdict) || !isVerdict(right))
          throw new Error(
            `Expected exactly PASS or FAIL from '${clause.left}'. Check the reply of that step before you continue.`,
          );
        return verdict === right;
      }
      case 'notEquals':
        return !forms().includes(left);
      case 'contains':
        return forms().some((one) => left.includes(one));
      case 'notContains':
        return !forms().some((one) => left.includes(one));
      case 'greater':
      case 'less':
      case 'greaterOrEqual':
      case 'lessOrEqual': {
        // Two times of a day, such as `{{run.time}}` and 18:00.
        const times = [clock(left), clock(right)];
        const both = times[0] !== null && times[1] !== null;
        const l = both ? Number(times[0]) : Number(left.trim());
        const r = both ? Number(times[1]) : Number(right.trim());
        if (!Number.isFinite(l)) throw new Error(`'${clause.left}' is not numeric.`);
        if (!Number.isFinite(r)) throw new Error(`Right side '${right}' is not numeric.`);
        if (clause.op === 'greater') return l > r;
        if (clause.op === 'less') return l < r;
        if (clause.op === 'greaterOrEqual') return l >= r;
        return l <= r;
      }
    }
  });
  return config.logic === 'and' ? results.every(Boolean) : results.some(Boolean);
}
