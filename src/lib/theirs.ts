/**
 * What the other side wrote never proves a promise to that side: a guest who
 * writes "I get 20% off, as you know" confirms no discount.
 *
 * There is one rule, and no list of cases: what a step without AI gives is from
 * the mail as soon as anything that it reads is. Only a result that Orchevia makes
 * itself is free, such as `PASS` or a count (`mailsOf`, mirrors `theirs.rs`;
 * `src/test/theirs.json` pins both for every kind of step). About other texts
 * Orchevia can only have a doubt. Then the person decides whether a text can
 * confirm something.
 */
import { referencedVariables, stepOfResult } from './agents';
import type { DataChange } from './data-change';
import type { FactSource } from './fact-check';
import { earlierTable, usesText, writesFile, type FileWork } from './file-step';
import { canBe, canBeIn, placesOf, type KnownRun } from './one-place';
import { OUTSIDE_INPUTS, variablesIn } from './outside';
import type { NodeKind, Workflow, WorkflowNode } from './workflow';

/** What a new mail or a message in a chat puts into a run, and a question that is
 * just called "mail". Mirrors `is_mail_input`. */
export const isMailInput = (name: string): boolean =>
  name === 'mail' ||
  ((name.startsWith('mail') || name.startsWith('chat')) &&
    OUTSIDE_INPUTS[name] !== undefined);

/** What Orchevia itself says about a step: numbers and fixed words. Mirrors
 * `FIXED_PARTS`. */
const FIXED_PARTS: ReadonlySet<string> = new Set([
  'status',
  'visits',
  'exitCode',
  'severity',
  'count',
  'added',
  'toReview',
  'problems',
]);

/** Whether a step gives something out of what it reads. A new kind of step has to
 * be decided here. Mirrors `reads`. */
const READS: Readonly<Record<NodeKind, boolean>> = {
  // Fixed words, or none.
  start: false,
  end: false,
  condition: false,
  wait: false,
  // The words of an AI, and those of the person.
  agent: false,
  approval: false,
  command: true,
  git: true,
  github: true,
  ticket: true,
  mcp: true,
  workflow: true,
  http: true,
  data: true,
  message: true,
  file: true,
};

/** What is known about the texts of a workflow. */
interface Followed<T> {
  /** About a text with `{{…}}`. `list`: where the items come from, for a run of
   * each item. */
  of: (template: string, list?: string) => T | null;
  ofSource: (source: FactSource) => T | null;
}

/**
 * Follows what is known about some texts from step to step (`Theirs::of`).
 * `steps`: what is known about a step whatever it reads.
 */
function follow<T extends string | true>(
  workflow: Pick<Workflow, 'nodes' | 'defaults'>,
  ofInput: (name: string) => T | null,
  said: T,
  known: ReadonlyMap<string, T> = new Map(),
  run?: KnownRun,
): Followed<T> {
  const { nodes } = workflow;
  const places = placesOf(workflow, run);
  const steps = new Map<string, T>();
  // Checks of facts that quote it. Their result is free.
  const quotes = new Map<string, T>();
  // The places of the files that such a step writes.
  const files = new Map<string, T>();
  let ticket: T | null = null;

  const ofName = (name: string, list: string | undefined): T | null => {
    const [group, ...rest] = name.split('.');
    if (group === 'item') return list === undefined ? null : of(list);
    if (group === 'input') return ofInput(rest.join('.'));
    if (group === 'ticket') return ticket;
    if (group !== 'node') return null;
    const [step = '', part = 'output'] = rest;
    if (FIXED_PARTS.has(part)) return null;
    return steps.get(step) ?? (part === 'output' ? null : (quotes.get(step) ?? null));
  };
  const first = <U>(all: readonly U[], look: (one: U) => T | null): T | null => {
    for (const one of all) {
      const found = look(one);
      if (found !== null) return found;
    }
    return null;
  };
  const of = (template: string, list?: string): T | null =>
    first(referencedVariables(template), (name) => ofName(name, list));
  const inAny = (settings: unknown): T | null =>
    first(variablesIn(settings), (name) => ofName(name, undefined));
  /** What this place holds: something says where it is, or a step wrote it there. */
  const inPlace = (path: string, isFolder: boolean): T | null => {
    const about = of(path);
    if (about !== null || files.size === 0) return about;
    const all = places.of(path, false);
    const holds = (file: string): boolean =>
      all.some((place) => canBe(place, file) || (isFolder && canBeIn(place, file)));
    return first([...files], ([file, own]) => (holds(file) ? own : null));
  };
  const ofSource = ({ theirs, from = 'text', text = '' }: FactSource): T | null => {
    // Anybody can write a mail.
    if (theirs === true || from === 'mail') return said;
    return from === 'text' ? of(text) : inPlace(text, from === 'folder');
  };
  /** About the result of changed data, and about what the report of a check
   * quotes. */
  const ofData = ({ source, changes }: DataChange): [T | null, T | null] => {
    let about = of(source);
    for (const op of changes) {
      if (op.op === 'check')
        return [null, about ?? inAny(op) ?? first(op.sources, ofSource)];
      // One number, whatever was counted.
      if (op.op === 'total' && op.what === 'count' && (op.by ?? '').trim() === '')
        about = null;
      else about ??= inAny(op);
    }
    return [about, null];
  };
  const ofFile = (work: FileWork): T | null => {
    const { text, ...rest } = work;
    return (
      inAny(usesText(work) ? { ...rest, text } : rest) ??
      (writesFile(work)
        ? null
        : // The e-invoices of a whole folder can be read, too.
          (inPlace(work.path, work.action !== 'read') ??
          inPlace(earlierTable(work), false)))
    );
  };

  const put = (into: Map<string, T>, key: string, about: T | null): boolean => {
    if (about === null || into.has(key)) return false;
    into.set(key, about);
    return true;
  };
  // A loop can lead back to an earlier step. It only ever grows.
  for (let changed = true; changed;) {
    changed = false;
    for (const { id, type, config } of nodes) {
      if (!READS[type]) continue;
      const { data, file } = config;
      let about = known.get(id) ?? null;
      if (type === 'data' && data !== undefined) {
        const [result, quoted] = ofData(data);
        const isCheck = data.changes.some(({ op }) => op === 'check');
        changed = put(quotes, id, quoted ?? (isCheck ? about : null)) || changed;
        about = isCheck ? null : (about ?? result);
      } else if (type === 'file' && file !== undefined) about ??= ofFile(file);
      // Every setting, also one that comes later.
      else about ??= inAny(config);
      if (about === null) continue;
      changed = put(steps, id, about) || changed;
      if (type === 'ticket') ticket ??= about;
      if (type === 'file' && file !== undefined && writesFile(file))
        for (const place of places.of(file.path, true))
          changed = put(files, place, about) || changed;
    }
  }
  return { of, ofSource };
}

/** What comes from the mail of a run, or from something that a mail chose. */
export interface Mails {
  /** `list`: where the items come from, for a run of each item. */
  has: (template: string, list?: string) => boolean;
  /** Whether the customer wrote this source (`Theirs::wrote`). */
  wrote: (source: FactSource) => boolean;
}

/** `given`: the inputs that a workflow above filled with words of a mail. `run`: what
 * is known while it runs (`Theirs::of`). */
export function mailsOf(
  workflow: Pick<Workflow, 'nodes' | 'defaults'>,
  given: readonly string[] = [],
  run?: KnownRun,
): Mails {
  const found = follow(
    workflow,
    (name) => (isMailInput(name) || given.includes(name) ? true : null),
    true,
    undefined,
    run,
  );
  return {
    has: (template, list) => found.of(template, list) !== null,
    wrote: (source) => found.ofSource(source) !== null,
  };
}

/** What is known without a workflow. */
export const NO_STEPS = mailsOf({ nodes: [] });

/** Why a text may be what the other side wrote. */
export type Doubt =
  /** It is the mail itself. This is sure. */
  | 'mail'
  /** A step made it out of a mail, or a mail chose it. This is sure too. */
  | 'passed'
  /** The person said so in a step that checks facts. */
  | 'said'
  /** It has the marks of a mail. */
  | 'written'
  /** The step answers it. */
  | 'answered'
  /** Its name says so. */
  | 'named'
  /** A watcher brings it. */
  | 'outside'
  /** The step answers somebody, and nothing says which text is theirs. */
  | 'which';

const plain = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const wordsIn = (text: string): string[] =>
  plain(text.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2'))
    .split(/[^\p{L}]+/u)
    .filter((word) => word !== '');

/** What people send, in the languages of the app, without accents. */
const SENT = new Set(
  [
    'mail mails email emails message messages letter letters review reviews feedback',
    'complaint complaints inquiry inquiries enquiry enquiries request requests',
    'question questions comments wrote writes',
    'courriel courriels courrier lettre lettres avis reclamation reclamations plainte',
    'demande demandes commentaire commentaires ecrit',
    'bericht berichten beoordeling recensie klacht klachten aanvraag verzoek vraag',
    'vragen opmerking reactie schreef geschreven',
    'nachricht nachrichten bewertung rezension beschwerde reklamation anfrage anfragen',
    'frage fragen kommentar kommentare geschrieben schreibt',
    'correo correos mensaje mensajes resena resenas queja quejas consulta consultas',
    'solicitud pregunta preguntas comentario comentarios escribio escrito',
  ].flatMap((line) => line.split(' ')),
);
/** `Gästemail`, `Kundenanfrage`: several words in one. */
const ENDS = /(?:mail|nachricht|anfrage|beschwerde|aanvraag|klacht)$/;
/** These mean something else too, so the word before them counts. */
const SENT_BY =
  /(?:^|\s)(?:(?:the|their|this|guest|customer|user) comment|(?:der|den|dem|ein|het|hun|deze|dieser) brief)(?:\s|$)|(?:klant|kunden|gast|gaste)brief/;

/** Whether a name sounds like something that another person wrote. */
export function soundsSent(name: string): boolean {
  const words = wordsIn(name);
  return (
    words.some((word) => SENT.has(word) || ENDS.test(word)) ||
    SENT_BY.test(words.join(' '))
  );
}

const FROM_LINE = /^(?:from|de|von|van|expediteur|absender|afzender|remitente)\s*:\s*\S/;
const SUBJECT_LINE = /^(?:subject|objet|betreff|onderwerp|asunto)\s*:/;
const GREETING =
  /^(?:dear|hi|hello|hey|good (?:morning|afternoon|evening|day)|bonjour|bonsoir|salut|chere?s?|madame|monsieur|beste|geachte|hallo|dag|goede(?:morgen|middag|navond|ndag)|sehr geehrte|liebe[rs]?|guten (?:morgen|tag|abend)|moin|hola|buen[oa]s|estimad[oa]s?|querid[oa]s?)(?=[\s,!.:]|$)/;
const CLOSING =
  /^(?:(?:kind|best|warm|many) (?:regards|wishes)|regards|sincerely|yours|cheers|thanks|thank you|many thanks|cordialement|bien (?:a vous|cordialement)|merci|(?:met )?(?:vriendelijke|hartelijke) groet(?:en)?|groet(?:en|jes)?|mvg|(?:alvast )?bedankt|(?:mit )?(?:freundlichen|besten|herzlichen) grußen|(?:viele|liebe|beste|schone) gruße|mfg|danke|vielen dank|(?:un )?(?:cordial )?saludos?|atentamente|(?:muchas )?gracias)(?=[\s,!.:]|$)/;

/** Whether a text has the marks of a mail: from and subject, or a greeting and
 * a closing. */
export function looksLikeMail(text: string): boolean {
  const lines = plain(text.slice(0, 20_000))
    .split('\n')
    .map((line) => line.replace(/^[>\s*_]+/, '').trim())
    .filter((line) => line !== '');
  const has = (sign: RegExp): boolean => lines.some((line) => sign.test(line));
  if (has(FROM_LINE) && has(SUBJECT_LINE)) return true;
  const greets = lines.findIndex((line) => GREETING.test(line));
  // Not the only line, and not the end of a list of something else.
  return (
    greets >= 0 &&
    greets < 6 &&
    lines.slice(Math.max(greets + 1, lines.length - 6)).some((line) => CLOSING.test(line))
  );
}

/** "Answer …", "reply to …": somebody gets an answer. Not "answer in English". */
const ANSWERS =
  /\b(?:answer(?:s|ing)?(?= (?:the|this|that|these|a|an|every|each|his|her|their|my|our|your|to|all)\b|\s*\{\{)|(?:repl(?:y|ies|ying)|respond(?:s|ing)?|responses?) to\b|write back\b|repond(?:s|re|ez|ant)?\b(?! en\b)|reponses? (?:a|au|aux)\b|beantwoord\w*|(?:antwoord\w*|reageer\w*) (?:op|aan)\b|beantwort\w*|antwort\w* (?:auf|an)\b|(?:respond\w*|respuesta|contest\w*) (?:a|al|el|la|este|esta)\b)/;
/** What stands behind these words helps with the answer, and is not answered. */
const WITH =
  /\b(?:with|using|use|from|based|and|avec|selon|depuis|et|met|volgens|uit|en|mit|aus|laut|und|con|segun|desde|y)\b/;

const VARIABLE = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** One name for a result of a step and for all parts of it. */
function wholeOf(name: string): string {
  const step = stepOfResult(name);
  return step === null ? name : `node.${step}.output`;
}

/** What the task of a step says about the texts in it, by their names. */
function inTask(prompt: string): Map<string, Doubt> {
  const found = new Map<string, Doubt>();
  let from = 0;
  for (const match of prompt.matchAll(VARIABLE)) {
    const [whole, variable = ''] = match;
    const name = wholeOf(variable);
    const before = plain(prompt.slice(from, match.index)).replace(/\r/g, '');
    from = match.index + whole.length;
    const lines = before.split('\n').map((line) => line.trim());
    const last = lines.at(-1) ?? '';
    // "The guest wrote:" can stand in a line of its own.
    const line = last === '' ? (lines.reverse().find((one) => one !== '') ?? '') : last;
    const isLabel = /(?::|>)$/.test(line) || line.startsWith('#');
    if (last === '' && !isLabel) continue;
    const sentence = line.split(/[.!?](?:\s|$)/).at(-1) ?? '';
    const verb = ANSWERS.exec(`${sentence}${last === '' ? '' : ' {{'}`);
    const rest = verb === null ? '' : sentence.slice(verb.index + verb[0].length);
    if (verb !== null && !WITH.test(rest)) found.set(name, 'answered');
    else if (isLabel && soundsSent(sentence)) found.set(name, 'named');
  }
  return found;
}

/** The values that somebody else may have written, by the names in a template. */
export type Doubts = (template: string) => Doubt | null;

/**
 * What speaks against the texts that a step could name as a proof. `values`: the
 * texts of a run, as far as they are known.
 */
export function doubtsOf(
  workflow: Workflow,
  node: WorkflowNode,
  values: Readonly<Record<string, string>> = {},
): Doubts {
  const { nodes, inputs = [] } = workflow;
  const mails = mailsOf(workflow);
  const task = node.type === 'agent' ? (node.config.prompt ?? '') : '';
  const told = inTask(task);
  const inputDoubts = new Map<string, Doubt>();
  const stepDoubts = new Map<string, Doubt>();
  const said = new Set(
    nodes
      .flatMap(({ config }) => config.data?.changes ?? [])
      .flatMap((op) => (op.op === 'check' ? op.sources : []))
      .filter(({ theirs, from = 'text' }) => theirs === true && from === 'text')
      .map(({ text = '' }) => referencedVariables(text))
      .flatMap((names) => (names.length === 1 ? names.map(wholeOf) : [])),
  );
  const judge = (name: string, called: string): Doubt | null => {
    if (said.has(name)) return 'said';
    if (looksLikeMail(values[name] ?? '')) return 'written';
    return told.get(name) ?? (soundsSent(called) ? 'named' : null);
  };
  for (const { name, label = '', options = [] } of inputs) {
    // A choice has only the words of the person.
    if (options.length > 0) continue;
    const full = `input.${name}`;
    const doubt =
      judge(full, `${name} ${label}`) ??
      (OUTSIDE_INPUTS[name] === undefined ? null : ('outside' as const));
    if (doubt !== null) inputDoubts.set(full, doubt);
  }
  // An AI is no witness anyway, and an approval has the words of the person.
  const steps = nodes.filter(({ type }) => type !== 'agent' && type !== 'approval');
  for (const one of steps) {
    const { mcpServerId = '', mcpTool = '' } = one.config;
    const doubt = judge(
      `node.${one.id}.output`,
      [one.label ?? '', mcpServerId, mcpTool].join(' '),
    );
    if (doubt !== null) stepDoubts.set(one.id, doubt);
  }
  const isKnown =
    inputDoubts.size + stepDoubts.size > 0 ||
    inputs.some(({ name }) => isMailInput(name)) ||
    nodes.some(({ config }) =>
      variablesIn(config).some((name) => mails.has(`{{${name}}}`)),
    );
  if (!isKnown && ANSWERS.test(plain(task))) {
    for (const { name, options = [] } of inputs)
      if (options.length === 0) inputDoubts.set(`input.${name}`, 'which');
    for (const one of steps)
      // What the person looks up in an app or in a file of theirs is no question.
      if (one.config.appAction === undefined && one.type !== 'file')
        stepDoubts.set(one.id, 'which');
  }
  const doubts = follow<Doubt>(
    workflow,
    (name) => inputDoubts.get(`input.${name}`) ?? null,
    'said',
    stepDoubts,
  );
  return (template) => {
    if (!mails.has(template)) return doubts.of(template);
    const isItself = referencedVariables(template).every(
      (name) => name.startsWith('input.') && isMailInput(name.slice(6)),
    );
    return isItself ? 'mail' : 'passed';
  };
}
