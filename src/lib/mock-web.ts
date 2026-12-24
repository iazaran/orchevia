/** Answers of the preview: it never contacts an address. */

import {
  webRequestAddress,
  webRequestJson,
  type WebAnswer,
  type WebRequest,
} from './web-request';
import { mockLetter } from './mock-invoices';
import { siteOf } from './plain-steps';

const ENTRIES = ['Three small changes that save time', 'What is new this month', 'Hello'];

export function mockWebAnswer(
  request: WebRequest,
  vars: Record<string, string>,
): WebAnswer {
  const known = request.invoice === undefined ? vars : { ...vars, ...mockLetter().vars };
  const address = webRequestAddress(request, known);
  if (request.body?.type === 'json') webRequestJson(request.body.text, known);
  const site = siteOf(address);
  if (site === 'geocoding-api.open-meteo.com')
    return {
      status: 200,
      contentType: 'application/json',
      text: JSON.stringify({
        results: [
          { name: 'Berlin', country: 'Germany', latitude: 52.52, longitude: 13.41 },
          {
            name: 'Berlin',
            admin1: 'Maryland',
            country: 'United States',
            latitude: 38.32,
            longitude: -75.22,
          },
        ],
      }),
      cut: false,
      note: null,
      tries: 1,
    };
  const list = request.keep === 'entries' || /feed|rss|atom/i.test(address);
  const text = list
    ? JSON.stringify(
        ENTRIES.map((title, i) => ({
          title,
          link: `https://${site}/${String(3 - i)}`,
          date: `2026-12-0${String(3 - i)}T08:00:00Z`,
          summary: `Sample entry of ${site}.`,
          id: String(3 - i),
        })),
        null,
        2,
      )
    : (request.method ?? 'get') === 'get'
      ? `# Sample page\n\nThis is sample text for ${site}. The preview does not contact it.`
      : `Sample answer of ${site}. The preview sends nothing.`;
  return {
    status: 200,
    contentType: list ? 'application/rss+xml' : 'text/html',
    text,
    cut: false,
    note: null,
    tries: 1,
  };
}
