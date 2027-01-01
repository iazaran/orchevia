import { expect, it } from 'vitest';
import { startForDraft, startInText, startText, usualStart } from './build-start';
import { WEEKDAYS } from './schedule-times';
import profiles from './work-profiles.json';
import de from '../languages/de.json';
import es from '../languages/es.json';
import fr from '../languages/fr.json';
import nl from '../languages/nl.json';

const times = (days: string[], hour: number, minute = 0): object => ({
  kind: 'times',
  rhythm: { days, hour, minute },
});
const all = [...WEEKDAYS];
const work = ['mon', 'tue', 'wed', 'thu', 'fri'];
const hand = { kind: 'hand' };

it.each([
  // English
  ['Every Monday, find five topics', times(['mon'], 8)],
  ['Send me the numbers every weekday at 7:30.', times(work, 7, 30)],
  ['each morning, sort my mails', times(all, 8)],
  ['Every evening list the arrivals', times(all, 18)],
  ['On Fridays at 5 pm, write the report', times(['fri'], 17)],
  ['Every Monday and Thursday at 9, post something', times(['mon', 'thu'], 9)],
  [
    'every Monday, Wednesday and Friday at 12:15 PM do it',
    times(['mon', 'wed', 'fri'], 12, 15),
  ],
  ['Every Sunday evening plan my week', times(['sun'], 18)],
  ['Every week, compare the invoices', times(['mon'], 8)],
  // A number that is no time stays out.
  ['Every Monday look at 3 shops', times(['mon'], 8)],
  ['When a new mail arrives, write a draft', { kind: 'mail' }],
  ['As soon as I get an email from a guest, answer it', { kind: 'mail' }],
  ['For every new mail write a draft', { kind: 'mail' }],
  ['When a new invoice arrives in a folder, put it in my table', { kind: 'files' }],
  ['When an invoice comes by mail, put it in my table', { kind: 'mail' }],
  // French
  ['Chaque lundi à 9h30, prépare le rapport', times(['mon'], 9, 30)],
  ['Tous les matins, trie mes mails', times(all, 8)],
  ['Tous les jours ouvrables à 7 h, résume les nouvelles', times(work, 7)],
  ['Dès qu’un mail arrive, prépare une réponse', { kind: 'mail' }],
  ['Quand je reçois une facture, note le montant', { kind: 'files' }],
  // Dutch
  ['Elke maandag om 9 uur maak je een overzicht', times(['mon'], 9)],
  ['Iedere werkdag om 7:30, lees het nieuws', times(work, 7, 30)],
  ['Zodra er een nieuwe mail binnenkomt, schrijf een antwoord', { kind: 'mail' }],
  ['Wanneer een factuur in de map komt, zet hem in de tabel', { kind: 'files' }],
  // German
  ['Jeden Montag um 8 Uhr einen Bericht schreiben', times(['mon'], 8)],
  ['Montags um 9:15 die Zahlen prüfen', times(['mon'], 9, 15)],
  ['Jeden Dienstag und Freitag um 16 Uhr etwas posten', times(['tue', 'fri'], 16)],
  ['Jeden Abend die Kasse prüfen', times(all, 18)],
  ['Sobald eine neue Mail ankommt, eine Antwort entwerfen', { kind: 'mail' }],
  ['Wenn eine Rechnung im Ordner landet, trage sie ein', { kind: 'files' }],
  // Spanish
  ['Cada lunes a las 9, prepara el informe', times(['mon'], 9)],
  ['Todos los días laborables a las 7:30, resume las noticias', times(work, 7, 30)],
  ['Los viernes a las 5 pm, escribe el resumen', times(['fri'], 17)],
  ['Cuando llegue un correo nuevo, prepara una respuesta', { kind: 'mail' }],
  ['Cuando llega una factura a la carpeta, apúntala', { kind: 'files' }],
])('reads the start from “%s”', (text, start) => {
  expect(startInText(text)).toEqual(start);
});

it.each([
  '',
  'Write three posts about our summer offer',
  'Make a table with the costs for every day of the trip',
  'Ein Plan für jeden Tag der Reise',
  'Un plan pour chaque jour du voyage',
  'Turn my weekly report into a mail',
  'Ask me before the mail goes out, and tell me when the mail is ready',
  'When I paste an error log, find the cause',
  'The meeting on Monday needs an agenda',
  'Everyday words, please',
  'Write down when the files were changed',
])('sees no start in “%s”', (text) => {
  expect(startInText(text)).toEqual(hand);
});

it('reads the ideas for each kind of work the same in every language', () => {
  const ideas = profiles.roles.flatMap(({ ideas }) => ideas);
  const known = ideas.filter((idea) => startInText(idea).kind !== 'hand');
  expect(known.length).toBeGreaterThan(10);
  for (const texts of [de, es, fr, nl] as Record<string, string>[])
    for (const idea of ideas) {
      const there = texts[idea];
      expect(there, idea).toBeTypeOf('string');
      expect([there, startInText(there ?? '')]).toEqual([there, startInText(idea)]);
    }
});

it('takes what comes first', () => {
  expect(
    startInText('When a mail arrives, answer it. Every Friday, sum them up.'),
  ).toEqual({
    kind: 'mail',
  });
  expect(startInText('Every Friday, sum up what I did when a mail arrived.')).toEqual(
    times(['fri'], 8),
  );
});

it('says it in words, and names the usual ones', () => {
  const monday = startInText('every Monday');
  expect(startText(monday)).toBe('every Monday at 8:00 AM');
  expect(usualStart(monday)).toBe('weekly');
  expect(usualStart(startInText('every Tuesday'))).toBeUndefined();
  expect(startText(startInText(''))).toBe('when you press Run');
});

it('tells the AI that drafts what the start fills in', () => {
  expect(startForDraft({ kind: 'hand' })).toBe('');
  expect(startForDraft(startInText('every weekday at 7:05.'))).toContain(
    'every Monday, Tuesday, Wednesday, Thursday, Friday at 07:05',
  );
  expect(startForDraft({ kind: 'mail' })).toContain('mailFrom, mailSubject and mailText');
  expect(startForDraft({ kind: 'files' })).toContain('filePath');
});
