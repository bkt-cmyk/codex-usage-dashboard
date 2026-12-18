/**
 * A local stand-in for Discord's webhook API. Each test queues responses;
 * every request is recorded so the test can check method, path and body.
 */
import { createServer } from 'node:http';

export const WEBHOOK_ID = '123456789012345678';
export const WEBHOOK_TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ_-0123456789abcdefghijklmnopqrstuv';
export const WEBHOOK_URL = `https://discord.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`;
export const MESSAGE_ID = '987654321098765432';

export async function startFakeDiscord() {
  const requests = [];
  const queue = [];
  let fallback = { status: 200, body: { id: MESSAGE_ID } };
  const server = createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const next = queue.shift() ?? fallback;
      if (next.destroy) { req.socket.destroy(); return; }
      const headers = { 'content-type': 'application/json', ...(next.headers ?? {}) };
      res.writeHead(next.status, headers);
      res.end(next.body === undefined ? '' : JSON.stringify(next.body));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    reply(...responses) { queue.push(...responses); },
    setDefault(response) { fallback = response; },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
