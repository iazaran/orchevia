import { keepsRecords, writesFile } from './file-step';
import { ONLY_IN_APP } from './invoice-step';
import { mockLetter, NO_DATA } from './mock-invoices';
import { appAbout, mockAppWould, unknownAppValues } from './mock-business';
import { keptAbout, type RecordPreview } from './mock-records';
import type { RecordCounts } from './records';
import { renderPromptLenient, renderPromptStrict } from './agents';
import { wholeTask } from './ai-rules';
import { mockReply } from './mock-outlook';
import type { OutlookAccount } from './outlook';
import { MAX_MESSAGE_TITLE, type ExactField } from './exact';
import { messageTarget, waitText } from './plain-steps';
import { namesOf, noAnswer, wayOn, type Rehearsed, type ShownReason } from './rehearsal';
import { answerFields, answersText } from './review-step';
import { stepLabel } from './run-report';
import { webRequestAddress, webRequestJson } from './web-request';
import type { GitHubOp, GitOp, NodeConfig, Workflow, WorkflowNode } from './workflow';

type Vars = Record<string, string>;

/** What the preview knows about the places that a step names. */
interface Places {
  /** The command with its values. */
  command: string;
  app?: string | undefined;
  /** The mailboxes that are connected, for the names of drafts. */
  mailboxes: readonly OutlookAccount[];
  /** The file or folder of a File step with its values. */
  file?: string;
  /** What a step that keeps records would add to its table. */
  records?: (text: string) => RecordPreview;
}

const strict = (text: string | undefined, vars: Vars): string => {
  const result = renderPromptStrict(text ?? '', vars);
  if ('error' in result) throw new Error(result.error);
  return result.rendered;
};

/** Values with their names, filled in. */
const filled = (
  values: readonly { name: string; value?: string | undefined }[],
  vars: Vars,
): ExactField[] =>
  values.map(({ name, value }) => ({ name: name.trim(), value: strict(value, vars) }));

/** The same for an app or a job, in a fixed order. */
const inOrder = (values: Record<string, string> | undefined, vars: Vars): ExactField[] =>
  Object.keys(values ?? {})
    .sort()
    .map((name) => ({ name, value: strict(values?.[name], vars) }));

const asText = (values: readonly ExactField[]): string =>
  values.map(({ name, value }) => `${name}: ${value}`).join('\n');

const shorten = (text: string, most: number): string => {
  const letters = Array.from(text);
  return letters.length <= most ? text : `${letters.slice(0, most - 1).join('')}…`;
};

/** The title and the text of a message, as they are sent (`steps::composed`). */
export function mockMessage(
  config: NodeConfig,
  vars: Vars,
  workflowName: string,
): { title: string; body: string } {
  const title = strict(config.subject, vars).trim().replace(/\s+/g, ' ') || workflowName;
  const body = shorten(strict(config.message, vars).trim(), 3500);
  if (body === '') throw new Error('The message is empty, so there is nothing to send.');
  return { title: shorten(title, MAX_MESSAGE_TITLE), body };
}

interface Would {
  what: string;
  text: string;
  /** What it would tell about the records of a table. */
  counts?: RecordCounts;
  /** The values of the records (`stores`). */
  stores?: string;
}

function git(op: GitOp, vars: Vars, branch: string): Would {
  const say = (what: string, text = ''): Would => ({ what, text });
  switch (op.op) {
    case 'branchCreate':
      return say(`Create the branch ${strict(op.name, vars).trim() || branch}`);
    case 'checkout':
      return say(`Switch to the branch ${strict(op.name, vars).trim() || branch}`);
    case 'stage': {
      const paths = (op.paths ?? []).map((path) => strict(path, vars));
      return paths.length === 0
        ? say('Add all changes to the next commit')
        : say('Add files to the next commit', paths.join('\n'));
    }
    case 'commit':
      return say('Create a commit', strict(op.message, vars));
    case 'worktreeAdd': {
      const path = strict(op.path, vars);
      const own = strict(op.branch ?? branch, vars).trim();
      return say(
        own === ''
          ? `Create the worktree ${path}`
          : `Create the worktree ${path} with the branch ${own}`,
      );
    }
    case 'worktreeRemove':
      return say(`Remove the worktree ${strict(op.path, vars)}`);
    default:
      return say('Read the repository');
  }
}

function github(op: GitHubOp, vars: Vars, branch: string): Would {
  const say = (what: string, text = ''): Would => ({ what, text });
  const number = (given: number): string =>
    String(given === 0 ? (vars['input.prNumber'] ?? '') : given);
  const ofReview = (given = 0): string =>
    number(given) === ''
      ? 'the pull request of this branch'
      : `pull request ${number(given)}`;
  switch (op.op) {
    case 'createPr': {
      const head = strict(op.head, vars).trim() || branch;
      const [base, title] = [strict(op.base, vars), strict(op.title, vars)];
      return say(
        op.draft === true
          ? `Open a draft pull request from ${head} into ${base}: ${title}`
          : `Open a pull request from ${head} into ${base}: ${title}`,
        strict(op.body, vars),
      );
    }
    case 'postComment':
      return say(`Comment on pull request ${number(op.number)}`, strict(op.body, vars));
    case 'commentIssue':
      return say(`Comment on issue ${number(op.number)}`, strict(op.body, vars));
    case 'runWorkflow': {
      const name = strict(op.workflow, vars);
      const ref = strict(op.ref, vars).trim() || branch;
      return say(
        ref === '' ? `Start ${name} on GitHub` : `Start ${name} on GitHub, on ${ref}`,
        asText(inOrder(op.inputs, vars)),
      );
    }
    case 'pushBranch':
      return say('Push the current branch');
    case 'askReview':
      return say(
        `Ask for a review of ${ofReview(op.number)}`,
        strict(op.reviewers, vars).trim(),
      );
    case 'answerConversations':
      return say(
        `Answer conversations of ${ofReview(op.number)}`,
        answersText(strict(op.answers, vars)),
      );
    default:
      return say('Read from GitHub');
  }
}

function would(
  workflow: Workflow,
  node: WorkflowNode,
  vars: Vars,
  places: Places,
): Would {
  const { config } = node;
  const branch = workflow.defaults?.branch?.trim() ?? '';
  switch (node.type) {
    case 'wait':
      return { what: `Wait ${waitText(config.waitSecs ?? 0)}`, text: '' };
    case 'approval':
      return {
        what: 'Ask you before it goes on',
        text: renderPromptLenient(config.message ?? '', vars),
      };
    case 'message': {
      if (config.draft !== undefined) {
        const { text, account } = mockReply(config, vars);
        const place =
          places.mailboxes.find(({ id }) => id === account)?.address ??
          'a mailbox that is not connected';
        const who = config.draft.all === true ? ' to everyone' : '';
        return {
          what: `Write a draft of the reply${who} into ${place}. Nothing is sent`,
          text,
        };
      }
      const { title, body } = mockMessage(config, vars, workflow.name);
      // The preview has no such services, so none is set up.
      const place =
        messageTarget(config) === ''
          ? 'your Inbox and every service that is on'
          : messageTarget(config) === 'inbox'
            ? 'your Inbox'
            : 'a service that is not set up';
      return { what: `Send “${title}” to ${place}`, text: body };
    }
    case 'http': {
      if (config.appAction !== undefined) return mockAppWould(config.appAction, vars);
      if (config.website !== undefined)
        return {
          what: `Read the website export “${config.website.name.trim()}”`,
          text: '',
        };
      const request = config.http ?? { url: '' };
      const letter = (request.invoice ?? '').trim() === '' ? null : mockLetter();
      if (letter !== null) strict(request.invoice, vars);
      const known = { ...vars, ...letter?.vars };
      const body = request.body;
      const text =
        body === undefined
          ? ''
          : body.type === 'json'
            ? webRequestJson(body.text, known)
            : body.type === 'text'
              ? strict(body.text, known)
              : asText(filled(body.fields, known));
      const method = (request.method ?? 'get').toUpperCase();
      const what = `${method} ${webRequestAddress(request, known)}`;
      return letter === null
        ? { what, text }
        : {
            what: `Send the e-invoice ${letter.title} with ${what}`,
            text: `${ONLY_IN_APP}\n\n${text}`,
          };
    }
    case 'file': {
      const work = config.file ?? { action: 'read', path: '' };
      const found =
        work.action === 'record'
          ? places.records?.(strict(work.text ?? '', vars))
          : undefined;
      if (found !== undefined)
        return {
          what: `${found.does} ${places.file ?? ''}`,
          text: [found.content, found.notes.join('\n')]
            .filter((part) => part !== '')
            .join('\n\n'),
          counts: found.counts,
          stores: found.stores,
        };
      const does = {
        read: 'Read',
        list: 'List the files of',
        save: work.replace === true ? 'Save, over the one before,' : 'Save the file',
        add: 'Add to',
        record: 'Keep records in',
        invoice: 'Check the e-invoices of',
        makeInvoice: 'Save the e-invoice as',
      }[work.action];
      if (work.action === 'makeInvoice') {
        const data = strict(work.text ?? '', vars);
        if (data.trim() === '') throw new Error(NO_DATA);
        return {
          what: `${does} ${places.file ?? ''}`,
          text: `This preview does not make e-invoices. The app makes one from this:\n\n${data}`,
        };
      }
      return {
        what: `${does} ${places.file ?? ''}`,
        text: writesFile(work) ? strict(work.text ?? '', vars) : '',
      };
    }
    case 'command':
      return { what: 'Run a command', text: places.command };
    case 'ticket':
      return {
        what: `Read a ticket in ${places.app ?? config.mcpServerId ?? 'an app'}`,
        text: '',
      };
    case 'mcp':
      return {
        what: `Use “${config.mcpTool ?? ''}” of ${places.app ?? config.mcpServerId ?? 'an app'}`,
        text: asText(inOrder(config.mcpArgs, vars)),
      };
    case 'git':
      return git(config.gitOp ?? { op: 'status' }, vars, branch);
    case 'github':
      return github(config.githubOp ?? { op: 'prStatus' }, vars, branch);
    case 'agent':
      return {
        what: 'Ask the AI',
        text: renderPromptLenient(wholeTask(workflow.defaults, node), vars),
      };
    case 'workflow':
      return { what: 'Run another workflow', text: '' };
    default:
      return { what: 'Work on a list', text: '' };
  }
}

/** Where a step sends or changes something, as far as its words do not say it
 * (`goes_to`). */
export function goesTo(
  workflow: Workflow,
  { type, config }: WorkflowNode,
  vars: Vars,
): string {
  const folder = (config.workingDir ?? '').trim();
  switch (type) {
    case 'git':
    case 'github':
    case 'command':
      return folder === '' ? (workflow.defaults?.repoDir ?? '').trim() : folder;
    case 'http': {
      const key = config.http?.auth?.key.trim();
      const headers = (config.http?.headers ?? []).map(
        ({ name, value }) =>
          `${name.trim()}: ${renderPromptLenient(value ?? '', vars).trim()}`,
      );
      return [...(key === undefined ? [] : [`With the key “${key}”`]), ...headers].join(
        '\n',
      );
    }
    default:
      return '';
  }
}

/** What a step works on that only confirms what it did (`target`). A step that keeps
 * records tells about the rows of a table, so it has none. */
export function targetOf(
  workflow: Workflow,
  node: WorkflowNode,
  vars: Vars,
): string | undefined {
  const { config, type } = node;
  if (keepsRecords(node)) return undefined;
  if (type === 'file')
    return JSON.stringify([
      config.file?.action,
      strict(config.file?.path, vars),
      config.file?.replace === true,
    ]);
  // The words of these say it, but for the texts of the person.
  const branch = workflow.defaults?.branch?.trim() ?? '';
  const place = goesTo(workflow, node, vars);
  if (type === 'git') {
    const op = config.gitOp ?? { op: 'status' };
    const { what, text } = git(op, vars, branch);
    return JSON.stringify([place, what, op.op === 'commit' ? '' : text]);
  }
  const op = config.githubOp ?? { op: 'prStatus' };
  const { what, text } = github(
    op.op === 'createPr' ? { ...op, title: '' } : op,
    vars,
    branch,
  );
  return JSON.stringify([place, what, op.op === 'runWorkflow' ? text : '']);
}

interface Shown {
  answer: string;
  about: {
    rehearsed: Rehearsed;
    notDispatched?: true;
    branch?: string;
    recordsKept?: ReturnType<typeof keptAbout>;
    app?: ReturnType<typeof appAbout>['app'];
  };
}

/**
 * What a form, an app or a job gets, value by value, for a step that sends no plain
 * text (`plan` in `engine/exact.rs`). Never read from the text of a rehearsal:
 * a value can have several lines.
 */
export function shownValues(
  node: WorkflowNode,
  vars: Record<string, string>,
): ExactField[] | undefined {
  const { config } = node;
  if (node.type === 'mcp') return inOrder(config.mcpArgs, vars);
  if (node.type === 'github' && config.githubOp?.op === 'runWorkflow')
    return inOrder(config.githubOp.inputs, vars);
  if (node.type === 'github' && config.githubOp?.op === 'answerConversations') {
    const { answers, markSolved } = config.githubOp;
    return answerFields(strict(answers, vars), markSolved === true);
  }
  const body = node.type === 'http' ? config.http?.body : undefined;
  if (body?.type !== 'form') return undefined;
  const invoice = (config.http?.invoice ?? '').trim() !== '';
  return filled(body.fields, { ...vars, ...(invoice && mockLetter().vars) });
}

/** The job that a step starts, and its branch (`sending::describe`). */
export function jobPlace(
  workflow: Workflow,
  { type, config }: WorkflowNode,
  vars: Vars,
): { does: string; place: string } | null {
  const op = type === 'github' ? config.githubOp : undefined;
  if (op?.op !== 'runWorkflow') return null;
  const job = strict(op.workflow, vars);
  const branch = strict(op.ref, vars).trim() || (workflow.defaults?.branch?.trim() ?? '');
  return {
    does: `Start ${job} on GitHub`,
    place: branch === '' ? job : `${job} on ${branch}`,
  };
}

/** The names of an answer that nobody knows (`note_names`). */
export const unknownParts = (node: WorkflowNode): { names?: string[] } => {
  const names = namesOf(node);
  return names.length > 0 ? { names } : {};
};

/** The same for the values of an app. */
export const unknownApp = (
  node: WorkflowNode,
): { app?: ReturnType<typeof appAbout>['app'] } => {
  const { appAction } = node.config;
  const answer = noAnswer(stepLabel(node.id, node.label));
  return appAction === undefined
    ? {}
    : appAbout(appAction, unknownAppValues(appAction, answer));
};

/** What the preview records for a step that a rehearsal only shows. */
export function mockShownStep(
  workflow: Workflow,
  node: WorkflowNode,
  reason: ShownReason,
  vars: Vars,
  places: Places,
): Shown {
  if (node.type === 'condition') {
    const way = String(wayOn(workflow, node.id));
    const what = `Choose a way. Only a real run knows which, so this rehearsal took “${way}”`;
    return {
      answer: way,
      about: { branch: way, rehearsed: { reason, what, text: '', unknown: false } },
    };
  }
  const { what, text, counts, stores } = would(workflow, node, vars, places);
  const unknown = !['message', 'wait', 'approval'].includes(node.type);
  return {
    answer: unknown
      ? noAnswer(stepLabel(node.id, node.label))
      : node.type === 'message'
        ? text
        : '',
    about: {
      rehearsed: {
        reason,
        what,
        text,
        unknown,
        ...(unknown && counts === undefined && unknownParts(node)),
      },
      notDispatched: true,
      // The table is known, so later steps read what a real run would tell.
      ...(counts !== undefined && { recordsKept: keptAbout(counts, '', stores) }),
      ...unknownApp(node),
    },
  };
}
