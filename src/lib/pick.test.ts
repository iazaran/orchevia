import { expect, it } from 'vitest';
import fixture from '../test/pick.json';
import {
  runDataChange,
  dataChangeProblems,
  resultFields,
  type DataOp,
} from './data-change';
import {
  fieldOf,
  isVariableName,
  referencedVariables,
  renderPromptStrict,
} from './agents';
import { parseCondition, renderCondition } from './conditions';

const pick = (picks: object): DataOp => ({ op: 'pick', ...picks }) as DataOp;

// The same cases as in `pick.rs`.
it.each(fixture.cases)('picks: $name', ({ text, picks, values, problems }) => {
  const change = {
    source: '{{input.text}}',
    read: 'text',
    changes: [pick(picks)],
  } as const;
  const { text: result } = runDataChange(
    { ...change, changes: [pick(picks)] },
    { 'input.text': text },
  );
  expect(JSON.parse(result)).toEqual({ ...values, problems });
});

it.each(fixture.fields)('values of a result: $name', ({ text, found }) => {
  expect(Object.fromEntries(resultFields(text))).toEqual(found);
});

it.each(fixture.problems)('settings: $name', ({ picks, says }) => {
  const change = { source: 'x', read: 'text' as const, changes: [pick(picks)] };
  const found = dataChangeProblems(change);
  expect(found).toHaveLength(says.length);
  says.forEach((text, at) => expect(found[at]).toContain(text));
});

it('picks out of each item of a list', () => {
  const change = {
    source: 'a: 1\nb: 2',
    read: 'lines' as const,
    changes: [
      pick({ values: [{ name: 'n', from: { place: 'part', number: 2, by: ':' } }] }),
    ],
  };
  expect(JSON.parse(runDataChange(change, {}).text)).toEqual([
    { text: 'a: 1', n: '1', problems: '' },
    { text: 'b: 2', n: '2', problems: '' },
  ]);
});

it('names a value of a result in any language', () => {
  const name = 'node.read.output.Prénom du client';
  expect(isVariableName(name)).toBe(true);
  expect(fieldOf(name)).toEqual({ step: 'read', field: 'Prénom du client' });
  expect(referencedVariables(`Hi {{ ${name} }}, {{node.read.nope é}}`)).toEqual([name]);
  expect(renderPromptStrict(`Hi {{${name}}}`, { [name]: 'Zoë' })).toEqual({
    rendered: 'Hi Zoë',
  });
  const text = `"${name}" == "Zoë B"`;
  const condition = parseCondition(text);
  expect(condition.clauses[0]).toEqual({ left: name, op: 'equals', right: 'Zoë B' });
  expect(renderCondition(condition)).toBe(text);
});
