// Drives the page inside the finished app through the debugging protocol of its web
// view: Chrome's for WebView2 on Windows, WebKit's for a debug build on Linux.
import { writeFileSync } from 'node:fs';

/** Runs inside the page: what a person can read and press. An open dialog covers the rest. */
function look() {
  const page =
    [...document.querySelectorAll('[aria-modal="true"]')].at(-1) ?? document.body;
  const shown = (el) => el.checkVisibility({ visibilityProperty: true });
  const plain = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
  const all =
    'button, a[href], [role="button"], input[type="checkbox"], input[type="radio"]';
  const controls = [...page.querySelectorAll(all)].filter(shown);
  // Two real buttons that touch look like one. Joined groups say so in their class.
  const boxes = [...page.querySelectorAll('.btn')]
    .filter((el) => shown(el) && !el.closest('[class*="segment"], [class*="split"]'))
    .map((el) => ({ el, box: el.getBoundingClientRect() }));
  const touching = boxes.flatMap(({ el, box }, i) =>
    boxes
      .slice(i + 1)
      .filter(({ el: other, box: next }) => {
        if (el.contains(other) || other.contains(el)) return false;
        // A message floats over the page, so its buttons can lie on a card below it.
        if (el.closest('.notice-stack') !== other.closest('.notice-stack')) return false;
        const across = Math.max(next.left - box.right, box.left - next.right);
        const down = Math.max(next.top - box.bottom, box.top - next.bottom);
        return Math.max(across, down) < 2 && Math.min(across, down) < 0;
      })
      .map(({ el: other }) => plain(el.innerText) + ' | ' + plain(other.innerText)),
  );
  return {
    text: plain(page.innerText),
    controls: controls.map((el) => ({
      name: plain(el.getAttribute('aria-label') ?? el.innerText),
      enabled: !el.disabled,
    })),
    touching,
  };
}

/** Runs inside the page: press the first control with this name, or `name, 3 new`. */
function press(name) {
  const page =
    [...document.querySelectorAll('[aria-modal="true"]')].at(-1) ?? document.body;
  // Systems put different spaces between the lines of a button.
  const plain = (text) => (text ?? '').replace(/\s+/g, '');
  const all =
    'button, a[href], [role="button"], input[type="checkbox"], input[type="radio"]';
  const found = [...page.querySelectorAll(all)].find((el) => {
    const own = plain(el.getAttribute('aria-label') ?? el.innerText);
    return (
      (own === plain(name) || own.startsWith(plain(name) + ',')) &&
      !el.disabled &&
      el.checkVisibility({ visibilityProperty: true })
    );
  });
  found?.click();
  return found !== undefined;
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.addEventListener('open', () => resolve(socket));
    socket.addEventListener('error', () => reject(new Error('No connection to ' + url)));
  });
}

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what, seconds, check) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      const answer = await check();
      if (answer) return answer;
    } catch (error) {
      last = error;
    }
    await pause(300);
  }
  throw new Error(
    `Not within ${seconds} seconds: ${what}${last ? ` (${last.message})` : ''}`,
  );
}

/** The shared half of both protocols. `wrap` packs a command for the page. */
function driver(socket, { wrap = (message) => message, unwrap = (message) => message }) {
  let last = 0;
  const waiting = new Map();
  const problems = [];
  socket.addEventListener('message', ({ data }) => {
    const message = unwrap(JSON.parse(data));
    if (!message) return;
    if (message.id !== undefined && waiting.has(message.id)) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
      return;
    }
    const { method, params } = message;
    if (method === 'Runtime.exceptionThrown')
      problems.push(
        params.exceptionDetails.exception?.description ?? params.exceptionDetails.text,
      );
    if (method === 'Log.entryAdded' && params.entry.level === 'error')
      problems.push(params.entry.text);
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error')
      problems.push(params.args.map((arg) => arg.value ?? arg.description).join(' '));
    // WebKit reports the console and errors alike.
    if (method === 'Console.messageAdded' && params.message.level === 'error')
      problems.push(params.message.text);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++last;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify(wrap({ id, method, params })));
      setTimeout(() => {
        if (waiting.delete(id)) reject(new Error('No answer to ' + method));
      }, 15_000).unref();
    });
  const run = async (action, ...args) => {
    const expression = `(${String(action)})(${args.map((arg) => JSON.stringify(arg)).join(',')})`;
    const answer = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (answer.exceptionDetails ?? answer.wasThrown)
      throw new Error(answer.result?.description ?? 'The page refused a check');
    return answer.result.value;
  };
  return {
    send,
    run,
    problems,
    look: () => run(look),
    press: (name) => run(press, name),
  };
}

/** WebView2 with --remote-debugging-port. */
export async function chromium(port) {
  const page = await until('the page of the app', 60, async () => {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    return pages.find((it) => it.type === 'page');
  });
  const socket = await connect(page.webSocketDebuggerUrl);
  const it = driver(socket, {});
  for (const domain of ['Runtime', 'Log', 'Page']) await it.send(domain + '.enable');
  return {
    ...it,
    shot: async (file) => {
      const { data } = await it.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(file, Buffer.from(data, 'base64'));
    },
    close: () => socket.close(),
  };
}

/**
 * WebKitGTK with WEBKIT_INSPECTOR_HTTP_SERVER, which needs a debug build. With more
 * than one window, `address` says how the address of the wanted page starts.
 */
export async function webkit(port, address = '') {
  const path = await until('the page of the app', 60, async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    return list
      .split('<tr')
      .filter((row) => row.includes(`>${address}`))
      .map((row) => /socket\/\d+\/\d+\/WebPage/.exec(row)?.[0])
      .find((found) => found);
  });
  const socket = await connect(`ws://127.0.0.1:${port}/${path}`);
  let target;
  let outer = 1_000_000;
  const it = driver(socket, {
    wrap: (message) => ({
      id: ++outer,
      method: 'Target.sendMessageToTarget',
      params: { targetId: target, message: JSON.stringify(message) },
    }),
    unwrap: ({ method, params }) => {
      if (method === 'Target.targetCreated' && params.targetInfo.type === 'page')
        target = params.targetInfo.targetId;
      return method === 'Target.dispatchMessageFromTarget'
        ? JSON.parse(params.message)
        : null;
    },
  });
  await until('the page target', 15, () => target);
  for (const domain of ['Runtime', 'Console', 'Page']) await it.send(domain + '.enable');
  return {
    ...it,
    shot: async (file) => {
      const [width, height] = await it.run(() => [innerWidth, innerHeight]);
      const { dataURL } = await it.send('Page.snapshotRect', {
        x: 0,
        y: 0,
        width,
        height,
        coordinateSystem: 'Viewport',
      });
      writeFileSync(file, Buffer.from(dataURL.split(',')[1], 'base64'));
    },
    close: () => socket.close(),
  };
}
