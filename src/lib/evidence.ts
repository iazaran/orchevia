/**
 * The checks of a run, and what else is certain about it (mirror of
 * `orchevia-core` `evidence.rs`), with the sentences for it. The page and the copy
 * to share use the same ones.
 */
import { AUTOMATIC, nameOfLanguage, type AskedLanguage } from './answer-language';
import { andList, shown, t } from './language';
import { didInstead, type Why } from './no-answer';
import { opinionLine, opinionNotes, pointState, quoteState } from './opinion-words';
import { checkerName, saidNow, type OpinionPoint, type Opinions } from './second-opinion';
import {
  kindWords,
  STATE_PILL,
  STATE_WORDS,
  type OutsideKind,
  type OutsideProof,
  type OutsideState,
} from './actions';
import { formatBytes } from './outputs';
import { formatTime } from './time';
import { conditionText } from './plain-condition';
import type { RunStatus, Workflow } from './workflow';

export type Practice = 'dryRun' | 'rehearsal' | 'pastWork';

/** Something is not as it was when it was read or checked. */
export interface ChangedSince {
  at?: string;
  /** The commit of now. */
  revision?: string;
  names?: string[];
  gone?: boolean;
}

export interface Subject {
  kind:
    | 'file'
    | 'folder'
    | 'commit'
    | 'pullRequest'
    | 'table'
    | 'message'
    | 'draft'
    | 'comment';
  /** `made`: new or changed, nobody noted which. */
  how: 'new' | 'changed' | 'made' | 'deleted' | 'read' | 'sent';
  name: string;
  place?: string;
  step?: string;
  size?: number;
  /** The SHA-256 of a file, or a commit. */
  version?: string;
  externalId?: string;
  at?: string;
  rows?: { added: number; already: number; waiting: number };
  now: 'same' | 'changed' | 'putBack' | 'notAsked' | 'unknown';
  changed?: ChangedSince;
  /** When an online service was asked last. */
  askedAt?: string;
}

export type CheckOutcome = 'passed' | 'failed' | 'yes' | 'no' | 'skipped' | 'unknown';

export interface Check {
  /** Names this line, for the statements that stand beside it. */
  key: string;
  nodeId: string;
  step: string;
  kind:
    | 'tests'
    | 'command'
    | 'condition'
    | 'facts'
    | 'records'
    | 'invoices'
    | 'online'
    | 'yours';
  what: string;
  outcome: CheckOutcome;
  at?: string;
  exitCode?: number;
  tests?: { passed: number; failed: number; skipped: number };
  /** The program of an AI ran it inside its step. */
  byAi?: boolean;
  /** A condition that only looked at the words of an AI. */
  readsAi?: boolean;
  /** The result comes from an earlier run. */
  earlier?: boolean;
  skipped?: 'otherWay' | 'leftOut' | 'notReached' | 'sample' | 'onlyShown';
  detail?: string;
  repairedAt?: string;
  /** A later try of the same check stands instead. */
  superseded?: boolean;
  ranOn?: { commit: string; files: number; nowCommit?: string };
  changed?: ChangedSince;
}

/** What an AI step says. Never a result. */
export interface Statement {
  nodeId: string;
  step: string;
  at?: string;
  good?: boolean;
  severity?: string;
  findings: number;
  words: string;
  /** `beside` has the keys of the checks that ran. Empty: no step ran one. */
  claims?: { words: string; beside: string[] }[];
  /** Tests that it proposes and that no step ran. */
  proposals?: string[];
  changed?: ChangedSince;
}

export interface Disagreement {
  /** The same place with another level, and not another verdict. */
  onlyLevel?: boolean;
  file?: string;
  line?: number;
  sides: {
    nodeId: string;
    step: string;
    good?: boolean;
    severity?: string;
    words: string;
  }[];
  wentOn?: { step: string; answer: boolean; with?: string[]; next?: string };
  person?: { step: string; approved: boolean };
  tested?: { value: string; step: string; outcome: CheckOutcome; line: string }[];
  proposals?: string[];
  settled?: boolean;
}

/** What other AIs said about the answer of a step (`second-opinion.ts`). */
export interface CheckedAnswer extends Opinions {
  nodeId: string;
  step: string;
  at?: string;
  /** The run waits for the person to decide. */
  waits?: boolean;
  /** The step failed because of it. */
  failed?: boolean;
  /** The result comes from an earlier run. */
  earlier?: boolean;
  /** On which device the person decided. */
  device?: DecidedOn;
}

/** Where a person decided. Without a name it was on the computer itself. */
export interface DecidedOn {
  browser?: string;
}

export interface Decision {
  kind:
    | 'approved'
    | 'rejected'
    | 'byItself'
    | 'answered'
    | 'feedback'
    | 'entries'
    | 'looked'
    | 'leftOut'
    | 'letPass';
  step: string;
  at: string;
  words?: string;
  changedWords?: string[];
  allowed?: { words: string; why: string; note: string }[];
  /** The checks that the words of the person break. */
  broken?: { words: string; why: string; note: string }[];
  answers?: { question: string; answer: string }[];
  result?: string;
  again?: string[];
  count?: number;
  /** Not there: nobody wrote it down then. */
  device?: DecidedOn;
}

export interface SentOutside {
  id: number;
  step: string;
  kind: OutsideKind;
  target: string;
  account?: string;
  title?: string;
  state: OutsideState;
  proof: OutsideProof;
  externalId?: string;
  url?: string;
  problem?: string;
  at: string;
}

export interface OpenThing {
  kind:
    | 'unknown'
    | 'notSent'
    | 'entries'
    | 'approval'
    | 'questions'
    | 'checkFailed'
    | 'checkSkipped'
    | 'fact'
    | 'allowed'
    | 'step'
    | 'feedback'
    | 'changed'
    | 'claim'
    | 'disagreement'
    | 'opinion'
    | 'notChecked';
  step?: string;
  words?: string;
  note?: string;
  count?: number;
}

/** A step that another AI did, because the first one did not answer. */
export interface DoneInstead {
  step: string;
  at: string;
  why: Why;
  first: string;
  by: string;
}

/** The language that an AI step was asked for. Nobody tests its answer for it. */
export interface AskedFor extends AskedLanguage {
  step: string;
  at: string;
}

export interface Evidence {
  runId: string;
  workflowName: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  practice?: Practice;
  counts: {
    ran: number;
    failed: number;
    skipped: number;
    repaired: number;
    outdated: number;
    open: number;
  };
  about: Subject[];
  checks: Check[];
  statements: Statement[];
  disagreements: Disagreement[];
  /** Not there when no other AI was to check an answer. */
  opinions?: CheckedAnswer[];
  /** Not there when every AI answered. */
  instead?: DoneInstead[];
  /** Not there when no step had a text to answer or a language of its own. */
  languages?: AskedFor[];
  decisions: Decision[];
  outside: SentOutside[];
  open: OpenThing[];
  /** When the files of the computer were compared. */
  lookedAt: string;
  /** Something that only an online service can tell. */
  canAsk: boolean;
  askProblem?: string;
  /** Lines that are not shown, because there are too many. */
  leftOut: number;
  /** Files that this browser may not see. */
  hidden: number;
}

// --- the first line

/** “1 check ran.” or “3 checks ran.”: two whole sentences, with one number. */
const either = (count: number, one: string, more: (n: string) => string): string =>
  count === 1 ? one : more(String(count));

export const PRACTICE_WORDS: Record<Practice, { label: string; hint: string }> = {
  dryRun: {
    label: 'Dry run',
    hint: 'This was a dry run with sample results. No step did real work, so nothing here proves a real result.',
  },
  rehearsal: {
    label: 'Rehearsal',
    hint: 'This was a rehearsal. What goes outside was only shown, so nothing here proves that something was sent or changed.',
  },
  pastWork: {
    label: 'Test on past work',
    hint: 'This was a test on past work. What goes outside was only shown, so nothing here proves a new result.',
  },
};

/** What ran and what is open, in a few short sentences. */
export function firstLine({
  counts,
  status,
  checks,
  statements,
  practice,
}: Evidence): string {
  const { ran, failed, skipped, repaired, outdated, open } = counts;
  const said: string[] = [];
  const over = status !== 'running' && status !== 'paused';
  if (!over) said.push('This run is not over yet. This is what is known so far.');
  if (ran === 0 && skipped === 0) {
    said.push('No test or check ran.');
    // A dry run has no answer of an AI, and other runs have none to read either.
    if (over && statements.length > 0 && practice !== 'dryRun')
      said.push('Read the answer yourself before you use it.');
  } else if (ran === 0)
    said.push(
      either(
        skipped,
        'No check ran, 1 was skipped.',
        (n) => `No check ran, ${n} were skipped.`,
      ),
    );
  else if (skipped === 0)
    said.push(either(ran, '1 check ran.', (n) => `${n} checks ran.`));
  else if (ran === 1)
    said.push(
      either(
        skipped,
        '1 check ran, 1 was skipped.',
        (n) => `1 check ran, ${n} were skipped.`,
      ),
    );
  else
    said.push(
      either(
        skipped,
        `${String(ran)} checks ran, 1 was skipped.`,
        (n) => `${String(ran)} checks ran, ${n} were skipped.`,
      ),
    );
  // The list below has more lines than this number, and says so here.
  const replaced = checks.filter((check) => check.superseded === true).length;
  if (replaced > 0)
    said.push(
      either(
        replaced,
        'The list also has 1 earlier try of one of these checks.',
        (n) => `The list also has ${n} earlier tries of these checks.`,
      ),
    );
  const before = checks.filter(
    ({ superseded, earlier, outcome }) =>
      superseded !== true && earlier === true && outcome !== 'skipped',
  ).length;
  if (before > 0)
    said.push(
      either(
        before,
        '1 result in the list comes from an earlier run.',
        (n) => `${n} results in the list come from an earlier run.`,
      ),
    );
  if (failed > 0)
    said.push(either(failed, '1 check failed.', (n) => `${n} checks failed.`));
  if (repaired > 0)
    said.push(
      either(
        repaired,
        '1 check failed at first and passed later.',
        (n) => `${n} checks failed at first and passed later.`,
      ),
    );
  if (outdated > 0)
    said.push(
      either(outdated, '1 thing changed since.', (n) => `${n} things changed since.`),
    );
  if (open > 0)
    said.push(either(open, '1 thing is open.', (n) => `${n} things are open.`));
  // Without a check it would sound as if somebody had looked.
  else if (ran > 0) said.push('Nothing is open.');
  return said.join(' ');
}

/** Whether something of the run can be another one by now. */
export const comparable = ({ checks, about, canAsk, hidden }: Evidence): boolean =>
  checks.length > 0 || about.length > 0 || canAsk || hidden > 0;

/** What an AI says and the language that it was asked for stand in the answer. */
const IN_THE_ANSWER: ReadonlySet<ProofGroupId> = new Set(['statements', 'languages']);

/** Whether the run has nothing that is worth more than one line: no check, nothing
 * open, nothing sent or changed, and no answer that somebody looked at. */
export const nothingToShow = (evidence: Evidence): boolean =>
  evidence.counts.ran === 0 &&
  evidence.counts.skipped === 0 &&
  evidence.counts.open === 0 &&
  evidence.practice === undefined &&
  evidence.leftOut === 0 &&
  !comparable(evidence) &&
  proofGroups(evidence).every(({ id }) => IN_THE_ANSWER.has(id));

// --- the lines

export interface ProofNote {
  /** A sentence of Orchevia. */
  words: string;
  /** What a person, a program or an AI wrote. */
  quote?: string;
  tone?: 'warn';
}

export interface ProofLine {
  key: string;
  state?: { words: string; pill: string };
  title: string;
  /** The title is a sentence of Orchevia, and no name or quote. */
  ours?: true;
  /** The exact place, when the title is short. */
  place?: string;
  url?: string;
  /** Small facts: the step, the time, the size. */
  /** Names and words of the app, in the language of the person. */
  about: string[];
  at?: string;
  notes: ProofNote[];
}

export type ProofGroupId =
  | 'open'
  | 'checks'
  | 'opinions'
  | 'disagreements'
  | 'statements'
  | 'instead'
  | 'languages'
  | 'decisions'
  | 'outside'
  | 'about';

export interface ProofGroup {
  id: ProofGroupId;
  title: string;
  hint?: string;
  lines: ProofLine[];
}

const OK = 'status-succeeded';
const BAD = 'status-failed';
const LOOK = 'status-paused';
const CALM = 'status-cancelled';

const placeOf = (place: string | undefined): Pick<ProofLine, 'url' | 'place'> =>
  place === undefined
    ? {}
    : /^https:\/\/[^\s]+$/i.test(place)
      ? { url: place }
      : { place };

/** The first letters of a commit or a checksum tell enough on a page. */
const brief = (version: string): string => version.slice(0, 10);

/** “Changed since”, with the time or the commit when somebody knows it. */
export function changedWords({ at, revision, gone }: ChangedSince): string {
  if (revision !== undefined && revision !== '')
    return `Changed since. The newest commit is ${brief(revision)}.`;
  if (gone === true) return 'Changed since. It is not there any more.';
  if (at !== undefined) return `Changed since, on ${formatTime(at)}.`;
  return 'Changed since.';
}

function changedNote(changed: ChangedSince | undefined): ProofNote[] {
  if (changed === undefined) return [];
  const names = changed.names?.join(', ') ?? '';
  return [
    { words: changedWords(changed), tone: 'warn', ...(names !== '' && { quote: names }) },
  ];
}

const HOW: Record<Subject['how'], string> = {
  new: 'New',
  changed: 'Changed',
  made: 'Made or changed',
  deleted: 'Deleted',
  read: 'Read',
  sent: 'Sent',
};
const KIND: Record<Subject['kind'], string> = {
  file: 'File',
  folder: 'Folder',
  commit: 'Commit',
  pullRequest: 'Pull request',
  table: 'Table',
  message: 'Message',
  draft: 'Draft',
  comment: 'Comment',
};

/** Each of them once: a step is often called what it does. */
const present = (words: (string | undefined | false)[]): string[] => [
  ...new Set(
    words.filter((word): word is string => typeof word === 'string' && word !== ''),
  ),
];

function subjectLine(one: Subject, index: number): ProofLine {
  const online = one.kind === 'commit' || one.kind === 'pullRequest';
  const notes: ProofNote[] = [];
  if (one.rows !== undefined) {
    const { added, already, waiting } = one.rows;
    notes.push({
      words: either(added, '1 row was added.', (n) => `${n} rows were added.`),
    });
    if (already > 0)
      notes.push({
        words: either(already, '1 was there already.', (n) => `${n} were there already.`),
      });
    if (waiting > 0)
      notes.push({
        words: either(waiting, '1 waits for a person.', (n) => `${n} wait for a person.`),
      });
  }
  if (one.now === 'changed')
    notes.push(
      ...(one.kind === 'commit'
        ? [
            {
              words: 'Changed since. No branch has this commit any more.',
              tone: 'warn' as const,
            },
          ]
        : changedNote(one.changed ?? {})),
    );
  else if (one.now === 'putBack')
    notes.push({ words: 'Somebody put back what was there before the run.' });
  else if (one.now === 'notAsked')
    notes.push({ words: 'Nobody has asked GitHub yet whether it changed.' });
  else if (one.now === 'unknown' && one.kind !== 'table')
    notes.push({ words: 'It cannot be compared with how it is now.' });
  else if (one.now === 'same' && one.how !== 'sent' && one.how !== 'deleted')
    notes.push({ words: 'It is still the same.' });
  return {
    key: `about ${String(index)}`,
    state: {
      words: one.now === 'changed' ? 'Changed since' : HOW[one.how],
      pill: one.now === 'changed' ? LOOK : CALM,
    },
    title: one.name === '' ? shown(KIND[one.kind]) : one.name,
    ...placeOf(one.place),
    about: present([
      shown(KIND[one.kind]),
      one.now === 'changed' && shown(HOW[one.how]),
      one.step,
      one.size !== undefined && formatBytes(one.size),
      one.version !== undefined &&
        (online || one.kind === 'comment'
          ? t('commit {0}', [brief(one.version)])
          : `SHA-256 ${brief(one.version)}`),
      one.externalId !== undefined && `id ${one.externalId}`,
    ]),
    ...(one.at !== undefined && { at: one.at }),
    notes,
  };
}

const OUTCOME: Record<CheckOutcome, { words: string; pill: string }> = {
  passed: { words: 'Passed', pill: OK },
  failed: { words: 'Failed', pill: BAD },
  yes: { words: 'Yes', pill: CALM },
  no: { words: 'No', pill: CALM },
  skipped: { words: 'Skipped', pill: LOOK },
  unknown: { words: 'Unclear', pill: LOOK },
};
const CHECK: Record<Check['kind'], string> = {
  tests: 'Tests',
  command: 'Command',
  condition: 'Decision',
  facts: 'Facts compared with sources',
  records: 'Entries for a table',
  invoices: 'E-invoices, tested by their rules',
  online: 'Checks on GitHub',
  yours: 'Check from a correction',
};
const WHY_SKIPPED: Record<NonNullable<Check['skipped']>, string> = {
  otherWay: 'It was not needed, because the run went another way.',
  leftOut: 'A person left this step out.',
  notReached: 'The run ended before this step.',
  sample: 'A dry run uses a sample result, so this did not run.',
  onlyShown: 'It was only shown and did not run.',
};

export function countsOfTests({
  passed,
  failed,
  skipped,
}: NonNullable<Check['tests']>): string {
  const said = [either(passed, '1 test passed.', (n) => `${n} tests passed.`)];
  if (failed > 0)
    said.push(either(failed, '1 test failed.', (n) => `${n} tests failed.`));
  if (skipped > 0)
    said.push(either(skipped, '1 test was skipped.', (n) => `${n} tests were skipped.`));
  return said.join(' ');
}

/** What Orchevia itself says about a check, and no program. */
const BY_THE_APP: ReadonlySet<Check['kind']> = new Set(['facts', 'records', 'invoices']);

function checkLine(one: Check): ProofLine {
  const notes: ProofNote[] = [];
  // A person knows a decision by its step, and a command by its words.
  const byStep = one.kind === 'condition' || one.what === '';
  if (one.kind === 'condition' && one.what !== '')
    notes.push({ words: 'It asked:', quote: one.what });
  if (one.skipped !== undefined) notes.push({ words: WHY_SKIPPED[one.skipped] });
  if (one.tests !== undefined) notes.push({ words: countsOfTests(one.tests) });
  if (one.detail !== undefined)
    notes.push({
      words: one.outcome === 'failed' ? 'It says:' : 'In short:',
      quote: BY_THE_APP.has(one.kind) ? shown(one.detail) : one.detail,
    });
  if (one.repairedAt !== undefined)
    notes.push({ words: `A later try passed, on ${formatTime(one.repairedAt)}.` });
  else if (one.superseded === true)
    notes.push({ words: 'A later try of the same check counts instead.' });
  if (one.byAi === true)
    notes.push({
      words:
        'An AI ran this inside its step. Its program reported how it ended, not the AI.',
    });
  if (one.readsAi === true)
    notes.push({
      words: 'This only looks at the answer of an AI. It checks no result.',
    });
  if (one.earlier === true)
    notes.push({ words: 'The result comes from an earlier run. It did not run again.' });
  if (one.ranOn !== undefined) {
    const { commit, files, nowCommit } = one.ranOn;
    notes.push({
      words:
        files === 0
          ? `It ran on commit ${brief(commit)}.`
          : either(
              files,
              `It ran on commit ${brief(commit)} with 1 changed file.`,
              (n) => `It ran on commit ${brief(commit)} with ${n} changed files.`,
            ),
    });
    if (nowCommit !== undefined && nowCommit !== commit)
      notes.push({ words: `Commit ${brief(nowCommit)} has exactly these files.` });
  }
  notes.push(...changedNote(one.changed));
  return {
    key: `check ${one.key}`,
    // Entries can be fine for the table and still wait for a person.
    state:
      one.kind === 'records' && one.outcome === 'passed'
        ? { words: 'Looked through', pill: CALM }
        : OUTCOME[one.outcome],
    title: byStep ? one.step : one.what,
    about: present([
      shown(CHECK[one.kind]),
      !byStep && one.step,
      one.exitCode !== undefined && t('exit code {0}', [String(one.exitCode)]),
    ]),
    ...(one.at !== undefined && { at: one.at }),
    notes,
  };
}

/** What an AI says about the work, as its opinion and never as a result. */
const opinion = (good: boolean | undefined, severity: string | undefined): string =>
  good === true
    ? 'Says it is fine'
    : good === false
      ? severity === undefined
        ? 'Says it is not fine'
        : `Says it is not fine (${severity})`
      : severity === undefined
        ? 'Says'
        : `Says ${severity}`;

export const NOT_TESTED = 'No step of this run did this test.';

function statementLine(
  one: Statement,
  index: number,
  checks: ReadonlyMap<string, Check>,
): ProofLine {
  const notes: ProofNote[] = [];
  for (const claim of one.claims ?? []) {
    notes.push({ words: 'It says about tests:', quote: claim.words });
    const beside = claim.beside.flatMap((key) => checks.get(key) ?? []);
    if (beside.length === 0) notes.push({ words: NOT_TESTED, tone: 'warn' });
    for (const check of beside)
      notes.push({
        words: `What really ran, with the result “${OUTCOME[check.outcome].words}”:`,
        quote: check.what === '' ? check.step : check.what,
        ...(check.outcome !== 'passed' && { tone: 'warn' as const }),
      });
  }
  for (const proposal of one.proposals ?? [])
    notes.push({ words: 'A test that it proposes. It was not run:', quote: proposal });
  notes.push(...changedNote(one.changed));
  return {
    key: `says ${String(index)}`,
    state: { words: opinion(one.good, one.severity), pill: CALM },
    title: one.words,
    about: present([
      one.step,
      one.findings > 0 &&
        shown(either(one.findings, '1 finding', (n) => `${n} findings`)),
    ]),
    ...(one.at !== undefined && { at: one.at }),
    notes,
  };
}

function disagreementLine(one: Disagreement, index: number): ProofLine {
  const notes: ProofNote[] = one.sides.map((side) => ({
    words: `${side.step}: ${opinion(side.good, side.severity)}.`,
    quote: side.words,
  }));
  if (one.settled === true) notes.push({ words: 'Later they said the same.' });
  if (one.wentOn !== undefined) {
    const { step, answer, with: followed, next } = one.wentOn;
    const said = answer ? 'Yes' : 'No';
    notes.push({
      words:
        (followed?.length ?? 0) === 0
          ? `The step “${step}” chose the way: ${said}.`
          : `The run went on with ${followed?.join(', ') ?? ''}. The step “${step}” chose: ${said}.`,
    });
    if (next !== undefined) notes.push({ words: `The next step was “${next}”.` });
  }
  if (one.person !== undefined)
    notes.push({
      words: one.person.approved
        ? `After it, a person approved “${one.person.step}”.`
        : `After it, a person rejected “${one.person.step}”.`,
    });
  if (one.wentOn === undefined && one.person === undefined && one.settled !== true)
    notes.push({
      words: 'Nothing in this run decided between them.',
      tone: 'warn',
    });
  for (const { value, step, outcome, line } of one.tested ?? [])
    notes.push({
      words: `The step “${step}” really tested ${value}, with the result “${OUTCOME[outcome].words}”:`,
      quote: line,
    });
  for (const proposal of one.proposals ?? [])
    notes.push({ words: 'A proposed test. It was not run:', quote: proposal });
  const where =
    one.file === undefined
      ? null
      : one.line === undefined
        ? one.file
        : `${one.file}:${String(one.line)}`;
  return {
    key: `differ ${String(index)}`,
    state:
      one.settled === true
        ? { words: 'Settled', pill: CALM }
        : {
            words: one.onlyLevel === true ? 'Another level' : 'Not the same',
            pill: LOOK,
          },
    title: where ?? one.sides.map((side) => side.step).join(', '),
    about: where === null ? [] : [one.sides.map((side) => side.step).join(', ')],
    notes,
  };
}

/** What one AI says about one place of the answer, with the tested quote. */
function pointNotes(one: CheckedAnswer, point: OpinionPoint): ProofNote[] {
  const said = saidNow(point);
  const name = checkerName(one, point.by);
  const state = quoteState(said);
  const open = point.end === 'open' && one.decided === undefined;
  return [
    {
      words: `${name}: ${pointState(point).words}. The words of the answer:`,
      quote: said.words,
      ...(open && { tone: 'warn' as const }),
    },
    ...(said.why === undefined || said.why === ''
      ? []
      : [{ words: 'It says why:', quote: said.why }]),
    {
      words: state.words,
      ...(said.quote !== undefined && said.quote !== '' && { quote: said.quote }),
    },
    ...(point.reply?.why === undefined
      ? []
      : [{ words: 'The first AI answers:', quote: point.reply.why }]),
  ];
}

function answerLine(one: CheckedAnswer, index: number): ProofLine {
  const { text, tone } = opinionLine(one, true);
  return {
    key: `opinions ${String(index)}`,
    ours: true,
    state:
      tone === 'ok'
        ? { words: 'Nothing found', pill: CALM }
        : one.decided !== undefined
          ? { words: 'Decided', pill: CALM }
          : { words: 'Open', pill: LOOK },
    title: text,
    about: present([
      one.step,
      one.writer !== '' && t('written by {0}', [one.writer]),
      one.device !== undefined && deviceWords(one.device),
    ]),
    ...(one.at !== undefined && { at: one.at }),
    notes: [
      ...opinionNotes(one).map((words) => ({ words })),
      ...(one.earlier === true
        ? [{ words: 'The result comes from an earlier run.' }]
        : []),
      ...one.points.flatMap((point) => pointNotes(one, point)),
    ],
  };
}

const DECISION: Record<Decision['kind'], { words: string; pill: string }> = {
  approved: { words: 'Approved', pill: OK },
  rejected: { words: 'Rejected', pill: BAD },
  byItself: { words: 'Went on by itself', pill: CALM },
  answered: { words: 'Answered', pill: OK },
  feedback: { words: 'Asked for a change', pill: CALM },
  entries: { words: 'Decided about entries', pill: OK },
  looked: { words: 'Looked', pill: OK },
  leftOut: { words: 'Left out', pill: LOOK },
  letPass: { words: 'Let through', pill: LOOK },
};

/** What became of feedback (`feedback.rs`), in words. */
const FEEDBACK: Record<string, string> = {
  pending: 'It waits.',
  checking: 'An AI looks at it now.',
  correcting: 'The change is being made.',
  satisfied: 'An AI looked at it and says that nothing has to change.',
  addressed: 'The steps were done again.',
  'needs-attention': 'It is not solved.',
  'not-processed': 'The run ended before it was looked at.',
  late: 'It came too late for this run.',
};
const ENTRIES: Record<string, string> = {
  added: 'Put into the table.',
  same: 'It was in the table already.',
  replaced: 'Put into the table in place of the older row.',
  kept: 'The older row stays.',
  skipped: 'Left out.',
};

export const deviceWords = (device: DecidedOn): string =>
  device.browser === undefined ? shown('on the computer') : t('in {0}', [device.browser]);

function decisionLine(one: Decision, index: number): ProofLine {
  const notes: ProofNote[] = [];
  if (one.kind === 'letPass') {
    for (const { words, why } of one.allowed ?? [])
      notes.push({ words: `A check stopped this step: “${words}”`, quote: why });
    notes.push({
      words:
        one.result === 'edited'
          ? 'The person changed the words of the AI and went on with them.'
          : 'The person went on with the words as they were.',
    });
    for (const { words, why } of one.broken ?? [])
      notes.push({
        words: `The words of this person break this check: “${words}”`,
        quote: why,
      });
  }
  if (one.kind === 'byItself')
    notes.push({
      words:
        'A person allowed earlier that this approval goes on by itself. Nobody looked at it this time.',
    });
  if (one.kind === 'looked')
    notes.push({
      words:
        one.result === 'sent'
          ? 'A person looked there and said that it was sent.'
          : 'A person looked there and said that it was not sent.',
    });
  if (one.kind === 'entries')
    notes.push({
      words: either(one.count ?? 1, '1 entry.', (n) => `${n} entries.`),
    });
  const became =
    one.kind === 'entries'
      ? ENTRIES[one.result ?? '']
      : one.kind === 'feedback'
        ? FEEDBACK[one.result ?? '']
        : undefined;
  if (one.kind !== 'entries' && one.kind !== 'looked' && one.words !== undefined)
    notes.push({ words: 'In the words of the person:', quote: one.words });
  if (became !== undefined) notes.push({ words: became });
  for (const { question, answer } of one.answers ?? [])
    notes.push({
      words: question,
      quote: answer === '' ? 'No answer. The AI was to decide itself.' : answer,
    });
  for (const words of one.changedWords ?? [])
    notes.push({ words: 'The person changed the words of this:', quote: words });
  for (const { words, note } of one.kind === 'letPass' ? [] : (one.allowed ?? []))
    notes.push({
      words:
        note === ''
          ? `Let through without a note: “${words}”`
          : `Let through: “${words}”. The note says:`,
      ...(note !== '' && { quote: note }),
    });
  if ((one.again?.length ?? 0) > 0)
    notes.push({
      words: `Done again because of it: ${one.again?.join(', ') ?? ''}.`,
    });
  return {
    key: `decided ${String(index)}`,
    state: DECISION[one.kind],
    title:
      one.kind === 'entries' || one.kind === 'looked'
        ? (one.words ?? one.step)
        : one.step,
    about: present([
      (one.kind === 'entries' || one.kind === 'looked') && one.step,
      one.device !== undefined && deviceWords(one.device),
    ]),
    at: one.at,
    notes,
  };
}

/** Who says that it happened. A copy is read by others, so nobody is “you”. */
function proofOf({ state, proof, kind }: SentOutside): string {
  if (state === 'pending') return 'The answer is not there yet.';
  if (state === 'uncertain')
    return 'The answer got lost. Nobody knows whether it happened.';
  switch (proof) {
    case 'answer':
      return kind === 'file'
        ? 'Orchevia wrote it.'
        : state === 'confirmed'
          ? 'The service confirmed it.'
          : 'The service said no.';
    case 'found':
      return state === 'confirmed'
        ? 'The answer got lost, but Orchevia looked and found it there.'
        : 'The answer got lost. Orchevia looked, and it is not there.';
    case 'person':
      return state === 'confirmed'
        ? 'A person looked, and it is there.'
        : 'A person looked, and it is not there.';
    case 'program':
      return 'Only the program that did it says so.';
    default:
      return '';
  }
}

function sentLine(one: SentOutside): ProofLine {
  const proof = proofOf(one);
  // A row of a table says more than the file that it stands in.
  const row = one.kind === 'file' ? one.title : undefined;
  return {
    key: `sent ${String(one.id)}`,
    state: { words: STATE_WORDS[one.state], pill: STATE_PILL[one.state] },
    title: row ?? one.target,
    ...(row === undefined ? placeOf(one.url) : { place: one.target }),
    about: present([
      row === undefined
        ? shown(kindWords(one))
        : t('in {0}', [one.target.split(/[\\/]/).at(-1) ?? one.target]),
      one.step,
      one.account !== undefined && t('as {0}', [one.account]),
      one.externalId !== undefined && `id ${one.externalId}`,
    ]),
    at: one.at,
    notes: [
      ...(one.title !== undefined && row === undefined
        ? [{ words: 'Its title:', quote: one.title }]
        : []),
      ...(proof === '' ? [] : [{ words: proof }]),
      ...(one.problem !== undefined && one.proof !== 'person'
        ? [{ words: 'The answer:', quote: one.problem }]
        : []),
    ],
  };
}

const OPEN: Record<OpenThing['kind'], string> = {
  unknown: 'Nobody knows whether this was sent',
  notSent: 'This did not happen',
  entries: 'Entries wait for a person',
  approval: 'The run waits for a yes',
  questions: 'An AI waits for answers',
  checkFailed: 'A check failed',
  checkSkipped: 'A check did not run',
  fact: 'No source for this fact',
  allowed: 'A person let this problem through',
  step: 'A step did not finish',
  feedback: 'A wish for a change is not solved',
  changed: 'Changed since it was checked',
  claim: 'An AI says it tested, and no step did',
  disagreement: 'Reviewers do not agree',
  opinion: 'Another AI disagrees with this',
  notChecked: 'This AI did not check the answer',
};

function openLine(one: OpenThing, index: number): ProofLine {
  const many = one.kind === 'step' && one.count !== undefined;
  const words = one.words ?? '';
  return {
    key: `open ${String(index)}`,
    ours: true,
    title: many
      ? either(
          one.count ?? 0,
          '1 step was not reached',
          (n) => `${n} steps were not reached`,
        )
      : one.kind === 'step' && one.step === undefined
        ? 'The run did not finish'
        : OPEN[one.kind],
    about: present([
      one.step,
      one.kind === 'entries' &&
        shown(either(one.count ?? 1, '1 entry', (n) => `${n} entries`)),
    ]),
    notes: [
      ...(words === '' ? [] : [{ words: '', quote: words }]),
      ...(one.note === undefined
        ? []
        : [{ words: one.kind === 'allowed' ? 'The note says:' : '', quote: one.note }]),
    ],
  };
}

const insteadLine = (one: DoneInstead, index: number): ProofLine => ({
  key: `instead ${String(index)}`,
  ours: true,
  title: didInstead(one.why, { name: one.first }, { name: one.by }),
  about: [one.step],
  at: one.at,
  notes: [],
});

function languageWords({ wanted, app, found = [] }: AskedLanguage): string {
  if (wanted !== AUTOMATIC)
    return `The AI was asked to write everything in ${nameOfLanguage(wanted)}.`;
  const names = found.map(nameOfLanguage);
  if (names.length === 1)
    return `The text is in ${names[0] ?? ''}, so the AI was asked to reply in this language.`;
  return names.length > 1
    ? `The texts are in ${andList(names)}, so the AI was asked to reply to each in its language.`
    : `Orchevia did not recognize the language of the text. The AI was asked to go by the text, and to reply in ${nameOfLanguage(app)} when it is not clear.`;
}

const languageLine = (one: AskedFor, index: number): ProofLine => ({
  key: `language ${String(index)}`,
  ours: true,
  title: languageWords(one),
  about: [one.step],
  at: one.at,
  notes: [],
});

/** The open things that are a check, with its words (`of_checks` in `people.rs`). */
const OF_A_CHECK: ReadonlySet<OpenThing['kind']> = new Set([
  'checkFailed',
  'checkSkipped',
  'changed',
]);

/** The question of a condition in the words of its editor. The core knows it only
 * with the ids of the steps. */
export function inPlainWords(evidence: Evidence, workflow: Workflow | null): Evidence {
  if (workflow === null) return evidence;
  // What is still open says the question of its check once more.
  const said = new Map<string, string>();
  const place = (step: string | undefined, what: string): string =>
    JSON.stringify([step ?? '', what]);
  const checks = evidence.checks.map((check): Check => {
    if (check.kind !== 'condition' || check.what === '') return check;
    const asked = workflow.nodes.find(({ id }) => id === check.nodeId)?.config.condition;
    if (asked === undefined) return check;
    const what = conditionText(workflow, asked);
    said.set(place(check.step, check.what), what);
    return { ...check, what };
  });
  const open = evidence.open.map((one): OpenThing => {
    const words = OF_A_CHECK.has(one.kind)
      ? said.get(place(one.step, one.words ?? ''))
      : undefined;
    return words === undefined ? one : { ...one, words };
  });
  return { ...evidence, checks, open };
}

/** What the page shows, without empty groups. The open things come first. */
export function proofGroups(evidence: Evidence): ProofGroup[] {
  const checks = new Map(evidence.checks.map((check) => [check.key, check]));
  const groups: ProofGroup[] = [
    { id: 'open', title: 'What is still open', lines: evidence.open.map(openLine) },
    {
      id: 'checks',
      title: 'What was checked',
      lines: evidence.checks.map(checkLine),
    },
    {
      id: 'opinions',
      title: 'What other AIs say about an answer',
      hint: 'These are opinions of AIs. Orchevia only tested whether their quotes are in the texts.',
      lines: (evidence.opinions ?? []).map(answerLine),
    },
    {
      id: 'disagreements',
      title: 'Where reviewers disagree',
      lines: evidence.disagreements.map(disagreementLine),
    },
    {
      id: 'statements',
      title: 'What an AI says',
      hint: 'These are statements of an AI. They are not results that Orchevia saw.',
      lines: evidence.statements.map((one, index) => statementLine(one, index, checks)),
    },
    {
      id: 'instead',
      title: 'Where another AI did the step',
      lines: (evidence.instead ?? []).map(insteadLine),
    },
    {
      id: 'languages',
      title: 'In which language an AI was asked to write',
      hint: 'Orchevia did not test the language of the answers.',
      lines: (evidence.languages ?? []).map(languageLine),
    },
    {
      id: 'decisions',
      title: 'What people decided',
      lines: evidence.decisions.map(decisionLine),
    },
    {
      id: 'outside',
      title: 'What this run sent or changed outside Orchevia',
      hint: 'Each line says whether it happened, and how Orchevia knows.',
      lines: evidence.outside.map(sentLine),
    },
    {
      id: 'about',
      title: 'What this is about',
      lines: evidence.about.map(subjectLine),
    },
  ];
  return groups.filter((group) => group.lines.length > 0);
}

// --- as a text

/** Names in a sentence. No escapes, which the rules for private details would
 * not see through; only what would make a link or code is taken apart. */
const plain = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().replace(/`/g, 'ˋ').replace(/\]\(/g, '] (');

/** Words of others in code marks: nothing in them is read as Markdown. */
const quoted = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim().replace(/`/g, 'ˋ');
  return line === '' ? '' : `\`${line}\``;
};

function lineText(line: ProofLine): string[] {
  const about = [...line.about, ...(line.at === undefined ? [] : [formatTime(line.at)])];
  const place = line.url ?? line.place;
  return [
    `- ${line.state === undefined ? '' : `**${line.state.words}** `}${line.ours === true ? plain(line.title) : quoted(line.title)}`,
    ...(about.length === 0 ? [] : [`  - ${about.map(plain).join(' · ')}`]),
    ...(place === undefined || place === line.title ? [] : [`  - ${quoted(place)}`]),
    ...line.notes.map(
      ({ words, quote }) =>
        `  - ${[
          words === '' ? '' : plain(words),
          quote === undefined ? '' : quoted(quote),
        ]
          .filter((part) => part !== '')
          .join(' ')}`,
    ),
  ];
}

/** Everything as Markdown, before anything private is replaced. */
export function evidenceMarkdown(evidence: Evidence): string {
  const parts = [
    `# ${plain(evidence.workflowName)}`,
    present([
      `Started ${formatTime(evidence.startedAt)}.`,
      evidence.finishedAt !== undefined && `Ended ${formatTime(evidence.finishedAt)}.`,
    ]).join(' '),
    ...(evidence.practice === undefined
      ? []
      : [`**${PRACTICE_WORDS[evidence.practice].hint}**`]),
    firstLine(evidence),
    ...proofGroups(evidence).flatMap(({ title, hint, lines }) => [
      `## ${title}`,
      ...(hint === undefined ? [] : [hint]),
      lines.flatMap(lineText).join('\n'),
    ]),
    ...(comparable(evidence)
      ? [`Files were compared with this computer on ${formatTime(evidence.lookedAt)}.`]
      : []),
  ];
  return `${parts.join('\n\n')}\n`;
}
