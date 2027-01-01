import { describe, expect, it } from 'vitest';
import { WELCOME_REPLY } from '../test/welcome-reply';
import { isMarkdown, renderMarkdown } from './markdown';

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

  it('leaves the log of a package manager and a comparison as they are', () => {
    const log = '\n> app@1.0.0 test\n> vitest run\n\n Test Files  3 passed (3)';
    expect(isMarkdown(log)).toBe(false);
    expect(renderMarkdown('When a > b it is **done**.')).toBe(
      '<p>When a &gt; b it is <strong>done</strong>.</p>',
    );
  });
});
