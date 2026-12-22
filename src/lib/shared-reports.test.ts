import { expect, it } from 'vitest';
import fixture from '../test/shared-report.json';

const bytes = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
    char.charCodeAt(0),
  );

// share/tests.rs encrypts the same example, and the website opens it.
it('keeps the example of an encrypted report readable for a browser', async () => {
  const { id, iv, report } = fixture;
  const data = bytes(fixture.data);
  expect(data.slice(0, 12)).toEqual(bytes(iv));
  const key = await crypto.subtle.importKey('raw', bytes(fixture.key), 'AES-GCM', false, [
    'decrypt',
  ]);
  const opened = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: data.slice(0, 12),
      additionalData: new TextEncoder().encode(`orchevia-share-v1.${id}`),
    },
    key,
    data.slice(12),
  );
  expect(JSON.parse(new TextDecoder().decode(opened))).toEqual(report);
});
