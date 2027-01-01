import { expect, it } from 'vitest';
import { startForDraft } from './build-start';
import { generationRequest } from './generation';

it('lets the start bring its own inputs beside the ones of the person', () => {
  const inputs = [{ name: 'language', default: 'French', required: false }];
  const alone = generationRequest('Sort my mails', inputs, null);
  expect(alone).toContain('reference ONLY these as {{input.NAME}}');
  const mail = generationRequest(
    'Sort my mails',
    inputs,
    null,
    null,
    startForDraft({ kind: 'mail' }),
  );
  expect(mail).toContain(
    'reference ONLY these, and those that the start fills in as it says below, as {{input.NAME}}',
  );
  expect(mail).toContain('mailFrom, mailSubject and mailText');
});
