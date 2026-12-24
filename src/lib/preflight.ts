/**
 * What a workflow needs and does not find, before it runs. The rules are in
 * `crates/core/src/preflight.rs`; this is what the interface says about them.
 */
import type { SetupCheckStatus } from './agents';
import type { Schedule, Watcher } from './scheduler';

export type FindingKind =
  | 'folder'
  | 'file'
  | 'program'
  | 'ai'
  | 'key'
  | 'app'
  | 'mailbox'
  | 'message'
  | 'website'
  | 'input'
  | 'waits'
  | 'limit'
  | 'step'
  | 'start'
  | 'privacy';

export type FindingSeverity = 'stops' | 'mayStop' | 'fine';

/** Where in the app the person can change it. */
export type FixPlace =
  | 'step'
  | 'workflow'
  | 'startForm'
  | 'automation'
  | 'agents'
  | 'apps'
  | 'keys'
  | 'mailboxes'
  | 'websites'
  | 'tools'
  | 'usage'
  | 'alerts'
  | 'elsewhere';

export interface Finding {
  code: string;
  kind: FindingKind;
  severity: FindingSeverity;
  problem: string;
  /** Absent when all is well. */
  fix?: string;
  place: FixPlace;
  nodeId?: string;
  step?: string;
  /** Other steps with the same problem. */
  alsoIn?: string[];
  /** The workflow that has the step, when another one runs it. */
  workflowId?: string;
  workflow?: string;
  profileId?: string;
}

export interface PreflightReport {
  findings: Finding[];
  /** Who is asked when the person checks the connections. */
  contacts: string[];
}

/** How the workflow starts. */
export type Starter =
  | { kind: 'person'; inputs: Record<string, string> }
  | { kind: 'schedule'; schedule: Schedule }
  | { kind: 'watcher'; watcher: Watcher };

/** A problem of a schedule or a watcher that is in the Inbox. */
export interface StartWarning {
  notificationId: number;
  automation: 'schedule' | 'watcher';
  automationId: string;
  workflowId: string;
}

/** Where the computer keeps what it told (`watch.rs`). */
export const TOLD_SETTING = 'preflight.told';

/** The kind of its item in the Inbox. */
export const START_CHECK = 'start-check';

export interface Sorted {
  stops: Finding[];
  mayStop: Finding[];
  /** Nothing is wrong, and it is good to know. */
  hints: Finding[];
  fine: Finding[];
}

export function sorted(findings: readonly Finding[]): Sorted {
  const of = (severity: FindingSeverity): Finding[] =>
    findings.filter((one) => one.severity === severity);
  return {
    stops: of('stops'),
    mayStop: of('mayStop'),
    hints: of('fine').filter((one) => one.fix !== undefined),
    fine: of('fine').filter((one) => one.fix === undefined),
  };
}

/** The one line where a workflow starts. */
export function readyLine({ stops, mayStop }: Sorted): string {
  if (stops.length === 1) return '1 thing to fix first';
  if (stops.length > 1) return `${String(stops.length)} things to fix first`;
  if (mayStop.length === 1) return 'Ready, but 1 thing may stop it';
  if (mayStop.length > 1)
    return `Ready, but ${String(mayStop.length)} things may stop it`;
  return 'Ready';
}

/** Which step it is about, for example `Step “Read” in “Collect”`. */
export function whereText(finding: Finding): string {
  const { step, workflow, alsoIn = [] } = finding;
  if (step === undefined)
    return workflow === undefined ? '' : `In the workflow “${workflow}”`;
  const names = [step, ...alsoIn].map((name) => `“${name}”`).join(', ');
  const steps = alsoIn.length === 0 ? `Step ${names}` : `Steps ${names}`;
  return workflow === undefined ? steps : `${steps} in the workflow “${workflow}”`;
}

const BUTTONS: Record<Exclude<FixPlace, 'elsewhere'>, string> = {
  step: 'Open the step',
  workflow: 'Open the workflow',
  startForm: 'Open the start form',
  automation: 'Open the automation',
  agents: 'Open AI agents',
  apps: 'Open Apps',
  keys: 'Open Keys',
  mailboxes: 'Open Mailboxes',
  websites: 'Open Websites',
  tools: 'Open Tools & folders',
  usage: 'Open Usage & costs',
  alerts: 'Open Alerts',
};

/** What the button of a finding says. `null`: the app has no place for it. */
export const placeButton = (place: FixPlace): string | null =>
  place === 'elsewhere' ? null : BUTTONS[place];

/** The offer to hide personal data first, which the list can do by itself. */
export const isOffer = (finding: Finding): boolean => finding.code === 'private-offer';

/** What is known of the last check of an AI. */
export interface AiCheck {
  status: SetupCheckStatus;
  /** Something of its setup is different since. */
  changed: boolean;
}

/**
 * Whether an AI is signed in often shows only in its own check, and this
 * computer keeps how the last one ended.
 */
export function withAiChecks(
  findings: readonly Finding[],
  checks: ReadonlyMap<string, AiCheck>,
): Finding[] {
  return findings.map((finding) => {
    if (finding.code !== 'ai-sign-in-unknown' || finding.fix === undefined)
      return finding;
    const check = checks.get(finding.profileId ?? '');
    if (check === undefined || check.changed) return finding;
    if (check.status === 'passed') {
      const { fix: _fix, ...rest } = finding;
      void _fix;
      return { ...rest, problem: 'The last check of this AI went well.' };
    }
    if (check.status !== 'failed') return finding;
    return {
      ...finding,
      severity: 'mayStop',
      problem: 'The last check of this AI failed.',
      fix: 'Look at what it said in Settings → AI agents.',
    };
  });
}
