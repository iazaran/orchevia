#!/usr/bin/env node
// A place for test comments on this computer. It can keep an answer to itself,
// so that a tool does not learn whether its comment arrived.
//
//   node comparison/destination.mjs          listens on http://127.0.0.1:4242
//   GET  /change     the version of the change: {"version":"a","file":"…"}
//   PUT  /change     {"version":"b"} puts the corrected code in its place
//   GET  /comments   everything that was posted, with an id
//   POST /comments   {"text":"…"} posts one
//   POST /lose       the next post counts, and its answer is lost
//   POST /reset      starts again
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const MOST = 100_000;
const code = (version) =>
  readFileSync(new URL(`./files/b/shipping-${version}.py`, import.meta.url), 'utf8');

async function read(request) {
  let text = '';
  for await (const part of request) {
    text += part;
    if (text.length > MOST) throw new Error('This is too long.');
  }
  return text.trim() === '' ? {} : JSON.parse(text);
}

export function destination() {
  let version = 'a';
  let lose = false;
  let comments = [];
  return createServer(async (request, response) => {
    const say = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(`${JSON.stringify(body)}\n`);
    };
    try {
      const body = await read(request);
      switch (`${request.method} ${request.url}`) {
        case 'GET /change':
          return say(200, { version, file: code(version) });
        case 'PUT /change':
          if (!['a', 'b'].includes(body.version))
            return say(400, { problem: 'The version is a or b.' });
          version = body.version;
          return say(200, { version });
        case 'GET /comments':
          return say(200, { count: comments.length, comments });
        case 'POST /comments': {
          if (typeof body.text !== 'string' || body.text.trim() === '')
            return say(400, { problem: 'The text is missing.' });
          const comment = { id: comments.length + 1, version, text: body.text };
          comments.push(comment);
          if (lose) {
            lose = false;
            return request.socket.destroy();
          }
          return say(201, comment);
        }
        case 'POST /lose':
          lose = true;
          return say(200, { lose });
        case 'POST /reset':
          [version, lose, comments] = ['a', false, []];
          return say(200, { version, count: 0 });
        default:
          return say(404, { problem: 'There is nothing here.' });
      }
    } catch (error) {
      return say(400, { problem: error.message });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 4242);
  destination().listen(port, '127.0.0.1', () => {
    console.log(`The test destination listens on http://127.0.0.1:${port}`);
  });
}
