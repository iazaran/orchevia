/**
 * The language of what an AI writes: results, documents and replies (v1.2.0).
 * Twin of `answer_language.rs`, which says how it works. The words for the AI
 * are in `answer-language-prompt.ts`; `src/test/answer-language.json` pins all.
 */
import { currentLanguage, isLanguage, shown, type Language } from './language';
import { isRecord } from './run-controls';
import type { Workflow, WorkflowDefaults, WorkflowNode } from './workflow';

/** `automatic`, or a language of the app. */
export type AnswerLanguage = 'automatic' | Language;
export const AUTOMATIC = 'automatic';

export const LANGUAGE_INVALID =
  'The language of the results can be automatic, en, fr, nl, de or es.';
export const LANGUAGE_MISPLACED = 'Only an AI step can have a language of its own.';

export const isAnswerLanguage = (value: unknown): value is AnswerLanguage =>
  value === AUTOMATIC || isLanguage(value);

/** The choice of a step, else the one of its workflow (`Wanted::of`). */
export function answerLanguageOf(
  defaults: WorkflowDefaults | undefined,
  node: Pick<WorkflowNode, 'config'>,
): AnswerLanguage | undefined {
  const wanted = node.config.language ?? defaults?.language;
  return isAnswerLanguage(wanted) ? wanted : undefined;
}

/**
 * The language of the texts that Orchevia itself writes into results
 * (`of_results`). Undefined: the workflow says nothing, so they stay English.
 */
export function languageOfResults(
  defaults: WorkflowDefaults | undefined,
  app: Language,
): Language | undefined {
  const wanted = defaults?.language;
  if (!isAnswerLanguage(wanted)) return undefined;
  return wanted === AUTOMATIC ? app : wanted;
}

/**
 * A text of Orchevia in the results. The browser has the words of one language
 * only, the one of the app, so a text in another one stays English here.
 */
export const inResults = (text: string, language: Language | undefined): string =>
  language !== undefined && language === currentLanguage().language ? shown(text) : text;

/** The same for a report, line by line (`lines_in`). */
export const linesInResults = (text: string, language: Language | undefined): string =>
  text
    .split('\n')
    .map((line) =>
      line.startsWith('- ')
        ? `- ${inResults(line.slice(2), language)}`
        : inResults(line, language),
    )
    .join('\n');

/** The workflow with another choice for everything that it writes. */
export function withAnswerLanguage(
  workflow: Workflow,
  language: AnswerLanguage | undefined,
): Workflow {
  const { language: _before, ...rest } = workflow.defaults ?? {};
  void _before;
  const defaults = { ...rest, ...(language !== undefined && { language }) };
  if (Object.keys(defaults).length > 0) return { ...workflow, defaults };
  const { defaults: _none, ...bare } = workflow;
  void _none;
  return bare;
}

type Problem = [
  code: 'answer-language-invalid' | 'answer-language-misplaced',
  message: string,
  nodeId: string | undefined,
];

/** What is wrong with the setting (`problems`): code, message and step. */
export function answerLanguageProblems(
  workflow: Pick<Workflow, 'defaults' | 'nodes'>,
): Problem[] {
  const found: Problem[] = [];
  const wanted = workflow.defaults?.language;
  if (wanted !== undefined && !isAnswerLanguage(wanted))
    found.push(['answer-language-invalid', LANGUAGE_INVALID, undefined]);
  for (const { id, type, config } of workflow.nodes) {
    if (config.language === undefined) continue;
    if (type !== 'agent')
      found.push(['answer-language-misplaced', LANGUAGE_MISPLACED, id]);
    else if (!isAnswerLanguage(config.language))
      found.push(['answer-language-invalid', LANGUAGE_INVALID, id]);
  }
  return found;
}

/** What a step was asked, as its row keeps it. */
export interface AskedLanguage {
  wanted: string;
  /** The language of the app then. */
  app: string;
  /** Recognized in the texts that it answers. */
  found?: string[];
  /** There were such texts, and none had a clear language. */
  unclear?: boolean;
}

export function askedLanguage(about: Record<string, unknown>): AskedLanguage | null {
  const asked = about.language;
  if (!isRecord(asked) || typeof asked.wanted !== 'string') return null;
  if (typeof asked.app !== 'string') return null;
  const found = Array.isArray(asked.found) ? asked.found.filter(isLanguage) : [];
  return {
    wanted: asked.wanted,
    app: asked.app,
    ...(found.length > 0 && { found }),
    ...(asked.unclear === true && { unclear: true }),
  };
}

const NAMES: Record<Language, string> = {
  en: 'English',
  fr: 'French',
  nl: 'Dutch',
  de: 'German',
  es: 'Spanish',
};
/** The name of a language in a sentence. */
export const nameOfLanguage = (code: string): string =>
  isLanguage(code) ? NAMES[code] : code;
