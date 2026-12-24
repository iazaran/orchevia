import { describe, expect, it } from 'vitest';
import cases from '../test/answer-language.json';
import {
  answerLanguageOf,
  askedLanguage,
  isAnswerLanguage,
  languageOfResults,
  withAnswerLanguage,
  type AnswerLanguage,
} from './answer-language';
import { hasLanguage, languagesIn, languageSection } from './answer-language-prompt';
import type { Language } from './language';
import type { Workflow } from './workflow';

describe('the language of a text', () => {
  it.each(cases.texts)('of $text', ({ text, languages }) => {
    expect(languagesIn(text)).toEqual(languages);
  });

  it('needs some words before a text of the person counts', () => {
    expect(hasLanguage('friendly and short')).toBe(false);
    expect(hasLanguage('Bonjour, je voudrais une chambre pour deux personnes')).toBe(
      true,
    );
  });
});

describe('what an AI is told about it', () => {
  it.each(cases.sections)('$name', ({ wanted, app, texts, text, asked }) => {
    const told = languageSection(wanted as AnswerLanguage, app as Language, texts);
    expect(told.text).toBe(text);
    expect(told.asked).toEqual(asked);
  });
});

describe('the setting', () => {
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'w',
    name: 'Answer guests',
    nodes: [],
    edges: [],
  };

  it('is the one of the step, else the one of the workflow', () => {
    expect(answerLanguageOf(undefined, { config: {} })).toBeUndefined();
    expect(answerLanguageOf({ language: 'automatic' }, { config: {} })).toBe('automatic');
    expect(answerLanguageOf({ language: 'nl' }, { config: { language: 'fr' } })).toBe(
      'fr',
    );
    expect(answerLanguageOf({ language: 'it' }, { config: {} })).toBeUndefined();
    expect(isAnswerLanguage('system:de')).toBe(false);
  });

  it('gives the texts of Orchevia the language of the app only when it is there', () => {
    expect(languageOfResults(undefined, 'nl')).toBeUndefined();
    expect(languageOfResults({ language: 'automatic' }, 'nl')).toBe('nl');
    expect(languageOfResults({ language: 'es' }, 'nl')).toBe('es');
  });

  it('changes nothing else of the workflow', () => {
    const chosen = withAnswerLanguage(
      { ...workflow, defaults: { branch: 'main' } },
      'automatic',
    );
    expect(chosen.defaults).toEqual({ branch: 'main', language: 'automatic' });
    expect(withAnswerLanguage(chosen, undefined).defaults).toEqual({ branch: 'main' });
    expect(withAnswerLanguage(withAnswerLanguage(workflow, 'de'), undefined)).toEqual(
      workflow,
    );
  });

  it('reads a note of a run only when it has the right form', () => {
    expect(
      askedLanguage({
        language: { wanted: 'automatic', app: 'nl', found: ['fr', 'xx'] },
      }),
    ).toEqual({ wanted: 'automatic', app: 'nl', found: ['fr'] });
    expect(askedLanguage({ language: 'nl' })).toBeNull();
    expect(askedLanguage({})).toBeNull();
  });
});
