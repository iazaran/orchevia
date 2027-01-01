import { agentSignIn, type AgentProfile } from './agents';
import { brokenIn } from './checks';
import { mayAct } from './ai-services';
import { endDay, modelEnd, modelName } from './model-ends';
import { noAnswerOf, standsInOf, type Why } from './no-answer';
import { permissionDeniedFrom } from './permissions';
import { waitText } from './plain-steps';
import { isSeenToRead } from './rehearsal';
import type { System } from './system';
import { missingIn } from './unfinished';
import {
  MAX_TIMEOUT_SECS,
  type NodeConfig,
  type StoredNodeResult,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/** Why a step failed, in words that need no technical knowledge. */
export interface FailureHelp {
  /** What went wrong. */
  title: string;
  /** What to do about it. */
  advice: string;
  /** A change of the step that solves it, ready for one click. */
  fix?: { label: string; config: Partial<NodeConfig> };
  /** The page where the cause can be solved. */
  open?: { label: string; view: 'apps' | 'keys' | 'agents' | 'tools' | 'websites' };
  /** Another AI could do the step in such a case, and none is chosen yet. */
  second?: string;
  /**
   * The cause is not in the workflow: a changed step cannot solve it, so no AI
   * is asked for a repair.
   */
  outside: boolean;
}

/** What ended a failed run. */
export interface Ending {
  /** The step that failed last, if one did. */
  row: StoredNodeResult | undefined;
  /** Why the run ended, when that is not simply this failure. */
  reason: string | undefined;
}

/**
 * The engine closes a failed run with a row named `run`, which belongs to no
 * step. It mostly repeats that a step failed.
 */
export function endingOf(
  workflow: Workflow | null,
  results: readonly StoredNodeResult[],
): Ending {
  const newest = [...results].reverse();
  const closing = (r: StoredNodeResult): boolean =>
    r.nodeId === 'run' && workflow?.nodes.some((n) => n.id === 'run') !== true;
  const said = newest.find((r) => closing(r) && r.status === 'failed')?.error;
  return {
    // A rejected approval stops a run as surely as a failed step.
    row: newest.find(
      (r) =>
        (r.status === 'failed' || r.status === 'rejected') &&
        !r.nodeId.startsWith('__') &&
        !closing(r),
    ),
    reason:
      said === undefined ||
      /failed, and (?:no way is set for that|the way for that already ran)\.$|failed with no failure route\.$|its failure route already ran\.$|is not finished, so the run stopped there\.$|^The AI stopped before its work/.test(
        said,
      )
        ? undefined
        : said,
  };
}

const end = (text: string, most: number): string => text.trim().slice(-most);

/** What the step said about its failure, the reason first. */
export function failureText(row: StoredNodeResult): string {
  return [row.error ?? '', end(row.stderr, 2000), end(row.stdout, 500)]
    .filter((text) => text !== '')
    .join('\n');
}

/** What a person sees of it: the reason alone, or the last lines printed. */
export function failureReason(row: StoredNodeResult): string {
  const error = (row.error ?? '').trim();
  // "exit status 2" says nothing that the last lines do not say better.
  const printed = end(row.stderr, 600) || end(row.stdout, 600);
  if (error === '') return printed;
  return /^(exit status|command exited)/i.test(error) && printed !== ''
    ? `${error}\n${printed}`
    : error;
}

/** Whether only the run knows what this address does: `/{{input.what}}`. */
const namedByTheRun = (url: string): boolean =>
  (url.split('?')[0] ?? '').includes('{{') ||
  /[?&](?:action|do|op|cmd|command|method|mode|task)=[^&]*\{\{/i.test(url);

/**
 * The first cause that fits, without asking an AI.
 */
export function failureHelp(
  ending: Ending,
  node: WorkflowNode | undefined,
  /** The AI that was asked last. */
  profile: AgentProfile | undefined,
  system: System | null,
): FailureHelp {
  const help = causeOf(ending, node, profile, system);
  const { row, reason } = ending;
  const couldAsk =
    row !== undefined &&
    reason === undefined &&
    noAnswerOf(row) !== null &&
    standsInOf(row) === null &&
    profile !== undefined &&
    (profile.secondChoice ?? '') === '' &&
    !mayAct(profile.connection) &&
    node?.config.sessionGroup === undefined;
  return couldAsk
    ? {
        ...help,
        second: `Another AI can do a step when ${profile.name} does not answer. Choose it in the settings of this AI, under “If it does not answer, ask”.`,
      }
    : help;
}

function causeOf(
  { row, reason }: Ending,
  node: WorkflowNode | undefined,
  profile: AgentProfile | undefined,
  system: System | null,
): FailureHelp {
  if (
    reason === undefined
      ? row === undefined
      : / (closed while|stopped before)/.test(reason)
  )
    return {
      title: 'The run stopped before it was done.',
      advice:
        'This happens when Orchevia or the computer was closed in the middle. Go on where it stopped.',
      outside: true,
    };
  const rounds = /^Loop limit exceeded at '.*' \(max (\d+) visits\)/.exec(
    reason ?? '',
  )?.[1];
  if (rounds !== undefined)
    return {
      title: 'It was still not good enough after the last round.',
      advice: `This workflow repeats a part until it is right, at most ${rounds} times. Go on to give it as many rounds again. If that does not help, say more clearly in the workflow what good enough means.`,
      outside: false,
    };
  if (row === undefined || reason !== undefined)
    return {
      title: 'The run could not go on.',
      advice:
        'Read what it said. If that does not help, let an AI look at it and suggest a repair.',
      outside: false,
    };
  if (row.status === 'rejected')
    return {
      title: 'The approval was declined, so the run stopped here.',
      advice: 'Nothing is broken. Go on from this step to be asked again.',
      outside: true,
    };
  if (permissionDeniedFrom(row.structuredJson) !== null)
    return {
      title: 'The AI was not allowed to do something it needed.',
      advice:
        'Open the step below: it lists what was refused, with a button to allow it. Then go on from this step.',
      outside: true,
    };
  if (node !== undefined && missingIn(node) !== undefined)
    return {
      title: 'This step is not finished.',
      advice:
        'Open the workflow and finish the step, or put another one in its place. Then start the workflow again.',
      outside: false,
    };
  const broken = brokenIn(row);
  if (broken.length > 0)
    return {
      title:
        broken.length === 1
          ? 'A check of yours stopped the answer of the AI.'
          : 'Checks of yours stopped the answer of the AI.',
      advice:
        'Nothing after this step ran. Change the words and go on, allow them this one time, or ask the AI again.',
      outside: false,
    };
  const text = failureText(row);
  const has = (pattern: RegExp): boolean => pattern.test(text);
  // What the engine knows for sure counts more than words that look like it.
  const why = noAnswerOf(row)?.why;
  const is = (one: Why, pattern: RegExp): boolean =>
    why === undefined ? has(pattern) : why === one;
  const type = node?.type;
  const agent = type === 'agent';

  if (
    is(
      'noCredit',
      /there is no credit left|credit balance is too low|insufficient[_ ](quota|balance)/i,
    )
  )
    return {
      title: 'There is no credit left for this AI.',
      advice: 'Add some on its website, or choose another AI for this step. Then go on.',
      open: { label: 'Open AI agents', view: 'agents' },
      outside: true,
    };
  if (
    is(
      'planLimit',
      /reached its limit for now|usage limit|rate limit|too many requests|\b429\b/i,
    ) &&
    (agent || type === 'http')
  )
    return {
      title: agent
        ? 'The limit of your AI plan was reached.'
        : 'The service got too many requests for now.',
      advice: agent
        ? 'Wait until it starts again, or choose another AI for this step. Then go on.'
        : 'Wait a little, then go on from this step.',
      ...(agent && { open: { label: 'Open AI agents', view: 'agents' } as const }),
      outside: true,
    };
  if (type === 'http' && node?.config.appAction !== undefined) {
    if (has(/It is not known whether/))
      return {
        title: 'It is not known whether this was done.',
        advice:
          'The answer of the app got lost. Read below where to look. Then say under “Sent and changed” whether it is there, and go on from this step.',
        outside: true,
      };
    if (has(/does not accept the (?:key|sign-in)|Settings under (?:Apps|Keys)/))
      return {
        title: 'The app did not let Orchevia in.',
        ...(has(/Settings under Keys/)
          ? {
              advice: 'Read below what the key needs, then go on from this step.',
              open: { label: 'Open Keys', view: 'keys' },
            }
          : {
              advice:
                'Read below what it said. Connect the app again in Settings under Apps, then go on from this step.',
              open: { label: 'Open Apps', view: 'apps' },
            }),
        outside: true,
      };
    if (has(/is not allowed to do this/))
      return {
        title: 'The key may not do this in the app.',
        advice:
          'Read below what it has to be allowed to do. Change it in the app or make another key there, then go on from this step.',
        open: { label: 'Open Apps', view: 'apps' },
        outside: true,
      };
  }
  if (type === 'http' && node?.config.website !== undefined)
    return {
      ...(has(/“Sign in again”/)
        ? {
            title: 'The website asks you to sign in again.',
            advice: 'Open Websites and press “Sign in again”. Then go on from this step.',
          }
        : {
            title: 'The list on the website was not read.',
            advice:
              'Read what it said. If the website looks different now, open Websites and show the list again. If it was only slow, go on from this step.',
          }),
      open: { label: 'Open Websites', view: 'websites' },
      outside: true,
    };
  if (
    is('noKey', /did not accept the key|needs a key/i) ||
    (type === 'http' && has(/ answered 40[13]\b/))
  )
    return {
      title: 'The service did not accept the sign-in.',
      advice:
        'Check that the key is right, still valid and allowed to do this. Then go on from this step.',
      open: { label: 'Open Keys', view: 'keys' },
      outside: true,
    };
  if (
    agent &&
    is('signedOut', /not logged in|\/login\b|not signed in|please (log|sign) in|\b401\b/i)
  )
    return {
      title: `${profile?.name ?? 'The AI tool'} is signed out.`,
      advice: `${
        profile === undefined ||
        profile.adapter === 'custom' ||
        profile.adapter === 'direct'
          ? 'Sign in to it again in a terminal.'
          : agentSignIn(profile.adapter, system)
      } Then go on from this step.`,
      outside: true,
    };
  // Only when the failure names the model that this AI has now, and came after its end.
  const gone =
    why === 'noModel' &&
    profile?.model !== undefined &&
    row !== undefined &&
    failureText(row).toLowerCase().includes(modelName(profile).toLowerCase())
      ? modelEnd(profile, Date.parse(row.finishedAt ?? row.startedAt))
      : null;
  if (gone !== null && gone.daysLeft <= 0)
    return {
      title: `The AI model ${gone.name} is not there any more.`,
      advice: `The company behind it stopped it on ${endDay(gone)}. Open AI agents and take another model there. Then go on.`,
      open: { label: 'Open AI agents', view: 'agents' },
      outside: true,
    };
  if (why === 'noModel')
    return {
      title: 'The AI cannot use its model.',
      advice:
        'Choose another model in the settings of this AI, or choose another AI for this step. Then go on.',
      open: { label: 'Open AI agents', view: 'agents' },
      outside: true,
    };
  if (why === 'busy')
    return {
      title: 'The AI was too busy, or had a problem of its own.',
      advice: 'Wait a little, then go on from this step.',
      outside: true,
    };
  const timedOut = /timed out after (\d+)s and was killed/.exec(text);
  if (timedOut?.[1] !== undefined) {
    const had = Number(timedOut[1]);
    // Twice as long, in whole minutes, and at least five of them.
    const more = Math.min(
      MAX_TIMEOUT_SECS,
      Math.max(300, Math.ceil((had * 2) / 60) * 60),
    );
    return {
      title: 'The step ran out of time.',
      advice: `It was stopped after ${waitText(had)}.${
        more > had
          ? ' Give it more time, or make its task smaller.'
          : ' Make its task smaller.'
      }`,
      ...(more > had && {
        fix: { label: `Give it ${waitText(more)}`, config: { timeoutSecs: more } },
      }),
      outside: false,
    };
  }
  const folder = /(?:working )?directory does not exist: (.+)/i.exec(text)?.[1]?.trim();
  if (folder !== undefined || has(/working directory does not exist/i))
    return {
      title: 'The folder this step works in is not there.',
      advice: `${
        folder === undefined ? 'It' : `“${folder}”`
      } was moved, renamed or deleted, or its disk is not connected. Put it back, or choose another folder in the workflow.`,
      outside: true,
    };
  if (has(/no space left on device|ENOSPC|not enough space on the disk/i))
    return {
      title: 'The disk of this computer is full.',
      advice: 'Free some space, then go on from this step.',
      outside: true,
    };
  if (
    is(
      'notInstalled',
      /was not found on PATH|command not found|is not recognized as an internal|\bENOENT\b/i,
    )
  )
    return {
      title: 'A program this step needs is not on this computer.',
      advice: 'Install it, or change the step so that it does not need it. Then go on.',
      ...(agent && { open: { label: 'Open AI agents', view: 'agents' } as const }),
      outside: false,
    };
  if (
    agent &&
    has(/stopped before its work was complete|stopped before completing required work/i)
  )
    return {
      title: 'The AI stopped before it was done.',
      advice:
        'It reached a limit of its own, for example how many turns it may take. Raise that limit for this agent, or give the step a smaller task.',
      open: { label: 'Open AI agents', view: 'agents' },
      outside: false,
    };
  if (has(/longer than this model can read|context (length|window)|prompt is too long/i))
    return {
      title: 'The task is longer than this AI can read.',
      advice: 'Give the step less text, or choose an AI that reads more.',
      outside: false,
    };
  if (has(/Missing variables:/))
    return {
      title: 'The step uses something that is not there.',
      advice:
        'It names a question or an earlier step that this workflow does not have, or that did not run.',
      outside: false,
    };
  if (type === 'http' && has(/ answered (404|410)\b/))
    return {
      title: 'There is nothing at this address.',
      advice:
        'The page was moved or deleted, or the address has a mistake. Check it in the step.',
      outside: false,
    };
  if (
    is(
      'unreachable',
      /cannot be reached|did not answer in time|broke off\.|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|could not resolve host|network is unreachable|connection (refused|reset|timed out)|a problem (?:of its own )?right now/i,
    ) ||
    (type === 'http' && has(/ answered 5\d\d\b/))
  ) {
    // A request that sends something could be done twice.
    const reads =
      type === 'http' &&
      node !== undefined &&
      isSeenToRead(node) &&
      !namedByTheRun(node.config.http?.url ?? '');
    return {
      title: 'The connection did not work.',
      advice:
        'The service or the internet was not there for a moment. Often it is enough to go on from this step.',
      ...(reads &&
        node.config.retry === undefined && {
          fix: {
            label: 'Let it try 3 times',
            config: { retry: { maxAttempts: 3, delayMs: 10_000 } },
          },
        }),
      outside: true,
    };
  }
  if (type === 'workflow')
    return {
      title: 'A workflow that this step started has failed.',
      advice: 'Open its run below: it says what went wrong there.',
      outside: false,
    };
  return {
    title: agent
      ? 'The AI did not finish this step.'
      : type === 'http'
        ? 'The service did not do what the step asked.'
        : type === 'command'
          ? 'The command ended with a problem.'
          : 'This step did not work.',
    advice:
      'Read what it said. If that does not help, let an AI look at it and suggest a repair.',
    outside: false,
  };
}
