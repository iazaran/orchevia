import type { View } from '../store';

/** What a way does when the person presses its button. */
export type HelpAction = 'draft' | 'teach' | 'folder' | 'work' | 'advisor' | 'connectAi';

export interface HelpWay {
  /** What a person wants. */
  want: string;
  /** How it is done, in one or two sentences. */
  how: string;
  /** The part of the page that it is about: a word of its `data-help`, or its id. */
  point?: string;
  /** A browser that may only look cannot do it, so its Help leaves it out. */
  acts?: true;
  go?: { label: string; action: HelpAction };
}

export interface PageHelp {
  title: string;
  /** What the page is for. */
  what: string;
  ways: readonly HelpWay[];
  /** Good to know, before somebody has to ask. */
  note?: string;
  /** Said first in a browser, where the page cannot do this. */
  inBrowser?: string;
  /** Said instead in a browser that may only look. */
  onlyLooking?: string;
  /** The guide in `docs`. */
  guide: string;
}

const DRAFT = { label: 'Build with AI', action: 'draft' } as const;

export const PAGE_HELP: Record<View, PageHelp> = {
  home: {
    title: 'Home',
    what: 'Say what you want done. Below it you see what waits for you, what runs and what comes next.',
    ways: [
      {
        want: 'Get something done once',
        how: 'Write it in the box and choose Do it now. Your AI does it, and you read the result in Runs.',
        point: 'home-task',
      },
      {
        want: 'Have it done again and again',
        how: 'Write it in the box and choose Build with AI. Your AI builds the steps, and you check them before anything runs. You can also choose it first and get help with the words.',
        point: 'home-draft',
      },
      {
        want: 'Show how it is done',
        how: 'Give two examples of a text and what you make of it. Orchevia finds the rule and tries it on a new text.',
        go: { label: 'Teach by example', action: 'teach' },
      },
      {
        want: 'See what fits your work',
        how: 'Tell Orchevia what you do. Tasks, templates and ideas then come from that work.',
        go: { label: 'Choose your work', action: 'work' },
      },
      {
        want: 'Find out what comes back',
        how: 'Choose a folder, a mailbox or a table. Orchevia reads it once and says what repeats and what that could save.',
        go: { label: 'Find out', action: 'advisor' },
      },
    ],
    note: 'The bookmark on a workflow keeps it at the top of this page.',
    guide: 'getting-started.md',
  },
  advisor: {
    title: 'What could Orchevia do for you?',
    what: 'This page looks for work that comes back, says which part could be prepared for you, and works out what that could save.',
    ways: [
      {
        want: 'Let it look for you',
        how: 'Choose a place and press Read it only once, now. It is opened once, and nothing in it changes.',
        point: 'advisor-places',
      },
      {
        want: 'Describe work in your own words',
        how: 'Choose A process that you describe and write what you do, one step in each line. No AI is needed.',
        point: 'advisor-places',
      },
      {
        want: 'Begin with one of the ideas',
        how: 'Each idea shows what was seen, the whole sum and what speaks against it. A button opens the next step, and nothing runs before you start it.',
        point: 'advisor-result',
      },
    ],
    note: 'The numbers are estimates. Change the ones that do not fit, and the sums follow.',
    guide: 'advisor.md',
  },
  assistants: {
    title: 'Assistants',
    what: 'An assistant is a set of ready-made workflows for one kind of work, such as the front desk or bookkeeping, with what it has to know about your business.',
    ways: [
      {
        want: 'Set one up',
        how: 'Choose Set it up on a card. You pick its jobs, say what it has to know, and choose an AI for the jobs that need one.',
        point: 'assistant-cards',
      },
      {
        want: 'Find the one for your work',
        how: 'Those for the work that you chose in the setup come first. The button below them shows the others.',
      },
      {
        want: 'Try it before you trust it',
        how: 'Open the assistant and choose Try it with made-up examples below a job. Nothing is sent.',
      },
      {
        want: 'Give it something to do now',
        how: 'Open the assistant, choose Give it a task and write it in your own words. You can add files.',
      },
      {
        want: 'Let a job repeat',
        how: 'Choose Let it repeat next to the job when its results are good. A job for your mails asks for the mailbox first. Pause all jobs stops everything at once.',
      },
    ],
    note: 'An assistant prepares. It sends nothing, pays nothing and decides nothing by itself.',
    guide: 'assistants.md',
  },
  workflows: {
    title: 'Workflows',
    what: 'A workflow is a list of steps that Orchevia does in order, the same way every time. You can read it like a plan.',
    ways: [
      {
        want: 'Make a new one',
        how: 'Describe what should happen, and your AI builds the steps. Or start from a template.',
        go: DRAFT,
      },
      {
        want: 'Change a step',
        how: 'Press the step. Its settings open next to it, or below it on a phone, and are saved as you type.',
        point: 'workflow-steps',
      },
      {
        want: 'Change it with your own words',
        how: 'Choose Refine above the steps, or in the menu with the three dots, and say what should be different. You see the change before you accept it.',
        point: 'workflow-refine',
      },
      {
        want: 'Try it without risk',
        how: 'Rehearse reads real data and asks your AI, but holds back messages and changes. You see what it would do.',
        point: 'workflow-rehearse',
      },
      {
        want: 'Go back to an earlier version',
        how: 'Every change is kept. Open the menu with the three dots and choose History.',
        point: 'workflow-menu',
      },
    ],
    note: 'Steps shows the workflow as a plan to read. Map shows the same steps with their connections.',
    guide: 'getting-started.md',
  },
  templates: {
    title: 'Templates',
    what: 'Ready-made workflows for many kinds of work. You add one, look at its steps and change what you like.',
    ways: [
      {
        want: 'Find one for your work',
        how: 'Search with your own words, such as mail, invoice or video, or choose a kind.',
        point: 'template-search',
      },
      {
        want: 'See what it does first',
        how: 'Open a template to read its steps. Some come with made-up examples that you can test at once.',
      },
      {
        want: 'Bring one from somewhere else',
        how: 'Import takes the file of another person, and workflows of n8n. You see what it may do before you add it.',
        point: 'template-import',
      },
      {
        want: 'Nothing fits?',
        how: 'Describe your work, and your AI builds the workflow.',
        go: DRAFT,
      },
    ],
    note: 'Adding a template runs nothing.',
    guide: 'getting-started.md',
  },
  runs: {
    title: 'Runs',
    what: 'Everything that your workflows did, with its results. Each run shows its steps, what came out and what it touched.',
    ways: [
      {
        want: 'Read a result',
        how: 'Press a run. The result comes first, and each step shows what it did.',
        point: 'runs-list',
      },
      {
        want: 'Go on after a problem',
        how: 'Open the run that failed. Orchevia says what went wrong and offers what helps. Steps that worked are not done again.',
      },
      {
        want: 'Correct an answer',
        how: 'Below the answer to a task from Home, say what should be different. In a workflow, change the text of the step and go on with your words. You can also turn the correction into a check for next time.',
      },
      {
        want: 'Know what really ran',
        how: 'Checks in this run shows each test and check with how it ended, and what only an AI says.',
      },
      {
        want: 'See what was really sent',
        how: 'Sent and changed lists every message and change of all runs, with its answer from the other side.',
        point: 'runs-sent',
      },
    ],
    note: 'Nothing is sent twice when you go on with a run. If Orchevia cannot know whether something was sent, it asks you.',
    guide: 'execution.md',
  },
  conversations: {
    title: 'Conversations',
    what: 'Everybody who wrote to you on WhatsApp, Telegram, Slack, Discord or Teams, with every message and every answer.',
    inBrowser:
      'You connect a service in Orchevia on your computer. Here you can read, answer and give a conversation back.',
    onlyLooking:
      'This browser is set to “View only”, so here you can read. To answer or to give a conversation back, choose “Run and approve” for it on the computer, in Connected devices.',
    ways: [
      {
        want: 'Answer a customer yourself',
        how: 'Open the conversation and write. Workflows stay quiet there until you give it back to them.',
        point: 'conversations-list',
        acts: true,
      },
      {
        want: 'See who needs you',
        how: 'Those who wait for you stand at the top, with the reason. They stay there until you answered or gave them back.',
      },
      {
        want: 'Let messages come in',
        how: 'Connect a service once, then choose the workflow that answers.',
        point: 'conversations-services',
      },
    ],
    note: 'An answer goes back to the same service and the same chat. Orchevia keeps conversations on this computer.',
    guide: 'messages.md',
  },
  inbox: {
    title: 'Inbox',
    what: 'Questions of your workflows, and news about them. A workflow that asks waits here until you decide.',
    ways: [
      {
        want: 'Answer a question',
        how: 'Open it, read what would be sent or changed, and approve or reject. You can also change the text first.',
      },
      {
        want: 'Check entries for your tables',
        how: 'Values that were unclear, double or unusual wait under Entries for your tables. You decide them together.',
        point: 'inbox-records',
      },
    ],
    note: 'A yes counts for exactly what you saw. When it changes, Orchevia asks again.',
    guide: 'execution.md',
  },
  sent: {
    title: 'Sent and changed',
    what: 'Every message, file and change that your workflows made outside Orchevia, and whether it arrived.',
    ways: [
      {
        want: 'Find something',
        how: 'The newest is at the top. Open one to see the exact text, the receiver and the run it came from.',
      },
      {
        want: 'Clear up an uncertain one',
        how: 'When an answer got lost, look there yourself and tell Orchevia whether it arrived. It never sends again by guessing.',
        point: 'sent-filter',
      },
    ],
    guide: 'execution.md',
  },
  records: {
    title: 'Entries for your tables',
    what: 'Values that a workflow wants to write in a table, but is not sure about.',
    ways: [
      {
        want: 'Decide many at once',
        how: 'They are sorted by reason: double, missing, unusual or in conflict. Take over the good ones and correct the others.',
      },
      {
        want: 'See where it goes',
        how: 'Each entry names its table and the file that it came from. Nothing is written before you say so.',
      },
    ],
    guide: 'getting-started.md',
  },
  automations: {
    title: 'Automations',
    what: 'What starts by itself: at a time, or when something new comes.',
    ways: [
      {
        want: 'Start at a time',
        how: 'Make a schedule, such as every working day at eight.',
        point: 'automation-new',
      },
      {
        want: 'Start when something new comes',
        how: 'Make an automation for a mailbox, messages, a folder, a website or a feed. It starts your workflow for each new thing.',
        point: 'automation-new',
      },
      {
        want: 'Look at a folder without a workflow',
        how: 'See what is new in a folder, without an AI. Orchevia only looks.',
        go: { label: 'Show what is new', action: 'folder' },
      },
    ],
    note: 'Your computer must be on, and Orchevia open or in the tray. What was missed is offered to you afterwards.',
    guide: 'scheduling.md',
  },
  settings: {
    title: 'Settings',
    what: 'How Orchevia looks, when it tells you something, and what it may do.',
    inBrowser: 'Backups and updates are in Orchevia on your computer.',
    ways: [
      {
        want: 'See less, or more',
        how: 'Simple shows what most people need. Advanced shows everything. Your workflows work the same in both.',
        point: 'settings-mode',
      },
      {
        want: 'Work from your phone',
        how: 'Connect your phone or another browser to see runs and to answer questions while you are away.',
        point: 'settings-connected',
      },
      {
        want: 'Move to another computer',
        how: 'Make a backup, and restore it there. Keys stay on this computer, so you add them again.',
        point: 'settings-backup',
      },
      {
        want: 'Decide what leaves this computer',
        how: 'Choose once for all workflows whether an AI in the cloud may read everything, gets no personal data, or is not asked at all.',
        point: 'settings-privacy',
      },
    ],
    guide: 'getting-started.md',
  },
  agents: {
    title: 'Your AIs',
    what: 'The AIs that do your steps. You can use the plan that you have, a key, or a model on this computer.',
    ways: [
      {
        want: 'Connect one',
        how: 'Setup looks for the AIs on this computer and helps you to sign in.',
        go: { label: 'Connect an AI', action: 'connectAi' },
      },
      {
        want: 'Use a better or a cheaper one for some steps',
        how: 'Choose Add another at your AI, give it another model, and choose it in the step. Under Examples and tests of a workflow, Compare AIs shows which one does your work well.',
      },
      {
        want: 'Decide what an AI may do',
        how: 'Choose once for all of them, or give one AI its own permission.',
        point: 'agent-permissions',
      },
      {
        want: 'See whether they work',
        how: 'The check asks each AI a short question and says what is missing.',
        point: 'setup-check',
      },
    ],
    guide: 'agents.md',
  },
  apps: {
    title: 'Apps',
    what: 'The programs that your workflows work with: your shop, your bookkeeping, your mailbox and more.',
    inBrowser:
      'You connect apps, messages and mailboxes in Orchevia on your computer. Your workflows can use them when you start them here.',
    ways: [
      {
        want: 'Connect an app',
        how: 'Choose it, sign in or paste its key, and check the connection. The key stays on this computer.',
        point: 'settings-business',
      },
      {
        want: 'Answer customers who write to you',
        how: 'Connect Telegram, Slack, Discord, WhatsApp or Teams under Messages. A message starts a workflow, and the answer goes back into the same conversation.',
        point: 'settings-messages',
      },
      {
        want: 'Read mails',
        how: 'Add your mailbox. Orchevia reads and prepares answers, and sends none without you.',
        point: 'settings-mailboxes',
      },
      {
        want: 'Let an AI use an app',
        how: 'Apps for your AI gives an AI tools, such as a calendar or a search. You choose which AI gets them.',
        point: 'apps-yours',
      },
      {
        want: 'Start a workflow from another AI',
        how: 'Switch it on under Let other AIs use your workflows. The same place shows the text that adds Orchevia to Claude Desktop, Codex, Cursor or another app.',
        point: 'apps-other-ais',
      },
    ],
    guide: 'business-apps.md',
  },
  keys: {
    title: 'Keys',
    what: 'Keys of online services. They are in the safe place of your computer and never go to a browser or a shared file.',
    inBrowser:
      'You add and change keys in Orchevia on your computer. Your workflows can use them when you start them here.',
    ways: [
      {
        want: 'Add a key',
        how: 'Name the website it belongs to. Orchevia sends it only there. After that, choose it by name in a step, and every run uses it by itself.',
        point: 'keys-add',
      },
      {
        want: 'Take a key away',
        how: 'Remove it here. Workflows that need it then stop with a clear message.',
      },
    ],
    guide: 'steps-without-ai.md',
  },
  websites: {
    title: 'Websites',
    what: 'Lists on websites that you showed once, such as orders or bookings. Orchevia reads them again for you.',
    inBrowser:
      'You show a website, and sign in to it, in Orchevia on your computer. Your workflows can use the lists when you start them here.',
    ways: [
      {
        want: 'Show a list',
        how: 'Open the website, sign in yourself, and press one entry of the list. Orchevia finds the others.',
        point: 'websites-show',
      },
      {
        want: 'Repair one',
        how: 'When a website looks different, Orchevia stops instead of guessing. Show it the list again.',
      },
    ],
    guide: 'steps-without-ai.md',
  },
  tools: {
    title: 'Tools & folders',
    what: 'Programs that some workflows need, and the folder where Orchevia keeps its files.',
    ways: [
      {
        want: 'Install what is missing',
        how: 'Each tool shows whether it is there and the command that installs it. You need none of them for texts and mails.',
        point: 'tools-developer',
      },
      {
        want: 'Keep files somewhere else',
        how: 'Choose another folder for the files of your runs, such as one that is in your backup.',
        point: 'env-workspace',
      },
    ],
    guide: 'getting-started.md',
  },
  memory: {
    title: 'Playbooks',
    what: 'What Orchevia should know about each of your projects, so that you do not explain it every time.',
    ways: [
      {
        want: 'Teach it your rules',
        how: 'Write down how you work, such as the tone of your texts or the names of your products. Steps of that project get it.',
        point: 'playbook-form-title',
      },
      {
        want: 'Choose who does what',
        how: 'Say which AI writes, checks or searches in this project.',
        point: 'playbook-global-title',
      },
    ],
    guide: 'memory.md',
  },
  runMemory: {
    title: 'Memory',
    what: 'What a workflow remembers from one run to the next, such as the topics that it used already.',
    ways: [
      {
        want: 'Let a workflow remember',
        how: 'Make a memory, and choose it when a run starts or in the settings of the workflow.',
        point: 'memory-new',
      },
      {
        want: 'Read or correct it',
        how: 'Open a memory and change its summary. The next run starts from your words.',
      },
      {
        want: 'Start fresh',
        how: 'Delete the notes of one run, or the whole memory. The workflow and its runs stay.',
      },
    ],
    guide: 'run-memory.md',
  },
  usage: {
    title: 'Usage & costs',
    what: 'What your workflows brought you, and what your AIs used for it.',
    ways: [
      {
        want: 'See the time you got back',
        how: 'Choose Results and say how long a job takes you by hand. Orchevia counts only results that you accepted.',
        point: 'usage-parts',
      },
      {
        want: 'Know the costs',
        how: 'Choose Plans and enter what you pay for. Orchevia shares the price among the runs, and says what it cannot know.',
        point: 'usage-parts',
      },
      {
        want: 'Set a limit',
        how: 'Choose Plans and set a budget for the month. Orchevia tells you when it is nearly used up, and can hold what starts by itself.',
        point: 'usage-parts',
      },
    ],
    guide: 'workflow-costs.md',
  },
};

const GUIDES = 'https://github.com/iazaran/orchevia/blob/main/docs/';
export const guideUrl = (guide: string): string => `${GUIDES}${guide}`;
