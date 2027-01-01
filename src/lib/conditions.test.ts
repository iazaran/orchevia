import { describe, expect, it } from 'vitest';
import {
  clauseOp,
  evalCondition,
  parseCondition,
  renderCondition,
  withClauseOp,
  type ConditionOp,
} from './conditions';

describe('condition expressions', () => {
  it('parses and evaluates contains', () => {
    const config = parseCondition('review.severity contains "P0"');
    expect(evalCondition(config, { 'review.severity': 'P0 found' })).toBe(true);
    expect(evalCondition(config, { 'review.severity': 'clean' })).toBe(false);
  });

  it('handles equality and or-logic', () => {
    const config = parseCondition('a == 1 or b != 2');
    expect(config.logic).toBe('or');
    expect(evalCondition(config, { a: '1', b: '2' })).toBe(true);
    expect(evalCondition(config, { a: '0', b: '2' })).toBe(false);
  });

  it('rejects mixed and/or and unknown operators', () => {
    expect(() => parseCondition('a == 1 and b == 2 or c == 3')).toThrow(/grouping/);
    expect(() => parseCondition('a ~= b')).toThrow(/operator/);
  });

  it('round-trips through render', () => {
    for (const text of ['node.r.severity contains "P0"', 'command.exitCode == 0']) {
      const config = parseCondition(text);
      expect(parseCondition(renderCondition(config))).toEqual(config);
    }
  });

  it('errors on missing variables and non-numeric comparisons', () => {
    const config = parseCondition('node.ghost.output == x');
    expect(() => evalCondition(config, {})).toThrow(/Unknown variable/);
    const numeric = parseCondition('node.n.exitCode > 0');
    expect(() => evalCondition(numeric, { 'node.n.exitCode': 'oops' })).toThrow(
      /numeric/,
    );
  });
});

describe('snake_case operator aliases', () => {
  it('parses not_contains / not_equals / *_or_equal like the Rust backend', () => {
    expect(parseCondition('node.r.severity not_contains "P0"').clauses[0]?.op).toBe(
      'notContains',
    );
    expect(parseCondition('a not_equals b').clauses[0]?.op).toBe('notEquals');
    expect(parseCondition('a greater_or_equal b').clauses[0]?.op).toBe('greaterOrEqual');
    expect(parseCondition('a less_or_equal b').clauses[0]?.op).toBe('lessOrEqual');
  });
});

describe('rendering round-trips every value', () => {
  it.each(['a b\\c', 'or', 'AND', 'x\\"y z', '"', 'C:\\path', 'plain'])(
    'keeps %s as the value',
    (right) => {
      const config = {
        logic: 'and' as const,
        clauses: [{ left: 'input.x', op: 'equals' as const, right }],
      };
      expect(parseCondition(renderCondition(config))).toEqual(config);
    },
  );

  it('still joins clauses on bare and/or', () => {
    expect(parseCondition('input.a == "or" or input.b == and2').clauses).toHaveLength(2);
  });
});

it('reads not contains like the core does', () => {
  expect(parseCondition('input.a not contains "P0"').clauses[0]?.op).toBe('notContains');
  expect(() => parseCondition('input.a "not" "contains" x')).toThrow();
});

it('takes a verdict only from exactly PASS or FAIL', () => {
  const pass = parseCondition('node.review.output verdict PASS');
  expect(pass.clauses).toEqual([
    { left: 'node.review.output', op: 'equals', right: 'PASS', strict: true },
  ]);
  expect(renderCondition(pass)).toBe('node.review.output verdict PASS');
  const reply = (output: string): boolean =>
    evalCondition(pass, { 'node.review.output': output });
  expect(reply('PASS\n')).toBe(true);
  expect(reply('FAIL')).toBe(false);
  // Rust trims U+0085 and keeps a byte order mark, and so does this side.
  expect(reply('\u0085PASS\u00a0')).toBe(true);
  for (const other of ['', 'pass', 'Verdict: PASS', 'BYPASS', 'PASS\nFAIL', '\ufeffPASS'])
    expect(() => reply(other)).toThrow('Expected exactly PASS or FAIL');
});

it('switches a clause to and from a verdict without a leftover', () => {
  const clause = { left: 'a', op: 'contains' as const, right: 'P0' };
  const strict = withClauseOp(clause, 'verdictIs');
  expect(strict).toEqual({ left: 'a', op: 'equals', right: 'PASS', strict: true });
  expect(clauseOp(strict)).toBe('verdictIs');
  expect(withClauseOp({ ...strict, right: 'FAIL' }, 'verdictIs').right).toBe('FAIL');
  expect(withClauseOp(strict, 'equals')).toEqual({
    left: 'a',
    op: 'equals',
    right: 'PASS',
  });
});

it('compares a time with the hours that a person gave', () => {
  const vars = {
    'run.time': '08:30',
    'input.opens': '9:00',
    'run.weekday': 'Sunday',
    'input.closed': 'Saturday, Sunday',
    'node.a.output': '{{input.opens}}',
  };
  const says = (left: string, op: ConditionOp, right: string): boolean =>
    evalCondition({ logic: 'and', clauses: [{ left, op, right }] }, vars);
  expect(says('run.time', 'less', '{{input.opens}}')).toBe(true);
  expect(says('run.time', 'less', '24:00')).toBe(true);
  expect(says('input.closed', 'contains', '{{run.weekday}}')).toBe(true);
  for (const wrong of ['25:00', '24:01', '9:5', '9', 'soon'])
    expect(() => says('run.time', 'less', wrong), wrong).toThrow();
  // The result of a step is a text, and so is a name of one.
  expect(says('node.a.output', 'equals', '{{node.a.output}}')).toBe(false);
  expect(() => says('run.time', 'less', '{{input.closes}}')).toThrow('input.closes');
});
