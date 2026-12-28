/**
 * Runs in the window with the website, before the scripts of the website.
 *
 * It looks, finds and presses for `web_export.rs`, and only when the app asks:
 * it cannot call anything of Orchevia itself. What it answers is data of a
 * stranger. The core decides what may be pressed; here is only how.
 *
 * `__SECRET__` is another text for each window, so that the website cannot use
 * the function. Nothing here reads cookies, stored data or what is typed into
 * a field for a password, a code or a card.
 */
(() => {
  'use strict';
  const secret = '__SECRET__';
  if (window.top !== window || Object.prototype.hasOwnProperty.call(window, '__website'))
    return;

  // Kept before the website can replace them.
  const { stringify } = JSON;
  const now = Date.now.bind(Date);
  const visit = `${String(now())}-${Math.random().toString(36).slice(2)}`;
  const setter = (type, name) =>
    Object.getOwnPropertyDescriptor(type.prototype, name)?.set ?? (() => {});
  const setText = setter(HTMLInputElement, 'value');
  const setChoice = setter(HTMLSelectElement, 'selectedIndex');
  const sendForm = HTMLFormElement.prototype.submit;
  const askForm = HTMLFormElement.prototype.requestSubmit;

  /**
   * held: the app has not said yet what to do. browse: the person does what
   * they want. show, list, next: what they press goes to the app. still:
   * nothing can be pressed.
   */
  let mode = 'held';
  let events = [];
  let changes = 0;
  let changed = now();
  /** Counts how often something was only hidden or shown after a press. */
  let views = 0;
  /** What the page said before the last press, while nothing on it changed. */
  let watched = null;
  let loaded = 0;
  let leaving = 0;
  let found = [];
  let lists = [];
  let marked = null;
  let chosen = null;
  /** The app presses something at this moment. */
  let pressing = false;

  // -- Questions of the website --------------------------------------------------

  // Nobody sees them, and "OK" could delete something.
  for (const [name, answer] of [
    ['alert', undefined],
    ['confirm', false],
    ['prompt', null],
    ['print', undefined],
  ])
    Object.defineProperty(window, name, { value: () => answer, configurable: true });

  // The system tells the app every address that is not opened, but not whether it
  // was for this page or for a frame in it. So the app also asks here.

  /** Parts of the page that keep to themselves. A check for robots is in one. */
  const closed = new WeakMap();
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function attachShadow(...args) {
    const root = attach.apply(this, args);
    if (root.mode === 'closed') closed.set(this, root);
    return root;
  };
  /** Where this page itself wanted to go, not a frame in it. */
  let wishes = [];
  const recent = () => wishes.filter(({ at }) => now() - at < 5000);
  function wish(address) {
    const page = cleanPage(address);
    if (page !== null) wishes = [...recent(), { page, at: now() }].slice(-20);
  }
  const here = (el) => /^(|_self|_top|_parent)$/i.test(el.getAttribute('target') ?? '');
  // Not every system has this. A link and a form are also seen without it.
  window.navigation?.addEventListener?.('navigate', (event) => {
    wish(event.destination?.url ?? '');
  });
  window.addEventListener(
    'click',
    (event) => {
      const link = event
        .composedPath()
        .find((el) => el instanceof Element && el.matches('a[href], area[href]'));
      if (link && here(link)) wish(link.href);
    },
    true,
  );
  const sent = (form, button) => {
    if (here(form))
      wish(button?.getAttribute('formaction') ?? form.getAttribute('action'));
  };
  window.addEventListener(
    'submit',
    (event) => {
      if (event.target instanceof HTMLFormElement) sent(event.target, event.submitter);
    },
    true,
  );

  const posts = (form, button) =>
    (button?.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get')
      .trim()
      .toLowerCase() === 'post';
  /**
   * A page of a sign-in can send its form before the app has said what to do.
   * It is sent as soon as the person may do what they want, and else never.
   */
  let early = null;
  /** While showing and repeating, no form is sent that can change something. */
  const guarded = (send) =>
    function (...args) {
      if (mode !== 'browse' && posts(this, args[0])) {
        if (mode === 'held') early = () => send.apply(this, args);
        return undefined;
      }
      sent(this, args[0]);
      return send.apply(this, args);
    };
  HTMLFormElement.prototype.submit = guarded(sendForm);
  HTMLFormElement.prototype.requestSubmit = guarded(askForm);

  // -- Files ---------------------------------------------------------------------

  // The website gets none, also not while the person signs in.
  const takesFile = (el) => el?.localName === 'input' && el.type === 'file';
  const refuseFile = () => say({ type: 'file' });
  // A script of the website can ask with a field that is not on the page.
  for (const [name, own] of [
    ['click', HTMLElement.prototype.click],
    ['showPicker', HTMLInputElement.prototype.showPicker],
    ['dispatchEvent', EventTarget.prototype.dispatchEvent],
  ])
    if (own)
      HTMLInputElement.prototype[name] = function (...args) {
        if (!takesFile(this) || (name === 'dispatchEvent' && args[0]?.type !== 'click'))
          return own.apply(this, args);
        refuseFile();
        return false;
      };
  for (const name of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker'])
    if (name in window)
      Object.defineProperty(window, name, {
        value: () => {
          refuseFile();
          return Promise.reject(new DOMException('No files', 'AbortError'));
        },
        configurable: true,
      });

  function onFile(event) {
    if (event.type === 'click') {
      // What a person presses while showing is dealt with in `onPress`.
      if (event.isTrusted && !pressing && mode !== 'browse') return;
      if (!takesFile(event.composedPath()[0])) return;
    } else {
      const carried = event.dataTransfer ?? event.clipboardData;
      if (!carried?.types.includes('Files')) return;
    }
    stop(event);
    if (event.type !== 'dragover') refuseFile();
  }

  // -- Reading the page ----------------------------------------------------------

  const tidy = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
  const cut = (text, most) => (text.length > most ? text.slice(0, most) : text);
  const isShown = (el) => {
    if (typeof el.checkVisibility === 'function')
      return el.checkVisibility({ visibilityProperty: true });
    return (
      el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
    );
  };

  /** Also what is inside the parts of a page that keep to themselves. */
  function all(selector, root = document) {
    const list = [...root.querySelectorAll(selector)];
    for (const el of root.querySelectorAll('*'))
      if (el.shadowRoot && el !== host) list.push(...all(selector, el.shadowRoot));
    return list;
  }

  /** The frames of the page, wherever they are. */
  function framesIn(root = document) {
    const list = [...root.querySelectorAll('iframe, frame, object, embed')];
    for (const el of root.querySelectorAll('*')) {
      const inside = el === host ? null : (el.shadowRoot ?? closed.get(el));
      if (inside) list.push(...framesIn(inside));
    }
    return list;
  }

  /** What a person can read now. A filter can hide rows without any other change. */
  const readable = () =>
    tidy(
      [
        document.body,
        ...all('*').flatMap((el) =>
          el.shadowRoot && el !== host ? [...el.shadowRoot.children] : [],
        ),
      ]
        .map((el) => el?.innerText)
        .join(' '),
    );

  const byIds = (el, name) =>
    (el.getAttribute(name) ?? '')
      .split(/\s+/)
      .map((id) => (id === '' ? null : el.getRootNode().getElementById?.(id)))
      .filter((other) => other)
      .map((other) => tidy(other.textContent))
      .join(' ')
      .trim();
  const pictures = (el) =>
    tidy(
      [...el.querySelectorAll('img[alt], svg title, [aria-label]')]
        .map(
          (part) =>
            part.getAttribute('alt') ??
            part.getAttribute('aria-label') ??
            part.textContent,
        )
        .join(' '),
    );

  const BUTTONS = /^(button|submit|image|reset)$/;
  const DATES = /^(date|month|week|datetime-local)$/;
  const isDate = (text) => /^[\d\s./-]{6,20}$/.test(text) && /\d/.test(text);
  const kindOf = (el) => {
    const tag = el.localName;
    return tag === 'input' ? `input:${el.type}` : tag;
  };
  const isField = (el) =>
    el.localName === 'select' ||
    el.localName === 'textarea' ||
    (el.localName === 'input' && !BUTTONS.test(el.type));

  /** What a person would call it. */
  function nameOf(el) {
    const spoken = byIds(el, 'aria-labelledby') || tidy(el.getAttribute('aria-label'));
    const label = isField(el)
      ? tidy([...(el.labels ?? [])].map((own) => labelText(own, el)).join(' '))
      : '';
    const text = isField(el)
      ? ''
      : el.localName === 'input'
        ? tidy(el.value)
        : tidy(el.innerText);
    return (
      label ||
      text ||
      spoken ||
      pictures(el) ||
      tidy(el.getAttribute('title')) ||
      tidy(el.getAttribute('placeholder')) ||
      (isField(el) ? tidy(el.getAttribute('name')) : '')
    );
  }
  /** A label can be around its field, whose choices are no part of its name. */
  function labelText(label, field) {
    if (!label.contains(field)) return label.innerText;
    const copy = label.cloneNode(true);
    for (const part of copy.querySelectorAll('select, input, textarea')) part.remove();
    return copy.textContent;
  }

  const cleanPage = (address) => {
    try {
      const url = new URL(address, document.baseURI);
      return /^https?:$/.test(url.protocol) ? url.origin + url.pathname : null;
    } catch {
      return null;
    }
  };

  const SECRET =
    'input[type=password], input[autocomplete*=password], input[autocomplete=one-time-code], input[autocomplete^=cc-]';
  const isSecret = (el) =>
    el.matches(`${SECRET}, input[type=hidden]`) ||
    (el.form ?? el.closest('form'))?.querySelector(SECRET) != null;
  const FILES =
    /\.(csv|tsv|xlsx?|ods|pdf|zip|gz|tar|7z|rar|docx?|odt|pptx?|ics|exe|msi|dmg|pkg|deb|rpm|apk)$/i;
  const heading = (root) => root.querySelector('h1, h2, h3, h4, h5, h6, legend, caption');

  /** The named part of the page around it. */
  function within(el, name) {
    for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
      const row = at.localName === 'tr' ? at.cells[0]?.innerText : '';
      const text = tidy(
        byIds(at, 'aria-labelledby') ||
          at.getAttribute('aria-label') ||
          row ||
          heading(at)?.innerText,
      );
      if (text !== '' && text !== name && text.length <= 100) return text;
    }
    return null;
  }

  /** What a list of choices or a date says now. Other texts stay in the page. */
  function holds(el) {
    if (el.localName === 'select') return tidy(el.selectedOptions[0]?.text);
    const dated =
      el.localName === 'input' &&
      (DATES.test(el.type) || (/^(text|)$/.test(el.type) && isDate(el.value)));
    return dated ? el.value : null;
  }

  /** What the core needs to know about a thing. */
  function facts(el) {
    const name = nameOf(el);
    const secret = isSecret(el);
    const link = el.localName === 'a' || el.localName === 'area';
    const raw = tidy(el.getAttribute('href'));
    const href = link && raw !== '' && !raw.startsWith('#') ? String(el.href) : '';
    const sender =
      (el.localName === 'button' && el.type === 'submit') ||
      (el.localName === 'input' && /^(submit|image)$/.test(el.type));
    const other = ['data-method', 'data-turbo-method', 'data-http-method']
      .map((attribute) => tidy(el.getAttribute(attribute)).toLowerCase())
      .find((method) => method !== '' && method !== 'get');
    const sends =
      other !== undefined || el.matches('[hx-post],[hx-put],[hx-patch],[hx-delete]')
        ? 'post'
        : sender && el.form
          ? posts(el.form, el)
            ? 'post'
            : 'get'
          : '';
    const role = tidy(el.getAttribute('role')).split(' ')[0] ?? '';
    const pressed = el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed');
    const box = el.localName === 'input' && /^(checkbox|radio)$/.test(el.type);
    const says = [
      isField(el) ? '' : tidy(el.innerText),
      tidy(el.getAttribute('aria-label')),
      tidy(el.getAttribute('title')),
      pictures(el),
    ].filter((text) => text !== '' && text !== name && text.length <= 200);
    return {
      tag: kindOf(el),
      role,
      name: cut(name, 400),
      page: href === '' ? null : cleanPage(href),
      within: within(el, name),
      says: says.join(' · '),
      href,
      sends,
      secret,
      file: el.localName === 'input' && el.type === 'file',
      download:
        el.hasAttribute('download') ||
        (href !== '' && FILES.test((cleanPage(href) ?? '').toLowerCase())),
      disabled:
        el.disabled === true ||
        el.getAttribute('aria-disabled') === 'true' ||
        el.closest('fieldset:disabled, li.disabled, .page-item.disabled') !== null ||
        el.classList.contains('disabled'),
      on: box ? el.checked : pressed === null ? null : pressed === 'true',
      holds: secret ? null : holds(el),
      next: /\bnext\b/i.test(el.getAttribute('rel') ?? ''),
      this: false,
    };
  }

  const PRESSED =
    'a[href], area[href], button, select, summary, input:not([type=hidden]), [role=button], [role=link], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=switch], [role=checkbox], [role=radio], [role=treeitem], [onclick]';

  /** What was meant with a press on `el`. */
  function pressable(el) {
    const label = el.closest('label');
    if (label?.control) return label.control;
    const own = el.closest(PRESSED);
    if (own) return own;
    // Nothing says that it can be pressed, except the hand above it.
    let hand = null;
    for (let at = el; at && at !== document.body; at = at.parentElement)
      if (getComputedStyle(at).cursor === 'pointer') hand = at;
    return hand;
  }

  const MAX_THINGS = 5000;
  const TOO_LONG = {};

  /** The things of one kind that can be pressed, or all of them. */
  function things({ tag, name }) {
    const kind = (tag ?? '').split(':')[0];
    const usual = all(PRESSED).filter((el) => kind === '' || kindOf(el) === tag);
    const rest =
      kind === ''
        ? []
        : all(kind).filter(
            (el) =>
              kindOf(el) === tag &&
              !el.matches(PRESSED) &&
              getComputedStyle(el).cursor === 'pointer' &&
              getComputedStyle(el.parentElement ?? el).cursor !== 'pointer',
          );
    const both = [...usual, ...rest];
    let seen = both.filter(isShown);
    // The links of a menu that opens under the mouse are there all the time.
    if (tag === 'a' && !seen.some((el) => nameOf(el) === name))
      seen = seen.concat(both.filter((el) => !isShown(el) && nameOf(el) === name));
    // The one that is looked for could be among those that are left out.
    if (seen.length > MAX_THINGS && kind !== '') throw TOO_LONG;
    found = seen.slice(0, MAX_THINGS).map((el) => ({ el, facts: facts(el) }));
    for (const thing of found) thing.facts.this = thing.el === chosen;
    return found.map((thing) => thing.facts);
  }

  // -- Pressing --------------------------------------------------------------------

  function tell(el, names) {
    for (const name of names) el.dispatchEvent(new Event(name, { bubbles: true }));
  }

  function press(el) {
    const place = el.getBoundingClientRect();
    const at = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      clientX: place.x + place.width / 2,
      clientY: place.y + place.height / 2,
    };
    // Some menus open before the button is up again.
    el.dispatchEvent(
      new PointerEvent('pointerdown', { ...at, buttons: 1, isPrimary: true }),
    );
    el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    if (el.isConnected) el.click();
  }

  /** Do it with a thing of the last `things`. Says `gone` when it changed. */
  function act({ at, act: what }) {
    const thing = found[at];
    if (!thing?.el.isConnected) return 'gone';
    const { el, facts: before } = thing;
    const current = facts(el);
    if (current.name !== before.name || current.href !== before.href) return 'gone';
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    watched = { changes, text: readable(), until: now() + 10_000 };
    pressing = true;
    try {
      if (what.type === 'press') press(el);
      else if (what.type === 'choose') {
        const texts = [...el.options].map((option) => tidy(option.text));
        const place = texts.indexOf(tidy(what.text));
        if (place < 0 || texts.lastIndexOf(tidy(what.text)) !== place) return 'choice';
        setChoice.call(el, place);
        tell(el, ['input', 'change']);
      } else if (what.type === 'date') {
        setText.call(el, what.value);
        tell(el, ['input', 'change']);
        el.blur();
      } else if (current.on !== what.on) press(el);
    } finally {
      pressing = false;
    }
    return 'done';
  }

  // -- Lists -----------------------------------------------------------------------

  const MAX_CELL = 2000;
  const MAX_TEXT = 6_000_000;

  function cellText(cell) {
    const text = tidy(cell.innerText);
    if (text !== '') return cut(text, MAX_CELL);
    const box = cell.querySelector('input[type=checkbox], [aria-checked]');
    if (box)
      return (box.checked ?? box.getAttribute('aria-checked') === 'true') ? 'yes' : 'no';
    const field = cell.querySelector(
      'select, input:not([type=hidden]):not([type=password])',
    );
    if (field) return tidy(field.selectedOptions?.[0]?.text ?? field.value);
    return cut(pictures(cell) || tidy(cell.querySelector('[title]')?.title), MAX_CELL);
  }

  /** The heading above it. */
  function titleOf(el) {
    const own =
      byIds(el, 'aria-labelledby') ||
      tidy(el.getAttribute('aria-label')) ||
      tidy(el.querySelector(':scope > caption')?.innerText);
    if (own !== '') return cut(own, 200);
    for (let at = el; at && at !== document.body; at = at.parentElement)
      for (let before = at.previousElementSibling; before;) {
        const title = /^h[1-6]$/.test(before.localName)
          ? before
          : [...before.querySelectorAll('h1, h2, h3, h4, h5, h6')].pop();
        if (title && isShown(title)) return cut(tidy(title.innerText), 200);
        before = before.previousElementSibling;
      }
    return '';
  }

  const near = (el, selector, owner) =>
    [...el.querySelectorAll(selector)].filter((part) => part.closest(owner) === el);

  function readTable(el, most) {
    const real = el.localName === 'table';
    const owner = real ? 'table' : '[role=table], [role=grid], [role=treegrid]';
    const rows = real ? near(el, 'tr', owner) : near(el, '[role=row]', owner);
    const cellsOf = (row) =>
      real
        ? [...row.cells]
        : [
            ...row.querySelectorAll(
              '[role=cell], [role=gridcell], [role=columnheader], [role=rowheader]',
            ),
          ].filter((cell) => cell.closest('[role=row]') === row);
    const isHead = (cell) =>
      real ? cell.localName === 'th' : cell.getAttribute('role') === 'columnheader';
    const wide = (cell) => Math.max(1, Number(cell.colSpan ?? 1) || 1);
    // What a filter hides is no part of the list. A row can have no box of its
    // own, and its cells do.
    const all = rows
      .map((row) => ({ row, cells: cellsOf(row) }))
      .filter(
        ({ row, cells }) => cells.length > 0 && (isShown(row) || cells.some(isShown)),
      );
    const inHead = ({ row, cells }) =>
      row.parentElement?.localName === 'thead' || cells.every(isHead);
    let split = 0;
    while (split < all.length && inHead(all[split])) split += 1;
    // One row under the other: the lowest one names single columns.
    const head = all.slice(0, split).pop();
    const headers = [];
    const hidden = new Set();
    if (head)
      for (const cell of head.cells) {
        if (!cell.checkVisibility || isShown(cell) || !isShown(el))
          for (let i = 0; i < wide(cell); i += 1) headers.push(cellText(cell));
        else
          for (let i = 0; i < wide(cell); i += 1)
            hidden.add(headers.length + hidden.size);
      }
    const body = all
      .slice(split)
      .filter(({ row }) => row.parentElement?.localName !== 'tfoot' && !isFilter(row));
    const read = body.slice(0, most).map(({ cells }) => {
      // A cell over several columns is a note or a sum, not a row of the list.
      if (cells.some((cell) => wide(cell) > 1)) return [cellText(cells[0])];
      return cells.filter((_, at) => !hidden.has(at)).map(cellText);
    });
    const said = Number(el.getAttribute('aria-rowcount') ?? 0) - split;
    return { headers, rows: read, total: Math.max(body.length, said) };
  }
  /** A row of fields to filter by. */
  const isFilter = (row) =>
    row.querySelector('input:not([type=checkbox]):not([type=radio]), select') !== null &&
    tidy(row.innerText).length < 3;

  const INLINE = /^(a|abbr|b|bdi|em|i|mark|small|span|strong|sub|sup|time|u|wbr|br)$/;
  const wordOf = (el) => {
    const first = el.classList[0] ?? '';
    return /^[a-z][a-z]*([-_][a-z]+)*$/i.test(first) && first.length <= 30
      ? `.${first}`
      : '';
  };
  /** The texts of a block, each with its place in the block. */
  function partsOf(card) {
    const parts = new Map();
    const visit = (el, path) => {
      if (!isShown(el) || /^(script|style|svg|button)$/.test(el.localName)) return;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && tidy(n.data) !== '');
      const here = `${path}>${el.localName}`;
      const plain =
        own && [...el.children].every((child) => INLINE.test(child.localName));
      if (plain) {
        const text = cut(tidy(el.innerText), MAX_CELL);
        let key = here + wordOf(el);
        for (let n = 2; parts.has(key); n += 1)
          key = `${here}${wordOf(el)} #${String(n)}`;
        if (text !== '') parts.set(key, text);
      } else for (const child of el.children) visit(child, here);
    };
    for (const child of card.children) visit(child, card.localName);
    if (parts.size === 0 && tidy(card.innerText) !== '')
      parts.set(`${card.localName}>text`, cut(tidy(card.innerText), MAX_CELL));
    return parts;
  }
  const shapeOf = (box, card) => `${box.localName}>${card.localName}${wordOf(card)}`;

  /** The children of one kind, when they could be a list. */
  function cardsIn(box, wanted) {
    if (/^(table|thead|tbody|tr|select|head|svg|nav|form)$/.test(box.localName))
      return null;
    const groups = new Map();
    for (const child of box.children) {
      const shape = shapeOf(box, child);
      if (child !== host && isShown(child))
        groups.set(shape, [...(groups.get(shape) ?? []), child]);
    }
    if (wanted !== '') {
      const cards = groups.get(wanted);
      return cards ? { shape: wanted, cards } : null;
    }
    const [best] = [...groups].sort((a, b) => b[1].length - a[1].length);
    if (!best || best[1].length < 2 || tidy(best[1][0].innerText) === '') return null;
    return { shape: best[0], cards: best[1] };
  }
  function readCards({ cards }, most) {
    const read = cards.slice(0, most).map(partsOf);
    const count = new Map();
    for (const parts of read)
      for (const key of parts.keys()) count.set(key, (count.get(key) ?? 0) + 1);
    // Something that only one block has is no column.
    const headers = [...count.keys()].filter((key) => count.get(key) * 4 >= read.length);
    return {
      headers,
      rows: read.map((parts) => headers.map((key) => parts.get(key) ?? '')),
      total: cards.length,
    };
  }

  const TABLES = 'table, [role=table], [role=grid], [role=treegrid]';
  /** A table around another one only arranges the page. */
  const isTable = (el) => el.matches(TABLES) && el.querySelector('table') === null;
  /** The blocks in it, when a person would call it a list. */
  const listIn = (el) => {
    const group = el.childElementCount < 2 ? null : cardsIn(el, '');
    return group && (group.cards.length >= 3 || partsOf(group.cards[0]).size >= 2)
      ? group
      : null;
  };
  /** The list around the mouse. */
  function listAt(el) {
    const table = el.closest(TABLES);
    if (table && isTable(table)) return table;
    for (let at = el.parentElement; at; at = at.parentElement)
      if (listIn(at)?.cards.some((card) => card.contains(el))) return at;
    return null;
  }
  /** Every list that the mouse can point at, for the keyboard. Menus are last. */
  function everyList() {
    const seen = all('*').filter((el) => {
      if (!isShown(el)) return false;
      if (isTable(el)) return true;
      const table = el.closest(TABLES);
      return !(table && isTable(table)) && listIn(el) !== null;
    });
    const inMenu = (el) => el.closest('nav, [role=navigation]') !== null;
    return [...seen.filter((el) => !inMenu(el)), ...seen.filter(inMenu)];
  }

  /** All lists of the page, or those that look like the wanted one. */
  function readLists({ kind, shape, most }) {
    lists =
      kind === 'cards' ? [] : all(TABLES).filter((el) => isShown(el) && isTable(el));
    const answers = lists.map((el) => ({
      kind: 'table',
      name: titleOf(el),
      shape: '',
      ...readTable(el, most),
      this: el === chosen,
    }));
    const ownShape = shape || (chosen && !isTable(chosen) ? listIn(chosen)?.shape : '');
    // A shape starts with the name of the element that holds the blocks.
    const [holder] = (ownShape ?? '').split('>');
    if (ownShape && kind !== 'table')
      for (const el of all('*').filter((box) => box.localName === holder)) {
        const group = cardsIn(el, ownShape);
        if (group)
          answers.push({
            kind: 'cards',
            name: titleOf(el),
            shape: ownShape,
            ...readCards(group, most),
            this: el === chosen,
          });
      }
    return answers.length > 200 ? answers.filter((list) => list.this) : answers;
  }

  // -- What a person does --------------------------------------------------------

  const say = (event) => {
    if (events.length < 50) events.push(event);
  };
  const stop = (event, all = true) => {
    event.stopImmediatePropagation();
    if (all) event.preventDefault();
  };
  const ours = (event) => event.composedPath().includes(host);
  const target = (event) => {
    const [first] = event.composedPath();
    return first instanceof Element ? first : event.target;
  };
  /** What a field held before the person changed it. */
  const before = new WeakMap();
  const touched = new WeakSet();
  const valueOf = (el) => (el.localName === 'select' ? el.selectedIndex : el.value);

  function onPress(event) {
    if (pressing || !event.isTrusted || mode === 'browse' || ours(event)) return;
    const el = target(event);
    if (mode === 'list') {
      stop(event);
      if (event.type !== 'click') return;
      mark(listAt(el) ?? marked);
      pickList();
      return;
    }
    const thing = mode === 'show' || mode === 'next' ? pressable(el) : null;
    if (event.type === 'mousedown') leaveField(el);
    if (
      mode === 'show' &&
      thing &&
      isField(thing) &&
      !/^(checkbox|radio|file)$/.test(thing.type)
    ) {
      // The field opens and takes what is typed. The website hears it later.
      stop(event, false);
      return;
    }
    if (event.type !== 'click') return stop(event);
    const data = thing ? facts(thing) : null;
    stop(event);
    if (!thing || !data) return;
    chosen = thing;
    const isBox = thing.localName === 'input' && /^(checkbox|radio)$/.test(thing.type);
    // At this moment the box already shows what it will be. A button that stays
    // pressed does not.
    const on = isBox
      ? event.target === thing
        ? thing.checked
        : !thing.checked
      : !data.on || /radio$/.test(data.role);
    say({
      type: 'press',
      thing: { ...data, this: true },
      act: data.on !== null && mode === 'show' ? { type: 'turn', on } : { type: 'press' },
    });
  }

  /** What was typed counts when the person goes on, as in every browser. */
  function leaveField(next) {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    if (at && at !== next && isField(at)) at.blur();
  }

  const waiting = new WeakMap();
  function onField(event) {
    if (pressing || !event.isTrusted || mode === 'browse' || ours(event)) return;
    const el = target(event);
    if (event.type === 'focusin') {
      // A calendar of the system takes the focus and gives it back.
      if (isField(el) && !touched.has(el)) before.set(el, valueOf(el));
      return;
    }
    event.stopImmediatePropagation();
    if (event.type !== 'beforeinput') touched.add(el);
    if (event.type !== 'change' || mode !== 'show' || !isField(el)) return;
    if (/^(checkbox|radio|file)$/.test(el.type)) return;
    // A date changes with every digit that is typed.
    clearTimeout(waiting.get(el));
    waiting.set(
      el,
      setTimeout(() => filled(el), DATES.test(el.type) ? 1200 : 0),
    );
  }
  function filled(el) {
    touched.delete(el);
    const data = facts(el);
    const text = el.localName === 'select' ? '' : el.value;
    const old = before.get(el);
    if (el.localName !== 'select' && valueOf(el) === old) return;
    chosen = el;
    if (data.secret || el.localName === 'textarea') say({ type: 'typed' });
    else if (el.localName === 'select')
      say({
        type: 'press',
        thing: { ...data, this: true },
        act: { type: 'choose', text: tidy(el.selectedOptions[0]?.text) },
      });
    else if (DATES.test(el.type) || isDate(text))
      say({
        type: 'press',
        thing: { ...data, this: true },
        act: { type: 'date', value: text },
      });
    else say({ type: 'typed' });
    // The app does it again, in the same way as when it repeats it.
    if (old === undefined) return;
    if (el.localName === 'select') setChoice.call(el, old);
    else setText.call(el, old);
  }

  function onKey(event) {
    if (pressing || !event.isTrusted || mode === 'browse' || ours(event)) return;
    if (mode === 'list') {
      const step = { Tab: 1, ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[
        event.key
      ];
      if (event.key === 'Enter' || event.key === ' ') {
        stop(event);
        if (event.type === 'keydown') {
          if (marked) pickList();
          else moveMark(1);
        }
      } else if (step !== undefined) {
        stop(event);
        if (event.type === 'keydown') moveMark(event.shiftKey ? -step : step);
      }
      return;
    }
    // Typing and moving on work. Shortcuts of the website do not.
    event.stopImmediatePropagation();
    if (mode === 'still' || mode === 'held') event.preventDefault();
  }

  function onSend(event) {
    if (mode === 'browse' || !(event.target instanceof HTMLFormElement)) return;
    if (!posts(event.target, event.submitter)) return;
    stop(event);
    if (mode === 'held')
      early = () => askForm.call(event.target, event.submitter ?? undefined);
  }

  for (const name of ['click', 'dragover', 'drop', 'paste'])
    window.addEventListener(name, onFile, { capture: true, passive: false });
  for (const name of [
    'pointerdown',
    'mousedown',
    'touchstart',
    'pointerup',
    'mouseup',
    'touchend',
    'click',
    'auxclick',
    'dblclick',
    'contextmenu',
    'dragstart',
  ])
    window.addEventListener(name, onPress, { capture: true, passive: false });
  for (const name of ['input', 'beforeinput', 'change', 'focusin'])
    window.addEventListener(name, onField, true);
  for (const name of ['keydown', 'keypress', 'keyup'])
    window.addEventListener(name, onKey, true);
  window.addEventListener('submit', onSend, true);
  window.addEventListener(
    'mousemove',
    (event) => {
      if (ours(event)) return;
      const el = target(event);
      if (mode === 'list') mark(listAt(el));
      else if (mode === 'next' || mode === 'show') mark(pressable(el));
    },
    true,
  );
  window.addEventListener(
    'beforeunload',
    (event) => {
      leaving = now();
      // "Leave this page?" would wait for a person.
      if (mode !== 'browse') event.stopImmediatePropagation();
    },
    true,
  );
  window.addEventListener('pageshow', () => {
    leaving = 0;
  });

  // -- The bar and the frame -------------------------------------------------------

  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'closed' });
  const bar = document.createElement('div');
  const words = document.createElement('p');
  const button = document.createElement('button');
  const answers = document.createElement('div');
  const yes = document.createElement('button');
  const no = document.createElement('button');
  const frame = document.createElement('div');
  // It takes room below the page, or the bar would cover what is at the very end.
  host.style.cssText =
    'all: initial !important; display: block !important; height: 72px !important';
  bar.style.cssText =
    'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;display:flex;gap:16px;align-items:center;justify-content:center;flex-wrap:wrap;padding:10px 16px;background:#17212b;color:#fff;font:15px/1.4 system-ui,sans-serif;box-shadow:0 -2px 12px rgba(0,0,0,.35)';
  words.style.cssText = 'margin:0;max-width:60em';
  const shape =
    'font:600 15px system-ui,sans-serif;padding:8px 16px;border:2px solid #fff;border-radius:8px;cursor:pointer;';
  const full = `${shape}background:#fff;color:#17212b`;
  button.style.cssText = full;
  answers.style.cssText = 'display:none;flex-wrap:wrap;gap:16px;justify-content:center';
  yes.style.cssText = full;
  no.style.cssText = `${shape}background:transparent;color:#fff`;
  frame.style.cssText =
    'position:fixed;z-index:2147483646;pointer-events:none;border:3px solid #1f7ae0;border-radius:4px;background:rgba(31,122,224,.12);box-sizing:border-box;display:none';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Orchevia');
  words.setAttribute('role', 'status');
  button.addEventListener('click', (event) => {
    if (event.isTrusted) say({ type: 'bar' });
  });
  /** The question in the bar, and since when. */
  let question = null;
  let asked = 0;
  for (const [el, answer] of [
    [yes, true],
    [no, false],
  ])
    el.addEventListener('click', (event) => {
      // A press that was meant for what was there before is no answer.
      if (event.isTrusted && question !== null && now() - asked > 700)
        say({ type: 'answer', site: question, yes: answer });
    });
  for (const el of [button, yes, no]) el.type = 'button';
  answers.append(yes, no);
  bar.append(words, answers, button);
  shadow.append(frame, bar);

  function mark(el) {
    marked = el;
    drawMark();
  }
  function drawMark() {
    const seen =
      marked?.isConnected && (mode === 'list' || mode === 'next' || mode === 'show');
    frame.style.display = seen ? 'block' : 'none';
    if (!seen) return;
    const place = marked.getBoundingClientRect();
    frame.style.left = `${String(place.x - 4)}px`;
    frame.style.top = `${String(place.y - 4)}px`;
    frame.style.width = `${String(place.width + 8)}px`;
    frame.style.height = `${String(place.height + 8)}px`;
  }
  window.addEventListener('scroll', drawMark, true);
  window.addEventListener('resize', drawMark);

  function moveMark(step) {
    const seen = everyList();
    if (seen.length === 0) {
      say({ type: 'noList' });
      return;
    }
    const at = seen.indexOf(marked);
    const next = at < 0 ? (step > 0 ? 0 : seen.length - 1) : at + step;
    mark(seen[(next + seen.length) % seen.length]);
    marked.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    words.textContent = `${titleOf(marked) || 'A list without a name'}. Press Enter to choose it, or Tab for the next one.`;
  }
  function pickList() {
    if (!marked) return;
    chosen = marked;
    say({ type: 'list' });
  }

  function draw({ text, label, asks }) {
    const seen = typeof text === 'string' && text !== '';
    if (!seen) {
      host.remove();
      return;
    }
    if (!host.isConnected || host.parentNode !== document.documentElement)
      document.documentElement.append(host);
    if (words.dataset.text !== text) {
      words.dataset.text = text;
      words.textContent = text;
    }
    if ((asks?.site ?? null) !== question) {
      question = asks?.site ?? null;
      asked = now();
      answers.style.display = question === null ? 'none' : 'flex';
    }
    for (const [el, name] of [
      [button, label],
      [yes, asks?.yes],
      [no, asks?.no],
    ]) {
      el.style.display = name ? '' : 'none';
      if (el.textContent !== (name ?? '')) el.textContent = name ?? '';
    }
  }

  // -- How the page is -------------------------------------------------------------

  new MutationObserver((records) => {
    const own = records.every((record) => {
      const nodes = [...record.addedNodes, ...record.removedNodes];
      return nodes.length > 0 && nodes.every((node) => node === host);
    });
    if (own) return;
    changes += 1;
    changed = now();
  }).observe(document, { subtree: true, childList: true, characterData: true });
  document.addEventListener('DOMContentLoaded', () => {
    loaded = now();
    changed = now();
  });

  /** The page is the same, and a person reads something else on it. */
  function notice() {
    if (watched === null) return;
    if (watched.changes !== changes || now() > watched.until) {
      watched = null;
      return;
    }
    const text = readable();
    if (text === watched.text) return;
    watched.text = text;
    views += 1;
    changed = now();
  }

  const isAsking = () =>
    all('input[type=password], input[autocomplete=one-time-code]').some(isShown);

  const pages = (addresses) => [
    ...new Set(addresses.map(cleanPage).filter((page) => page !== null)),
  ];
  /** The title and the first headings, where a website says what is wrong. */
  const titles = () =>
    cut(
      [
        document.title,
        ...all('h1, h2')
          .filter(isShown)
          .slice(0, 5)
          .map((el) => el.innerText),
      ]
        .map(tidy)
        .join(' · '),
      600,
    );

  function look({ mode: wanted, bar: line }) {
    if (wanted !== mode) {
      mode = wanted;
      if (mode !== 'next' && mode !== 'list') mark(null);
      if (mode === 'browse' || mode === 'list') chosen = null;
      if (mode === 'browse') early?.();
      early = null;
    }
    notice();
    draw(line ?? {});
    drawMark();
    const frames = framesIn();
    for (const el of frames) el.style.pointerEvents = mode === 'browse' ? '' : 'none';
    const done =
      document.readyState === 'complete' || (loaded > 0 && now() - loaded > 3000);
    const gone = leaving > 0 && now() - leaving < 4000;
    const news = events;
    events = [];
    return {
      visit,
      address: location.href,
      ready: done && !gone && document.body !== null,
      quiet: Math.max(0, now() - changed),
      changes,
      views,
      signIn: isAsking(),
      frames: pages(frames.map((el) => el.src || el.data)),
      framed: frames.length > 0,
      goes: pages(recent().map(({ page }) => page)),
      leaving: gone,
      says: mode === 'browse' ? titles() : '',
      events: news,
    };
  }

  const does = { __proto__: null, look, things, act, lists: readLists };
  Object.defineProperty(window, '__website', {
    value: (key, name, value) => {
      if (key !== secret || !does[name]) return undefined;
      try {
        const text = stringify({ answer: does[name](value) });
        if (text.length > MAX_TEXT) throw TOO_LONG;
        return text;
      } catch (problem) {
        if (problem === TOO_LONG) return stringify({ tooLong: true });
        return stringify({ problem: String(problem) });
      }
    },
  });
})();
