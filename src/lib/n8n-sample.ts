/**
 * What n8n did in a real run, as an example to test the imported workflow on.
 * It comes from the pinned data of a workflow, or from an execution that the
 * API of n8n gave as JSON. Everything in it is data from outside: it is only
 * compared and shown. What cannot be read for certain is not compared, and says
 * why.
 */
import type { Example } from './examples';
import type { FromN8n, Gave } from './from-n8n';
import type { Gives, ImportLine, ImportReport } from './import-report';
import { withoutOrigin } from './n8n-chat';
import {
  field,
  inside,
  isN8nWorkflow,
  isRecord,
  MAX_N8N_TEXT,
  textOf,
  tooBig,
} from './n8n-file';
import { emptied } from './n8n-web';
import type { Workflow } from './workflow';

export interface Sample {
  name: string;
  /** The day of the run in n8n. */
  at: string;
  inputs: Record<string, string>;
  fromN8n: FromN8n;
  /** What n8n ended with. */
  text: string;
  /** What is left out of the comparison, and what is different by itself. */
  notes: string[];
}

/** The most runs that are read from one file. */
const MAX_SAMPLES = 10;
/** The longest result of one step, in characters. */
const MAX_GAVE = 200_000;

const HOW =
  'Get it from the API of n8n: GET /api/v1/executions/<number>?includeData=true. Or pin the data in n8n and export the workflow again.';

type Json = Record<string, unknown>;
interface Item {
  json: unknown;
  file: boolean;
}
/** What one node did. `ways` holds the items of each output. */
interface Ran {
  times: number;
  ways: Item[][];
  failed: boolean;
}
/** A node that is not there did not run, or nobody knows. */
type Runs = Map<string, Ran | 'unknown'>;

const asItem = (value: unknown): Item => ({
  json: emptied(field(value, 'json') ?? {}),
  file: Object.keys((field(value, 'binary') as Json | undefined) ?? {}).length > 0,
});

function readTask(tasks: unknown[]): Ran {
  const last = tasks[tasks.length - 1];
  const ways = inside(last, 'data', 'main');
  return {
    times: tasks.length,
    ways: (Array.isArray(ways) ? (ways as unknown[]) : []).map((items) =>
      Array.isArray(items) ? (items as unknown[]).map(asItem) : [],
    ),
    failed: field(last, 'error') !== undefined,
  };
}

/** A field of an item, by its name or by a path such as `message.text`. */
function valueAt(json: unknown, path: string): unknown {
  const direct = field(json, path);
  if (direct !== undefined) return direct;
  let value = json;
  for (const part of path.split(/[.[\]]+/)) {
    if (part === '') continue;
    value = Array.isArray(value)
      ? /^\d{1,6}$/.test(part)
        ? (value as unknown[])[Number(part)]
        : undefined
      : field(value, part);
  }
  return value;
}

/** The text without the line that n8n adds. Slack writes links and a few signs
 * in its own way when it answers. */
function chatPlain(text: string, chat: string): string {
  const own = withoutOrigin(text);
  return chat === 'slack'
    ? own
        .replace(/<((?:https?|mailto):[^<>|]{1,2000})(?:\|([^<>]{0,500}))?>/g, '$1')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
    : own;
}

const written = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value, null, 2);

/** The items of a node as the step here would write them, or why not. */
function write(gives: Gives, ways: Item[][]): { gave: string } | { why: string } {
  if (gives.as === 'way') {
    const [yes = [], no = []] = ways;
    if (yes.length > 0 && no.length > 0)
      return {
        why: 'n8n sent some items one way and some the other way. Orchevia chooses one way.',
      };
    return yes.length + no.length === 0
      ? { why: 'The file of n8n does not say which way it went.' }
      : { gave: String(yes.length > 0) };
  }
  const items = ways[0] ?? [];
  if (items.some(({ file }) => file))
    return { why: 'It gave a file. Only texts and values are compared.' };
  if (gives.as === 'items') {
    const rows = items.map(({ json }) => {
      if (gives.rename === undefined || !isRecord(json)) return json;
      const row = new Map<string, unknown>();
      for (const [from, to] of gives.rename) {
        const value = json[from];
        if (value !== undefined && !row.has(to)) row.set(to, value);
      }
      return Object.fromEntries(row);
    });
    const [only] = rows;
    if (rows.length !== 1 || gives.list === true) return { gave: written(rows) };
    const page = field(only, 'data');
    return gives.page === true &&
      typeof page === 'string' &&
      Object.keys(only as Json).length === 1
      ? { gave: page }
      : { gave: written(only) };
  }
  const found = items.map(({ json }) =>
    gives.fields.map((name) => valueAt(json, name)).find((value) => value !== undefined),
  );
  if (found.length === 0 || found.some((value) => value === undefined))
    return { why: 'The file of n8n does not have a text for this step.' };
  if (gives.chat === undefined && found.length > 1)
    return {
      why: `n8n did this once for each of ${String(found.length)} items. Orchevia does it once.`,
    };
  const all = found.map((value) => written(value));
  return {
    gave: all.map((text) => chatPlain(text, gives.chat ?? '')).join('\n'),
  };
}

/** One line of the report beside what its node did. */
function gaveOf(
  line: ImportLine,
  nodeId: string,
  gives: Gives,
  runs: Runs,
  stoppedAt: string,
): Gave {
  const step = { nodeId, name: line.name };
  const ran = runs.get(line.name);
  if (ran === undefined)
    return stoppedAt === ''
      ? { ...step, ran: false }
      : {
          ...step,
          ran: false,
          why: `n8n stopped before, because “${stoppedAt}” failed.`,
        };
  if (ran === 'unknown')
    return { ...step, ran: false, why: 'The pinned data do not say what this step did.' };
  if (ran.failed) return { ...step, ran: true, why: 'This step failed in n8n.' };
  if (ran.times > 1)
    return {
      ...step,
      ran: true,
      why: `n8n did this step ${String(ran.times)} times in this run. Orchevia does it once.`,
    };
  if (line.apart !== undefined) return { ...step, ran: true, why: line.apart };
  const out = write(gives, ran.ways);
  if ('gave' in out && out.gave.length > MAX_GAVE)
    return { ...step, ran: true, why: 'The result of n8n is too long to compare.' };
  return { ...step, ran: true, ...out };
}

function sample(
  report: ImportReport,
  workflow: Workflow,
  runs: Runs,
  about: { name: string; at: string; last: string },
): Sample {
  const notes: string[] = [];
  const known = new Set(report.lines.map(({ name }) => name));
  const others = [...runs.keys()].filter((name) => !known.has(name));
  if (others.length === runs.size)
    throw new Error(
      'This run belongs to another workflow of n8n: none of its nodes is in this report.',
    );
  if (others.length > 0)
    notes.push(
      `These nodes of the run are not in the report, so they are not compared: ${others.slice(0, 20).join(', ')}. The workflow in n8n may have changed since the export.`,
    );

  const inputs: Record<string, string> = {};
  const asked = new Set((workflow.inputs ?? []).map(({ name }) => name));
  for (const { input, node, field: path } of report.inputs) {
    if (!asked.has(input)) continue;
    const ran = runs.get(node);
    const items = ran === undefined || ran === 'unknown' ? [] : (ran.ways[0] ?? []);
    const values = new Set(items.map(({ json }) => textOfValue(valueAt(json, path))));
    const [value] = values;
    if (values.size > 1)
      throw new Error(
        `n8n started with ${String(items.length)} items at once at “${node}”, and Orchevia starts once for each. Use a run with one item.`,
      );
    if (value !== undefined && value !== null) inputs[input] = value;
    else
      notes.push(
        `The file does not say what “${path}” of “${node}” was. The test uses the value that the workflow has, or none.`,
      );
  }

  const failed = [...runs].find(([, ran]) => ran !== 'unknown' && ran.failed)?.[0] ?? '';
  const steps: Gave[] = [];
  for (const line of report.lines) {
    const [main] = line.steps;
    if (line.part !== 'node' || line.gives === undefined || main === undefined) continue;
    const kept = workflow.nodes.find(({ id }) => id === main);
    if (kept?.type === 'start') continue;
    const step = gaveOf(line, main, line.gives, runs, failed);
    steps.push(step);
    if (
      line.gives.as === 'text' &&
      line.gives.chat !== undefined &&
      step.gave !== undefined
    ) {
      const ran = runs.get(line.name);
      const sent =
        ran === undefined || ran === 'unknown' ? 0 : (ran.ways[0] ?? []).length;
      if (sent > 1)
        notes.push(
          `n8n sent ${String(sent)} messages at “${line.name}”. Their texts are compared as one message.`,
        );
    }
  }
  if (steps.length === 0)
    throw new Error('No step of this workflow can be compared with n8n.');
  if (!steps.some(({ gave }) => gave !== undefined))
    throw new Error(
      `Nothing in this file can be compared. ${steps[0]?.why ?? 'None of these steps ran.'}`,
    );
  const ended = report.lines.find(
    ({ part, name }) => part === 'node' && name === about.last,
  );
  if (ended?.steps.length === 0 && ended.result !== 'same')
    notes.push(
      `n8n ended with “${about.last}”, which is not a step here. What it gave is not compared.`,
    );
  // The way that an If chose is not what a run ends with.
  const end =
    ended?.gives?.as === 'way'
      ? undefined
      : steps.find(({ name }) => name === about.last)?.gave;
  const last = [...steps].reverse().find(({ gave }) => gave !== undefined)?.gave;
  return {
    name: about.name.slice(0, 200),
    at: about.at,
    inputs,
    fromN8n: { steps, ...(end !== undefined && { end }) },
    text: end ?? last ?? '',
    notes,
  };
}

const textOfValue = (value: unknown): string | null =>
  value === undefined || value === null
    ? null
    : typeof value === 'object'
      ? JSON.stringify(value)
      : textOf(value);

/** One execution, as the public API of n8n gives it. */
function readExecution(value: Json, report: ImportReport, workflow: Workflow): Sample {
  const { data } = value;
  if (typeof data === 'string')
    throw new Error(
      `This is the internal form of n8n, which Orchevia does not read. ${HOW}`,
    );
  const results = inside(data, 'resultData', 'runData');
  if (!isRecord(results) || Object.keys(results).length === 0)
    throw new Error(`This run has no data in it. ${HOW}`);
  if (isRecord(field(data, 'redactionInfo')) || isRecord(value.redactionInfo))
    throw new Error('n8n has hidden the data of this run, so nothing can be compared.');
  const status = textOf(value.status);
  if (['new', 'running', 'waiting'].includes(status))
    throw new Error('This run was not over in n8n. Use one that is.');
  const runs: Runs = new Map();
  for (const [name, tasks] of Object.entries(results))
    if (Array.isArray(tasks) && tasks.length > 0)
      runs.set(name, readTask(tasks as unknown[]));
  const started = new Date(textOf(value.startedAt));
  if (Number.isNaN(started.getTime()))
    throw new Error('The file does not say when this run was.');
  const id = textOf(value.id);
  const made = sample(report, workflow, runs, {
    name: `n8n run ${id === '' ? '' : `${id} `}of ${started.toISOString().slice(0, 10)}`,
    at: started.toISOString(),
    last: textOf(inside(data, 'resultData', 'lastNodeExecuted')),
  });
  if (status !== 'success' && status !== '')
    made.notes.push(
      'This run did not end well in n8n. Only what came before is compared.',
    );
  return made;
}

/** The pinned data of an exported workflow. */
function readPinned(
  value: unknown,
  report: ImportReport,
  workflow: Workflow,
  now: Date,
): Sample {
  const pins = field(value, 'pinData');
  const runs: Runs = new Map();
  for (const { part, name } of report.lines)
    if (part === 'node') runs.set(name, 'unknown');
  let any = false;
  for (const [name, items] of Object.entries(isRecord(pins) ? pins : {})) {
    if (!Array.isArray(items) || items.length === 0) continue;
    any = true;
    runs.set(name, readTask([{ data: { main: [items] } }]));
  }
  if (!any) throw new Error('This workflow has no pinned data.');
  return sample(report, workflow, runs, {
    name: 'Pinned data of n8n',
    at: now.toISOString(),
    last: '',
  });
}

/** Whether an exported workflow has pinned data. */
export const hasPinned = (value: unknown): boolean => {
  const pins = field(value, 'pinData');
  return (
    isRecord(pins) &&
    Object.values(pins).some((items) => Array.isArray(items) && items.length > 0)
  );
};

/** The runs of n8n in a file, for this workflow. A run that cannot be used is
 * named with the reason. */
export function readSamples(
  text: string,
  report: ImportReport,
  workflow: Workflow,
  now: Date = new Date(),
): { samples: Sample[]; refused: string[] } {
  if (text.length > MAX_N8N_TEXT)
    throw new Error('This file is larger than 5 MB. Use a run with less data.');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('This file is not JSON, so it is not a saved run of n8n.');
  }
  const big = tooBig(value);
  if (big !== null) throw new Error(big);
  if (isN8nWorkflow(value))
    return { samples: [readPinned(value, report, workflow, now)], refused: [] };
  const listed = Array.isArray(value) ? value : field(value, 'data');
  const all = (Array.isArray(listed) ? (listed as unknown[]) : [value]).filter(isRecord);
  const runs = all.filter(
    (one) => 'data' in one && ('startedAt' in one || 'status' in one),
  );
  if (runs.length === 0) throw new Error(`This is not a saved run of n8n. ${HOW}`);
  if (runs.length === 1 && runs[0] !== undefined)
    return { samples: [readExecution(runs[0], report, workflow)], refused: [] };
  const samples: Sample[] = [];
  const refused: string[] = [];
  for (const run of runs.slice(0, MAX_SAMPLES))
    try {
      samples.push(readExecution(run, report, workflow));
    } catch (error) {
      const why = error instanceof Error ? error.message : '';
      refused.push(`Run ${textOf(run.id)}: ${why}`);
    }
  if (runs.length > MAX_SAMPLES)
    refused.push(`Only the first ${String(MAX_SAMPLES)} runs of the file were read.`);
  return { samples, refused };
}

/** The sample as an example of the workflow. */
export const asExample = (one: Sample, workflowId: string): Example => ({
  id: '',
  workflowId,
  name: one.name,
  inputs: one.inputs,
  at: one.at,
  expected: { text: one.text, actions: [] },
  fromN8n: one.fromN8n,
  enabled: true,
  ...(one.notes.length > 0 && { note: one.notes.join('\n') }),
});
