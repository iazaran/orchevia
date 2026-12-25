import { describe, expect, it } from 'vitest';
import { learn, placeText, reasonText, tryOut, type Learned, type Lesson } from './learn';

const booking: Lesson[] = [
  {
    input: 'Confirmed, Lina, 4 May, check-in 15:00',
    output:
      'Welcome, Lina. We look forward to seeing you on 4 May. Check-in starts at 15:00.',
  },
  {
    input: 'Confirmed, Jules, 9 May, check-in 16:00',
    output:
      'Welcome, Jules. We look forward to seeing you on 9 May. Check-in starts at 16:00.',
  },
  { input: 'Cancelled, Vale, 8 May', output: null },
];
const commits: Lesson[] = [
  {
    input: 'fix(cart): take the discount once (#128)',
    output: '- Cart: take the discount once (#128)',
  },
  {
    input: 'fix(search): find words with a hyphen (#131)',
    output: '- Search: find words with a hyphen (#131)',
  },
  { input: 'chore: update the lockfile (#130)', output: null },
];

function learned(lessons: Lesson[], answers = {}): Learned {
  const result = learn(lessons, answers);
  if (!('learned' in result)) throw new Error(JSON.stringify(result));
  return result.learned;
}
const rules = ({ picks }: Learned): string[] =>
  picks.values.map(({ name, from }) => `${name}: ${placeText(from)}`);

describe('a booking', () => {
  it('finds where each value comes from and when to do nothing', () => {
    const found = learned(booking);
    expect(rules(found)).toEqual([
      'status: part 1, between commas',
      'name: part 2, between commas',
      'date: part 3, between commas',
      'check-in: what stands after “check-in”',
    ]);
    expect(found.nothing && reasonText(found.nothing)).toBe('“status” is “Cancelled”');
  });

  it('writes the answer for a guest it has not seen', () => {
    expect(tryOut(learned(booking), 'Confirmed, Noor, 11 May, check-in 15:00')).toEqual({
      then: 'text',
      text: 'Welcome, Noor. We look forward to seeing you on 11 May. Check-in starts at 15:00.',
    });
  });

  it('asks a person instead of promising something', () => {
    const text =
      'Confirmed, Iman, 12 May, check-in unknown. Guest asks for a guaranteed 10:00 arrival.';
    expect(tryOut(learned(booking), text)).toEqual({
      then: 'look',
      problems: [
        '“check-in” is not clear: “unknown”.',
        'There is more in the text: “Guest asks for a guaranteed 10:00 arrival”.',
      ],
    });
    // Also when all values are there.
    const wish = 'Confirmed, Iman, 12 May, check-in 15:00. Please bring a cot.';
    expect(tryOut(learned(booking), wish)).toEqual({
      then: 'look',
      problems: ['There is more in the text: “Please bring a cot”.'],
    });
    expect(tryOut(learned(booking, { more: false }), wish).then).toBe('text');
    expect(tryOut(learned(booking), 'Confirmed, Zoe, 12 May')).toEqual({
      then: 'look',
      problems: ['“check-in” is missing.'],
    });
    expect(tryOut(learned(booking), 'On hold, Zoe, 12 May, check-in 15:00')).toEqual({
      then: 'look',
      problems: ['“status” has a new value: “On hold”.'],
    });
  });

  it('does nothing for the next cancelled one', () => {
    expect(tryOut(learned(booking), 'Cancelled, Sam, 1 June, check-in 14:00')).toEqual({
      then: 'nothing',
      why: '“status” is “Cancelled”',
    });
  });
});

describe('a line of a changelog', () => {
  it('works for another change', () => {
    const found = learned(commits);
    expect(rules(found)).toEqual([
      'kind: word 1',
      'word: what stands between “(” and “):”',
      'words: part 2, between colons',
    ]);
    expect(tryOut(found, 'fix(api): answer late requests (#140)')).toEqual({
      then: 'text',
      text: '- Api: answer late requests (#140)',
    });
    expect(tryOut(found, 'chore: tidy (#141)').then).toBe('nothing');
    expect(tryOut(found, 'feat(api): new route (#142)').then).toBe('look');
  });

  it('asks which of two reasons counts, and follows the answer', () => {
    const result = learn(commits);
    const question = 'questions' in result ? result.questions[0] : undefined;
    expect(question?.ask === 'nothing' && question.options.map(reasonText)).toEqual([
      '“kind” is “chore”',
      '“word” is missing',
    ]);
    const other = learned(commits, { nothing: 1, more: false });
    expect(tryOut(other, 'feat(api): new route (#142)')).toEqual({
      then: 'text',
      text: '- Api: new route (#142)',
    });
    expect(tryOut(other, 'fix: say when a page is not there (#130)').then).toBe(
      'nothing',
    );
  });
});

describe('other kinds of work', () => {
  it('keeps a number with the letters in front of it', () => {
    const found = learned([
      {
        input: 'Invoice INV-7 from Blue Harbor, total EUR 120.00, due 2026-12-10',
        output: 'Blue Harbor | INV-7 | 120.00',
      },
      {
        input: 'Invoice INV-9 from Pine Studio, total EUR 1,250.50, due 2026-12-12',
        output: 'Pine Studio | INV-9 | 1250.50',
      },
      { input: 'Reminder INV-3 from Blue Harbor, total EUR 80.00', output: null },
    ]);
    const text = 'Invoice BH-2291 from Oak and Sons, total EUR 99.00, due 2027-01-05';
    expect(tryOut(found, text)).toEqual({
      then: 'text',
      text: 'Oak and Sons | BH-2291 | 99.00',
    });
  });

  it('asks where the limit is instead of guessing it', () => {
    const orders: Lesson[] = [
      { input: 'Order 1042, total 120.00 EUR', output: 'Order 1042 ships free.' },
      { input: 'Order 1050, total 250.00 EUR', output: 'Order 1050 ships free.' },
      { input: 'Order 1051, total 80.00 EUR', output: null },
    ];
    const result = learn(orders);
    expect('questions' in result && result.questions.slice(0, 2)).toEqual([
      {
        ask: 'nothing',
        options: [
          { why: 'below', value: 'total', than: '120' },
          { why: 'above', value: 'order', than: '1050' },
        ],
        chosen: 0,
      },
      { ask: 'limit', value: 'total', nothing: '80', answer: '120', chosen: '120' },
    ]);
    const hundred = learned(orders, { limit: '100' });
    const at = (total: string): string =>
      tryOut(hundred, `Order 7, total ${total} EUR`).then;
    expect([at('99.99'), at('100.00'), at('101.00')]).toEqual([
      'nothing',
      'text',
      'text',
    ]);
    // A limit that the examples contradict is not taken.
    const wrong = learned(orders, { limit: '130' }).nothing;
    expect(wrong && reasonText(wrong)).toBe('“total” is below 120');
    // It is said, so nobody saves another limit than the one on the screen.
    const limit = (typed: string): object | undefined => {
      const found = learn(orders, { limit: typed });
      if (!('questions' in found)) return undefined;
      return found.questions.find(({ ask }) => ask === 'limit');
    };
    for (const typed of ['130', '80', '', 'many', '1.000'])
      expect(limit(typed)).toMatchObject({ chosen: '120', wrong: true });
    for (const [typed, chosen] of [
      ['100', '100'],
      [' 100.50 ', '100.5'],
      ['99,5', '99.5'],
    ] as const) {
      expect(limit(typed)).toMatchObject({ chosen });
      expect(limit(typed)).not.toHaveProperty('wrong');
    }
  });

  it('does nothing without any value, and asks when only one is missing', () => {
    const found = learned([
      {
        input: 'Hallo,\nName: Frau Müller\nTermin: 8. Mai 2027\nUhrzeit: 14:00\nDanke',
        output: 'Guten Tag Frau Müller,\n\nIhr Termin am 8. Mai 2027 um 14:00 Uhr steht.',
      },
      {
        input: 'Name: Herr Özdemir\nTermin: 12. Juni 2027\nUhrzeit: 9:30',
        output:
          'Guten Tag Herr Özdemir,\n\nIhr Termin am 12. Juni 2027 um 9:30 Uhr steht.',
      },
      { input: 'Bitte senden Sie mir Ihre Preisliste.', output: null },
    ]);
    expect(found.nothing).toEqual({ why: 'empty' });
    expect(tryOut(found, 'Name: Dr. Weiß\nTermin: 3. Juli 2027\nUhrzeit: 11:00')).toEqual(
      {
        then: 'text',
        text: 'Guten Tag Dr. Weiß,\n\nIhr Termin am 3. Juli 2027 um 11:00 Uhr steht.',
      },
    );
    expect(tryOut(found, 'Termin: 3. Juli 2027\nUhrzeit: 11:00')).toEqual({
      then: 'look',
      problems: ['“name” is missing.'],
    });
    expect(tryOut(found, 'Was kostet das?').then).toBe('nothing');
  });

  it('learns from Spanish texts too', () => {
    const found = learned([
      {
        input: 'Nombre: Sra. Ibáñez\nCita: 8 de mayo de 2027\nHora: 14:00',
        output: 'Estimada Sra. Ibáñez:\n\nSu cita es el 8 de mayo de 2027 a las 14:00.',
      },
      {
        input: 'Nombre: Srta. Peña\nCita: 12 de junio de 2027\nHora: 9:30',
        output: 'Estimada Srta. Peña:\n\nSu cita es el 12 de junio de 2027 a las 9:30.',
      },
      { input: '¿Cuánto cuesta una limpieza?', output: null },
    ]);
    const next = 'Nombre: Dra. Núñez\nCita: 3 de julio de 2027\nHora: 11:00';
    expect(tryOut(found, next)).toEqual({
      then: 'text',
      text: 'Estimada Dra. Núñez:\n\nSu cita es el 3 de julio de 2027 a las 11:00.',
    });
    expect(tryOut(found, '¿Abren los sábados?').then).toBe('nothing');
  });

  it('reads the fields of data, and texts from right to left', () => {
    const data = learned([
      { input: '{"title":"New door","by":{"name":"Ada"}}', output: 'Ada: New door' },
      { input: '{"title":"Red wall","by":{"name":"Ben"}}', output: 'Ben: Red wall' },
    ]);
    expect(rules(data)).toEqual([
      'name: the field “by.name”',
      'title: the field “title”',
    ]);
    const persian = learned([
      { input: 'نام: لینا\nروز: دوشنبه', output: 'سلام لینا، دوشنبه می‌بینیمت.' },
      { input: 'نام: سام\nروز: جمعه', output: 'سلام سام، جمعه می‌بینیمت.' },
    ]);
    expect(tryOut(persian, 'نام: نور\nروز: شنبه')).toEqual({
      then: 'text',
      text: 'سلام نور، شنبه می‌بینیمت.',
    });
  });

  it('names what nobody can find in the texts', () => {
    const result = learn([
      { input: 'Lopez, 4 May', output: 'Dear Ms. Lopez, see you on 4 May.' },
      { input: 'Chen, 9 May', output: 'Dear Mr. Chen, see you on 9 May.' },
    ]);
    expect(result).toEqual({ stuck: ['Ms'] });
  });

  it('says what it needs', () => {
    expect(learn([{ input: 'a', output: 'b' }])).toHaveProperty('missing');
    const twice = { input: 'Same text', output: 'Same answer' };
    expect(learn([twice, twice])).toHaveProperty('missing');
  });
});

describe('data with numbers', () => {
  it('reads a number in JSON as it is, and only a text in the way of the texts', () => {
    const found = learned([
      {
        input: '{"item":"Cable","metres":1.5,"price":"12,50"}',
        output: 'Cable: 1.5 m for 12.50',
      },
      {
        input: '{"item":"Rope","metres":2.25,"price":"3,20"}',
        output: 'Rope: 2.25 m for 3.20',
      },
    ]);
    expect(tryOut(found, '{"item":"Wire","metres":1.234,"price":"1.234"}')).toEqual({
      then: 'text',
      text: 'Wire: 1.234 m for 1234',
    });
  });
});
