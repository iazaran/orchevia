/**
 * Template domains (v0.4.0): the kinds of work templates do, for the
 * Templates filter, the Home use-case tiles and what a template needs.
 */
import { ASSISTANTS } from './assistants';
import { findable } from './language';
import type { WorkflowTemplate } from './generation';
import { isFiller } from './similar';
import { sourceNames } from './template-source';
import moreWords from './template-words.json';
import type { ToolStatus, WorkflowNode } from './workflow';

export type TemplateDomain =
  | 'everyday'
  | 'software'
  | 'business'
  | 'content'
  | 'research'
  | 'media'
  | 'data'
  | 'start'
  | 'other';

export interface DomainInfo {
  id: TemplateDomain;
  label: string;
  /** One line for the Home tiles. */
  blurb: string;
  categories: readonly string[];
}

export const TEMPLATE_DOMAINS: readonly DomainInfo[] = [
  {
    id: 'everyday',
    label: 'Everyday helpers',
    blurb: 'News, mail, invoices, pages and documents. They start by themselves.',
    categories: ['everyday'],
  },
  {
    id: 'software',
    label: 'Software',
    blurb: 'Plan, implement, test and cross-review code, then open the pull request.',
    categories: ['feature', 'bugfix', 'review', 'refactor', 'maintenance'],
  },
  {
    id: 'business',
    label: 'Business & daily work',
    blurb:
      'Trip plans, weekly briefings, product specs, customer replies and training plans.',
    categories: ['business', 'travel', 'product', 'customers', 'coaching'],
  },
  {
    id: 'content',
    label: 'Content & marketing',
    blurb:
      'Videos, posts, content calendars and launch kits, checked before you approve.',
    categories: ['content', 'marketing'],
  },
  {
    id: 'research',
    label: 'Research',
    blurb: 'Reports with sources, page briefs and answers checked by a second agent.',
    categories: ['research', 'integration'],
  },
  {
    id: 'media',
    label: 'Media & design',
    blurb: 'Images from a brief and social video cuts, made on your machine.',
    categories: ['media', 'design'],
  },
  {
    id: 'data',
    label: 'Data & operations',
    blurb: 'Spreadsheet insights with charts, meeting notes turned into actions.',
    categories: ['data', 'operations'],
  },
  {
    id: 'start',
    label: 'Getting started',
    blurb:
      'Samples that only read, a first run with an approval, and a skill that asks first.',
    categories: ['getting-started'],
  },
];

/** The domain a template's category belongs to. */
export function templateDomain(category: string): TemplateDomain {
  const key = category.trim().toLowerCase();
  return TEMPLATE_DOMAINS.find((d) => d.categories.includes(key))?.id ?? 'other';
}

export function domainLabel(domain: TemplateDomain): string {
  return TEMPLATE_DOMAINS.find((d) => d.id === domain)?.label ?? 'Other';
}

/** Other words that people use for what a built-in template does, in each language of
 * the app: those of `template-words.json` and of the assistants that do the same job. */
const SEARCH_WORDS = new Map<string, string>(Object.entries(moreWords));
for (const { template, words } of ASSISTANTS.flatMap(({ jobs }) => jobs))
  SEARCH_WORDS.set(template, `${SEARCH_WORDS.get(template) ?? ''} ${words}`);

/** What somebody looks for. “my” and “the” only count when there is nothing else. */
function searchWords(query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const real = words.filter((word) => !isFiller(word));
  return real.length > 0 ? real : words;
}

/** Also finds “scan” for “scans”. */
const has = (text: string, word: string): boolean =>
  text.includes(word) ||
  (word.length > 4 && word.endsWith('s') && text.includes(word.slice(0, -1)));

/** Whether the name alone has every word: such templates come first. */
export function nameMatches(template: WorkflowTemplate, query: string): boolean {
  const name = findable(template.name).toLowerCase();
  return searchWords(query).every((word) => has(name, word));
}

/** Case-insensitive match on name, description, category, input labels and the other
 * words for the same work. */
export function matchesTemplateSearch(
  template: WorkflowTemplate,
  query: string,
): boolean {
  const words = searchWords(query);
  if (words.length === 0) return true;
  const haystack = [
    template.name,
    template.description,
    template.category,
    domainLabel(templateDomain(template.category)),
    ...(template.workflow.inputs ?? []).flatMap((i) => [i.name, i.label ?? '']),
    ...sourceNames(template),
  ]
    .map(findable)
    .concat(SEARCH_WORDS.get(template.id) ?? '')
    .join(' ')
    .toLowerCase();
  return words.every((word) => has(haystack, word));
}

export interface TemplateNeed {
  label: string;
  /** `true` found, `false` missing, `null` not checkable here. */
  ready: boolean | null;
  hint: string;
}

/** Local tools a template's Command steps call, by the tool id Environment detects. */
const COMMAND_TOOLS: Record<string, { id: string; label: string }> = {
  ffmpeg: { id: 'ffmpeg', label: 'FFmpeg' },
  magick: { id: 'imagemagick', label: 'ImageMagick' },
  convert: { id: 'imagemagick', label: 'ImageMagick' },
  pandoc: { id: 'pandoc', label: 'Pandoc' },
  python3: { id: 'python', label: 'Python' },
};

/** Whether this step computes nothing with Python: `READ_ANY_DOCUMENT` (Rust)
 * names it for files that are packed, such as those of Word. */
const onlyForDocuments = (node: WorkflowNode): boolean =>
  !(node.config.requiredTools ?? []).some((rule) => rule.startsWith('Bash(python3')) ||
  !/python3(?! using its zipfile)/.test(node.config.prompt ?? '');

/**
 * What a template needs beyond an agent profile: local tools its commands
 * call (checked against detection), MCP servers, web access and a repository.
 */
export function templateNeeds(
  template: WorkflowTemplate,
  tools: readonly ToolStatus[],
): TemplateNeed[] {
  const needs: TemplateNeed[] = [];
  const seen = new Set<string>();
  for (const node of template.workflow.nodes) {
    if (node.type !== 'command') continue;
    const text = [node.config.executable ?? '', ...(node.config.args ?? [])]
      .join(' ')
      // A list of tools to look for is not a use of them.
      .replace(/\bfor \w+ in [^;]*;/g, ' ');
    for (const [word, tool] of Object.entries(COMMAND_TOOLS)) {
      if (seen.has(tool.id) || !new RegExp(`(^|[\\s;&|(])${word}\\s`).test(text))
        continue;
      seen.add(tool.id);
      const status = tools.find((t) => t.id === tool.id);
      needs.push({
        label: tool.label,
        ready: status === undefined ? null : status.installed,
        hint:
          status === undefined
            ? `Runs ${tool.label} on your machine.`
            : status.installed
              ? `${tool.label} is installed.`
              : `${tool.label} was not found: install it, then Look again in Settings → Tools & folders.`,
      });
    }
  }
  const rules = new Set(
    template.workflow.nodes.flatMap((n) =>
      n.type === 'agent' ? (n.config.requiredTools ?? []) : [],
    ),
  );
  if (!seen.has('python') && [...rules].some((rule) => rule.startsWith('Bash(python3'))) {
    const status = tools.find((t) => t.id === 'python');
    if (template.workflow.nodes.every(onlyForDocuments))
      needs.push({
        label: 'Python, only for Word files and e-books',
        ready: status?.installed === true ? true : null,
        hint:
          status?.installed === true
            ? 'Python is installed.'
            : 'Your AI opens Word, OpenDocument and EPUB files with it. Everything else works without it.',
      });
    else
      needs.push({
        label: 'Python',
        ready: status === undefined ? null : status.installed,
        hint:
          status === undefined
            ? 'Agents compute with python3 on your machine.'
            : status.installed
              ? 'Python is installed.'
              : 'Python was not found: install python3, then Look again in Settings → Tools & folders.',
      });
  }
  if (rules.has('WebSearch') || rules.has('WebFetch'))
    needs.push({
      label: 'Web search',
      ready: null,
      hint: "Uses your agent's web search and page reading.",
    });
  if (template.workflow.nodes.some((n) => n.type === 'mcp' || n.type === 'ticket'))
    needs.push({
      label: 'App for your AI',
      ready: null,
      hint: 'Connect the app in Settings → Apps.',
    });
  if (template.workflow.nodes.some((n) => n.type === 'git' || n.type === 'github'))
    needs.push({
      label: 'Git repository',
      ready: null,
      hint: 'Works in a repository you choose when you use it.',
    });
  return needs;
}
