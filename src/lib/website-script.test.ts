/**
 * The script that `src-tauri` puts into the window with a website. It is no
 * part of the interface, but this is where a page can be made up for it.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

interface Seen {
  answer: {
    frames: string[];
    framed: boolean;
    goes: string[];
    says: string;
    events: unknown[];
  };
}
type Page = Window &
  typeof globalThis & {
    __website: (key: string, name: string, value: unknown) => string;
    eval: (text: string) => void;
  };
// Vitest gives the window that jsdom made under this name.
const page = (globalThis as unknown as { jsdom: { window: Page } }).jsdom.window;

/** What the app hears when it looks at the page. */
const look = (bar: object = {}, mode = 'browse'): Seen['answer'] =>
  (JSON.parse(page.__website('s', 'look', { mode, bar })) as Seen).answer;

beforeAll(() => {
  const script = readFileSync('src-tauri/src/web_export/website.js', 'utf8');
  page.eval(script.replaceAll('__SECRET__', 's'));
});
afterEach(() => {
  page.document.body.innerHTML = '';
  vi.useRealTimers();
});

const frameTo = (address: string): HTMLIFrameElement => {
  const frame = page.document.createElement('iframe');
  frame.setAttribute('src', address);
  return frame;
};

describe('the script in the window with a website', () => {
  it('finds the frame of a robot check in a closed part of the page', () => {
    expect(look()).toMatchObject({ frames: [], framed: false });
    const holder = page.document.createElement('div');
    page.document.body.append(holder);
    holder
      .attachShadow({ mode: 'closed' })
      .append(frameTo('https://challenges.cloudflare.com/turnstile/x?y=1'));
    // The part stays closed for everybody else.
    expect(holder.shadowRoot).toBeNull();
    expect(look()).toMatchObject({
      frames: ['https://challenges.cloudflare.com/turnstile/x'],
      framed: true,
    });
  });

  it('says where the page itself wants to go, and forgets it soon', () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const link = page.document.createElement('a');
    link.href = 'https://login.example.org/authorize?state=1';
    // Nothing is opened in this test.
    link.addEventListener('click', (event) => event.preventDefault());
    page.document.body.append(link);
    link.target = 'part';
    link.click();
    expect(look().goes).toEqual([]);
    link.target = '';
    link.click();
    expect(look().goes).toEqual(['https://login.example.org/authorize']);
  });

  it('sends a form of a sign-in later when the app had said nothing yet', () => {
    const sent = vi.fn();
    const form = page.document.createElement('form');
    form.method = 'post';
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      sent();
    });
    page.document.body.append(form);
    look({}, 'held');
    form.requestSubmit();
    expect(sent).not.toHaveBeenCalled();
    // While Orchevia repeats a list, it stays unsent.
    look({}, 'still');
    look({}, 'browse');
    expect(sent).not.toHaveBeenCalled();
    look({}, 'held');
    form.requestSubmit();
    look({}, 'browse');
    expect(sent).toHaveBeenCalledOnce();
  });
});
