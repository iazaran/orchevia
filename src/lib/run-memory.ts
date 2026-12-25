/**
 * Run memory (v0.5.0): what earlier runs did, carried into later ones.
 * Mirrors `crates/core/src/run_memory.rs`; `render` is pinned to the Rust
 * implementation by `src/test/memory-render.json`.
 */
import type { NodeKind, StoredNodeResult, StoredRun, Workflow } from './workflow';
import { renderPromptStrict } from './agents';
import { isQuestionRow } from './questions';
import { errorToPassOn, isKeptBack } from './run-controls';

export const MEMORY_MAX_NAME_CHARS = 80;
export const MEMORY_MAX_SUMMARY_CHARS = 16_000;
export const MEMORY_MAX_ENTRY_CHARS = 6_000;
export const MEMORY_MIN_BUDGET_CHARS = 2_000;
export const MEMORY_MAX_BUDGET_CHARS = 32_000;
export const MEMORY_DEFAULT_BUDGET_CHARS = 8_000;
export const MEMORY_MAX_ENTRIES = 200;
export const MEMORY_KEEP_LATEST = 2;
const AGENT_EXCERPT_CHARS = 600;
const COMMAND_EXCERPT_CHARS = 300;
const DIGEST_LINE_CHARS = 160;
/** The newest run keeps at least this much when it is cut to fit. */
const MIN_NEWEST_CHARS = 200;
/** What one older run's line takes, at most (stamp, names and the digest). */
const DIGEST_ROOM = DIGEST_LINE_CHARS + 80;
const MAX_FILES = 20;
const MAX_LINKS = 10;

/** A named memory and its settings. */
export interface Memory {
  id: string;
  name: string;
  summary: string;
  budgetChars: number;
  summarizerProfileId?: string;
  lastCompactionError?: string;
  /** Read-only: how many entries it holds. */
  entryCount: number;
  /** Read-only: when the newest entry was added. */
  lastEntryAt?: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Sent with a save only: the summary the editor loaded. An unchanged
   * summary keeps what a summarizer wrote meanwhile; an edited one over a
   * newer summary is refused.
   */
  summaryBase?: string;
}

/** One run's notes in a memory. */
export interface MemoryEntry {
  id: number;
  memoryId: string;
  runId?: string;
  workflowName: string;
  status: string;
  text: string;
  /** Already part of the summary: kept for reference, not sent to runs. */
  folded: boolean;
  createdAt: string;
}

export interface MemoryDetail {
  memory: Memory;
  entries: MemoryEntry[];
  /** What the next run receives. */
  preview: string;
}

/** The memory a run continues, captured when it started. */
export interface RunMemory {
  id: string;
  name: string;
  text: string;
}

const chars = (text: string): string[] => Array.from(text);
const count = (text: string): number => chars(text).length;

export function oneLine(text: string): string {
  return text.split(/\s+/u).filter(Boolean).join(' ');
}

/** Lower-case, trimmed, inner spaces collapsed. */
export function memoryNameKey(name: string): string {
  return oneLine(name).toLowerCase();
}

/** A memory name as saved; throws why it cannot be one. */
export function cleanMemoryName(name: string): string {
  const clean = oneLine(name);
  if (clean === '') throw new Error('Name the memory.');
  if (count(clean) > MEMORY_MAX_NAME_CHARS)
    throw new Error(
      `A memory name can be at most ${String(MEMORY_MAX_NAME_CHARS)} characters.`,
    );
  if (/\p{Cc}/u.test(clean) || clean.includes('{{'))
    throw new Error('A memory name cannot hold line breaks or {{…}} variables.');
  return clean;
}

/** Why a memory's settings cannot be saved, or null. */
export function memoryProblem(memory: Memory): string | null {
  try {
    cleanMemoryName(memory.name);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (count(memory.summary) > MEMORY_MAX_SUMMARY_CHARS)
    return `The summary can be at most ${String(MEMORY_MAX_SUMMARY_CHARS)} characters.`;
  if (
    !Number.isInteger(memory.budgetChars) ||
    memory.budgetChars < MEMORY_MIN_BUDGET_CHARS ||
    memory.budgetChars > MEMORY_MAX_BUDGET_CHARS
  )
    return `A run can receive ${String(MEMORY_MIN_BUDGET_CHARS)}–${String(MEMORY_MAX_BUDGET_CHARS)} characters of memory.`;
  return null;
}

function head(text: string, max: number): string {
  const all = chars(text);
  if (all.length <= max) return text;
  return all.slice(0, Math.max(0, max - 1)).join('') + '…';
}

function tail(text: string, max: number): string {
  const all = chars(text);
  if (all.length <= max) return text;
  return '…' + all.slice(all.length - Math.max(0, max - 1)).join('');
}

function ends(text: string, max: number): string {
  const all = chars(text);
  if (all.length <= max) return text;
  const marker = '\n…\n';
  const room = Math.max(0, max - count(marker));
  const first = Math.ceil(room / 2);
  const last = room - first;
  return all.slice(0, first).join('') + marker + all.slice(all.length - last).join('');
}

/** Rust's `str::lines`: split on \n, drop one trailing empty line and \r. */
function lines(text: string): string[] {
  if (text === '') return [];
  const parts = text.split('\n');
  if (parts.at(-1) === '') parts.pop();
  return parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

function compactLines(text: string): string {
  return lines(text)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .join('\n');
}

/** `2026-11-30T14:02:11Z` as `2026-11-30 14:02 UTC`. */
export function memoryStamp(createdAt: string): string {
  const short = chars(createdAt).slice(0, 16).join('');
  if (count(short) < 16) return createdAt;
  return `${short.replaceAll('T', ' ')} UTC`;
}

const SECRET_PREFIXES = [
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'ghr_',
  'github_pat_',
  'glpat-',
  'xoxb-',
  'xoxp-',
  'xoxa-',
  'sk-',
  'sk_live_',
  'rk_live_',
  'AKIA',
  'ASIA',
  'AIza',
];

/** Opaque tokens replaced before notes are stored (git commit ids stay). */
export function scrubSecrets(text: string): string {
  return text.replace(/[A-Za-z0-9_-]+/g, (word) => {
    const isSha = (word.length === 40 || word.length === 64) && /^[0-9a-f]+$/.test(word);
    const known = SECRET_PREFIXES.some(
      (prefix) => word.startsWith(prefix) && word.length >= prefix.length + 12,
    );
    // A long unbroken run of letters and digits; names built from short words
    // (`feature-pay-121-add-refund`, a UUID, a test name) stay.
    const opaque =
      word.length >= 32 &&
      word
        .split(/[-_]/)
        .some(
          (part) =>
            part.length >= 24 &&
            !((part.length === 40 || part.length === 64) && /^[0-9a-f]+$/.test(part)) &&
            /[0-9]/.test(part) &&
            /[A-Za-z]/.test(part),
        );
    return known || (opaque && !isSha) ? '[redacted]' : word;
  });
}

/** `https://user:secret@host/…` without the `user:secret@` (mirrors Rust). */
export function stripUrlCredentials(text: string): string {
  let out = '';
  let rest = text;
  for (;;) {
    const at = rest.indexOf('://');
    if (at < 0) break;
    out += rest.slice(0, at + 3);
    const after = rest.slice(at + 3);
    const match = /[/?#\s"']/.exec(after);
    const end = match === null ? after.length : match.index;
    const authority = after.slice(0, end);
    const i = authority.lastIndexOf('@');
    out += i >= 0 ? authority.slice(i + 1) : authority;
    rest = after.slice(end);
  }
  return out + rest;
}

/** Control characters other than line breaks and tabs become spaces. */
export function stripControls(text: string): string {
  return text.replace(/[\p{Cc}]/gu, (c) => (c === '\n' || c === '\t' ? c : ' '));
}

/** The words of an input name: `dbPassword` and `db_password` read `db password`. */
function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

/** Inputs whose values are never copied into a memory (mirrors Rust). */
function sensitiveInput(name: string): boolean {
  const words = nameWords(name);
  const single = new Set([
    'password',
    'passwd',
    'pwd',
    'passphrase',
    'secret',
    'secrets',
    'token',
    'tokens',
    'apikey',
    'credential',
    'credentials',
    'auth',
    'authorization',
    'cookie',
    'cookies',
    'privatekey',
    'pat',
  ]);
  const pairs = [
    'api key',
    'private key',
    'access key',
    'secret key',
    'license key',
    'signing key',
    'encryption key',
    'ssh key',
    'deploy key',
    'client secret',
  ];
  return (
    words.some((w) => single.has(w)) ||
    words.slice(1).some((w, i) => pairs.includes(`${words[i] ?? ''} ${w}`))
  );
}

function cleanForMemory(text: string): string {
  return scrubSecrets(stripUrlCredentials(stripControls(text)));
}

const KIND_LABEL: Record<NodeKind, string> = {
  agent: 'AI step',
  command: 'command',
  approval: 'approval',
  condition: 'condition',
  git: 'Git',
  github: 'GitHub',
  ticket: 'ticket',
  mcp: 'MCP tool',
  workflow: 'workflow',
  http: 'web page or service',
  data: 'list',
  wait: 'wait',
  message: 'message',
  file: 'file',
  start: 'start',
  end: 'end',
};

function linksIn(text: string, found: string[]): void {
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    const start = word.indexOf('https://');
    if (start < 0) continue;
    const link = word.slice(start).replace(/[.,;:)\]>"'`*]+$/, '');
    if (link.length > 'https://'.length && count(link) <= 200 && !found.includes(link))
      found.push(link);
  }
}

/** The notes a finished run adds to its memory (mirrors `build_entry`). */
export function buildMemoryEntry(
  workflow: Workflow,
  run: Pick<StoredRun, 'inputs'>,
  rows: StoredNodeResult[],
): string {
  let out = '';
  const inputs = Object.entries(run.inputs ?? {})
    .filter((pair): pair is [string, string] => typeof pair[1] === 'string')
    .filter(([, value]) => value.trim() !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (inputs.length > 0)
    out += `Inputs: ${inputs
      .map(([key, value]) =>
        sensitiveInput(key)
          ? `${key} = [redacted]`
          : `${key} = ${head(oneLine(cleanForMemory(value)), 200)}`,
      )
      .join(' · ')}\n`;
  const order: string[] = [];
  const latest = new Map<string, StoredNodeResult>();
  for (const row of rows) {
    if (
      row.status === 'checked' ||
      isQuestionRow(row.status) ||
      row.nodeId.startsWith('__') ||
      row.nodeId === 'run'
    )
      continue;
    if (!latest.has(row.nodeId)) order.push(row.nodeId);
    latest.set(row.nodeId, row);
  }
  const steps: string[] = [];
  const files: string[] = [];
  const links: string[] = [];
  for (const id of order) {
    const row = latest.get(id);
    if (row === undefined) continue;
    const node = workflow.nodes.find((n) => n.id === id);
    const kind = node?.type;
    if (kind === 'start' || kind === 'end' || row.status === 'skipped') continue;
    const label = node?.label !== undefined && node.label.trim() !== '' ? node.label : id;
    let status = row.status;
    // `?? 0` also covers a JSON null from the desktop backend.
    const exitCode = row.exitCode ?? 0;
    if (exitCode !== 0) status += `, exit ${String(exitCode)}`;
    // Cleaned before excerpting, so a cut never leaves half a token.
    // No later run works from an answer that did not count.
    const stdout = isKeptBack(row) ? '' : cleanForMemory(row.stdout);
    const body = compactLines(stdout);
    const excerpt =
      kind === 'agent'
        ? head(body, AGENT_EXCERPT_CHARS)
        : kind === 'approval'
          ? head(oneLine(stdout), 200)
          : kind === 'condition'
            ? ''
            : tail(body, COMMAND_EXCERPT_CHARS);
    const errorText = errorToPassOn(row) ?? '';
    const error =
      errorText.trim() !== '' && row.status !== 'succeeded'
        ? ` Error: ${head(oneLine(cleanForMemory(errorText)), 200)}`
        : '';
    steps.push(
      `- ${head(oneLine(label), 80)} (${kind === undefined ? 'step' : KIND_LABEL[kind]}, ${status})${
        excerpt === '' ? '' : `:\n  ${excerpt.replaceAll('\n', '\n  ')}`
      }${error}`,
    );
    linksIn(stdout, links);
    let meta: unknown;
    try {
      meta = JSON.parse(row.structuredJson ?? '{}');
    } catch {
      meta = null;
    }
    if (typeof meta === 'object' && meta !== null) {
      const record = meta as {
        agentDigest?: { files?: { path?: unknown; change?: unknown }[] };
        url?: unknown;
      };
      for (const file of record.agentDigest?.files ?? []) {
        const path = typeof file.path === 'string' ? stripControls(file.path) : '';
        const change = typeof file.change === 'string' ? file.change : '';
        if (path === '') continue;
        const item = change === '' || change === 'edited' ? path : `${path} (${change})`;
        if (!files.includes(item)) files.push(item);
      }
      if (typeof record.url === 'string') linksIn(cleanForMemory(record.url), links);
    }
  }
  if (steps.length > 0) out += `Steps:\n${steps.join('\n')}\n`;
  if (files.length > 0) {
    const extra = Math.max(0, files.length - MAX_FILES);
    out += `Files changed: ${files.slice(0, MAX_FILES).join(', ')}${
      extra > 0 ? ` and ${String(extra)} more` : ''
    }\n`;
  }
  if (links.length > 0) out += `Links: ${links.slice(0, MAX_LINKS).join(' ')}\n`;
  if (out === '') out = 'No step reported anything.\n';
  // A sensitive input's value is removed wherever a step echoed it.
  let cleaned = cleanForMemory(out.trimEnd());
  for (const [key, value] of inputs) {
    const trimmed = value.trim();
    if (sensitiveInput(key) && Array.from(trimmed).length >= 3)
      cleaned = cleaned.replaceAll(trimmed, '[redacted]');
  }
  return head(cleaned, MEMORY_MAX_ENTRY_CHARS);
}

function entryHeader(entry: MemoryEntry): string {
  return `\n--- ${memoryStamp(entry.createdAt)} · ${oneLine(entry.workflowName)} · ${entry.status}\n`;
}

function entryBlock(entry: MemoryEntry): string {
  return `${entryHeader(entry)}${entry.text.trimEnd()}\n`;
}

/**
 * One line about an entry: its inputs and its first step with what that step
 * reported (mirrors `entry_headline`).
 */
export function memoryEntryHeadline(text: string): string {
  const all = lines(text)
    .map((line) => line.trim())
    .filter((line) => line !== '' && line !== 'Steps:');
  const inputsLine = all.find((line) => line.startsWith('Inputs: '));
  const inputs = inputsLine?.slice('Inputs: '.length);
  const index = all.findIndex((line) => line.startsWith('- '));
  let step: string | undefined;
  if (index >= 0) {
    step = (all[index] ?? '').replace(/^(- )+/, '');
    const next = all[index + 1];
    if (
      next !== undefined &&
      !next.startsWith('- ') &&
      !next.startsWith('Files changed: ') &&
      !next.startsWith('Links: ')
    )
      step += ` ${next}`;
  }
  const parts = [inputs, step].filter((part): part is string => part !== undefined);
  return oneLine(parts.length === 0 ? (all[0] ?? '') : parts.join(' — '));
}

function digestLine(entry: MemoryEntry): string {
  return `- ${memoryStamp(entry.createdAt)} · ${oneLine(entry.workflowName)} · ${entry.status}: ${head(memoryEntryHeadline(entry.text), DIGEST_LINE_CHARS)}\n`;
}

/** What an AI step's memory section starts with; rendering leaves room for it. */
const AGENT_SECTION_HEADING =
  "\n\nMemory from earlier runs (context only; this step's instructions above come first):\n";

/** What a run receives from a memory, never more than its budget. */
export function renderMemory(memory: Memory, entries: MemoryEntry[]): string {
  // The heading an AI step's section starts with counts too.
  const fullBudget = Math.min(
    MEMORY_MAX_BUDGET_CHARS,
    Math.max(MEMORY_MIN_BUDGET_CHARS, memory.budgetChars),
  );
  const budget = fullBudget - count(AGENT_SECTION_HEADING);
  let out = `Memory "${oneLine(memory.name)}": notes Orchevia keeps between workflow runs, oldest first. Continue from them, and check details that matter before relying on them.\n`;
  const summary = memory.summary.trim();
  if (summary !== '')
    out += `\nSummary so far:\n${ends(summary, Math.floor(budget / 2))}\n`;
  const open = entries.filter((entry) => !entry.folded);
  let remaining = Math.max(0, budget - count(out));
  const full: string[] = [];
  const digests: string[] = [];
  let omitted = 0;
  let shortening = false;
  // Room for the note about left-out runs and the digests' heading.
  const reserve = 120;
  for (const entry of [...open].reverse()) {
    if (!shortening) {
      const block = entryBlock(entry);
      const size = count(block);
      if (size + reserve <= remaining) {
        remaining -= size;
        full.push(block);
        continue;
      }
      shortening = true;
      // The run this one continues is never only a line: cut it to fit,
      // leaving room for a few older runs' lines when it can.
      const header = entryHeader(entry);
      const whole = Math.max(0, remaining - reserve - (count(header) + 1));
      const older = Math.min(open.length - 1, 3) * DIGEST_ROOM;
      const room = whole - older >= MIN_NEWEST_CHARS ? whole - older : whole;
      if (full.length === 0 && room >= MIN_NEWEST_CHARS) {
        const cut = `${header}${ends(entry.text.trimEnd(), room)}\n`;
        remaining -= count(cut);
        full.push(cut);
        continue;
      }
    }
    const line = digestLine(entry);
    const size = count(line);
    if (size + reserve <= remaining) {
      remaining -= size;
      digests.push(line);
    } else omitted += 1;
  }
  if (omitted > 0)
    out += `\n(${String(omitted)} older run${omitted === 1 ? '' : 's'} left out to stay within ${String(fullBudget)} characters.)\n`;
  if (digests.length > 0) {
    out += '\nEarlier runs, shortened:\n';
    for (const line of [...digests].reverse()) out += line;
  }
  for (const block of [...full].reverse()) out += block;
  if (open.length === 0 && summary === '')
    out += '\nNo runs yet: this is the first one.\n';
  return head(out.trimEnd(), budget);
}

/** The section an AI step's prompt ends with when its run continues a memory. */
export function memoryAgentSection(memory: RunMemory): string {
  return `${AGENT_SECTION_HEADING}${stripControls(memory.text)}`;
}

/** Whether open entries no longer fit the budget, so older ones should fold. */
export function memoryNeedsCompaction(memory: Memory, entries: MemoryEntry[]): boolean {
  const open = entries.filter((entry) => !entry.folded);
  if (open.length <= MEMORY_KEEP_LATEST) return false;
  // Anything shortened or left out when runs read it means older runs should
  // fold into the summary.
  const rendered = renderMemory(memory, entries);
  if (!open.every((entry) => rendered.includes(entryBlock(entry).trimEnd()))) return true;
  const total =
    count(memory.summary) +
    open.reduce((sum, entry) => sum + count(entryBlock(entry)), 0);
  return total > memory.budgetChars;
}

/** Entries a compaction folds: every open one but the newest two. */
export function entriesToFold(entries: MemoryEntry[]): MemoryEntry[] {
  const open = entries.filter((entry) => !entry.folded);
  return open.length <= MEMORY_KEEP_LATEST
    ? []
    : open.slice(0, open.length - MEMORY_KEEP_LATEST);
}

/** Characters a compacted summary may use: half the budget. */
export function memorySummaryLimit(memory: Memory): number {
  const budget =
    Math.min(
      MEMORY_MAX_BUDGET_CHARS,
      Math.max(MEMORY_MIN_BUDGET_CHARS, memory.budgetChars),
    ) - count(AGENT_SECTION_HEADING);
  return Math.min(Math.floor(budget / 2), MEMORY_MAX_SUMMARY_CHARS);
}

/** Shorten a summary to its limit (the browser preview's "summarizer"). */
export function limitSummary(text: string, limit: number): string {
  return head(text, limit);
}

/**
 * The memory name a run continues: the start form's choice (blank = none),
 * else the workflow default, with `{{input.…}}` and `{{workflow.name}}`
 * filled in. A name using an input the run left blank resolves to none.
 */
export function resolveRunMemoryName(
  workflow: Workflow,
  requested: string | undefined,
  inputs: Record<string, string>,
): string | null {
  const template = (
    requested !== undefined ? requested : (workflow.defaults?.memory ?? '')
  ).trim();
  if (template === '') return null;
  const vars: Record<string, string> = {
    'workflow.name': workflow.name,
    'workflow.id': workflow.id,
  };
  for (const [key, value] of Object.entries(inputs))
    if (value.trim() !== '') vars[`input.${key}`] = oneLine(value);
  const result = renderPromptStrict(template, vars);
  if ('error' in result || result.rendered.trim() === '') return null;
  // What inputs bring never refuses a run: braces and control characters are
  // neutralized and a long name is cut to fit.
  const rendered = chars(oneLine(stripControls(result.rendered)).replaceAll('{{', '{ {'))
    .slice(0, MEMORY_MAX_NAME_CHARS)
    .join('');
  return cleanMemoryName(rendered);
}
