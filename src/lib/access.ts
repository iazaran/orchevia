import { capital } from './capital';
import commands from './access-levels.json';

/** What a paired browser may do on this computer. Mirrors `members.rs`. */
export type AccessLevel = 'view' | 'operate' | 'full';

export const ACCESS_LEVELS: readonly {
  value: AccessLevel;
  label: string;
  hint: string;
}[] = [
  {
    value: 'view',
    label: 'View only',
    hint: 'Read workflows, runs, results and the files that steps name as a result. Change and start nothing.',
  },
  {
    value: 'operate',
    label: 'Run and approve',
    hint: 'Also start and cancel runs, approve steps, answer questions and see which files changed. Good for a phone.',
  },
  {
    value: 'full',
    label: 'Full control',
    hint: 'Also change workflows, agents, automations and settings. This can run any command with your permissions.',
  },
];

export function accessLabel(level: AccessLevel): string {
  return ACCESS_LEVELS.find((item) => item.value === level)?.label ?? level;
}

const view = new Set(commands.view);
const operate = new Set(commands.operate);

/** The computer decides; this only keeps the page from asking in vain. */
export function levelAllows(level: AccessLevel, command: string): boolean {
  return (
    level === 'full' || view.has(command) || (level === 'operate' && operate.has(command))
  );
}

/** Sixteen digits are easier to compare in groups. */
export function groupedCode(code: string): string {
  return code.match(/.{1,4}/g)?.join(' ') ?? code;
}

/** One entry of the list of what paired browsers did. */
export interface BrowserActivity {
  id: number;
  /** Unix milliseconds. */
  at: number;
  browser: string;
  /** What the browser was called then. */
  name: string;
  action: string;
  /** The name of the workflow or item, when there is one. */
  detail: string;
  ok: boolean;
}

const ACTIONS = new Map(
  Object.entries({
    'access.requested': 'Asked for access',
    'access.connected': 'Connected with the pairing code',
    'access.approved': 'Was approved',
    'access.changed': 'Got another access level',
    'access.declined': 'Was declined',
    'access.revoked': 'Lost its access',
    'access.paused': 'New browsers were paused',
    'access.resumed': 'New browsers were allowed again',
    run_workflow: 'Started a run',
    do_once: 'Started a task',
    start_form: 'Started a run',
    recover_run: 'Continued a run',
    go_on_with_run: 'Continued a run',
    go_on_with_words: 'Continued a run with other words',
    continue_spend_run: 'Continued a run past its spending limit',
    continue_usage_run: 'Continued a run past its usage limit',
    continue_feedback_run: 'Continued a run with feedback',
    cancel_run: 'Cancelled a run',
    approve_run: 'Answered an approval',
    check_new_version: 'Had a new version checked',
    settle_outside_action: 'Said whether something was sent',
    look_at_evidence_again: 'Asked whether something changed since a run',
    save_import_report: 'Changed the report of an import',
    make_routine: 'Prepared a workflow to share',
    try_routine: 'Tried a workflow from a file on its examples',
    add_routine: 'Added a workflow from a file',
    add_template_samples: 'Added the examples of a template',
    make_up_example: 'Made up an example from another one',
    keep_example: 'Kept a run as an example',
    save_example: 'Changed an example',
    delete_example: 'Deleted an example',
    change_pilot: 'Changed a pilot',
    start_trial: 'Tested a workflow on its examples',
    allow_trial: 'Let a test ask an AI or read again',
    stop_trial: 'Stopped a test',
    look_with_advisor: 'Let the advisor look once',
    stop_advisor: 'Stopped a look of the advisor',
    change_advice: 'Changed something in the advisor',
    forget_advice: 'Deleted what the advisor knew',
    split_process_with_ai: 'Let an AI split a described process',
    set_up_assistant: 'Set up an assistant',
    save_business_knowledge: 'Changed what the assistants know',
    choose_assistant_table: 'Chose the table of a job',
    pause_assistant: 'Paused or resumed the jobs of an assistant',
    remove_assistant: 'Removed an assistant',
    give_assistant_task: 'Gave an assistant a task',
    start_alongside: 'Let a workflow work alongside you',
    answer_alongside: 'Said what was done in a comparison',
    keep_alongside_example: 'Kept what was done as an example',
    paste_alongside: 'Pasted a text for a suggestion',
    stop_alongside: 'Stopped a comparison',
    discard_alongside: 'Deleted a comparison',
    hand_over_alongside: 'Turned a comparison into an automation',
    judge_case: 'Judged a result of a test',
    accept_case: 'Accepted a result of a test',
    decide_records: 'Decided about entries for a table',
    let_approval_pass: 'Let an approval go on by itself',
    ask_again: 'Let an approval ask again',
    answer_step_questions: 'Answered a step’s questions',
    submit_step_feedback: 'Sent feedback on a step',
    fire_schedule_now: 'Started a schedule now',
    look_for_new: 'Looked for what is new',
    forget_lookout: 'Took a place off the list',
    repeat_lookout: 'Let Orchevia tell what is new',
    resume_watcher: 'Resumed an automation',
    delete_run: 'Deleted a run',
    clear_finished_runs: 'Cleared finished runs',
    open_run_file: 'Opened a file on the computer',
    generate_workflow: 'Asked AI for a workflow',
    mcp_list_tools: 'Read the tools of an app',
    mcp_check_server: 'Checked an app',
    preflight_connect: 'Checked the connections of a workflow',
    verify_agent_speed: 'Checked an agent',
    check_agent_setup: 'Checked an agent',
    detect_agent_abilities: 'Checked an agent',
    switch_other_ai: 'Changed what other AIs may start',
    save_other_ai_limit: 'Changed how often other AIs may start a workflow',
    set_setting: 'Changed a setting',
    set_notification_prefs: 'Changed notifications',
    save_browser_alerts: 'Changed its own alerts',
    test_browser_alerts: 'Sent itself a test alert',
    save_workflow_as_template: 'Saved a template',
  }),
);

const ITEMS = new Map(
  Object.entries({
    mcp_server: 'app',
    agent_profile: 'agent',
    user_template: 'template',
    memory_entry: 'memory entry',
    custom_models: 'custom models',
    project_preference: 'preference',
  }),
);

const DONE = new Map([
  ['save', 'Saved'],
  ['delete', 'Deleted'],
  ['import', 'Imported'],
  ['reset', 'Reset'],
]);

/** What an entry of the activity list says, for example "Saved a workflow". */
export function activityLabel(action: string): string {
  const known = ACTIONS.get(action);
  if (known !== undefined) return known;
  const [verb = '', ...rest] = action.split('_');
  const item = ITEMS.get(rest.join('_')) ?? rest.join(' ');
  const done = DONE.get(verb);
  if (done !== undefined && item !== '') return `${done}: ${item}`;
  const text = action.replaceAll('_', ' ');
  return capital(text);
}
