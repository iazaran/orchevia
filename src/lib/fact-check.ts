/**
 * Checking the facts in a text as a step of a workflow, and beside the words
 * that go out. The TypeScript twin of `crates/core/src/fact_check.rs`.
 * `src/test/fact-check.json` and `src/test/data-change.json` pin both.
 */
import { referencedVariables, renderPromptStrict, stepOfResult } from './agents';
import {
  checkClaims,
  claimProblems,
  describeReport,
  type ClaimProblem,
  type ClaimReport,
  type ClaimRule,
  type ClaimSource,
  type ClaimVerdict,
  type Passage,
} from './claims';

export const SOURCE_FROM = ['text', 'file', 'folder', 'mail'] as const;
export type SourceFrom = (typeof SOURCE_FROM)[number];

/** Something that facts are compared with. */
export interface FactSource {
  name: string;
  from?: SourceFrom;
  /** The text or the path. For mails, whose mails they are. */
  text?: string;
  /** When a text was written. */
  at?: string;
  /** The customer wrote it, so it confirms nothing. */
  theirs?: boolean;
}

/** What "Check the facts" of a data step does. */
export interface FactCheck {
  /** Whom or what the text is about. */
  about?: string;
  sources: FactSource[];
  rules?: ClaimRule[];
  /** Verdicts that also pass. */
  pass?: ClaimVerdict[];
}

/** What a text was compared with, word for word. */
export interface Evidence {
  about: string;
  sources: ClaimSource[];
  rules: ClaimRule[];
  pass: ClaimVerdict[];
}

/** Something that a person let through once, and why. */
export interface Allowed {
  key: string;
  words: string;
  why: string;
  note: string;
}

/** What the person wants to let through this one time. */
export interface Allow {
  /** The step that sends the words. */
  nodeId: string;
  /** The step that checked them. Another check needs its own reason. An older
   * version of the page does not say it. */
  check?: string;
  key: string;
  note: string;
}

/** What speaks against something: the verdict, the why and the words of the
 * sources (`Reason` in `claims.rs`), in one line. */
function speaksAgainst(report: ClaimReport, key: string): string {
  const words = ({ source, words: said }: Passage): string[] => [source, said];
  const { takenBack, broken = [], claims, leftOut } = report;
  if (takenBack?.key === key)
    return JSON.stringify([takenBack.why, words(takenBack.passage)]);
  const rule = broken.find((one) => one.key === key);
  if (rule !== undefined) return JSON.stringify([rule.rule]);
  const claim = claims.find((one) => one.key === key);
  return JSON.stringify(
    claim === undefined
      ? [leftOut]
      : [claim.verdict, claim.why ?? '', ...(claim.passages ?? []).map(words)],
  );
}

/**
 * Names a problem of one check among those of all checks of a text, with what
 * speaks against it. A reason of the person belongs to what they saw then.
 */
export const noteKey = (
  { nodeId, report }: Pick<TextCheck, 'nodeId' | 'report'>,
  key: string,
): string => `${nodeId}\n${key}\n${speaksAgainst(report, key)}`;

type Notes = Readonly<Partial<Record<string, string>>>;

const isSameProblem = (one: string, other: string): boolean =>
  one.slice(0, one.lastIndexOf('\n')) === other.slice(0, other.lastIndexOf('\n'));

/** The reasons with another one for this problem, which takes the place of all
 * that were written about it before. */
export const withNote = (notes: Notes, key: string, note: string | undefined): Notes => ({
  ...Object.fromEntries(
    Object.entries(notes).filter(([one]) => !isSameProblem(one, key)),
  ),
  ...(note !== undefined && { [key]: note }),
});

/** Whether the person wrote a reason for this, and something else speaks against
 * it now. */
export const isOutOfDate = (notes: Notes, key: string): boolean =>
  notes[key] === undefined &&
  Object.entries(notes).some(
    ([one, note]) => isSameProblem(one, key) && (note ?? '').trim() !== '',
  );

/** The checked words of an action. */
export interface TextCheck {
  /** The step that checks. */
  nodeId: string;
  step: string;
  report: ClaimReport;
  pass?: ClaimVerdict[];
  evidence?: string;
  allowed?: Allowed[];
}

/** Why a text that waits for its yes cannot go out as it is. */
export interface NotReady {
  why: string;
  passage?: Passage;
}

const MOST_SOURCES = 20;
const MOST_RULES = 50;

/** What is missing in the settings (`fact_check::problems`). */
export function factCheckProblems(check: FactCheck): string[] {
  const { sources, rules = [] } = check;
  const found: string[] = [];
  if (sources.length === 0 && rules.length === 0)
    found.push('add at least one source to compare with.');
  if (sources.length > MOST_SOURCES)
    found.push(`use at most ${String(MOST_SOURCES)} sources.`);
  if (rules.length > MOST_RULES) found.push(`use at most ${String(MOST_RULES)} rules.`);
  const nobody = (check.about ?? '').trim() === '';
  for (const [index, source] of sources.entries()) {
    const name = source.name.trim();
    if (name === '') {
      found.push('give every source a name.');
      continue;
    }
    if (sources.slice(0, index).some((other) => other.name.trim() === name))
      found.push(`two sources have the name '${name}'.`);
    const from = source.from ?? 'text';
    const empty = (source.text ?? '').trim() === '';
    if (empty && from === 'text') found.push(`choose the text of '${name}'.`);
    else if (empty && from === 'file') found.push(`choose the file of '${name}'.`);
    else if (empty && from === 'folder') found.push(`choose the folder of '${name}'.`);
    else if (nobody && from === 'folder')
      found.push(
        `write whom the text is about, so that the right files of '${name}' are found.`,
      );
    else if (nobody && empty && from === 'mail')
      found.push(
        `write whom the text is about, so that the right mails of '${name}' are found.`,
      );
  }
  for (const rule of rules) {
    const says = rule.says.trim();
    if (says === '') {
      found.push('write every rule in your own words.');
      continue;
    }
    if (rule.never === 'words' && (rule.words ?? []).every((word) => word.trim() === ''))
      found.push(`write the words that '${says}' does not allow.`);
    if (rule.source !== undefined && !sources.some((one) => one.name === rule.source))
      found.push(`'${says}' names a source that is not there.`);
  }
  return found;
}

/** Every template of the settings. */
export const factCheckTemplates = (check: FactCheck): string[] => [
  ...check.sources.flatMap((source) => [source.text ?? '', source.at ?? '']),
  check.about ?? '',
];

function filled(template: string, vars: Record<string, string>): string {
  const result = renderPromptStrict(template, vars);
  if ('error' in result) throw new Error(result.error);
  return result.rendered;
}

/**
 * Whether a text comes from a mail. Anybody can write one, so it confirms nothing.
 * `steps`: those that give back the words of a mail (`mailSteps`). Mirrors
 * `Theirs::has`.
 */
export const isMail = (template: string, steps?: ReadonlySet<string>): boolean =>
  referencedVariables(template).some(
    (name) =>
      name.startsWith('input.mail') || steps?.has(stepOfResult(name) ?? '') === true,
  );

/** Whether the customer wrote this source: the person said so, it is from a mail, or
 * the file came with one. Mirrors `Theirs::wrote`. */
export function isTheirs(
  { theirs, from = 'text', text = '' }: FactSource,
  mails?: ReadonlySet<string>,
): boolean {
  if (theirs === true) return true;
  if (from === 'text') return isMail(text, mails);
  return from === 'file' && referencedVariables(text).includes('input.mailFiles');
}

/** Reads what only a run can read: a file, a folder, or mails. */
export type ReadSource = (source: FactSource, about: string) => ClaimSource[];

/** An optional file or folder that this run was not given (`not_given`). The
 * check goes on without it. */
export function notGiven(
  { from, text = '' }: FactSource,
  vars: Readonly<Record<string, string>>,
): boolean {
  return (
    (from === 'file' || from === 'folder') &&
    text.trim() !== '' &&
    referencedVariables(text).every((name) => vars[name] !== undefined) &&
    filled(text, vars).trim() === ''
  );
}

/** The sources of a check with their values (`fact_check::of_texts`). */
export function evidenceOf(
  check: FactCheck,
  vars: Record<string, string>,
  read: ReadSource = ({ name }) => {
    throw new Error(`The source '${name}' is only read while the workflow runs.`);
  },
  mails?: ReadonlySet<string>,
): Evidence {
  const about = filled(check.about ?? '', vars);
  const sources = check.sources.flatMap((source): ClaimSource[] => {
    if (notGiven(source, vars)) return [];
    if ((source.from ?? 'text') !== 'text') return read(source, about);
    const at = filled(source.at ?? '', vars).trim();
    return [
      {
        name: source.name.trim(),
        text: filled(source.text ?? '', vars),
        ...(at !== '' && { at }),
        ...(isTheirs(source, mails) && { theirs: true }),
      },
    ];
  });
  return { about, sources, rules: check.rules ?? [], pass: check.pass ?? [] };
}

export function compareText(evidence: Evidence, text: string): ClaimReport {
  const { sources, rules, pass } = evidence;
  const about = evidence.about.trim();
  return checkClaims({ text, sources, rules, pass, ...(about !== '' && { about }) });
}

/** The report in the row of a step that checked facts. */
export function reportIn(structuredJson: string | undefined): ClaimReport | null {
  if (structuredJson?.includes('"facts"') !== true) return null;
  try {
    const about = JSON.parse(structuredJson) as {
      facts?: { report?: ClaimReport };
    } | null;
    const report = about?.facts?.report;
    return Array.isArray(report?.claims) ? report : null;
  } catch {
    return null;
  }
}

/** The parts of a check that other steps can use, besides PASS or FAIL. */
export function factParts(
  structuredJson: string | undefined,
  say?: (text: string) => string,
): [string, string][] {
  const report = reportIn(structuredJson);
  if (report === null) return [];
  return [
    ['report', describeReport(report, say)],
    ['claims', JSON.stringify(report.claims, null, 2)],
  ];
}

/** What nobody let through (`TextCheck::open`). */
export function openProblems(check: TextCheck): ClaimProblem[] {
  const allowed = (check.allowed ?? []).map((one) => one.key);
  return claimProblems(check.report, check.pass).filter(
    (one) => !allowed.includes(one.key),
  );
}

/** One sentence about the first problem (`fact_check::why_not`). */
export function whyNot(
  report: ClaimReport,
  open: readonly ClaimProblem[],
): NotReady | null {
  const [first] = open;
  if (first === undefined) return null;
  const back = report.takenBack;
  if (back?.key === first.key) return { why: back.why, passage: back.passage };
  const passage = report.claims
    .find((claim) => claim.key === first.key)
    ?.passages?.at(-1);
  const words = first.words === '' ? '' : `“${first.words}”: `;
  const more =
    open.length === 1
      ? ''
      : open.length === 2
        ? ' One more is open.'
        : ` ${String(open.length - 1)} more are open.`;
  return {
    why: `${words}${first.why}${more}`,
    ...(passage !== undefined && { passage }),
  };
}

// --- the words that go out

/** The part of an action that a text comes from. */
export interface OutgoingPart {
  in: 'title' | 'content' | 'field' | 'json';
  /** The name of the value. */
  name?: string;
  text: string;
  /** Where the text starts in all the words together. */
  at: number;
}

/** What an action sends, as far as its words count. */
export interface OutgoingWords {
  title?: string;
  content: string;
  fields?: { name: string; value: string }[];
  json?: boolean;
}

const byCodePoint = (a: string, b: string): number => {
  const [x, y] = [Array.from(a), Array.from(b)];
  for (let index = 0; index < Math.min(x.length, y.length); index += 1) {
    const [one, other] = [x[index]?.codePointAt(0) ?? 0, y[index]?.codePointAt(0) ?? 0];
    if (one !== other) return one - other;
  }
  return x.length - y.length;
};

/** The texts and numbers in JSON, as a person reads them. */
function valuesIn(name: string, value: unknown): [string, string][] {
  if (typeof value === 'string' || typeof value === 'number')
    return [[name, String(value)]];
  if (Array.isArray(value)) return value.flatMap((item) => valuesIn(name, item));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value)
    .sort(([a], [b]) => byCodePoint(a, b))
    .flatMap(([key, item]) => valuesIn(key, item));
}

function parsed(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

/** A value that is only a number or a word needs its name to mean something. */
const nameBefore = (name: string, value: string): string =>
  name === '' || /\s/.test(value.trim()) ? '' : `${name}: `;

/** Everything that somebody will read, part by part (`Planned::outgoing`). */
export function outgoingParts(action: OutgoingWords): OutgoingPart[] {
  const parts: (Omit<OutgoingPart, 'at'> & { before: string })[] = [];
  const { title, fields = [] } = action;
  if (title !== undefined && title.trim() !== '')
    parts.push({ in: 'title', text: title, before: '' });
  if (fields.length === 0) {
    const json = action.json === true ? parsed(action.content) : null;
    if (json === null) parts.push({ in: 'content', text: action.content, before: '' });
    else
      for (const [name, text] of valuesIn('', json.value))
        parts.push({ in: 'json', name, text, before: nameBefore(name, text) });
  }
  for (const { name, value } of fields)
    parts.push({ in: 'field', name, text: value, before: nameBefore(name, value) });
  let at = 0;
  return parts.map(({ before, ...part }) => {
    const start = at + before.length;
    at = start + part.text.length + 2;
    return { ...part, at: start };
  });
}

/** All the words of an action as one text, exactly as they are checked. */
export function outgoingText(action: OutgoingWords): string {
  return outgoingParts(action)
    .map((part) =>
      part.name === undefined
        ? part.text
        : `${nameBefore(part.name, part.text)}${part.text}`,
    )
    .join('\n\n');
}

/** A piece of a text, and the problem that it belongs to. */
export interface TextPiece {
  text: string;
  problem?: ClaimProblem;
}

/** Cut a part of an action where its open problems start and end. */
export function markProblems(
  part: Pick<OutgoingPart, 'text' | 'at'>,
  checks: readonly TextCheck[],
): TextPiece[] {
  const marks = checks
    .flatMap((check) => {
      const open = openProblems(check);
      return [...check.report.claims, ...(check.report.broken ?? [])].flatMap((one) => {
        const problem = open.find((other) => other.key === one.key);
        const start = Math.max(0, one.start - part.at);
        const end = Math.min(part.text.length, one.end - part.at);
        return problem === undefined || end <= start ? [] : [{ start, end, problem }];
      });
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const pieces: TextPiece[] = [];
  let at = 0;
  for (const { start, end, problem } of marks) {
    // Two problems about the same words are both in the list below.
    if (start < at) continue;
    if (start > at) pieces.push({ text: part.text.slice(at, start) });
    pieces.push({ text: part.text.slice(start, end), problem });
    at = end;
  }
  if (at < part.text.length || pieces.length === 0)
    pieces.push({ text: part.text.slice(at) });
  return pieces;
}
