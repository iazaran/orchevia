#!/usr/bin/env node
// Counts what people wrote into score cards: node comparison/score.mjs card.csv…
// It counts what is there. It never says which tool is the best.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const RESULTS = ['passed', 'failed', 'unsupported', 'unverified'];
/** The tool name of the way that a person works today. */
export const TODAY = 'by hand';

const { jobs, cases } = JSON.parse(
  readFileSync(new URL('./cases.json', import.meta.url), 'utf8'),
);

/** Lines of a CSV text, with quotes as in every spreadsheet. */
export function readCsv(text) {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const plain = text.replace(/^\uFEFF/, '');
  for (let at = 0; at < plain.length; at++) {
    const sign = plain[at];
    if (quoted) {
      if (sign !== '"') cell += sign;
      else if (plain[at + 1] === '"') cell += plain[++at];
      else quoted = false;
    } else if (sign === '"') quoted = true;
    else if (sign === ',' || sign === '\n') {
      rows.at(-1).push(cell.trim());
      cell = '';
      if (sign === '\n') rows.push([]);
    } else cell += sign;
  }
  rows.at(-1).push(cell.trim());
  const [head = [], ...lines] = rows.filter((row) => row.some((one) => one !== ''));
  return lines.map((row) =>
    Object.fromEntries(head.map((name, at) => [name, row[at] ?? ''])),
  );
}

/** A number that somebody wrote, or null for an empty cell. Never a guess. */
function number(row, name, where) {
  const text = row[name] ?? '';
  if (text === '') return null;
  if (!/^\d+(\.\d+)?$/.test(text))
    throw new Error(`${where}: “${name}” is “${text}”. Write a number such as 12.5.`);
  return Number(text);
}

const median = (all) => {
  if (all.length === 0) return null;
  const sorted = [...all].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[half]
    : ((sorted[half - 1] ?? 0) + (sorted[half] ?? 0)) / 2;
};

/** Reads one card, and stops at the first line that is not clear. */
export function readCard(text, name = 'card') {
  return readCsv(text).map((row, index) => {
    const where = `${name}, line ${index + 2}`;
    const one = cases.find(({ id }) => id === row.case);
    if (one === undefined) throw new Error(`${where}: there is no case “${row.case}”.`);
    if (!RESULTS.includes(row.result))
      throw new Error(`${where}: the result is one of ${RESULTS.join(', ')}.`);
    for (const need of ['tool', 'version', 'person'])
      if ((row[need] ?? '') === '') throw new Error(`${where}: “${need}” is empty.`);
    if (!['', 'yes', 'no'].includes(row.use_again ?? ''))
      throw new Error(`${where}: “use_again” is yes, no or empty.`);
    const unwanted = number(row, 'unwanted_writes', where);
    return {
      tool: row.tool,
      version: row.version,
      person: row.person,
      case: one.id,
      job: one.job,
      // Something that nobody asked for fails the case, however fast it was.
      result: row.result === 'passed' && (unwanted ?? 0) > 0 ? 'failed' : row.result,
      unwanted,
      setup: number(row, 'setup_seconds', where),
      handsOn: number(row, 'hands_on_seconds', where),
      elapsed: number(row, 'elapsed_seconds', where),
      corrections: number(row, 'corrections', where),
      cost: number(row, 'cost', where),
      currency: row.currency ?? '',
      again: row.use_again ?? '',
    };
  });
}

/** How much less time each person needed than with their way of today. */
function saved(rows, all) {
  const shares = [];
  let zero = 0;
  const pairs = new Set(rows.map(({ person, case: id }) => `${person}\n${id}`));
  for (const pair of pairs) {
    const [person, id] = pair.split('\n');
    const time = (some) =>
      median(
        some
          .filter(
            (row) =>
              row.person === person &&
              row.case === id &&
              row.result === 'passed' &&
              row.handsOn !== null,
          )
          .map(({ handsOn }) => handsOn),
      );
    const before = time(all.filter(({ tool }) => tool.toLowerCase() === TODAY));
    const now = time(rows);
    if (before === null || now === null) continue;
    if (before === 0) zero++;
    else shares.push((1 - now / before) * 100);
  }
  return { median: median(shares), pairs: shares.length, zero };
}

export function count(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = [row.tool, row.version, row.job].join('\n');
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].map((own) => {
    const [{ tool, version, job }] = own;
    const of = (result) => own.filter((row) => row.result === result).length;
    const costs = own.filter(({ cost }) => cost !== null);
    const sums = new Map();
    for (const { cost, currency } of costs)
      sums.set(currency, (sums.get(currency) ?? 0) + cost);
    const times = own.filter(
      ({ result, handsOn }) => result === 'passed' && handsOn !== null,
    );
    return {
      tool,
      version,
      job,
      people: new Set(own.map(({ person }) => person)).size,
      passed: of('passed'),
      // What a tool cannot do, or what nobody saw, is said beside it.
      tried: of('passed') + of('failed'),
      unsupported: of('unsupported'),
      unverified: of('unverified'),
      unwanted: own.reduce((sum, row) => sum + (row.unwanted ?? 0), 0),
      unwantedUnknown: own.filter((row) => row.unwanted === null).length,
      corrections: own.reduce((sum, row) => sum + (row.corrections ?? 0), 0),
      handsOn: median(times.map(({ handsOn }) => handsOn)),
      saved: saved(own, rows),
      costs: [...sums].map(([currency, sum]) => `${sum.toFixed(2)} ${currency}`.trim()),
      costUnknown: own.length - costs.length,
      again: own.filter(({ again }) => again === 'yes').length,
      notAgain: own.filter(({ again }) => again === 'no').length,
    };
  });
}

const or = (value, text) => (value === null ? 'unknown' : text(value));

/** The counts as a Markdown text. */
export function report(rows) {
  const lines = ['# What the score cards say', ''];
  const groups = count(rows);
  if (groups.length === 0) lines.push('There is no result yet.', '');
  for (const [job, name] of Object.entries(jobs)) {
    const own = groups.filter((group) => group.job === job);
    if (own.length === 0) continue;
    lines.push(`## ${name}`, '');
    lines.push(
      '| Tool | People | Passed | Cannot do it | Nobody saw | Unwanted writes | Corrections | Hands-on time | Less time than today | Cost | Would use again |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const one of own) {
      const less =
        one.tool.toLowerCase() === TODAY
          ? 'this is today'
          : or(
              one.saved.median,
              (value) => `${value.toFixed(0)} % (median of ${one.saved.pairs})`,
            );
      const cost = [
        ...one.costs,
        ...(one.costUnknown > 0 ? [`${one.costUnknown} unknown`] : []),
      ];
      const cells = [
        `${one.tool} ${one.version}`,
        one.people,
        `${one.passed} of ${one.tried}`,
        one.unsupported,
        one.unverified,
        one.unwantedUnknown > 0
          ? `${one.unwanted}, ${one.unwantedUnknown} unknown`
          : one.unwanted,
        one.corrections,
        or(one.handsOn, (value) => `${value} s`),
        less,
        cost.join(', '),
        `${one.again} of ${one.again + one.notAgain}`,
      ];
      lines.push(
        `| ${cells.map((cell) => String(cell).replace(/\|/g, '/')).join(' | ')} |`,
      );
    }
    lines.push('');
  }
  const people = new Set(rows.map(({ person }) => person)).size;
  lines.push(
    `These are ${rows.length} results of ${people} ${people === 1 ? 'person' : 'people'}, written down by hand. They say something about these cases and versions only, and they are no ranking.`,
    '',
  );
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('Name one or more score cards: node comparison/score.mjs card.csv');
    process.exit(2);
  }
  try {
    const rows = files.flatMap((file) => readCard(readFileSync(file, 'utf8'), file));
    console.log(report(rows));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
