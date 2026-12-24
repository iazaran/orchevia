// Texts that no person reads in the app, so they are not in the lists: what an
// AI gets, what a program prints or reads, and words that Orchevia looks for in
// texts of others. A file with `true` is left out as a whole, otherwise only
// the named functions and constants, or texts of a pattern.

/** For an AI. It answers in the language of the task. */
const TO_AN_AI = {
  'crates/core/src/advisor/steps.rs': ['question'],
  'crates/core/src/business/draft.rs': true,
  'crates/core/src/checks.rs': ['section', 'again'],
  'crates/core/src/direct.rs': ['system', 'say', 'text'],
  'crates/core/src/direct/tools.rs': [
    'own_tools',
    'tool',
    'number',
    'page',
    'file',
    'run',
    'read',
    'cut',
    'failed',
    'find',
    'edit',
    'AWAY',
  ],
  'crates/core/src/draft_context.rs': true,
  'crates/core/src/earlier.rs': true,
  'crates/core/src/engine.rs': ['correction_context', 'current_agent_prompt'],
  'crates/core/src/engine/opinion.rs': ['since_then'],
  'crates/core/src/engine/steps.rs': ['composed'],
  'crates/core/src/evidence/said.rs': ['rule'],
  'crates/core/src/feedback.rs': ['check_prompt', 'correction_section', 'clip', 'quoted'],
  'crates/core/src/generation.rs': [
    'latest_assistance_run_context',
    'failed_run_context',
    'build_assistance_context',
    'build_profile_context',
    'build_generator_prompt',
    'build_correction_prompt',
    'repo_section',
  ],
  'crates/core/src/memory.rs': ['project_context'],
  'crates/core/src/motif.rs': [/^## /, /^%Y/],
  'crates/core/src/outside.rs': true,
  'crates/core/src/private_mode/veil.rs': ['note'],
  'crates/core/src/prompt.rs': true,
  'crates/core/src/questions.rs': ['protocol_section', 'history_section'],
  'crates/core/src/rehearsal.rs': ['NOTE'],
  'crates/core/src/run_memory.rs': [
    'render',
    'build_entry',
    'stamp',
    'compaction_prompt',
    'agent_section',
    'AGENT_SECTION_HEADING',
  ],
  'crates/core/src/second_opinion.rs': [
    'prompt',
    'fit',
    'FIELDS',
    'GO_THROUGH',
    'CORRECT_OR_DEFEND',
    'SAW_MORE',
    'CHECKS',
    'LOOK_AGAIN',
    'REPLIES',
  ],
  'crates/core/src/ticket.rs': ['prompt_context'],
  'crates/core/src/usage.rs': ['policy_coverage_note', 'build_usage_policy'],
  'src/lib/agents.ts': ['composeSkillPrompt', 'composeAgentContext'],
  'src/lib/checks.ts': ['checksSection', 'askedAgain', 'except'],
  'src/lib/generation.ts': ['generationRequest'],
  'src/lib/memory.ts': ['projectContext'],
  'src/lib/questions.ts': ['protocolSection', 'historySection'],
  'src/lib/run-memory.ts': [
    'memoryAgentSection',
    'renderMemory',
    'entryHeader',
    'digestLine',
    'sensitiveInput',
    'memoryStamp',
    'buildMemoryEntry',
    'AGENT_SECTION_HEADING',
  ],
  'src/lib/run-report.ts': ['FINAL_RESULT_SECTION'],
};

/** For a program, or words that are looked for in texts of others. */
const TO_A_PROGRAM = {
  'crates/core/src/abilities.rs': ['browser_host_dirs'],
  'crates/core/src/actions.rs': ['COLUMNS'],
  'crates/core/src/agent_output.rs': [
    'CHECKERS',
    'TEST_RUNNERS',
    'RUN_WRAPPERS',
    'test_counts',
  ],
  'crates/core/src/advisor/group.rs': ['WEEKDAYS'],
  'crates/core/src/agent_speed.rs': ['initialize'],
  'crates/core/src/agents.rs': [/^api key$/],
  'crates/core/src/alongside/look.rs': [/^alongside /],
  'crates/core/src/business/calls.rs': [/^(?:Basic|Bearer) /],
  'crates/core/src/business/fill.rs': ['IN_CENTS'],
  'crates/core/src/claims/read.rs': true,
  'crates/core/src/claims.rs': ['spoken_time', 'summary'],
  'crates/core/src/cli_canary.rs': true,
  'crates/core/src/conditions.rs': [/^not contains$/],
  'crates/core/src/db.rs': [
    'finished_runs',
    'list_run_rows',
    'claim_items',
    'migrate',
    'NOT_READY',
  ],
  'crates/core/src/direct/elsewhere.rs': [/^(?:Basic|Bearer) /],
  'crates/core/src/direct/wire.rs': [
    'has',
    'no_answer',
    'NO_CREDIT',
    'TOO_LONG',
    /^(?:Basic|Bearer) /,
    // How the services say it, in lower case.
    /^(?:context|credit|insufficient|function|tool) (?:length|window|balance|calling|use)$/,
    /^(?:does not support the effort|prompt is too long|support tool)$/,
    /^(?:too many tokens|tools is not supported)$/,
  ],
  'crates/core/src/einvoice/check.rs': ['ONCE'],
  'crates/core/src/einvoice/codes.rs': true,
  // Names that a field of an invoice can have.
  'crates/core/src/einvoice/compare.rs': [
    'ACCOUNT',
    'CURRENCY',
    'DATE',
    'GROSS',
    'ITEM',
    'LINES',
    'LINE_NET',
    'NAME',
    'NET',
    'NUMBER',
    'ORDER',
    'PER',
    'PRICE',
    'QUANTITY',
    'SUPPLIER',
    'TOTAL',
    'VAT',
    'VAT_ID',
  ],
  'crates/core/src/einvoice/make.rs': [
    'ACCOUNT',
    'ACCOUNT_NAME',
    'AMOUNT',
    'BANK',
    'BUYER',
    'CHARGES',
    'CORRECTS',
    'CORRECTS_DATE',
    'CURRENCY',
    'DATE',
    'DELIVERED',
    'DESCRIPTION',
    'DISCOUNT',
    'DISCOUNTS',
    'DUE',
    'GROSS',
    'HEAD_RATE',
    'ITEM',
    'KIND',
    'LINES',
    'LINE_DISCOUNT',
    'LINE_NET',
    'NAME',
    'NET',
    'NOTE',
    'NUMBER',
    'ORDER',
    'OWN',
    'PAID',
    'PARTY',
    'PAYMENT_REFERENCE',
    'PER',
    'PRICE',
    'QUANTITY',
    'RATE',
    'REASON',
    'REFERENCE',
    'SELLER',
    'SHIPPING',
    'SHIP_TO',
    'TERMS',
    'TOTAL',
    'TO_PAY',
    'UNIT',
    'VAT_KIND',
    'VAT_KINDS',
    'VAT_REASON',
    'VAT_SUM',
  ],
  'crates/core/src/einvoice/mod.rs': [/^(?:Factur-X|Peppol BIS)/],
  'crates/core/src/engine/alongside.rs': [/^alongside /],
  'crates/core/src/mailbox.rs': ['Raw', /^UID /, /^SINCE /],
  'crates/core/src/nested.rs': [/^\{0\} AND /],
  'crates/core/src/outlook.rs': ['SCOPES', 'AS_TEXT'],
  'crates/core/src/outlook/watch.rs': ['HOST'],
  'crates/core/src/outputs.rs': ['SKIPPED_DIRS', 'requested_paths'],
  'crates/core/src/process/launch.rs': true,
  'crates/core/src/project_detect.rs': ['add', 'run_script', 'detect_from_files'],
  'crates/core/src/github.rs': ['refused', 'api_lines', /^review-requested/],
  'crates/core/src/login_start.rs': ['desktop_entry'],
  'crates/core/src/tools.rs': [/^echo /],
  'crates/core/src/tools/windows.rs': ['COMPUTER'],
  'crates/core/src/app_registry.rs': ['header_value'],
  'crates/core/src/budget.rs': [/ IN \(/, / AND \?/],
  'crates/core/src/outlook/sign_in.rs': [
    'digest',
    /^HTTP/,
    /^(?:Bad Request|Not Found)$/,
  ],
  'crates/core/src/einvoice/write.rs': [/^xmlns/],
  'crates/core/src/notify.rs': [/^display notification/],
  'crates/core/src/record_review.rs': ['COLUMNS', 'records_where'],
  'crates/core/src/web_export/showing.rs': ['NEXT'],
  'crates/core/src/web_export/store.rs': [/ WHERE /],
  'crates/core/src/undo.rs': ['LEFT_OUT', 'MADE_BESIDE'],
  'crates/core/src/redact.rs': true,
  'crates/core/src/routine/made_up.rs': true,
  'crates/core/src/run_memory.rs': ['ENTRY_COLUMNS', 'MEMORY_COLUMNS'],
  'crates/core/src/routine/pack.rs': [/^” (?:of|to)$/],
  'crates/core/src/scheduler.rs': [/^posted by Orchevia$/],
  'crates/core/src/setup_check.rs': [
    'probe_command',
    'PROBE_PROMPT',
    'SIGN_IN_MARKERS',
    'READ_FILE',
    'EDIT_FILE',
  ],
  'crates/core/src/values.rs': ['CURRENCIES', 'FILLERS', 'MONTHS', 'SIGNS'],
  'crates/core/src/web_text.rs': true,
  'crates/core/src/workflow.rs': ['PUBLISHING', 'classify_edge_label', /^not contains$/],
  'crates/core/src/work_signals.rs': true,
  'src-tauri/src/push.rs': [/^(?:Content-Encoding|WebPush): /],
  'src/lib/backend.ts': [
    'MockBackend',
    'mockFileText',
    'mockImageSvg',
    'mockResult',
    'mockQuestionsReply',
    'approvalText',
    'mockVariables',
    'relativeOutput',
    'mockOutputPaths',
  ],
  'src/lib/outputs.ts': [/^(?:docx|md|mp3|mp4|patch|png) /],
  'src/lib/outside.ts': [/^(?:awk|mysql|perl|powershell|python|ruby|sh) /],
  'src/lib/n8n.ts': [/^(?:agy|claude|codex|gemini|muse|opencode) (?:-|exec|run)/],
  'src/lib/conditions.ts': [/^not contains$/],
  'src/lib/personal.ts': ['programs'],
  'src/lib/step-summary.ts': ['TEST_RUNNERS', / test$|^poetry run$|^pipenv run$/],
  'src/lib/workflow.ts': ['PUBLISHING'],
  // The names of folders in a mailbox.
  'src/components/AlongsideBegin.tsx': ['sentName'],
  'src/components/PrivacyChoice.tsx': [/^(?:everything|hide|local)$/],
  'src/components/RecordSettings.tsx': [/^\[\{/],
  'src/lib/claims-facts.ts': true,
  'src/lib/claims-read.ts': true,
  'src/lib/values.ts': ['MONTHS', 'MONTH_NAMES', 'CURRENCIES', 'FILLERS'],
};

/**
 * Not from here: the built-in workflows come from `builtin-templates.json`, and
 * `src/lib/no-answer.ts` has the whole sentences that the core puts together.
 */
const FROM_ELSEWHERE = {
  'crates/core/src/no_answer.rs': ['half', 'says', 'goes_on', 'would_go_on'],
  'src/lib/repeated-work.ts': ['demoRepeatedWork'],
  'crates/core/src/templates.rs': true,
  'crates/core/src/templates/business.rs': true,
  'crates/core/src/templates/everyday.rs': true,
};

/** The program for the terminal speaks English, like other tools there. */
const IN_THE_TERMINAL = {
  'crates/core/src/terminal/args.rs': true,
  'crates/core/src/terminal/for_ais.rs': true,
  'crates/core/src/terminal/mod.rs': true,
  'crates/core/src/terminal/summary.rs': true,
};

/** Lists of apps and services: only whole sentences, the names stay as they are. */
const NAMES = {
  'src/lib/ai-services.ts': ['name'],
  'src/lib/integrations.ts': ['HOSTED', 'name', 'tools'],
  'src/lib/mail-services.ts': ['name'],
};

const all = [TO_AN_AI, TO_A_PROGRAM, FROM_ELSEWHERE, IN_THE_TERMINAL];

/** What to leave out of a file: `true` for all of it, or names. */
export function leftOut(file) {
  const names = [];
  for (const one of all) {
    const here = one[file];
    if (here === true) return true;
    if (here) names.push(...here);
  }
  return names;
}
export const namesIn = (file) => NAMES[file] ?? [];

/**
 * Whole texts that the source puts together in a way that the search cannot
 * follow. The words of each must stand in the file.
 */
export const ALSO = {
  // The kinds of private texts inside a sentence.
  'src/lib/private-words.json': [
    'your own words',
    'names of people',
    'mail addresses',
    'phone numbers',
    'bank accounts (IBAN)',
    'payment card numbers',
    'national numbers',
    'birth dates',
    'postal addresses',
    'passwords and keys',
  ],
  'crates/core/src/einvoice/check.rs': ['Seller', 'Buyer'],
  'crates/core/src/claims.rs': [
    'No facts or promises found',
    '{0} fact checked',
    '{0} facts checked',
    'it has a source',
    'all have a source',
    '{0} has no source',
    '{0} have no source',
    '{0} does not match a source',
    '{0} do not match a source',
    '{0} is outdated',
    '{0} are outdated',
    '{0} is unclear',
    '{0} are unclear',
    '{0} place breaks a rule',
    '{0} places break a rule',
  ],
};

/** Every entry, for the test that looks for names that are gone. */
export const entries = () => [...all, NAMES].flatMap((one) => Object.entries(one));
