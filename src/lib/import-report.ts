/**
 * What an import kept, what is different, what has to be connected again and
 * what Orchevia cannot do. It stays with the workflow, so that the person can
 * work through it. Every name and text of it comes from the file: it is shown
 * and never followed.
 */
import { readStart, type TemplateStart } from './template-start';
import { missingIn } from './unfinished';
import type { Workflow } from './workflow';

export type LineResult = 'same' | 'different' | 'connect' | 'unsupported';

/** How the output of a node becomes the text that the step here writes. */
export type Gives =
  /** The items as JSON. `list`: a list too when it is only one. `page`: n8n
   * puts an answer that is no JSON into the field `data`. */
  | { as: 'items'; list?: boolean; page?: boolean; rename?: [string, string][] }
  /** The first of these fields that has a text. `chat`: n8n sends one message
   * for each item to this service. */
  | { as: 'text'; fields: string[]; chat?: string }
  /** The way that the items went. */
  | { as: 'way' };

export interface ImportLine {
  id: string;
  part: 'node' | 'workflow';
  /** Its name in n8n, or the setting. */
  name: string;
  /** The kind of node in words. */
  kind?: string;
  /** The steps it became, by id. The first one does the work. */
  steps: string[];
  result: LineResult;
  /** What is different or what to do, in whole sentences. */
  notes: string[];
  gives?: Gives;
  /** Why what n8n had cannot be compared. */
  apart?: string;
  /** The person has dealt with it. */
  done?: boolean;
}

/** How n8n started the workflow. Nothing of it is switched on. */
export interface ImportStart {
  line: string;
  start: TemplateStart;
  timezone?: string;
}

/** Where a question at the start of a run comes from in n8n. */
export interface ImportInput {
  input: string;
  node: string;
  field: string;
}

export interface ImportReport {
  version: 1;
  source: 'n8n';
  name: string;
  /** When the file was read. */
  at: string;
  lines: ImportLine[];
  starts: ImportStart[];
  inputs: ImportInput[];
}

export const RESULT_WORDS: Record<LineResult, string> = {
  same: 'Works the same',
  different: 'Works a little differently',
  connect: 'You have to connect it again',
  unsupported: 'Not supported',
};

/** What the check mark says. Nothing is left to do for a line without one. */
export const DONE_WORDS: Record<LineResult, string | null> = {
  same: null,
  different: 'Checked',
  connect: 'Connected',
  unsupported: 'Replaced',
};

/** What is kept at most. Mirrors `imports.rs`. */
const MAX_BYTES = 2_000_000;
const MAX_LINES = 2_000;

export const fitsReport = (report: ImportReport): boolean =>
  report.lines.length <= MAX_LINES &&
  new TextEncoder().encode(JSON.stringify(report)).length <= MAX_BYTES;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const texts = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === 'string')
    : [];

function readGives(value: unknown): Gives | undefined {
  if (!isObject(value)) return undefined;
  if (value.as === 'way') return { as: 'way' };
  if (value.as === 'text')
    return {
      as: 'text',
      fields: texts(value.fields),
      ...(typeof value.chat === 'string' && { chat: value.chat }),
    };
  if (value.as !== 'items') return undefined;
  const pairs = Array.isArray(value.rename) ? (value.rename as unknown[]) : [];
  const rename = pairs
    .map(texts)
    .filter((pair): pair is [string, string] => pair.length === 2);
  return {
    as: 'items',
    ...(value.list === true && { list: true }),
    ...(value.page === true && { page: true }),
    ...(rename.length > 0 && { rename }),
  };
}

/** A saved report. One that this version cannot read is none. */
export function readReport(value: unknown): ImportReport | null {
  if (!isObject(value) || value.version !== 1 || !Array.isArray(value.lines)) return null;
  const lines = (value.lines as unknown[]).slice(0, MAX_LINES).flatMap((one) => {
    if (
      !isObject(one) ||
      typeof one.id !== 'string' ||
      !Object.hasOwn(RESULT_WORDS, String(one.result))
    )
      return [];
    const gives = readGives(one.gives);
    const line: ImportLine = {
      id: one.id,
      part: one.part === 'workflow' ? 'workflow' : 'node',
      name: typeof one.name === 'string' ? one.name : '',
      steps: texts(one.steps),
      result: one.result as LineResult,
      notes: texts(one.notes),
      ...(typeof one.kind === 'string' && { kind: one.kind }),
      ...(gives !== undefined && { gives }),
      ...(typeof one.apart === 'string' && { apart: one.apart }),
      ...(one.done === true && { done: true }),
    };
    return [line];
  });
  const starts = (Array.isArray(value.starts) ? (value.starts as unknown[]) : []).flatMap(
    (one): ImportStart[] => {
      if (!isObject(one) || typeof one.line !== 'string') return [];
      try {
        const start = readStart(one.start);
        const { timezone } = one;
        return start === undefined
          ? []
          : [
              {
                line: one.line,
                start,
                ...(typeof timezone === 'string' && { timezone }),
              },
            ];
      } catch {
        return [];
      }
    },
  );
  const inputs = (Array.isArray(value.inputs) ? (value.inputs as unknown[]) : []).flatMap(
    (one): ImportInput[] => {
      if (!isObject(one)) return [];
      const { input, node, field } = one;
      return typeof input === 'string' &&
        typeof node === 'string' &&
        typeof field === 'string'
        ? [{ input, node, field }]
        : [];
    },
  );
  return {
    version: 1,
    source: 'n8n',
    name: typeof value.name === 'string' ? value.name : '',
    at: typeof value.at === 'string' ? value.at : '',
    lines,
    starts,
    inputs,
  };
}

/** Whether a step of this line still stops every run. */
export const stopsRuns = (line: ImportLine, workflow: Workflow): boolean =>
  workflow.nodes.some(
    (node) => line.steps.includes(node.id) && missingIn(node) !== undefined,
  );

export const countOf = (report: ImportReport, result: LineResult): number =>
  report.lines.filter((line) => line.result === result).length;

/** The steps of a line that are still there, by the names they have now. */
export const stepNames = (
  line: ImportLine,
  workflow: Workflow,
): { id: string; name: string }[] =>
  line.steps.flatMap((id) => {
    const node = workflow.nodes.find((one) => one.id === id);
    return node === undefined ? [] : [{ id, name: node.label ?? id }];
  });

/** The same report with a check mark set or taken away. */
export const withDone = (
  report: ImportReport,
  id: string,
  done: boolean,
): ImportReport => ({
  ...report,
  lines: report.lines.map((line) => {
    if (line.id !== id) return line;
    const { done: _was, ...rest } = line;
    return done ? { ...rest, done } : rest;
  }),
});

/** One line of text that Markdown shows as it is. */
const plain = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_{}[\]<>#|~!]/g, '\\$&');

/** The whole report as a Markdown file. */
export function reportMarkdown(report: ImportReport, workflow: Workflow): string {
  const day = report.at.slice(0, 10);
  const lines = [
    `# ${plain(`Import of “${report.name}” from n8n`)}`,
    '',
    `Workflow in Orchevia: ${plain(workflow.name)}${day === '' ? '' : `. Imported on ${day}.`}`,
    '',
    ...(['same', 'different', 'connect', 'unsupported'] as const).map(
      (result) => `- ${RESULT_WORDS[result]}: ${String(countOf(report, result))}`,
    ),
  ];
  for (const part of ['node', 'workflow'] as const) {
    lines.push('', part === 'node' ? '## Nodes' : '## The whole workflow');
    for (const line of report.lines.filter((one) => one.part === part)) {
      const kind = line.kind === undefined ? '' : ` (${plain(line.kind)})`;
      const became = stepNames(line, workflow).map(({ name }) => plain(name));
      const mark = DONE_WORDS[line.result];
      lines.push(
        '',
        `### ${plain(line.name)}${kind}`,
        '',
        `**${RESULT_WORDS[line.result]}.**${became.length === 0 ? '' : ` Steps: ${became.join(', ')}.`}`,
        ...line.notes.map((note) => `- ${plain(note)}`),
        ...(stopsRuns(line, workflow)
          ? ['- A run stops here until it is finished.']
          : []),
        ...(mark === null ? [] : ['', `- [${line.done === true ? 'x' : ' '}] ${mark}`]),
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
