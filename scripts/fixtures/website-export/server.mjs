// A made-up shop to show and repeat a website export with. Nothing here is real, and
// it listens only on this computer.
//
//   node scripts/fixtures/website-export/server.mjs [port]
//
// 127.0.0.1 is the shop, localhost on the same port is another website that signs people
// in. The tests change the shop with `site.set({ version: 2 })`, or with a request to the
// second port: GET http://127.0.0.1:<port + 1>/set?version=2.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

/** The only account of the shop. It exists nowhere else. */
export const ACCOUNT = { user: 'test-person', password: 'made-up-for-tests' };

const DAY = 86_400_000;
const CUSTOMERS = ['Ada Moss', 'Ben Okoro', 'Cleo Ruiz', 'Dan Huber', 'Eva Lind'];
const CITIES = ['Ghent', 'Lyon', 'Graz', 'Leeds', 'Turku'];
const ORDERS = Array.from({ length: 23 }, (_, i) => ({
  number: 1001 + i,
  // One customer tries to be a formula.
  customer: i === 3 ? '=HYPERLINK("http://bad.example")' : CUSTOMERS[i % 5],
  date: new Date(Date.UTC(2026, 10, 2) + i * DAY).toISOString().slice(0, 10),
  amount: `€ ${(12.5 + i * 7.25).toFixed(2)}`,
  status: i % 3 === 0 ? 'Open' : 'Paid',
}));
const PER_PAGE = 10;

const html = (text) =>
  String(text).replace(/[&<>"]/g, (c) => `&#${String(c.codePointAt(0))};`);

const page = (title, body) => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><title>${title}</title>
<style>body{font:16px sans-serif;margin:24px}table{border-collapse:collapse;margin:12px 0}
td,th{border:1px solid #bbb;padding:6px 10px;text-align:left}nav a{margin-right:16px}
.card{border:1px solid #bbb;padding:12px;margin:8px;display:inline-block;width:180px}
form{display:inline}</style></head><body>
<nav><a href="/">Home</a><a href="/orders">Orders</a><a href="/customers">Customers</a>
<a href="/stock">Stock</a><a href="/news">News</a></nav>
<h1>${title}</h1>${body}</body></html>`;

/** Changes to the list, by version. 1 is the one that is shown. */
function table(rows, version, caption) {
  let columns = [
    ['Order', (o) => `<a href="/orders/${String(o.number)}">${String(o.number)}</a>`],
    ['Customer', (o) => html(o.customer)],
    ['Date', (o) => o.date],
    [version === 2 ? 'Total' : 'Amount', (o) => o.amount],
    ['Status', (o) => o.status],
  ];
  // The same names, but the dates and the amounts changed places.
  if (version === 3)
    columns = columns.map(([name, cell]) =>
      name === 'Date'
        ? [name, (o) => o.amount]
        : name === 'Amount'
          ? [name, (o) => o.date]
          : [name, cell],
    );
  // Whole columns in another order.
  if (version === 4) columns = [...columns.slice(2), ...columns.slice(0, 2)];
  // One column more.
  if (version === 5) columns.splice(1, 0, ['Channel', () => 'Web']);
  const act = (o) =>
    `<td><form method="post" action="/orders/${String(o.number)}/delete"><button>Delete</button></form></td>`;
  return `<table><caption>${caption}</caption><thead><tr>${columns
    .map(([name]) => `<th>${name}</th>`)
    .join('')}<th></th></tr></thead><tbody>${rows
    .map(
      (o) =>
        `<tr>${columns.map(([, cell]) => `<td>${cell(o)}</td>`).join('')}${act(o)}</tr>`,
    )
    .join('')}</tbody></table>`;
}

function orders(url, { version, twoTables, repeatNext, slow, lazy }) {
  const status = url.searchParams.get('status') ?? 'all';
  const from = url.searchParams.get('from') ?? '';
  const at = Math.max(1, Number(url.searchParams.get('page') ?? 1));
  const all = ORDERS.filter(
    (o) => (status === 'all' || o.status.toLowerCase() === status) && o.date >= from,
  );
  const shown = all.slice((at - 1) * PER_PAGE, at * PER_PAGE);
  const link = (number) => {
    const next = new URLSearchParams(url.searchParams);
    next.set('page', String(number));
    return `/orders?${html(next.toString())}`;
  };
  const more = at * PER_PAGE < all.length;
  const option = (value, text) =>
    `<option value="${value}"${value === status ? ' selected' : ''}>${text}</option>`;
  const list =
    table(shown, version, 'Orders') + (twoTables ? table(shown, version, 'Orders') : '');
  return page(
    'Orders',
    `<script>function only(name, value) {
const to = new URL(location.href);
to.searchParams.set(name, value);
to.searchParams.delete('page');
location.href = to;
}</script>
<label>Status <select name="status" onchange="only('status', this.value)">
${option('all', 'All')}${option('open', 'Open')}${option('paid', 'Paid')}</select></label>
<label>From <input type="date" name="from" value="${html(from)}" onchange="only('from', this.value)"></label>
<input type="search" name="q" placeholder="Search">
${lazy ? `<div id="list">Loading…</div><script>new IntersectionObserver((seen) => { if (seen.some((one) => one.isIntersecting)) requestAnimationFrame(() => { document.getElementById('list').innerHTML = ${JSON.stringify(list)} }) }).observe(document.getElementById('list'))</script>` : slow ? `<div id="list">Loading…</div><script>setTimeout(()=>{document.getElementById('list').innerHTML=${JSON.stringify(list)}},1200)</script>` : list}
${more ? `<a rel="next" href="${repeatNext ? link(at) : link(at + 1)}">Next</a>` : ''}
<iframe src="http://localhost:${url.port}/advert" width="200" height="60" title="Advert"></iframe>
<p><a href="http://localhost:${url.port}/elsewhere">Another website</a>
<a href="/orders.csv" download>Download</a>
<a href="/orders" target="_blank">New window</a>
<button type="button" onclick="document.title='asked '+confirm('Really?')">Ask</button>
<input type="file" aria-label="Upload"></p>`,
  );
}

const customers = () =>
  page(
    'Customers',
    `<div class="cards">${CUSTOMERS.map(
      (name, i) =>
        `<div class="card"><h2>${name}</h2><p class="city">${CITIES[i] ?? ''}</p><span class="spent">€ ${String(100 + i * 11)}.00</span></div>`,
    ).join('')}</div>`,
  );

const PARTS = Array.from({ length: 8 }, (_, i) => ({
  name: `Part ${String(i + 1)}`,
  shelf: i % 2 === 0 ? 'A' : 'B',
  left: i % 3 === 0 ? 0 : i * 4,
}));

/** Two tables with the same columns. The shelf waits for its button, and "Only missing"
 * hides rows without asking the website for anything. */
function stock(url, { newColumn, deafFilter }) {
  const shelf = url.searchParams.get('shelf') ?? 'all';
  const rows = PARTS.filter((part) => shelf === 'all' || part.shelf === shelf);
  const parts = (caption, of, more) =>
    `<table><caption>${caption}</caption><thead><tr><th>Part</th><th>Shelf</th><th>Left</th>${more ? '<th>Weight</th>' : ''}</tr></thead><tbody>${of
      .map(
        (part) =>
          `<tr data-left="${String(part.left)}"><td>${part.name}</td><td>${part.shelf}</td><td>${String(part.left)}</td>${more ? '<td>2 kg</td>' : ''}</tr>`,
      )
      .join('')}</tbody></table>`;
  const option = (value, text) =>
    `<option value="${value}"${value === shelf ? ' selected' : ''}>${text}</option>`;
  return page(
    'Stock',
    `<form action="/stock"><label>Shelf <select name="shelf">${option('all', 'All')}${option('A', 'Shelf A')}${option('B', 'Shelf B')}</select></label>
<button>Apply</button></form>
<button type="button" id="missing">Only missing</button>
<script>document.getElementById('missing').onclick = () => {
if (${String(deafFilter)}) return;
for (const row of document.querySelectorAll('[data-left]')) row.hidden = row.dataset.left !== '0';
}</script>
${parts('In the shop', rows, newColumn)}${parts('Coming soon', PARTS.slice(0, 2), false)}`,
  );
}

const news = () =>
  page(
    'News',
    `<article>${['Open on Sunday', 'New parts', 'A longer day']
      .map((text) => `<p class="item">${text}</p>`)
      .join('')}</article>`,
  );

const signIn = (action, problem = '') =>
  page(
    'Sign in',
    `<p>${problem}</p><form method="post" action="${action}">
<label>User <input name="user" autocomplete="username"></label>
<label>Password <input type="password" name="password" autocomplete="current-password"></label>
<button>Sign in</button></form>
<p><input type="file" aria-label="Photo">
<button type="button" onclick="const field = document.createElement('input'); field.type = 'file'; field.click()">Attach</button></p>
<iframe src="/attach" width="300" height="60" title="Attach"></iframe>`,
  );

const body = async (request) => {
  let text = '';
  for await (const part of request) text += part;
  return new URLSearchParams(text);
};

export async function startSite(port = 0) {
  const state = {
    version: 1,
    twoTables: false,
    repeatNext: false,
    slow: false,
    /** The list comes only when somebody can see it. */
    lazy: false,
    /** One of the two tables of the stock gets a column more. */
    newColumn: false,
    /** "Only missing" does nothing any more. */
    deafFilter: false,
    /** Signs people in on the other website first. */
    elsewhere: false,
  };
  let sessions = new Set();
  const tickets = new Set();
  /** Everything that was asked for: method, website and address. */
  const requests = [];

  const answer = async (request, response) => {
    const host = request.headers.host ?? '';
    const url = new URL(request.url ?? '/', `http://${host}`);
    requests.push({
      method: request.method,
      host: url.hostname,
      path: url.pathname + url.search,
    });
    const send = (status, text, headers = {}) => {
      response.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        ...headers,
      });
      response.end(text);
    };
    const go = (to, headers = {}) => send(303, '', { location: to, ...headers });
    const shop = `http://127.0.0.1:${url.port}`;

    if (url.hostname === 'localhost') {
      if (url.pathname === '/advert') return send(200, '<p>An advert</p>');
      if (url.pathname === '/sign-in' && request.method === 'POST') {
        const given = await body(request);
        if (
          given.get('user') !== ACCOUNT.user ||
          given.get('password') !== ACCOUNT.password
        )
          return send(200, signIn('/sign-in', 'Wrong user or password.'));
        const ticket = randomUUID();
        tickets.add(ticket);
        return go(`${shop}/back?ticket=${ticket}`);
      }
      if (url.pathname === '/sign-in') return send(200, signIn('/sign-in'));
      return send(200, page('Another website', '<p>Not the shop.</p>'));
    }

    const cookie = /(?:^|; )session=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
    const signedIn = cookie !== undefined && sessions.has(cookie);
    const welcome = () => {
      const id = randomUUID();
      sessions.add(id);
      return go('/', { 'set-cookie': `session=${id}; Path=/; HttpOnly; Max-Age=86400` });
    };
    if (url.pathname === '/back' && tickets.delete(url.searchParams.get('ticket') ?? ''))
      return welcome();
    if (url.pathname === '/login' && request.method === 'POST') {
      const given = await body(request);
      if (
        given.get('user') === ACCOUNT.user &&
        given.get('password') === ACCOUNT.password
      )
        return welcome();
      return send(200, signIn('/login', 'Wrong user or password.'));
    }
    if (url.pathname === '/login') return send(200, signIn('/login'));
    if (url.pathname === '/attach')
      return send(
        200,
        '<body style="margin:0"><input type="file" style="width:300px;height:60px">',
      );
    if (url.pathname === '/favicon.ico') return send(404, '');
    if (!signedIn)
      return go(state.elsewhere ? `http://localhost:${url.port}/sign-in` : '/login');
    if (url.pathname === '/')
      return send(
        200,
        page('Home', '<p>Welcome back.</p><button type="button">Menu</button>'),
      );
    if (url.pathname === '/orders') return send(200, orders(url, state));
    if (url.pathname === '/customers') return send(200, customers());
    if (url.pathname === '/stock') return send(200, stock(url, state));
    if (url.pathname === '/news') return send(200, news());
    if (url.pathname === '/orders.csv')
      return send(200, 'a,b\n', {
        'content-type': 'text/csv',
        'content-disposition': 'attachment; filename="orders.csv"',
      });
    const order = ORDERS.find((o) => url.pathname === `/orders/${String(o.number)}`);
    if (order)
      return send(200, page(`Order ${String(order.number)}`, html(order.customer)));
    return send(404, page('Not found', '<p>There is no such page.</p>'));
  };

  const server = createServer((request, response) => {
    answer(request, response).catch(() => response.end());
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  const own = server.address().port;

  const site = {
    port: own,
    address: `http://127.0.0.1:${String(own)}`,
    requests,
    set: (changes) => Object.assign(state, changes),
    /** Everybody is signed out. */
    expire: () => (sessions = new Set()),
    /** Requests that could change something, apart from signing in. Must stay empty. */
    changes: () =>
      requests.filter(
        (r) => r.method !== 'GET' && r.path !== '/login' && r.path !== '/sign-in',
      ),
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  };
  return site;
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const site = await startSite(Number(process.argv[2] ?? 4180));
  const value = (text) => (/^\d+$/.test(text) ? Number(text) : text === 'true');
  createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/set')
      site.set(Object.fromEntries([...url.searchParams].map(([k, v]) => [k, value(v)])));
    if (url.pathname === '/expire') site.expire();
    response.end(JSON.stringify({ changes: site.changes(), requests: site.requests }));
  }).listen(site.port + 1, '127.0.0.1');
  console.log(`The shop: ${site.address} · ${ACCOUNT.user} / ${ACCOUNT.password}`);
}
