/** Safe Markdown for local CLI reports. Raw HTML is always rendered as text. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Stands for code or a link that is ready while the rest of its line is
 * rendered, with its number between two of them. `renderMarkdown` takes the sign
 * out of every text first, so no reply can write one. */
const READY = '\u0000';

/** A star with a space on its inner side multiplies. */
const ITALIC = String.raw`\*([^\s*](?:[^*\n]*[^\s*])?)\*`;
/** Right behind code or a link (`\p{Cc}` has the sign) italic text can begin as at the
 * start of a line. When its end touches the next word, code or bracket, both stars
 * multiply: `a`*`b`*`c`. */
const EMPHASIS = new RegExp(
  String.raw`(^|[\s(])${ITALIC}|(\p{Cc})${ITALIC}(?![\p{L}\p{N}\p{Cc}(])`,
  'gu',
);

function emphasis(s: string): string {
  return escapeHtml(s)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(EMPHASIS, '$1$3<em>$2$4</em>');
}

/** A text and an address, which can have one level of `(…)` in it, and a title
 * after it. The text ends at the next bracket: logs are full of open ones. */
const LINK =
  /\[([^[\]\n]+)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?\)/;

const isSafe = (url: string): boolean =>
  /^(https?:\/\/|mailto:|#)/i.test(url) &&
  (!/^http/i.test(url) || isPlain(url)) &&
  !Array.from(url).some((ch) => ch.charCodeAt(0) <= 32 || ch.charCodeAt(0) === 127);

/** An address that nobody made a link of. */
const PLAIN = /https?:\/\/[^\s<>"\x60]+/gi;
/** The same in formatted text, where two stars end it: they close bold text. */
const PLAIN_IN_BOLD = /https?:\/\/(?:(?!\*\*)[^\s<>"\x60\p{Cc}])+/giu;
/** An address with a user name or a password in front of its host. A mask such as
 * `****` or `<password>` belongs to it, also where one of the two above ends: what is
 * before the mask is another address, and nobody meant that one. */
const WITH_LOGIN =
  /https?:\/\/[\\/]*(?:[^\s\\/?#<>"\x60]|:(?:<[^\s<>]+>|"[^\s"]+"|\x60[^\s\x60]+\x60))*@/iy;
const IN_ANGLES = /<(https?:\/\/[^\s<>"\x60\p{Cc}]+)>/giu;

/** A whole address, without a user name or a password in it. */
function isPlain(url: string): boolean {
  try {
    const { username, password } = new URL(url);
    return username === '' && password === '';
  } catch {
    return false;
  }
}

/**
 * The address of a plain link that was found in a text, without the full stop,
 * the quote or the bracket of the sentence around it. A bracket that the address
 * opens itself belongs to it. Null when it stays text.
 */
function plainAddress(found: string): string | null {
  const count = (sign: string): number => found.split(sign).length - 1;
  const unopened = { ')': count(')') - count('('), ']': count(']') - count('[') };
  let end = found.length;
  for (; end > 0; end--) {
    const last = found.charAt(end - 1);
    if (last === ')' || last === ']') {
      if (unopened[last] <= 0) break;
      unopened[last]--;
    } else if (!".,;:!?*'’”“»…".includes(last)) break;
  }
  const url = found.slice(0, end);
  return isPlain(url) ? url : null;
}

/** A text in pieces. Each second one is a plain address that can be a link. */
export function addressPieces(text: string, plain: RegExp = PLAIN): string[] {
  const pieces: string[] = [];
  let from = 0;
  for (const { 0: found, index } of text.matchAll(plain)) {
    WITH_LOGIN.lastIndex = index;
    const url = WITH_LOGIN.test(text) ? null : plainAddress(found);
    if (url === null) continue;
    pieces.push(text.slice(from, index), url);
    from = index + url.length;
  }
  return [...pieces, text.slice(from)];
}

function renderInline(s: string): string {
  const ready: string[] = [];
  const keep = (html: string): string =>
    `${READY}${String(ready.push(html) - 1)}${READY}`;
  const put = (html: string): string =>
    html
      .split(READY)
      .map((part, at) => (at % 2 === 0 ? part : (ready[Number(part)] ?? '')))
      .join('');
  const link = (url: string, label: string): string =>
    keep(
      `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${put(label)}</a>`,
    );
  // Code comes first, so nothing in it becomes a link or emphasis. Then the
  // links, so an address keeps its stars. Bold text can go around both.
  const linked = s
    .replace(/`([^`\n]+)`/g, (_, code: string) =>
      keep(`<code>${escapeHtml(code)}</code>`),
    )
    .replace(new RegExp(LINK, 'g'), (all: string, label: string, url: string) =>
      isSafe(url) ? link(url, emphasis(label)) : all,
    )
    .replace(IN_ANGLES, (all: string, url: string) =>
      isPlain(url) ? link(url, escapeHtml(url)) : all,
    );
  const text = addressPieces(linked, PLAIN_IN_BOLD).map((piece, at) =>
    at % 2 === 0 ? piece : link(piece, escapeHtml(piece)),
  );
  return put(emphasis(text.join('')));
}

/** Split table cells, respecting escaped pipes and pipes in inline code. */
function cells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const result: string[] = [];
  let cell = '';
  let code = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (ch === '\\' && text[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (ch === '`') {
      code = !code;
      cell += ch;
    } else if (ch === '|' && !code) {
      result.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  result.push(cell.trim());
  return result;
}

function tableAlignments(line: string): ('left' | 'right' | 'center' | null)[] | null {
  if (!line.includes('|')) return null;
  const columns = cells(line);
  if (!columns.length || columns.some((c) => !/^:?-{3,}:?$/.test(c))) return null;
  return columns.map((c) =>
    c.startsWith(':') && c.endsWith(':')
      ? 'center'
      : c.endsWith(':')
        ? 'right'
        : c.startsWith(':')
          ? 'left'
          : null,
  );
}

/** A quote with more than one paragraph: a line with the sign alone between two
 * with text. npm and `diff` start lines with it too, but always put a space
 * behind it, so their logs stay logs. */
const QUOTE = /^[ \t]*>[ \t]*\S.*\r?\n(?:[ \t]*>\r?\n)+[ \t]*>[ \t]*\S/m;

export function isMarkdown(text: string): boolean {
  return (
    /^(#{1,6}\s|```|~~~|([ \t]*[-*+] )|\d+[.)] )/m.test(text) ||
    /\*\*[^*\n]+\*\*/.test(text) ||
    /`[^`\n]+`/.test(text) ||
    LINK.test(text) ||
    QUOTE.test(text) ||
    text.split(/\r?\n/).some((line) => tableAlignments(line) !== null)
  );
}

function listItem(line: string): RegExpExecArray | null {
  return /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
}

/** A list or a quote deeper than this stays text. Nobody reads one, and a line
 * of dashes or signs must not fill the memory. */
const MOST_LEVELS = 20;

function renderList(
  lines: string[],
  start: number,
  level: number,
): { html: string; next: number } {
  const first = listItem(lines[start] ?? '');
  if (!first) return { html: '', next: start + 1 };
  const indent = first[1]?.length ?? 0;
  const ordered = /^\d/.test(first[2] ?? '');
  const number = Number.parseInt(first[2] ?? '1', 10);
  const tag = ordered ? 'ol' : 'ul';
  const items: string[] = [];
  let i = start;
  while (i < lines.length) {
    const item = listItem(lines[i] ?? '');
    if (
      !item ||
      (item[1]?.length ?? 0) !== indent ||
      /^\d/.test(item[2] ?? '') !== ordered
    )
      break;
    const body = [item[3] ?? ''];
    const contentIndent = item[0].length - (item[3]?.length ?? 0);
    i++;
    while (i < lines.length) {
      const line = lines[i] ?? '';
      if (!line.trim()) {
        let next = i + 1;
        while (next < lines.length && !(lines[next] ?? '').trim()) next++;
        const following = lines[next] ?? '';
        const nextItem = listItem(following);
        if (nextItem && (nextItem[1]?.length ?? 0) === indent) {
          i = next;
          break;
        }
        if ((/^\s*/.exec(following)?.[0].length ?? 0) <= indent) {
          i = next;
          break;
        }
        for (; i < next; i++) body.push('');
        continue;
      }
      const depth = /^\s*/.exec(line)?.[0].length ?? 0;
      if (depth <= indent) break;
      body.push(line.slice(Math.min(contentIndent, depth)));
      i++;
    }
    const content = render(body.join('\n'), level + 1);
    const simple = /^<p>([^]*?)<\/p>$/.exec(content);
    items.push(
      `<li>${simple && !content.includes('</p>\n') ? (simple[1] ?? '') : content}</li>`,
    );
  }
  const opening = ordered && number !== 1 ? `<ol start="${String(number)}">` : `<${tag}>`;
  return { html: `${opening}\n${items.join('\n')}\n</${tag}>`, next: i };
}

/** The lines of a quote, which all start with `>`, as the text that it holds. */
function renderQuote(
  lines: string[],
  start: number,
  level: number,
): { html: string; next: number } {
  const body: string[] = [];
  let i = start;
  for (; i < lines.length; i++) {
    const line = (lines[i] ?? '').trimStart();
    if (!line.startsWith('>')) break;
    body.push(line.slice(line.startsWith('> ') ? 2 : 1));
  }
  const inner = render(body.join('\n'), level + 1);
  return { html: `<blockquote>\n${inner}\n</blockquote>`, next: i };
}

/** Render to HTML with all user text escaped, including attributes. */
export function renderMarkdown(text: string): string {
  return render(text.replaceAll(READY, ''), 0);
}

function render(text: string, level: number): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  const paragraph: string[] = [];
  const flushParagraph = (): void => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(renderInline).join('<br />')}</p>`);
      paragraph.length = 0;
    }
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    const fence = /^(\x60{3,}|~{3,})/.exec(trimmed)?.[1];
    if (fence) {
      flushParagraph();
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith(fence)) {
        body.push(lines[i] ?? '');
        i++;
      }
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      i++;
      continue;
    }
    if (level < MOST_LEVELS && trimmed.startsWith('>')) {
      flushParagraph();
      const quote = renderQuote(lines, i, level);
      out.push(quote.html);
      i = quote.next;
      continue;
    }
    const alignments = tableAlignments(lines[i + 1] ?? '');
    if (line.includes('|') && alignments && cells(line).length === alignments.length) {
      flushParagraph();
      const cellHtml = (value: string, column: number, tag: 'td' | 'th'): string => {
        const align = alignments[column];
        return `<${tag}${align ? ` style="text-align:${align}"` : ''}>${renderInline(value)}</${tag}>`;
      };
      const header = cells(line)
        .map((c, n) => cellHtml(c, n, 'th'))
        .join('');
      const rows: string[] = [];
      i += 2;
      while (
        i < lines.length &&
        (lines[i] ?? '').includes('|') &&
        (lines[i] ?? '').trim()
      ) {
        const row = cells(lines[i] ?? '').slice(0, alignments.length);
        // One cell for all that is missing. A wide table with many short rows
        // must not become far larger than its text.
        const missing = alignments.length - row.length;
        const rest = missing > 0 ? `<td colspan="${String(missing)}"></td>` : '';
        rows.push(`<tr>${row.map((c, n) => cellHtml(c, n, 'td')).join('')}${rest}</tr>`);
        i++;
      }
      out.push(
        `<div class="md-table-scroll"><table><thead><tr>${header}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`,
      );
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      const level = String(heading[1]?.length ?? 1);
      out.push(`<h${level}>${renderInline(heading[2] ?? '')}</h${level}>`);
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      out.push('<hr />');
      i++;
      continue;
    }
    if (level < MOST_LEVELS && listItem(line)) {
      flushParagraph();
      const list = renderList(lines, i, level);
      out.push(list.html);
      i = list.next;
      continue;
    }
    if (!trimmed) flushParagraph();
    else paragraph.push(line);
    i++;
  }
  flushParagraph();
  return out.join('\n');
}
