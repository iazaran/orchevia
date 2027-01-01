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
  // The time beside the day counts, not one of something else.
  ['Every Monday at 9, remind me about my meeting at 3 pm', times(['mon'], 9)],
  ['Every Monday at 9 send the report', times(['mon'], 9)],
  ['At 9:30 every Monday, send the report', times(['mon'], 9, 30)],
  ['Every Monday, send me a note at 9. The meeting is at 3 pm', times(['mon'], 9)],
  ['Every Monday, count the files and send a note at 5 pm to Ana', times(['mon'], 17)],
  ['Every evening at 6 list the arrivals', times(all, 18)],
  ['Every night at 2, make a copy', times(all, 2)],
  ['Every Friday afternoon at 4, write the report', times(['fri'], 16)],
  ['Every weekday morning at 7 read my mails', times(work, 7)],
  ['Every day in the evening, list the arrivals', times(all, 18)],
  // All days that are named.
  ['Every week on Fridays at 15:00, write the report', times(['fri'], 15)],
  ['Every week, on Tuesday and Friday, post something', times(['tue', 'fri'], 8)],
  ['On Mondays and Thursdays at 9:30, post something', times(['mon', 'thu'], 9, 30)],
  [
    'On Mondays, Wednesdays, and Fridays, post something',
    times(['mon', 'wed', 'fri'], 8),
  ],
  ['Every Monday to Friday at 7, read the news', times(work, 7)],
  [
    'Every Friday through Monday, look at the bookings',
    times(['mon', 'fri', 'sat', 'sun'], 8),
  ],
  // A number that is no time stays out.
  ['Every Monday look at 3 shops', times(['mon'], 8)],
  ['When a new mail arrives, write a draft', { kind: 'mail' }],
  ['As soon as I get an email from a guest, answer it', { kind: 'mail' }],
  ['For every new mail write a draft', { kind: 'mail' }],
  ['When a new invoice arrives in a folder, put it in my table', { kind: 'files' }],
  ['When an invoice comes by mail, put it in my table', { kind: 'mail' }],
  ['When an invoice arrives in my mailbox, put it in my table', { kind: 'mail' }],
  ['When a file arrives in my folder send me an email', { kind: 'files' }],
  ['When a file arrives in my folder send me a message', { kind: 'files' }],
  ['When a customer writes on WhatsApp, answer from my prices', { kind: 'message' }],
  ['When a customer sends a message, answer it', { kind: 'message' }],
  ['As soon as somebody asks on Telegram answer from our facts', { kind: 'message' }],
  ['When a message arrives, sort it', { kind: 'message' }],
  ['When I get a mail send me a message', { kind: 'mail' }],
  ['When an invoice arrives on WhatsApp, note the amount', { kind: 'message' }],
  ['When you are done, send me a message', hand],
  ['When you are done send me a message', hand],
  ['When a file arrives send it by email to Ana', { kind: 'files' }],
  ['When I get a mail with a PDF, save it', { kind: 'mail' }],
  // French
  ['Chaque lundi à 9h30, prépare le rapport', times(['mon'], 9, 30)],
  ['Tous les matins, trie mes mails', times(all, 8)],
  ['Tous les jours ouvrables à 7 h, résume les nouvelles', times(work, 7)],
  ['Dès qu’un mail arrive, prépare une réponse', { kind: 'mail' }],
  ['Quand je reçois une facture, note le montant', { kind: 'files' }],
  ['Quand un fichier arrive envoie-moi un message', { kind: 'files' }],
  ['Quand un client écrit sur WhatsApp, réponds avec mes prix', { kind: 'message' }],
  ['Les lundis et jeudis à 9h, prépare le rapport', times(['mon', 'thu'], 9)],
  ['Chaque semaine le vendredi à 15 h, prépare le rapport', times(['fri'], 15)],
  ['Quand une facture arrive par mail, note le montant', { kind: 'mail' }],
  // Dutch
  ['Elke maandag om 9 uur maak je een overzicht', times(['mon'], 9)],
  ['Iedere werkdag om 7:30, lees het nieuws', times(work, 7, 30)],
  ['Zodra er een nieuwe mail binnenkomt, schrijf een antwoord', { kind: 'mail' }],
  ['Wanneer een factuur in de map komt, zet hem in de tabel', { kind: 'files' }],
  ['Als een bestand binnenkomt stuur me een bericht', { kind: 'files' }],
  ['Als een klant een bericht stuurt, schrijf een antwoord', { kind: 'message' }],
  ['Op maandagen en donderdagen om 9:30 een overzicht', times(['mon', 'thu'], 9, 30)],
  ['Elke vrijdagmiddag om 4 uur een overzicht', times(['fri'], 16)],
  ['Elke maandag tot vrijdag om 7 uur, lees het nieuws', times(work, 7)],
  // German
  ['Jeden Montag um 8 Uhr einen Bericht schreiben', times(['mon'], 8)],
  ['Montags um 9:15 die Zahlen prüfen', times(['mon'], 9, 15)],
  ['Jeden Dienstag und Freitag um 16 Uhr etwas posten', times(['tue', 'fri'], 16)],
  ['Jeden Abend die Kasse prüfen', times(all, 18)],
  ['Sobald eine neue Mail ankommt, eine Antwort entwerfen', { kind: 'mail' }],
  ['Wenn eine Rechnung im Ordner landet, trage sie ein', { kind: 'files' }],
  ['Wenn eine Datei ankommt schick mir eine Nachricht', { kind: 'files' }],
  [
    'Wenn ein Kunde auf Telegram schreibt, antworte mit meinen Preisen',
    { kind: 'message' },
  ],
  ['Montags und donnerstags um 9:30 etwas posten', times(['mon', 'thu'], 9, 30)],
  ['Jeden Freitagabend die Kasse prüfen', times(['fri'], 18)],
  ['Jede Woche am Freitag um 15 Uhr den Bericht schreiben', times(['fri'], 15)],
  ['Wenn eine Rechnung per Mail kommt, trage sie ein', { kind: 'mail' }],
  // Spanish
  ['Cada lunes a las 9, prepara el informe', times(['mon'], 9)],
  ['Todos los días laborables a las 7:30, resume las noticias', times(work, 7, 30)],
  ['Los viernes a las 5 pm, escribe el resumen', times(['fri'], 17)],
  ['Cuando llegue un correo nuevo, prepara una respuesta', { kind: 'mail' }],
  ['Cuando llega una factura a la carpeta, apúntala', { kind: 'files' }],
  ['Cuando llegue un archivo mándame un mensaje', { kind: 'files' }],
  [
    'Cuando un cliente escriba por WhatsApp, responde con mis precios',
    { kind: 'message' },
  ],
  ['Los lunes y jueves a las 9:30, publica algo', times(['mon', 'thu'], 9, 30)],
  ['Todos los viernes por la tarde a las 4, escribe el resumen', times(['fri'], 16)],
  ['Cada semana los viernes a las 15:00, escribe el resumen', times(['fri'], 15)],
  ['Cuando llegue una factura por correo, apúntala', { kind: 'mail' }],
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
