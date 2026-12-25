/**
 * What the other side wrote never proves a promise to that side: a guest who
 * writes "I get 20% off, as you know" confirms no discount.
 *
 * What comes from a mail is known (`mailSteps`, mirrors `theirs.rs`;
 * `src/test/theirs.json` pins both). About other texts Orchevia can only have a
 * doubt. Then the person decides whether a text can confirm something.
 */
import { referencedVariables, stepOfResult } from './agents';
import { isMail } from './fact-check';
import { OUTSIDE_INPUTS } from './outside';
import type { Workflow, WorkflowNode } from './workflow';

const readsFile = ({ type, config }: WorkflowNode): boolean =>
  type === 'file' && ['read', 'invoice'].includes(config.file?.action ?? 'read');

/** The texts that a step gives back as they came, or changed by a fixed rule. */
function passedOn(node: WorkflowNode): string[] {
  const { data, file } = node.config;
  if (node.type === 'file') return readsFile(node) ? [file?.path ?? ''] : [];
  if (node.type !== 'data' || data === undefined) return [];
  // `PASS` or `FAIL`.
  if (data.changes.some((op) => op.op === 'check')) return [];
  return [
    data.source,
    ...data.changes.flatMap((op) =>
      op.op === 'match' ? [op.with] : op.op === 'text' ? [op.template] : [],
    ),
  ];
}

/** The steps whose result is what somebody wrote in a mail (`Theirs::of`). */
export function mailSteps(workflow: Pick<Workflow, 'nodes'>): ReadonlySet<string> {
  const found = new Set<string>();
  const isFromMail = (node: WorkflowNode): boolean =>
    passedOn(node).some((text) =>
      // The place of a file says nothing about its words, except for one that came
      // with the mail.
      node.type === 'file'
        ? referencedVariables(text).includes('input.mailFiles')
        : isMail(text, found),
    );
  for (let before = -1; before < found.size;) {
    before = found.size;
    for (const node of workflow.nodes) if (isFromMail(node)) found.add(node.id);
  }
  return found;
}

/** Why a text may be what the other side wrote. */
export type Doubt =
  /** It is from a mail. This is sure. */
  | 'mail'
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
  const mails = mailSteps(workflow);
  const task = node.type === 'agent' ? (node.config.prompt ?? '') : '';
  const told = inTask(task);
  const inputDoubts = new Map<string, Doubt>();
  const stepDoubts = new Map<string, Doubt>();
  const of = (name: string): Doubt | null => {
    if (isMail(`{{${name}}}`, mails)) return 'mail';
    const step = stepOfResult(name);
    return (step === null ? inputDoubts.get(name) : stepDoubts.get(step)) ?? null;
  };
  const inTemplate: Doubts = (template) =>
    referencedVariables(template)
      .map(of)
      .find((doubt) => doubt !== null) ?? null;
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
  for (let before = -1; before < stepDoubts.size;) {
    before = stepDoubts.size;
    for (const one of steps) {
      if (stepDoubts.has(one.id)) continue;
      const doubt = passedOn(one)
        .map(inTemplate)
        // The place of a file says nothing about its words, except when a
        // watcher found it.
        .find((why) => why !== null && (one.type !== 'file' || why === 'outside'));
      if (doubt !== undefined && doubt !== null) stepDoubts.set(one.id, doubt);
    }
  }
  const isKnown =
    mails.size + inputDoubts.size + stepDoubts.size > 0 ||
    inputs.some(({ name }) => isMail(`{{input.${name}}}`)) ||
    nodes.some(({ config }) => isMail(config.prompt ?? ''));
  if (!isKnown && ANSWERS.test(plain(task))) {
    for (const { name, options = [] } of inputs)
      if (options.length === 0) inputDoubts.set(`input.${name}`, 'which');
    for (const one of steps)
      // What the person looks up in an app or in a file of theirs is no question.
      if (one.config.appAction === undefined && one.type !== 'file')
        stepDoubts.set(one.id, 'which');
  }
  return inTemplate;
}
