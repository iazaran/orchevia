import {
  EMPTY_PROFILE,
  recommendFor,
  WORK_ROLES,
  type PersonalProfile,
} from './personal';

/**
 * Sentences that a person can add to a description with one click. They stand
 * in the text like own words, so that everybody sees what the AI gets and can
 * change it.
 */
export const WORD_GROUPS: readonly {
  title: string;
  words: readonly (readonly [label: string, sentence: string])[];
}[] = [
  {
    title: 'It works with',
    words: [
      ['My mails', 'It reads my mails.'],
      ['Files in a folder', 'It reads the files in a folder that I choose.'],
      ['A table', 'It reads a table that I choose.'],
      ['The web', 'It looks things up on the web and names its sources.'],
      ['My calendar', 'It reads my calendar.'],
    ],
  },
  {
    title: 'I get',
    words: [
      ['A draft to check', 'Write a draft for me to check.'],
      ['A short summary', 'Give me a summary of one page at most.'],
      ['A table', 'Put the results in a table.'],
      ['A document', 'Save the result as a document.'],
      ['A message', 'Send me the result as a message.'],
    ],
  },
  {
    title: 'To be on the safe side',
    words: [
      ['Ask me before it sends', 'Ask me before anything is sent.'],
      ['Ask me before it changes files', 'Ask me before a file is changed or deleted.'],
      ['A second AI checks', 'Let a second AI check the result.'],
      ['Say what is missing', 'Make nothing up and say what is missing.'],
    ],
  },
];

/** Adds the sentence, or takes it out when it is there. */
export function toggleSentence(text: string, sentence: string): string {
  const at = text.indexOf(sentence);
  if (at >= 0) {
    const before = text.slice(0, at);
    const after = text.slice(at + sentence.length);
    return /\s$/u.test(before) || before === ''
      ? before + after.replace(/^ /u, '')
      : before + after;
  }
  const own = text.trimEnd();
  if (own === '') return sentence;
  return `${own}${/[.!?:…]$/u.test(own) ? '' : '.'} ${sentence}`;
}

/** Work that comes back, from kinds of work that many people have. */
const COMMON = ['office', 'accounting', 'localBusiness', 'founder'];
const COMES_BACK = /^(?:every|when a)/i;

/** Whole descriptions to start from: for the kind of work of the person first. */
export function buildIdeas(profile: PersonalProfile | null): string[] {
  if (profile !== null && profile.roles.length + profile.tasks.length > 0)
    return recommendFor({ ...EMPTY_PROFILE, ...profile }).ideas.slice(0, 4);
  return COMMON.flatMap(
    (id) =>
      WORK_ROLES.find((role) => role.id === id)
        ?.ideas.filter((idea) => COMES_BACK.test(idea))
        .slice(0, 1) ?? [],
  );
}
