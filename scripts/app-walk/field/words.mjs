// Every word on the screen that the field walk looks for or presses, in one place. When a
// button gets another name, only this file changes. `scripts/field-walk.test.mjs` looks for
// each of them in the app.
export const START = {
  question: 'Welcome to Orchevia',
  all: 'Show all kinds of work',
  work: 'Hotel or guest house',
  next: 'Show me what it can do',
};

/** The two views, and what the simple one keeps back. `true`: the name goes on. */
export const VIEWS = { simple: 'Simple', advanced: 'Advanced' };
export const OPENERS = [
  ['More examples', false],
  ['More settings', true],
  ['Show the steps for developers', true],
  ['Show all', false],
  ['More', false],
];

export const PAGES = {
  home: 'Home',
  workflows: 'Workflows',
  templates: 'Templates',
  runs: 'Runs',
  inbox: 'Inbox',
  settings: 'Settings',
  search: 'Search',
  searchFor: 'Search views, workflows, templates and actions',
};

export const COMMON = {
  close: 'Close',
  cancel: 'Cancel',
  closeMessage: 'Dismiss message',
};

export const FOLDER = {
  open: 'Show what is new in a folder',
  folder: 'Folder',
  look: 'Show what is there',
  again: 'Look again',
  empty: 'This folder is empty.',
  nothing: 'Nothing new since',
  before: 'Looked at before',
  tell: 'Tell me when something new comes',
  paused: 'Paused. Orchevia does not look by itself now.',
  cameInThePause: 'came while this was paused.',
  stayPaused: 'Keep it paused',
  fromNow: 'Start from now',
  tellMe: 'Tell me about it',
  // With more than one file it says “them”.
  tellAll: 'Tell me about',
  comesNow: 'It comes to your Inbox now.',
  fromNowOn: 'Orchevia tells you about files that come from now on.',
};

export const AIS = {
  tab: 'Your AIs',
  add: '+ Connect an AI',
  which: 'AI',
  work: 'Kind of work',
  save: 'Save AI',
  general: 'General purpose',
  thorough: 'Thorough reviewer',
  onlyAllowed: 'Only what is allowed in the program',
};

export const TEACH = {
  open: 'Teach by example',
  purpose: 'What is it for?',
  text: 'The text',
  answer: 'Your answer',
  example: 'Example',
  silent: 'A text that gets no answer',
  find: 'Find the rule',
  attempt: 'Try it on a text it has not seen',
  right: 'This is right',
  make: 'Make the workflow',
};

export const FORM = {
  run: 'Run',
  start: 'Start run',
  writePaths: 'Write the paths',
  checking: 'Checking what it needs',
};

export const RUN = {
  waiting: 'waiting',
  updating: 'Updating final steps…',
  approve: 'Approve exactly this',
  approveChanged: 'Approve with my changes',
  change: 'Change the text',
  text: 'Text',
  reject: 'Reject',
  lookAgain: 'Look again',
  goOn: 'Go on from this step',
  checkNew: 'Check the new version',
  oldYes: 'Your earlier yes does not count any more.',
  changed: 'Changed',
  open: 'What is still open',
  disagree: 'Where reviewers disagree',
  notRun: 'It was not run:',
  notSame: 'Not the same',
  unsure: 'Please look',
  mayBeThere: 'It may have arrived all the same.',
  makeCheck: 'Make this a check',
  saveCheck: 'Save the check',
  stoppedByCheck: 'A check of yours stopped the answer of the AI.',
};

export const DEVICES = {
  tab: 'General',
  name: 'Computer name',
  connect: 'Connect this computer',
  private: 'Keep it private.',
  match: 'These numbers match the website',
  operate: 'Run and approve',
  confirm: 'Confirm pairing',
  compare: 'Compare this code with the one in that browser:',
  look: 'View only',
  allow: 'The codes match, approve',
  allRuns: 'All runs',
  slower: 'Automatic updates are slower.',
  refresh: 'Refresh',
};

export const INBOX = {
  notReady: 'One text is not ready to go out',
  entries: 'Entries for your tables',
  look: 'Look at them',
};

/** The page that Runs opens with this name. */
export const SENT = {
  open: 'Sent and changed',
  foundThere: 'The answer got lost, but Orchevia looked and found it there.',
};

export const TABLE = {
  missing: 'is missing.',
  different: 'What is different',
  replace: 'Replace the old row',
  keep: 'Keep the old row',
  leave: 'Leave it out',
  replaced: 'was replaced.',
};

export const TEMPLATES = {
  use: 'Use template',
  create: 'Create workflow',
  byItself: 'Start by itself: When a mail arrives',
  allow: 'Allow these',
  allowYes: 'Allow',
  repository: 'Repository folder (required)',
  review: 'Review Pull Request',
  invoices: 'Invoices from Mail into a Table',
  replies: 'A Draft Reply for Every Mail',
};

/** The questions of the templates when they start. */
export const ASKS = {
  pullRequest: 'Pull request number (e.g. 128)',
  from: 'From',
  subject: 'Subject',
  mail: 'Mail',
  files: 'Attached files',
  bookings: 'Folder with your bookings or orders',
};

export const STEPS = {
  look: 'Steps',
  isNew: '+ New',
  empty: 'Empty, I add the steps',
  first: 'Add the first step',
  name: 'Name',
  ask: '+ Ask for something',
  question: 'Question',
  writeText: 'Write a text',
  task: 'What should the AI do?',
  facts: 'Check the facts in a text',
  approval: 'Ask me before it goes on',
  exact: 'Show exactly what will be sent',
  tellMe: 'Tell me or my team',
  program: 'Run a program or a script',
  github: 'Work with GitHub',
  ifItFails: 'Add what to do if it fails',
};

/** The settings of the steps that the walk adds. */
export const SETTINGS = {
  about: 'Whom is it about?',
  insert: 'Insert a result or input…',
  source: 'Name of this source',
  from: 'Where it comes from',
  aFolder: 'Files of a folder that name this person',
  which: 'Which result or input',
  folder: 'The folder',
  addSource: 'Add a source',
  programName: 'Program',
  args: 'Arguments (one per line)',
  whatToSee: 'What do you want to see before you say yes?',
  whatToDo: 'What to do',
  comment: 'Comment on a pull request',
  number: 'Number of the pull request',
  commentText: 'Text of the comment',
};

/** The names that Orchevia gives to steps of its own. */
export const NAMED = {
  readValues: 'Pick out the values',
  writeAnswer: 'Write the answer',
  toInbox: 'Put it into my Inbox',
  facts: 'Check the facts',
  askFirst: 'Ask me first',
  postFindings: 'Post findings?',
};

/** The button between two steps, and the menu of one. */
export const between = (one, next) => `Add a step. Between “${one}” and “${next}”`;
export const afterAll = (step) => `Add a step. After all ways of “${step}”`;
export const menuOf = (step) => `Change “${step}”`;
