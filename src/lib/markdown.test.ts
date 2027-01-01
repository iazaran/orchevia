import { describe, expect, it } from 'vitest';
import { WELCOME_REPLY } from '../test/welcome-reply';
import { addressPieces, isMarkdown, renderMarkdown } from './markdown';

describe('markdown renderer', () => {
  it('detects formatted text and ignores plain logs', () => {
    expect(isMarkdown('## Answer\nSome **bold** text')).toBe(true);
    expect(isMarkdown('`code` and more')).toBe(true);
    expect(isMarkdown('- item one\n- item two')).toBe(true);
    expect(isMarkdown('plain log line\nanother line')).toBe(false);
    expect(isMarkdown('a * b = c')).toBe(false);
  });

  it('renders headings, bold, italic, and code', () => {
    const html = renderMarkdown('## Answer\nThis is **bold** and *italic* with `code`.');
    expect(html).toContain('<h2>Answer</h2>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<code>code</code>');
  });

  it('renders lists and fences', () => {
    const html = renderMarkdown('- a\n- b\n\n```\ncode()\n```');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>a</li>');
    expect(html).toContain('<pre><code>code()</code></pre>');
  });

  it('escapes injected markup', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n**x**');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<strong>x</strong>');
  });

  it('does not treat math as emphasis', () => {
    expect(renderMarkdown('a * b = c')).toContain('a * b = c');
  });
});

it('detects and renders pipe tables with alignment, escapes and code pipes', () => {
  const text = '| Step | Result |\n| :--- | ---: |\n| `a|b` | **ok** \\| done |';
  expect(isMarkdown(text)).toBe(true);
  const html = renderMarkdown(text);
  expect(html).toContain('<table>');
  expect(html).toContain('<th style="text-align:left">Step</th>');
  expect(html).toContain('<td style="text-align:right"><strong>ok</strong> | done</td>');
  expect(html).toContain('<code>a|b</code>');
  expect(renderMarkdown('a | b\n--- | ---\n<script> | x')).toContain('&lt;script&gt;');
});

it('keeps repeated one numbering in one ordered list across blank lines and nests lists', () => {
  const html = renderMarkdown(
    '3. First\n\n1. Second\n   - Child\n     - Grandchild\n\n1. Third\n\nAfter',
  );
  expect(html.match(/<ol/g)).toHaveLength(1);
  expect(html).toContain('<ol start="3">');
  expect(html.match(/<ul>/g)).toHaveLength(2);
  expect(html.indexOf('</ol>')).toBeLessThan(html.indexOf('<p>After</p>'));
});

it('renders safe links while refusing script/data URLs and preserving code literally', () => {
  const html = renderMarkdown(
    '[PR](https://example.com/pr?a=1&b=2) and [bad](javascript:alert) and [bad](data:text/html)\n\n`[literal](https://example.com)`',
  );
  expect(html).toContain('href="https://example.com/pr?a=1&amp;b=2"');
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).not.toContain('href="javascript:');
  expect(html).not.toContain('href="data:');
  expect(html).toContain('<code>[literal](https://example.com)</code>');
  expect(renderMarkdown('[**bold**](https://example.com/"onclick="x)')).not.toContain(
    ' onclick=',
  );
});

it('renders six heading levels, multiline list bodies and adjacent paragraphs safely', () => {
  const html = renderMarkdown(
    '###### Fine print\n- first\n  continued **bold**\n\n  another paragraph\n- second\n\nEnd\n\n```html\n<img src=x onerror=alert(1)>\n```',
  );
  expect(html).toContain('<h6>Fine print</h6>');
  expect(html).toContain('<strong>bold</strong>');
  expect(html).toContain('<p>another paragraph</p>');
  expect(html).toContain('</ul>\n<p>End</p>');
  expect(html).not.toContain('<img');
});

it('keeps a wide table with short rows about as large as its text', () => {
  const columns = 100;
  const wide = '|' + 'a|'.repeat(columns) + '\n|' + '---|'.repeat(columns) + '\n';
  const html = renderMarkdown(wide + '|x|\n'.repeat(500));
  expect(html.match(/<t[dh][ >]/g)?.length).toBe(columns + 1000);
  expect(html).toContain('<td colspan="99"></td>');
});

it('keeps an address with brackets and one with a title whole', () => {
  const wiki = renderMarkdown('See [Rust](https://en.wikipedia.org/wiki/Rust_(film)).');
  expect(wiki).toContain('href="https://en.wikipedia.org/wiki/Rust_(film)"');
  expect(wiki).toMatch(/<\/a>\.<\/p>$/);
  // An address in round brackets does not take the last one with it.
  expect(renderMarkdown('(see [it](https://example.com/a))')).toContain(
    '<a href="https://example.com/a" target="_blank" rel="noopener noreferrer">it</a>)',
  );
  for (const title of ['"The page"', "'The page'"]) {
    const html = renderMarkdown(`[it](https://example.com/a ${title}) and more`);
    expect(html).toContain('href="https://example.com/a"');
    expect(html).toContain('</a> and more');
  }
  expect(renderMarkdown('[it](javascript:alert(1))')).not.toContain('<a');
  expect(isMarkdown('[Rust](https://en.wikipedia.org/wiki/Rust_(film))')).toBe(true);
});

it('reads long logs without waiting', () => {
  const logs = {
    'progress in one line': '\u001b[32m12%'.repeat(40_000),
    'empty lines': '\n'.repeat(60_000),
    'open brackets': '['.repeat(200_000),
    'half links': '[x]('.repeat(50_000),
    'signs in one line': '>'.repeat(200_000),
    'a sign and spaces': `>${' '.repeat(200_000)}`,
    'empty lines of a quote': `> a\n${'>\n'.repeat(100_000)}`,
  };
  for (const [name, log] of Object.entries(logs)) {
    const from = performance.now();
    expect(isMarkdown(log), name).toBe(false);
    expect(performance.now() - from, name).toBeLessThan(500);
  }
  const from = performance.now();
  renderMarkdown(`- one${'\n'.repeat(60_000)}  two`);
  expect(performance.now() - from).toBeLessThan(1000);
});

it('shows a line of dashes as text instead of thousands of lists', () => {
  const html = renderMarkdown('- '.repeat(3000) + 'end');
  expect(html.match(/<ul>/g)?.length).toBeLessThanOrEqual(20);
  expect(html).toContain('end');
});

/** A link as the renderer writes it. */
const linkTo = (url: string, label = url): string =>
  `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;

describe('bold and italic text around code and links', () => {
  it('shows no stars around the name of a file or a command', () => {
    expect(renderMarkdown('- **`src/app.ts`**: changed the handler')).toContain(
      '<li><strong><code>src/app.ts</code></strong>: changed the handler</li>',
    );
    expect(renderMarkdown('**Fix `npm test` first**')).toBe(
      '<p><strong>Fix <code>npm test</code> first</strong></p>',
    );
    expect(renderMarkdown('*`a`*, ***`b`*** and `c`*(new)*')).toBe(
      '<p><em><code>a</code></em>, <em><strong><code>b</code></strong></em> and <code>c</code><em>(new)</em></p>',
    );
    expect(renderMarkdown('| File |\n| --- |\n| **`a|b.ts`** |')).toContain(
      '<td><strong><code>a|b.ts</code></strong></td>',
    );
    expect(renderMarkdown('This is **bold**, and `*.ts` is a **separate** one.')).toBe(
      '<p>This is <strong>bold</strong>, and <code>*.ts</code> is a <strong>separate</strong> one.</p>',
    );
  });

  it('makes a link in bold text, and of a name in code', () => {
    expect(renderMarkdown('**[PR 12](https://example.com/12)** is open')).toBe(
      `<p><strong>${linkTo('https://example.com/12', 'PR 12')}</strong> is open</p>`,
    );
    expect(renderMarkdown('[`a[0]` and **b**](https://example.com/*x*) *(new)*')).toBe(
      `<p>${linkTo('https://example.com/*x*', '<code>a[0]</code> and <strong>b</strong>')} <em>(new)</em></p>`,
    );
  });

  it('keeps the stars of a multiplication and all of a code part', () => {
    expect(renderMarkdown('`width` * `height` * 2')).toBe(
      '<p><code>width</code> * <code>height</code> * 2</p>',
    );
    expect(renderMarkdown('Size is `rows`*`cols`*`depth` cells.')).toBe(
      '<p>Size is <code>rows</code>*<code>cols</code>*<code>depth</code> cells.</p>',
    );
    for (const formula of [
      '`a`*2*3',
      '`a`*`b`*(`c`+1)',
      '`a`*`b` and `c`*`d`',
      '`a`*b*c',
    ])
      expect(renderMarkdown(formula)).not.toContain('<em>');
    // Two words in italics next to code are no multiplication.
    expect(renderMarkdown('*new*`a` and `b`*(old)*, `c`*`d`*')).toBe(
      '<p><em>new</em><code>a</code> and <code>b</code><em>(old)</em>, <code>c</code><em><code>d</code></em></p>',
    );
    expect(renderMarkdown('`**a**` and `*b*` and `https://example.com`')).toBe(
      '<p><code>**a**</code> and <code>*b*</code> and <code>https://example.com</code></p>',
    );
  });

  it('cannot be told by a reply where code goes', () => {
    const html = renderMarkdown('\u00000\u0000 **\u00001\u0000** `<b>` \u0000');
    expect(html).toBe('<p>0 <strong>1</strong> <code>&lt;b&gt;</code> </p>');
  });
});

describe('plain web addresses', () => {
  const pull = 'https://github.com/example/repo/pull/12';
  it('can be clicked in a list, a table, a heading, a quote and bold text', () => {
    expect(renderMarkdown(`## Result\n- Link: ${pull}`)).toContain(
      `<li>Link: ${linkTo(pull)}</li>`,
    );
    expect(renderMarkdown(`| PR |\n| --- |\n| ${pull} |`)).toContain(
      `<td>${linkTo(pull)}</td>`,
    );
    expect(renderMarkdown(`# ${pull}\n> ${pull}`)).toBe(
      `<h1>${linkTo(pull)}</h1>\n<blockquote>\n<p>${linkTo(pull)}</p>\n</blockquote>`,
    );
    expect(renderMarkdown(`**${pull}**: open, **see ${pull}.** And *${pull}*`)).toBe(
      `<p><strong>${linkTo(pull)}</strong>: open, <strong>see ${linkTo(pull)}.</strong> And <em>${linkTo(pull)}</em></p>`,
    );
    expect(renderMarkdown('**x** HTTP://localhost:5173/?a=1&b=2')).toContain(
      linkTo('HTTP://localhost:5173/?a=1&amp;b=2'),
    );
  });

  it('leaves out what belongs to the sentence, and the angle brackets', () => {
    for (const [before, after] of [
      ['', '.'],
      ['(', '),'],
      ['[', ']'],
      ['“', '”!'],
      ['', '?'],
    ] as const)
      expect(renderMarkdown(`See ${before}${pull}${after}`)).toBe(
        `<p>See ${before}${linkTo(pull)}${after}</p>`,
      );
    expect(renderMarkdown(`See <${pull}>.`)).toBe(`<p>See ${linkTo(pull)}.</p>`);
    const wiki = 'https://en.wikipedia.org/wiki/Rust_(film)';
    expect(renderMarkdown(`(see ${wiki})`)).toBe(`<p>(see ${linkTo(wiki)})</p>`);
    expect(addressPieces(`see ${wiki}).`)).toEqual(['see ', wiki, ').']);
  });

  it('is one link, also with the address as its text', () => {
    expect(renderMarkdown(`[${pull}](${pull})`)).toBe(`<p>${linkTo(pull)}</p>`);
    expect(renderMarkdown(`[${pull}/files](${pull})`)).toBe(
      `<p>${linkTo(pull, `${pull}/files`)}</p>`,
    );
  });

  it('stays text in code, with a password in it, and for other kinds', () => {
    for (const text of [
      '```\nhttps://example.com\n```',
      '`https://example.com`',
      '**x** https://me:secret@example.com/a',
      '**x** <https://me@example.com/a>',
      '**x** javascript:alert(1) and <javascript:alert(1)>',
      '**x** ftp://example.com and example.com and https://',
      '[x](javascript:alert)',
      '[Report](https://reader@example.org/report)',
      '[Report](https://me:secret@example.org/report)',
    ])
      expect(renderMarkdown(text), text).not.toContain('<a');
    expect(renderMarkdown('**x** https://example.com/"onclick="x')).not.toMatch(
      /<a[^>]* onclick/,
    );
    expect(renderMarkdown('**x** https://example.com/<img src=x>')).not.toContain('<img');
  });

  it('makes no link to another host of an address with a hidden password', () => {
    for (const address of [
      'https://account.test:****@service.test/file',
      'https://account.test:***@service.test/file',
      'https://account.test:a**b@service.test',
      'https://account.test:<password>@service.test/file',
      'https://account.test:"secret"@service.test/file',
      'https:///account.test:****@service.test/file',
    ]) {
      expect(addressPieces(`See ${address} now`), address).toHaveLength(1);
      for (const text of [address, `**${address}**`, `<${address}>`, `| ${address} |`])
        expect(renderMarkdown(`**x** ${text}`), text).not.toContain('<a');
    }
    expect(renderMarkdown('See https://account.test:`secret`@service.test')).toBe(
      '<p>See https://account.test:<code>secret</code>@service.test</p>',
    );
    // The sign can also stand behind the host, and in the next word.
    for (const url of [
      'https://example.com/@me',
      'https://example.com/?to=me@example.org',
    ])
      expect(renderMarkdown(`**${url}**, me@example.org`)).toContain(linkTo(url));
    expect(addressPieces('"https://example.com","me@example.org"')[1]).toBe(
      'https://example.com',
    );
  });

  it('leaves a log with addresses a log, and reads very long lines at once', () => {
    expect(isMarkdown(`GET ${pull} 200\nGET ${pull}/files 200`)).toBe(false);
    for (const line of [
      'https://'.repeat(50_000),
      `https://example.com/${')'.repeat(200_000)}`,
      '<https://a'.repeat(40_000),
      `https://${'a:<b>'.repeat(40_000)}`,
      `${pull} `.repeat(5_000),
      ' *a'.repeat(60_000),
      '`a` '.repeat(50_000),
    ]) {
      const from = performance.now();
      renderMarkdown(line);
      expect(performance.now() - from, line.slice(0, 20)).toBeLessThan(1000);
    }
  });
});

describe('quotes', () => {
  it('shows a quoted message with its paragraphs, lists and quotes, without signs', () => {
    const html = renderMarkdown(WELCOME_REPLY);
    expect(html).toContain(
      "<blockquote>\n<p>Hi [Name],</p>\n<p>Welcome to the team! We're really happy to have you with us.</p>",
    );
    expect(html).toContain(
      "<p>We're looking forward to building with you.</p>\n</blockquote>\n<h2>Result</h2>",
    );
    expect(html).not.toContain('&gt;');
    const rich = renderMarkdown(
      'He wrote:\n>**Hello**\n> again\n>\n> 1. one\n> 2. two\n>\n> > What she said\n>\n> ```\n> > code\n> ```\nAnd then?',
    );
    expect(rich).toBe(
      [
        '<p>He wrote:</p>',
        '<blockquote>',
        '<p><strong>Hello</strong><br />again</p>',
        '<ol>\n<li>one</li>\n<li>two</li>\n</ol>',
        '<blockquote>\n<p>What she said</p>\n</blockquote>',
        '<pre><code>&gt; code</code></pre>',
        '</blockquote>',
        '<p>And then?</p>',
      ].join('\n'),
    );
    // Also inside the point of a list, and with a table in it.
    expect(renderMarkdown('- she said\n  > Yes')).toContain(
      '<li><p>she said</p>\n<blockquote>\n<p>Yes</p>\n</blockquote></li>',
    );
    expect(renderMarkdown('> | a | b |\n> |---|---|\n> | 1 | 2 |')).toMatch(
      /^<blockquote>\n<div class="md-table-scroll"><table>.*<td>2<\/td>/,
    );
  });

  it('cannot add markup of its own', () => {
    const html = renderMarkdown(
      '> <img src=x onerror=alert(1)>\n> > </blockquote><script>alert(1)</script>\n> [x](javascript:alert)',
    );
    expect(html).not.toMatch(/<(?:img|script|a)\b/);
    expect(html.match(/<blockquote>/g)).toHaveLength(2);
    expect(html.match(/<\/blockquote>/g)).toHaveLength(2);
    expect(html).toContain('&lt;/blockquote&gt;&lt;script&gt;');
  });

  it('keeps a very deep one as text, without waiting', () => {
    for (const signs of [
      '>'.repeat(50_000),
      '> '.repeat(25_000),
      '- > '.repeat(12_000),
    ]) {
      const from = performance.now();
      const html = renderMarkdown(`${signs}end`);
      expect(performance.now() - from).toBeLessThan(1000);
      expect(html.match(/<blockquote>/g)?.length).toBeLessThanOrEqual(20);
      expect(html).toContain('end');
    }
  });

  it('is formatting by itself when it has more than one paragraph', () => {
    const [message = ''] = WELCOME_REPLY.split('\n## Result');
    for (const text of [
      message,
      'Here is the message:\n\n> Hi [Name],\n>\n> Welcome to the team!',
      'Here it is:\r\n\r\n>Hi,\r\n>\r\n>\r\n>welcome!\r\n',
    ]) {
      expect(isMarkdown(text)).toBe(true);
      expect(renderMarkdown(text)).toMatch(/<blockquote>\n<p>Hi.*<\/p>\n<p>[Ww]elcome/);
      expect(renderMarkdown(text)).not.toContain('&gt;');
    }
  });

  it('leaves the log of a package manager and a comparison as they are', () => {
    for (const log of [
      '\n> app@1.0.0 test\n> vitest run\n\n Test Files  3 passed (3)',
      // npm shows each line of a script, and `diff` each new line, with a sign
      // and a space, also an empty one.
      '\n> app@1.0.0 build\n> tsc\n> \n> vite build\n\nbuilt in 2s',
      '3a4,6\n> one\n> \n> two',
      '> Task :compileJava\n> Task :test\n\nBUILD SUCCESSFUL',
      '>\n> one\n>\n\n> two',
    ])
      expect(isMarkdown(log), log).toBe(false);
    expect(renderMarkdown('When a > b it is **done**.')).toBe(
      '<p>When a &gt; b it is <strong>done</strong>.</p>',
    );
  });
});
