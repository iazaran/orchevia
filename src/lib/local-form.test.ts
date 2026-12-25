import { describe, expect, it } from 'vitest';
import shared from '../test/local-form.json';
import { LANGUAGES, type Language } from './language';
import { localForm } from './local-form';

describe('dates and numbers for people', () => {
  it('matches the shared cases', () => {
    for (const { value, shown } of shared.values)
      for (const [language, wanted] of Object.entries(shown))
        expect(localForm(value, language as Language), language).toBe(wanted);
  });

  it('leaves everything else as it is', () => {
    for (const value of shared.same)
      for (const { id } of LANGUAGES) expect(localForm(value, id), id).toBe(value);
  });
});
