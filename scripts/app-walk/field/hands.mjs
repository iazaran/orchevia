// The hands and eyes of a person at a page: read the words, press, type and choose.
// Everything is found by its visible name, never by its place.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pause, until } from '../page.mjs';
import { AIS, COMMON, OPENERS } from './words.mjs';

/** What a page never says when all is well. */
const CRASH = 'This view crashed instead of rendering.';

/**
 * Runs inside the page: find something by its visible name and use it. It answers with
 * `null` when it is not there yet, `{ problem }` when a person could not use it either.
 */
function use(does, name, value, near) {
  const plain = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
  const small = (text) => plain(text).toLowerCase();
  const shown = (el) => el.checkVisibility({ visibilityProperty: true });
  const page =
    [...document.querySelectorAll('[aria-modal="true"]')].filter(shown).at(-1) ??
    document.body;
  const named = (el) => {
    const by = (el.getAttribute('aria-labelledby') ?? '').split(' ').filter(Boolean);
    const names = [
      el.getAttribute('aria-label'),
      by.map((id) => document.getElementById(id)?.textContent ?? '').join(' '),
      ...[...(el.labels ?? [])].map((label) => {
        const own = label.querySelector('.field-label');
        return own?.textContent ?? label.innerText;
      }),
      ['BUTTON', 'A', 'SUMMARY'].includes(el.tagName) || el.getAttribute('role')
        ? el.innerText
        : null,
    ];
    // Pictures in front of a name, such as “▶ Run”, are not read aloud.
    const words = names.map(plain).filter(Boolean);
    return [...words, ...words.map((one) => one.replace(/^[^\p{L}\p{N}“]+/u, ''))];
  };
  const kinds = {
    press:
      'button, a[href], summary, [role="button"], [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="switch"], input[type="checkbox"], input[type="radio"]',
    fill: 'input:not([type="checkbox"]):not([type="radio"]), textarea',
    choose: 'select',
    read: 'input, textarea, select',
  };
  kinds.find = kinds.press;
  // The smallest part of the page that has all the words which say where to look.
  const part = (all) => {
    if (!near) return all;
    const wanted = small(near);
    const size = (el) => {
      let at = el;
      let steps = 0;
      while (at && !small(at.innerText ?? '').includes(wanted)) {
        at = at.parentElement;
        steps += 1;
      }
      return at && page.contains(at) ? steps : Infinity;
    };
    const sizes = all.map(size);
    const least = Math.min(...sizes);
    return least === Infinity ? [] : all.filter((_, at) => sizes[at] === least);
  };
  const all = [...page.querySelectorAll(kinds[does])].filter(shown);
  // `Name of this source #2` is the second one with this name.
  const [, base, count] = /^(.*?)(?: #(\d))?$/s.exec(name);
  const wanted = small(base);
  const at = Number(count ?? 1) - 1;
  const exact = all.filter((el) => named(el).some((one) => small(one) === wanted));
  // `…Check the facts` stands somewhere in the name, as on the card of a step.
  const begins = all.filter((el) =>
    named(el).some((one) =>
      wanted.startsWith('…')
        ? small(one).includes(wanted.slice(1))
        : small(one).startsWith(wanted),
    ),
  );
  const found = part(exact)[at] ?? part(begins)[at];
  if (!found) return null;
  if (does === 'find') return { there: true };
  if (does === 'read') return { value: found.value, checked: found.checked };
  if (found.disabled || found.getAttribute('aria-disabled') === 'true')
    return { off: true };
  found.scrollIntoView({ block: 'center', inline: 'nearest' });
  // Something in front of it would take the press of a person.
  const box = found.getBoundingClientRect();
  const hit = document.elementFromPoint(
    box.x + Math.min(box.width / 2, 200),
    box.y + Math.min(box.height / 2, 20),
  );
  const labels = [...(found.labels ?? [])];
  const reached =
    hit &&
    (found.contains(hit) ||
      hit.contains(found) ||
      labels.some((label) => label.contains(hit)));
  if (!reached)
    return {
      covered: true,
      problem: `“${name}” is covered by “${plain(hit?.innerText).slice(0, 80)}”`,
    };
  if (does === 'press') {
    found.focus();
    found.click();
    return { done: true };
  }
  if (does === 'choose') {
    const option = [...found.options].find(
      (one) => small(one.textContent) === small(value) || one.value === value,
    );
    if (!option)
      return {
        problem: `“${name}” has no “${value}”: ${[...found.options].map((one) => plain(one.textContent)).join(' | ')}`,
      };
    found.focus();
    found.value = option.value;
    found.dispatchEvent(new Event('input', { bubbles: true }));
    found.dispatchEvent(new Event('change', { bubbles: true }));
    return { done: true };
  }
  // As the keyboard does it: choose what is there and write over it.
  found.focus();
  found.select();
  document.execCommand(value === '' ? 'delete' : 'insertText', false, value);
  // The simple view shows `[Input: The mail]` for `{{input.theMail}}`.
  const bare = (text) => text.replace(/\{\{[^}]*\}\}|\[[^\]]*\]/g, '[]');
  if (found.value !== value && bare(found.value) !== bare(value))
    return { problem: `“${name}” took “${found.value.slice(0, 80)}”` };
  return { done: true };
}

/**
 * Runs inside the page: the simple view keeps rare things behind a word such as “More”.
 * Presses the first of these that is closed, as somebody does who does not find it.
 */
function showMore(openers, tried) {
  const page =
    [...document.querySelectorAll('[aria-modal="true"]')].at(-1) ?? document.body;
  const plain = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
  for (const [word, begins] of openers) {
    if (tried.includes(word)) continue;
    const found = [...page.querySelectorAll('button, summary, [role="menuitem"]')].find(
      (el) => {
        const name = plain(el.getAttribute('aria-label') ?? el.innerText);
        return (
          el.checkVisibility({ visibilityProperty: true }) &&
          !el.disabled &&
          el.getAttribute('aria-expanded') !== 'true' &&
          !(el.tagName === 'SUMMARY' && el.parentElement.open) &&
          // A sign can stand in front of it.
          (begins ? name.includes(word) : name === word)
        );
      },
    );
    if (!found) continue;
    found.click();
    return word;
  }
  return null;
}

/** Runs inside the page: close the oldest message in the corner, also over a window. */
function closeOne(name) {
  const found = [...document.querySelectorAll('button')].find(
    (el) =>
      el.getAttribute('aria-label') === name &&
      el.checkVisibility({ visibilityProperty: true }),
  );
  found?.click();
  return found !== undefined;
}

/**
 * `page()` is the page now. It says itself when there is none any more. `openers` are the
 * words behind which the simple view keeps things. `old` is `[words, button]`: where the
 * page says these words, a person presses the button to see what is new.
 */
export function hands({ page: now, pictures, name: who = '', openers = OPENERS, old }) {
  if (pictures) mkdirSync(pictures, { recursive: true });
  let number = 0;
  /** How often a message had to be closed before a button could be reached. */
  let inTheWay = 0;
  /** How often the page had to be asked for what is new, and when it was last. */
  let asked = 0;
  let askedAt = 0;
  const look = async () => {
    const seen = await now().look();
    if (old && seen.text.includes(old[0]) && Date.now() - askedAt > 5000) {
      askedAt = Date.now();
      if (await now().press(old[1])) asked += 1;
    }
    return seen;
  };
  const text = async () => (await look()).text;
  const has = async (wanted) => {
    const all = await text();
    if (all.includes(CRASH)) throw new Error('A page crashed: ' + all.slice(0, 500));
    return wanted instanceof RegExp
      ? wanted.test(all)
      : all.toLowerCase().includes(wanted.toLowerCase());
  };
  const act = async (does, name, value, near) => {
    let last;
    const since = Date.now();
    const opened = [];
    await until(`“${name}”${near ? ` near “${near}”` : ''}`, 45, async () => {
      last = await now().run(use, does, name, value ?? null, near ?? null);
      if (last === null && Date.now() - since > 1500) {
        const word = await now().run(showMore, openers, opened);
        if (word) opened.push(word);
      }
      // Messages stay in a corner until somebody closes them, also over a form.
      if (last?.covered && (await now().run(closeOne, COMMON.closeMessage)))
        inTheWay += 1;
      if (last?.problem) throw new Error(last.problem);
      if (last?.off) throw new Error('it is switched off');
      return last;
    }).catch(async (error) => {
      const names = (await look()).controls.map((it) => it.name).filter(Boolean);
      throw new Error(
        `${error.message}\n  Buttons: ${names.join(' | ').slice(0, 1200)}`,
        {
          cause: error,
        },
      );
    });
    await pause(120);
    return last;
  };
  /** Whether there is something with this name to press. */
  const isThere = async (name, near) =>
    (await now().run(use, 'find', name, null, near ?? null)) !== null;
  const picture = async (name) => {
    if (!pictures) return;
    number += 1;
    const file = `${String(number).padStart(3, '0')}-${who}${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
    try {
      await now().shot(join(pictures, file));
    } catch {
      // No page, no picture.
    }
  };
  return {
    look,
    text,
    has,
    picture,
    press: (name, near) => act('press', name, undefined, near),
    fill: (name, value, near) => act('fill', name, value, near),
    choose: (name, value, near) => act('choose', name, value, near),
    read: async (name, near) => (await act('read', name, undefined, near)).value,
    /** Ticks a box, unless it is ticked or the app does this by itself. */
    async tick(name) {
      await pause(500);
      const { box, on } = await now().run((wanted) => {
        const found = [...document.querySelectorAll('input[type="checkbox"]')].find(
          (el) =>
            [...el.labels].some((label) => label.innerText.trim().startsWith(wanted)),
        );
        return { box: found !== undefined, on: found?.checked };
      }, name);
      if (box && !on) await act('press', name);
    },
    isThere,
    /** Presses what is there now, without a wait. */
    async pressIfThere(name, near) {
      await pause(500);
      if (await isThere(name, near)) await act('press', name, undefined, near);
    },
    /** Presses at once, for two hands in the same moment. False without such a button. */
    tap: (name) => now().press(name),
    /** Whether a button cannot be pressed now. */
    async isOff(name) {
      const { controls } = await look();
      return controls.some((it) => it.name === name && !it.enabled);
    },
    /** The question what the AIs may do comes once, with the first step of an AI. */
    async answerAboutRights() {
      await pause(1000);
      const { controls } = await look();
      if (controls.some((it) => it.name === AIS.onlyAllowed))
        await act('press', AIS.onlyAllowed);
    },
    /** Wait for words on the page. */
    sees: (wanted, seconds = 30) =>
      until(
        `the words ${wanted instanceof RegExp ? wanted : `“${wanted}”`}`,
        seconds,
        () => has(wanted),
      ).catch(async (error) => {
        await picture('missing');
        throw new Error(
          `${error.message}\n  On the screen: ${(await text()).slice(0, 2500)}`,
          {
            cause: error,
          },
        );
      }),
    run: (...args) => now().run(...args),
    inTheWay: () => inTheWay,
    asked: () => asked,
  };
}
