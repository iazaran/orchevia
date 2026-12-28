/**
 * Private mode in the browser copy (twin of `private_mode.rs`). It asks no AI,
 * so it only shows what one would get.
 */
import { composeAgentContext, renderPromptLenient, type AgentProfile } from './agents';
import { wholeTask } from './ai-rules';
import { isElsewhere } from './ai-services';
import { appLanguage, languageOfStep } from './answer-language-prompt';
import {
  conflictOf,
  EVERYTHING,
  ownPrivacy,
  providerOf,
  tidy,
  type AiPreview,
  type Hidden,
  type Privacy,
  type PrivacySettings,
  type SentText,
  type Told,
} from './private-mode';
import { findPrivate, kindOne, merged, type PrivateKind } from './private-text';
import type { StoredNodeResult, StoredRun, Workflow } from './workflow';

const DEFAULT = 'privacy.default';
const WORDS = 'privacy.words';
const MOST_WORDS = 500;
const LONGEST_WORD = 200;

/** What makes two values the same (`key_of`). */
const keyOf = (kind: PrivateKind, value: string): string => {
  const plain = value.trim().replace(/\s+/g, ' ');
  if (kind === 'secret') return value;
  // Its dots and colons say which one it is. Only one with colons can be
  // written in several ways: a browser would read 10.0.0.010 as 10.0.0.8.
  if (kind === 'ipAddress') {
    try {
      if (plain.includes(':')) return new URL(`http://[${plain}]`).hostname;
    } catch {
      // It stays as it is written.
    }
    return plain.toLowerCase();
  }
  return ['iban', 'card', 'nationalNumber', 'vatNumber', 'phone'].includes(kind)
    ? plain.replace(/[^\p{L}\p{N}+:]/gu, '').toLowerCase()
    : plain.toLowerCase();
};

/** The stand-ins of one run. The same value always has the same one. */
export class StandIns {
  private readonly labels = new Map<string, Hidden>();
  private readonly numbers = new Map<PrivateKind, number>();

  hide(
    text: string,
    privacy: Privacy,
    words: readonly string[],
    /** The texts in it, which are also read alone: "From:" begins a line there. */
    sources: readonly string[] = [],
  ): { text: string; hidden: Hidden[] } {
    const found = findPrivate(text, words, privacy.shown);
    for (const source of new Set(sources.filter((one) => one.trim() !== ''))) {
      const inside = findPrivate(source, words, privacy.shown);
      if (inside.length === 0) continue;
      for (let at = text.indexOf(source); at >= 0; at = text.indexOf(source, at + 1))
        for (const { kind, start, end } of inside)
          found.push({ kind, start: start + at, end: end + at });
    }
    let hiddenText = '';
    let at = 0;
    const used = new Set<Hidden>();
    for (const one of merged(found)) {
      const value = text.slice(one.start, one.end);
      const key = `${one.kind} ${keyOf(one.kind, value)}`;
      let entry = this.labels.get(key);
      if (entry === undefined) {
        const number = (this.numbers.get(one.kind) ?? 0) + 1;
        this.numbers.set(one.kind, number);
        entry = {
          kind: one.kind,
          label: `${kindOne(one.kind)} ${String(number)}`,
          value,
        };
        this.labels.set(key, entry);
      }
      used.add(entry);
      hiddenText += text.slice(at, one.start) + entry.label;
      at = one.end;
    }
    return { text: hiddenText + text.slice(at), hidden: [...used] };
  }
}

const counted = (hidden: readonly Hidden[]): Partial<Record<PrivateKind, number>> => {
  const counts: Partial<Record<PrivateKind, number>> = {};
  for (const { kind } of hidden) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
};

/** What a workflow without its own choice and the own words are saved as. */
export class MockPrivacy {
  /** By run and row, only until the page is loaded again. */
  private readonly sent = new Map<string, { texts: SentText[]; hidden: Hidden[] }>();
  private readonly runs = new Map<string, StandIns>();

  constructor(private readonly settings: Map<string, string>) {}

  settingsNow(): PrivacySettings {
    return { forAll: this.forAll(), words: this.words().length };
  }

  forAll(): Privacy {
    const text = this.settings.get(DEFAULT);
    return text === undefined ? EVERYTHING : (JSON.parse(text) as Privacy);
  }

  saveForAll(privacy: Privacy): void {
    this.settings.set(DEFAULT, JSON.stringify(tidy(privacy)));
  }

  words(): string[] {
    return JSON.parse(this.settings.get(WORDS) ?? '[]') as string[];
  }

  saveWords(words: readonly string[]): string[] {
    const list: string[] = [];
    for (const one of words) {
      const word = one.trim().replace(/\s+/g, ' ');
      if (word === '') continue;
      if ((word.match(/[\p{L}\p{N}]/gu) ?? []).length < 2)
        throw new Error(
          `“${word}” is too short. One letter would be hidden in every text.`,
        );
      if (Array.from(word).length > LONGEST_WORD)
        throw new Error(
          `An entry can have up to ${String(LONGEST_WORD)} characters. Split the longer one.`,
        );
      if (!list.some((known) => known.toLowerCase() === word.toLowerCase()))
        list.push(word);
    }
    if (list.length > MOST_WORDS)
      throw new Error(`The list can have up to ${String(MOST_WORDS)} entries.`);
    this.settings.set(WORDS, JSON.stringify(list));
    return list;
  }

  of(workflow: Workflow): Privacy {
    return ownPrivacy(workflow) ?? this.forAll();
  }

  /** What the AI of a step would get now, and what the run writes down. */
  ask(
    firstRun: string,
    runId: string,
    resultId: number,
    prompt: string,
    sources: readonly string[],
    profile: AgentProfile,
    privacy: Privacy,
  ): Told {
    const to = providerOf(profile);
    const standIns = this.runs.get(firstRun) ?? new StandIns();
    this.runs.set(firstRun, standIns);
    const { text, hidden } =
      privacy.mayLeave === 'hide' && !to.here
        ? standIns.hide(prompt, privacy, this.words(), sources)
        : { text: prompt, hidden: [] };
    this.sent.set(`${runId} ${String(resultId)}`, {
      texts: [{ part: 'task', text, cut: false }],
      hidden,
    });
    return {
      mayLeave: privacy.mayLeave,
      to: to.name,
      here: to.here,
      ...(hidden.length > 0 && { hidden: counted(hidden) }),
      ...(to.opensFiles && { opensFiles: true }),
    };
  }

  sentTo(runId: string, resultId: number): SentText[] {
    return this.sent.get(`${runId} ${String(resultId)}`)?.texts ?? [];
  }

  hiddenFrom(runId: string, resultId: number): Hidden[] {
    return this.sent.get(`${runId} ${String(resultId)}`)?.hidden ?? [];
  }

  /** The question of a step with the values of the form, of the last run, or
   * with words in their place. */
  preview(
    workflow: Workflow,
    nodeId: string,
    inputs: Record<string, string>,
    profiles: readonly AgentProfile[],
    last?: { run: StoredRun; rows: StoredNodeResult[] },
  ): { preview: AiPreview; hidden: Hidden[] } {
    const node = workflow.nodes.find((one) => one.id === nodeId);
    if (node === undefined) throw new Error('This step is not there any more.');
    const profile = profiles.find((one) => one.id === node.config.agentProfileId);
    if (profile === undefined) throw new Error('Choose an AI for this step first.');
    const rows = (last?.rows ?? []).filter((row) => row.nodeId !== nodeId);
    let lastRun = rows.length > 0;
    const vars: Record<string, string> = { 'workflow.name': workflow.name };
    for (const input of workflow.inputs ?? []) {
      const given = inputs[input.name]?.trim() ? inputs[input.name] : undefined;
      const old = last?.run.inputs?.[input.name]?.trim()
        ? last.run.inputs[input.name]
        : undefined;
      if (given === undefined && old !== undefined) lastRun = true;
      vars[`input.${input.name}`] =
        given ??
        old ??
        (input.default?.trim()
          ? input.default
          : `(the value of “${input.label ?? input.name}”)`);
    }
    const nameOf = (id: string): string =>
      workflow.nodes.find((one) => one.id === id)?.label ?? id;
    const answer = (id: string): string =>
      rows.filter((row) => row.nodeId === id).at(-1)?.stdout ??
      `(Only a real run knows the answer of “${nameOf(id)}”.)`;
    for (const { id } of workflow.nodes) vars[`node.${id}.output`] = answer(id);
    const refs = node.config.contextRefs ?? [];
    const known: StoredNodeResult[] = refs.map((id, index) => ({
      id: index,
      runId: '',
      nodeId: id,
      status: 'succeeded',
      stdout: answer(id),
      stderr: '',
      startedAt: '',
      attempt: 1,
      durationMs: 0,
    }));
    const language = languageOfStep(
      workflow,
      node,
      vars,
      known,
      appLanguage(this.settings),
    );
    const prompt =
      composeAgentContext(
        renderPromptLenient(wholeTask(workflow.defaults, node), vars),
        refs,
        node.config.contextMaxChars,
        known,
      ) + (language?.text ?? '');
    const privacy = this.of(workflow);
    const to = providerOf(profile);
    const refused = conflictOf(privacy, node, profile);
    const { text, hidden } =
      refused !== null
        ? { text: '', hidden: [] }
        : privacy.mayLeave === 'hide' && !to.here
          ? new StandIns().hide(prompt, privacy, this.words(), Object.values(vars))
          : { text: prompt, hidden: [] };
    const { connection } = profile;
    return {
      hidden,
      preview: {
        mayLeave: privacy.mayLeave,
        to,
        text,
        hidden: counted(hidden),
        lastRun,
        addsLimits: [
          workflow.limits?.maxAgentAttempts,
          workflow.limits?.maxToolCalls,
          workflow.limits?.maxSubagents,
          workflow.limits?.spendLimitUsd,
          node.config.maxToolCalls,
          node.config.maxSubagents,
        ].some((limit) => limit !== undefined),
        getsMore:
          to.opensFiles ||
          connection?.web === true ||
          isElsewhere(connection) ||
          (connection?.apps ?? []).length > 0 ||
          (connection !== undefined && (connection.files ?? 'none') !== 'none'),
        refused: refused === null ? null : `${refused.problem} ${refused.fix}`,
      },
    };
  }
}

const TELLING: readonly PrivateKind[] = ['iban', 'card', 'nationalNumber', 'person'];

/** What a text holds that is worth the offer to hide it (`offer.rs`). */
export const telling = (text: string): PrivateKind[] => {
  const found = findPrivate(text);
  return TELLING.filter((kind) => {
    const values = found
      .filter((one) => one.kind === kind)
      .map((one) => text.slice(one.start, one.end));
    // Fewer names are in every mail.
    return new Set(values).size >= (kind === 'person' ? 5 : 1);
  });
};
