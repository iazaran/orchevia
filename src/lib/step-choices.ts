/**
 * What a new step can do, named by its outcome (v1.2.0). Each choice makes one
 * step that already uses the result of the step before it.
 */
import { findable, shown } from './language';
import { presetFields } from './record-presets';
import {
  givesVerdict,
  isAfterFailure,
  resultBefore,
  type NewStep,
  type StepPlace,
} from './add-step';
import type { AgentProfile } from './agents';
import { READER_ROLE } from './first-result';
import { DRAFT_ACCOUNT, DRAFT_MAIL } from './outlook';
import {
  NODE_KIND_META,
  type NodeConfig,
  type NodeKind,
  type Workflow,
} from './workflow';

export type ChoiceGroup = 'get' | 'ai' | 'list' | 'decide' | 'send' | 'tools';

export const CHOICE_GROUPS: { id: ChoiceGroup; title: string }[] = [
  { id: 'get', title: 'Get something' },
  { id: 'ai', title: 'Let AI do it' },
  { id: 'list', title: 'Work with the result, without AI' },
  { id: 'decide', title: 'Decide or wait' },
  { id: 'send', title: 'Send or save' },
  { id: 'tools', title: 'Apps and developer tools' },
];

/** What the step before leaves for the new one. */
export interface Material {
  /** `{{…}}` of the result, or of what the workflow is started with. */
  text: string;
  /** The same for a person, when it is not `text`: an app gives lines to read. */
  read?: string;
  /** The same as a name for a condition, such as `node.<id>.output`. */
  name: string;
  /** The step before answers with PASS or FAIL. */
  verdict: boolean;
  /** The step before does not have a result, but this one failed. */
  failed: string | null;
}

export interface StepChoice {
  id: string;
  group: ChoiceGroup;
  title: string;
  help: string;
  /** Other words people look for. */
  words: string;
  kind: NodeKind;
  /** The name of the new step. */
  label: string;
  /** Opens the search for an online service first, with these words. */
  service?: string;
  /** Shows the business apps first, and what can be read or changed there. */
  apps?: 'reads' | 'changes';
  /** Asks first what the AI should do. */
  asks?: true;
  /** For people who work with programs and code: the simple view keeps it apart. */
  technical?: true;
  config: (material: Material) => NodeConfig;
}

/** What a trigger or a mail brings: files, not a text. */
const isFiles = (text: string): boolean =>
  /^\{\{input\.(filePaths?|mailFiles)\}\}$/.test(text);

const askOwn = (instructions: string, { text }: Material): NodeConfig => ({
  prompt: text === '' ? instructions : `${instructions}\n\n${text}`,
});
/** An AI answers in the language of its task, so the task is in the one of the person. */
const ask = (instructions: string, material: Material): NodeConfig =>
  askOwn(shown(instructions), material);

/** The reply that a condition reads as yes or no. */
const VERDICT = 'PASS when everything is right, FAIL when something is wrong';

export const STEP_CHOICES: StepChoice[] = [
  {
    id: 'page',
    group: 'get',
    title: 'Read a web page',
    help: 'Its text, without menus and pictures.',
    words: 'website site url link article internet browser scrape http',
    kind: 'http',
    label: 'Read a web page',
    config: () => ({ http: { url: '' } }),
  },
  {
    id: 'entries',
    group: 'get',
    title: 'Get the newest posts, videos or episodes',
    help: 'From a blog, a news site, a YouTube channel or a podcast.',
    words: 'rss feed atom news youtube podcast articles entries',
    kind: 'http',
    label: 'Newest posts',
    config: () => ({ http: { url: '', keep: 'entries' } }),
  },
  {
    id: 'website',
    group: 'get',
    title: 'From a website where I sign in',
    help: 'You show the way to your list once. Then Orchevia reads it each time.',
    words:
      'website export portal login sign in table list orders invoices scrape browser page show record',
    kind: 'http',
    label: 'Read a list on a website',
    config: () => ({ website: { exportId: '', name: '' } }),
  },
  {
    id: 'business-get',
    group: 'get',
    title: 'Look something up in a business app',
    help: 'Customers, invoices, orders or events in Odoo, Pennylane, Stripe and others.',
    words:
      'erp accounting crm invoice customer order contact calendar microsoft 365 onedrive sharepoint find list',
    kind: 'http',
    label: 'Look something up in an app',
    apps: 'reads',
    config: () => ({ http: { url: '' } }),
  },
  {
    id: 'service',
    group: 'get',
    title: 'Ask an online service',
    help: 'Weather, holidays, WordPress, Notion and thousands more, by name.',
    words: 'api http request rest calendar sheet crm shop integration connector',
    kind: 'http',
    label: 'Ask an online service',
    service: '',
    config: () => ({ http: { url: '' } }),
  },
  {
    id: 'read-file',
    group: 'get',
    title: 'Read a file',
    help: 'A text, a table or notes on this computer.',
    words: 'open load csv markdown document disk',
    kind: 'file',
    label: 'Read a file',
    config: () => ({ file: { action: 'read', path: '' } }),
  },
  {
    id: 'list-files',
    group: 'get',
    title: 'See what is in a folder',
    help: 'A list of the files, to work on each one.',
    words: 'files directory list disk photos invoices',
    kind: 'file',
    label: 'Files in a folder',
    config: () => ({ file: { action: 'list', path: '' } }),
  },
  {
    id: 'read-invoice',
    group: 'get',
    title: 'Read an e-invoice',
    help: 'Exactly and without AI: XML files, Factur-X and ZUGFeRD, or a whole folder.',
    words:
      'invoice invoices bill electronic einvoice ubl cii xml pdf peppol facturx zugferd xrechnung supplier vat',
    kind: 'file',
    label: 'Read e-invoices',
    config: ({ text }) => ({
      file: { action: 'invoice', path: isFiles(text) ? text : '' },
    }),
  },

  {
    id: 'ai',
    group: 'ai',
    title: 'Anything you can describe',
    help: 'Write in your own words what the AI should do.',
    words: 'agent prompt chatgpt claude gemini ask question generate research code',
    kind: 'agent',
    label: 'AI step',
    asks: true,
    config: () => ({ prompt: '' }),
  },
  {
    id: 'sum-up',
    group: 'ai',
    title: 'Sum it up',
    help: 'The most important points in a few lines.',
    words: 'summary summarize summarise short shorten digest tldr brief',
    kind: 'agent',
    label: 'Sum it up',
    config: (material) =>
      ask(
        'Sum up the text below in at most five short points, the most important one first. Keep names, dates and numbers exactly as they are. If there is nothing to sum up, say so in one line.',
        material,
      ),
  },
  {
    id: 'write',
    group: 'ai',
    title: 'Write a text',
    help: 'A post, an email, a letter, a product text.',
    words: 'draft compose email newsletter blog reply answer copy marketing caption',
    kind: 'agent',
    label: 'Write a text',
    config: (material) =>
      ask(
        'Write a short, friendly text from the material below. It is for people who do not know the subject. At most 150 words, clear language, the most important point first. Use only facts from the material. Answer with the text alone.',
        material,
      ),
  },
  {
    id: 'facts',
    group: 'ai',
    title: 'Pull out the facts',
    help: 'Names, dates, prices: as a table you can go on with.',
    words: 'extract parse data pdf invoice receipt table json fields information',
    kind: 'agent',
    label: 'Pull out the facts',
    config: (material) =>
      ask(
        'Take the facts out of the text below. Answer only with JSON: a list of objects with the fields "name", "date" and "amount", one object for each thing the text names. Leave a field empty when the text does not say it. Do not guess.',
        material,
      ),
  },
  {
    id: 'sort-into-groups',
    group: 'ai',
    title: 'Sort it into a group',
    help: 'Urgent, question, offer, other: you choose the groups.',
    words: 'classify category categorise label tag triage priority sentiment',
    kind: 'agent',
    label: 'Which group?',
    config: (material) =>
      ask(
        'Which group fits the text below best: urgent, question, offer or other? Answer with that one word only.',
        material,
      ),
  },
  {
    id: 'translate',
    group: 'ai',
    title: 'Translate it',
    help: 'Into any language.',
    words: 'translation language english french german spanish',
    kind: 'agent',
    label: 'Translate',
    config: (material) =>
      ask(
        'Translate the text below into English. Keep names, links, numbers and the layout as they are. Answer with the translation alone.',
        material,
      ),
  },
  {
    id: 'check',
    group: 'ai',
    title: 'Check it',
    help: 'Answers yes or no, so the next step can go two ways.',
    words: 'review verify validate quality proofread test verdict pass fail',
    kind: 'agent',
    label: 'Check it',
    config: (material) =>
      ask(
        `Check the text below. Is it complete, clear and free of mistakes? Answer with one word only: ${VERDICT}.`,
        material,
      ),
  },

  {
    id: 'only-new',
    group: 'list',
    title: 'Keep only what is new',
    help: 'Leaves out everything that an earlier run has already had.',
    words: 'unseen duplicate again since last time remember',
    kind: 'data',
    label: 'Only what is new',
    config: ({ text }) => ({ data: { source: text, changes: [{ op: 'new' }] } }),
  },
  {
    id: 'only-matching',
    group: 'list',
    title: 'Keep only what fits',
    help: 'For example only entries with a word, or prices under 50.',
    words: 'filter search where contains match remove',
    kind: 'data',
    label: 'Only what fits',
    config: ({ text }) => ({
      data: { source: text, changes: [{ op: 'keep', test: 'contains', value: '' }] },
    }),
  },
  {
    id: 'sort-list',
    group: 'list',
    title: 'Sort a list and keep the first ones',
    help: 'The ten newest, the five cheapest.',
    words: 'order top limit first best rank',
    kind: 'data',
    label: 'Sort and shorten',
    config: ({ text }) => ({
      data: {
        source: text,
        changes: [{ op: 'sort' }, { op: 'first', count: 10 }],
      },
    }),
  },
  {
    id: 'total',
    group: 'list',
    title: 'Count or add up',
    help: 'How many, the total, the average, the largest.',
    words: 'sum number math calculate statistics average total',
    kind: 'data',
    label: 'Count',
    config: ({ text }) => ({
      data: { source: text, changes: [{ op: 'total', what: 'count' }] },
    }),
  },
  {
    id: 'pick-values',
    group: 'list',
    title: 'Pick values out of a text',
    help: 'Names, dates and numbers that stand at the same place each time.',
    words:
      'extract parse field customer amount number date mail booking order pattern regex rule',
    kind: 'data',
    label: 'Pick out the values',
    config: ({ text }) => ({
      data: {
        source: text,
        read: 'text',
        changes: [
          { op: 'pick', values: [{ name: '', from: { place: 'after', text: '' } }] },
        ],
      },
    }),
  },
  {
    id: 'check-facts',
    group: 'list',
    title: 'Check the facts in a text',
    help: 'Prices, dates and promises: which ones have a source, and which do not.',
    words:
      'verify validate promise claim source proof evidence price date discount booking reply answer guest customer confirm true wrong mistake',
    kind: 'data',
    label: 'Check the facts',
    config: ({ text }) => ({
      data: { source: text, changes: [{ op: 'check', sources: [{ name: 'Source' }] }] },
    }),
  },
  {
    id: 'check-invoice',
    group: 'list',
    title: 'Check an e-invoice',
    help: 'Its sums, its VAT and the European and Peppol rules. Also against your order.',
    words:
      'invoice invoices electronic einvoice validate valid rules peppol en16931 ubl xml facturx zugferd compare order delivery discrepancy iban fraud',
    kind: 'file',
    label: 'Check e-invoices',
    config: ({ text }) => ({
      file: { action: 'invoice', path: text, invoice: { rules: 'peppol' } },
    }),
  },
  {
    id: 'each',
    group: 'list',
    title: 'Do the same for each one',
    help: 'Starts another workflow once for every entry of the list.',
    words: 'loop repeat for each iterate every item batch',
    kind: 'workflow',
    label: 'For each one',
    config: ({ text }) => ({ forEach: text }),
  },

  {
    id: 'ask-me',
    group: 'decide',
    title: 'Ask me before it goes on',
    help: 'The run waits until you say yes or no.',
    words: 'approval approve human confirm review permission pause',
    kind: 'approval',
    label: 'Ask me first',
    config: ({ text }) => ({
      message: text === '' ? 'Should this go on?' : `Should this go on?\n\n${text}`,
    }),
  },
  {
    id: 'two-ways',
    group: 'decide',
    title: 'Go one way or the other',
    help: 'If it has a word, a number or a yes: this, otherwise that.',
    words: 'if else condition branch when switch otherwise decide route',
    kind: 'condition',
    label: 'Which way?',
    config: ({ name, verdict }) => ({
      condition: {
        logic: 'or',
        clauses: [
          verdict
            ? { left: name, op: 'equals', right: 'PASS', strict: true }
            : { left: name, op: 'contains', right: '' },
        ],
      },
    }),
  },
  {
    id: 'wait',
    group: 'decide',
    title: 'Wait a while',
    help: 'Minutes or hours, then it goes on.',
    words: 'pause delay sleep later timer',
    kind: 'wait',
    label: 'Wait',
    config: () => ({ waitSecs: 300 }),
  },

  {
    id: 'tell',
    group: 'send',
    title: 'Tell me or my team',
    help: 'In your Inbox, on your phone, in a chat or by email.',
    words:
      'send message notify notification alert slack discord teams telegram mail email sms push',
    kind: 'message',
    label: 'Tell me',
    config: ({ text, read = text, failed }) => ({
      message: failed === null ? read : `“${failed}” did not work in {{workflow.name}}.`,
    }),
  },
  {
    id: 'reply-draft',
    group: 'send',
    title: 'Prepare a reply to a mail',
    help: 'A draft in the same conversation in Outlook. You read it and send it.',
    words:
      'answer mail email outlook hotmail microsoft 365 office draft respond mailbox reply',
    kind: 'message',
    label: 'Reply draft',
    config: ({ text }) => ({
      message: text,
      draft: { account: DRAFT_ACCOUNT, replyTo: DRAFT_MAIL },
    }),
  },
  {
    id: 'save',
    group: 'send',
    title: 'Save it as a file',
    help: 'A new file each time, with the date in its name.',
    words: 'write store export markdown text document disk folder',
    kind: 'file',
    label: 'Save as a file',
    config: ({ text }) => ({
      file: { action: 'save', path: 'Result {{run.date}}.md', text },
    }),
  },
  {
    id: 'add-row',
    group: 'send',
    title: 'Add a row to a table',
    help: 'Collects results in one CSV file that opens in any table app.',
    words: 'append excel sheet spreadsheet csv log list collect',
    kind: 'file',
    label: 'Add to a table',
    config: ({ text }) => ({ file: { action: 'add', path: 'Table.csv', text } }),
  },
  {
    id: 'keep-records',
    group: 'send',
    title: 'Keep records in a table',
    help: 'Invoices, orders or bookings, each once. You look at what is not clear.',
    words:
      'csv excel sheet spreadsheet invoices bookings applicants receipts duplicates twice missing amount review collect bookkeeping',
    kind: 'file',
    label: 'Keep records in a table',
    config: ({ text }) => ({
      file: {
        action: 'record',
        path: 'Invoices.csv',
        text,
        records: { fields: presetFields('invoice') },
      },
    }),
  },
  {
    id: 'make-invoice',
    group: 'send',
    title: 'Make an e-invoice',
    help: 'An XML file for the Peppol network from your own data, checked before it is saved.',
    words:
      'invoice invoices electronic einvoice create write bill customer ubl cii xml peppol',
    kind: 'file',
    label: 'Make an e-invoice',
    config: ({ text }) => ({
      file: { action: 'makeInvoice', path: 'Invoice {{run.date}}.xml', text },
    }),
  },
  {
    id: 'send-invoice',
    group: 'send',
    title: 'Send an e-invoice',
    help: 'Through a Peppol service where you have an account. It is checked first.',
    words: 'invoice invoices electronic einvoice peppol customer deliver ubl xml',
    kind: 'http',
    label: 'Send an e-invoice',
    service: 'Peppol',
    config: () => ({ http: { url: '' } }),
  },
  {
    id: 'business-send',
    group: 'send',
    title: 'Create something in a business app',
    help: 'A draft invoice, a customer, an event, a task or a row in a table.',
    words:
      'erp accounting crm invoice customer contact deal calendar microsoft 365 onedrive sharepoint add new',
    kind: 'http',
    label: 'Create something in an app',
    apps: 'changes',
    config: () => ({ http: { url: '' } }),
  },
  {
    id: 'send-service',
    group: 'send',
    title: 'Send it to an online service',
    help: 'A new page in Notion, a post in WordPress and much more.',
    words: 'api post publish create upload webhook sheet crm shop task',
    kind: 'http',
    label: 'Send to a service',
    service: '',
    config: () => ({ http: { url: '' } }),
  },

  {
    id: 'app',
    group: 'tools',
    technical: true,
    title: 'Use a connected app',
    help: 'One action of an app that you connected in Settings.',
    words: 'mcp tool server integration',
    kind: 'mcp',
    label: 'Use an app',
    config: () => ({ mcpTool: '' }),
  },
  {
    id: 'other-workflow',
    group: 'tools',
    title: 'Run another workflow',
    help: 'Use something you already built as one step.',
    words: 'nested sub reuse',
    kind: 'workflow',
    label: 'Run a workflow',
    config: () => ({}),
  },
  {
    id: 'command',
    group: 'tools',
    technical: true,
    title: 'Run a program or a script',
    help: 'A command on this computer.',
    words: 'cli terminal shell bash python node execute',
    kind: 'command',
    label: 'Run a program',
    config: () => ({ executable: 'echo', args: ['hello'] }),
  },
  {
    id: 'git',
    group: 'tools',
    technical: true,
    title: 'Look at or change a Git folder',
    help: 'Changes, branches and commits.',
    words: 'repository repo diff commit branch worktree version',
    kind: 'git',
    label: 'Git',
    config: () => ({ gitOp: { op: 'status' } }),
  },
  {
    id: 'github',
    group: 'tools',
    technical: true,
    title: 'Work with GitHub',
    help: 'Pull requests, checks and issues.',
    words: 'pr ci issue comment actions',
    kind: 'github',
    label: 'GitHub',
    config: () => ({ githubOp: { op: 'prStatus' } }),
  },
  {
    id: 'push',
    group: 'tools',
    technical: true,
    title: 'Push the branch',
    help: 'Sends the commits of this branch to GitHub or another server.',
    words: 'git github push upload publish commits remote origin',
    kind: 'github',
    label: 'Push the branch',
    config: () => ({ githubOp: { op: 'pushBranch' } }),
  },
  {
    id: 'ask-review',
    group: 'tools',
    technical: true,
    title: 'Ask for a review',
    help: 'Colleagues or a team look at a pull request on GitHub.',
    words: 'github pr pull request reviewers reviewer colleague team approve',
    kind: 'github',
    label: 'Ask for a review',
    config: () => ({ githubOp: { op: 'askReview', number: 0, reviewers: '' } }),
  },
  {
    id: 'wait-review',
    group: 'tools',
    technical: true,
    title: 'Wait for a review',
    help: 'Until a person or a bot looked at the newest commit of a pull request.',
    words: 'github pr pull request reviewer coderabbit copilot bot comments approved',
    kind: 'github',
    label: 'Wait for a review',
    config: () => ({ githubOp: { op: 'waitReview', number: 0 } }),
  },
  {
    id: 'answer-review',
    group: 'tools',
    technical: true,
    title: 'Answer the conversations of a review',
    help: 'Writes an answer to each comment and can mark it as solved.',
    words: 'github pr pull request comments reply resolve thread coderabbit',
    kind: 'github',
    label: 'Answer the review',
    config: ({ text }) => ({
      githubOp: { op: 'answerConversations', number: 0, answers: text },
    }),
  },
  {
    id: 'ticket',
    group: 'tools',
    technical: true,
    title: 'Load a ticket',
    help: 'From Jira or Shortcut.',
    words: 'issue story task',
    kind: 'ticket',
    label: 'Ticket',
    config: () => ({ ticketKey: '{{input.ticket}}' }),
  },
];

const plain = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Words that say nothing about the outcome, so that "send me a mail" works. */
/** In another language: its own words of this kind. */
const SMALL_WORDS =
  'a an the it me my to of for in on and or with i want please this that is from';

/** The words of a question that say something about the outcome. */
function wantedWords(query: string): string[] {
  const words = plain(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
  const small = plain(findable(SMALL_WORDS)).split(' ');
  const said = words.filter((word) => !small.includes(word));
  return said.length > 0 ? said : words;
}

export interface Ranked<T> {
  choices: T[];
  /** How many of the words the best ones have. */
  found: number;
  /** They have all of them. */
  known: boolean;
}

/** How one choice fits: for each wanted word 3 in its title, 2 in its other words,
 * 1 in its help, 0 not at all. */
export interface Fit<T> {
  one: T;
  hits: number[];
  points: number;
  found: number;
}

/** Each wanted word is given in every way that counts for it, such as add or create. */
export function fitsByWords<T>(
  wanted: readonly (readonly string[])[],
  all: readonly T[],
  about: (one: T) => { title: string; words: string; help: string },
): Fit<T>[] {
  // In the language of the app, and in English.
  const wordsOf = (text: string): string[] =>
    plain(findable(text)).split(/[^\p{L}\p{N}]+/u);
  // The beginning of a word is enough, and so is a word without its ending.
  const hit = (own: string[], any: readonly string[]): boolean =>
    any.some((word) =>
      own.some(
        (one) =>
          one.startsWith(word) ||
          (one.length > 3 && word.length - one.length <= 2 && word.startsWith(one)),
      ),
    );
  return all.map((one) => {
    const texts = about(one);
    const [title, words, help] = [
      wordsOf(texts.title),
      wordsOf(texts.words),
      wordsOf(texts.help),
    ];
    const hits = wanted.map((any) =>
      hit(title, any) ? 3 : hit(words, any) ? 2 : hit(help, any) ? 1 : 0,
    );
    return {
      one,
      hits,
      points: hits.reduce<number>((sum, here) => sum + here, 0),
      found: hits.filter((here) => here > 0).length,
    };
  });
}

/** The best first: those with the most of the typed words. */
export function rankByWords<T>(
  query: string,
  all: readonly T[],
  about: (one: T) => { title: string; words: string; help: string },
): Ranked<T> {
  const wanted = wantedWords(query);
  if (wanted.length === 0) return { choices: [...all], found: 0, known: true };
  const fits = fitsByWords(
    wanted.map((word) => [word]),
    all,
    about,
  );
  const most = Math.max(0, ...fits.map((fit) => fit.found));
  return {
    choices: fits
      .filter((fit) => fit.found > 0 && fit.found === most)
      .sort((a, b) => b.points - a.points)
      .map((fit) => fit.one),
    found: most,
    known: most === wanted.length,
  };
}

/**
 * The choices for what was typed, the best first: those with the most of its
 * words. `known` says whether they have all of them.
 */
export const findChoices = (query: string): Ranked<StepChoice> =>
  rankByWords(query, STEP_CHOICES, ({ title, words, help, kind }) => ({
    title,
    words,
    help: `${help} ${NODE_KIND_META[kind].label}`,
  }));

/** What a step at this place can work with. */
export function materialAt(workflow: Workflow, place: StepPlace | null): Material {
  const failed =
    place !== null && isAfterFailure(place)
      ? (workflow.nodes.find((n) => n.id === place.after)?.label ?? 'A step')
      : null;
  const inputs = place === null ? [] : (workflow.inputs ?? []);
  const first = inputs[0];
  // A yes or no is for a condition. A text goes on with what came before it.
  const source = resultBefore(workflow, place);
  const nearest = resultBefore(workflow, place, () => true);
  return {
    text:
      source !== null
        ? `{{node.${source.id}.output}}`
        : inputs.length === 1 && first !== undefined
          ? `{{input.${first.name}}}`
          : inputs
              .map(
                (input) =>
                  `${input.label?.trim() || input.name}: {{input.${input.name}}}`,
              )
              .join('\n'),
    ...(source?.config.appAction !== undefined && {
      read: `{{node.${source.id}.text}}`,
    }),
    name:
      nearest !== null
        ? `node.${nearest.id}.output`
        : first === undefined
          ? ''
          : `input.${first.name}`,
    verdict: nearest !== null && givesVerdict(nearest),
    failed,
  };
}

/** The e-invoice that the step before makes, for a request that sends one. */
export function invoiceBefore(workflow: Workflow, place: StepPlace | null): string {
  if (place === null || isAfterFailure(place)) return '';
  const before = workflow.nodes.find((node) => node.id === place.after);
  return before?.type === 'file' && before.config.file?.action === 'makeInvoice'
    ? `{{node.${before.id}.output}}`
    : '';
}

/** The AI agent of a new step: the one for anything, else the first that can work. */
export function usualProfile(profiles: AgentProfile[]): string | null {
  const own = (role: string): AgentProfile | undefined =>
    profiles.find((profile) => profile.role === role);
  const usual =
    own('generalPurpose') ??
    own('implementation') ??
    profiles.find((profile) => profile.role !== READER_ROLE) ??
    profiles[0];
  return usual?.id ?? null;
}

/** One step for this choice. An AI step gets the agent `profileId`. */
export function stepOf(
  choice: StepChoice,
  material: Material,
  profileId: string | null,
): NewStep {
  const config = choice.config(material);
  return {
    kind: choice.kind,
    label: choice.label,
    config:
      choice.kind === 'agent' && profileId !== null
        ? { agentProfileId: profileId, ...config }
        : config,
  };
}

/** An AI step that does what the person typed. */
export function ownWords(
  text: string,
  material: Material,
  profileId: string | null,
): NewStep {
  const wish = text.trim();
  const name = wish.length > 40 ? `${wish.slice(0, 39).trimEnd()}…` : wish;
  return {
    kind: 'agent',
    label: name.charAt(0).toUpperCase() + name.slice(1),
    config: {
      ...(profileId !== null && { agentProfileId: profileId }),
      ...askOwn(wish, material),
    },
  };
}
