/**
 * A date and a number as people write them in a language: the browser twin of
 * `crates/core/src/answer_language/forms.rs`. Only a value that has one meaning
 * gets another form: `2027-03-03`, `1234.50` and `1234.50 EUR`, also a sum in
 * more than one currency. Everything else stays as it is. `src/test/local-form.json` pins both.
 */
import type { Language } from './language';

const MONTHS: Record<Language, string> = {
  en: 'January February March April May June July August September October November December',
  fr: 'janvier février mars avril mai juin juillet août septembre octobre novembre décembre',
  nl: 'januari februari maart april mei juni juli augustus september oktober november december',
  de: 'Januar Februar März April Mai Juni Juli August September Oktober November Dezember',
  es: 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre',
};

/** The sign between thousands, and the one before decimals. */
const SIGNS: Record<Language, [group: string, point: string]> = {
  en: [',', '.'],
  // It keeps the number on one line.
  fr: ['\u00a0', ','],
  nl: ['.', ','],
  de: ['.', ','],
  es: ['.', ','],
};

function localDate(text: string, language: Language): string | null {
  const found = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(text);
  if (found === null) return null;
  const time = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(time.getTime()) || time.toISOString().slice(0, 10) !== text)
    return null;
  const day = time.getUTCDate();
  const month = MONTHS[language].split(' ')[time.getUTCMonth()] ?? '';
  const year = text.slice(0, 4);
  if (language === 'fr' && day === 1) return `1er ${month} ${year}`;
  if (language === 'de') return `${String(day)}. ${month} ${year}`;
  if (language === 'es') return `${String(day)} de ${month} de ${year}`;
  return `${String(day)} ${month} ${year}`;
}

function localNumber(text: string, language: Language): string | null {
  // `007` is a name and no amount.
  const found = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text);
  if (found === null) return null;
  const [, minus = '', whole = '', written] = found;
  let part = written;
  if (part !== undefined && whole.length <= 3 && whole !== '0') {
    // `1.234`: the point can stand between thousands.
    if (part.length === 3) return null;
    // `unmistaken` put the last zero there.
    if (part.length === 4) part = part.replace(/0$/, '');
  }
  const [group, point] = SIGNS[language];
  const grouped = whole.replace(/\B(?=(?:[0-9]{3})+$)/g, group);
  return `${minus}${grouped}${part === undefined ? '' : `${point}${part}`}`;
}

/** A number, alone or with its currency behind it: `EUR` or `$`. */
function localAmount(text: string, language: Language): string | null {
  const [, value = text, currency] = /^(\S+) ([A-Z]{3}|[$€£¥])$/.exec(text) ?? [];
  const number = localNumber(value, language);
  return number === null || currency === undefined ? number : `${number} ${currency}`;
}

/** The value as people write it, or as it is. */
export function localForm(text: string, language: Language): string {
  const bare = text.trim();
  const day = localDate(bare, language);
  if (day !== null) return day;
  const parts = bare.split(' + ').map((part) => localAmount(part, language));
  return parts.includes(null) ? text : parts.join(' + ');
}
