import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage } from '../shared/protocol.ts';
import { previewTags } from './preview.ts';
import { Rooms, type Conn } from './rooms.ts';

const PORT = Number(process.env.PORT ?? 3000);
const DIST = join(import.meta.dirname, '..', 'dist');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/** Chat apps need full addresses in link previews, so those tags are added per request. */
async function page(req: IncomingMessage, room: string | null): Promise<string> {
  const proto = String(req.headers['x-forwarded-proto'] ?? 'http').split(',')[0].trim();
  const html = await readFile(join(DIST, 'index.html'), 'utf8');
  return html.replace('</head>', `${previewTags(proto, req.headers.host, room)}</head>`);
}

const http = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = decodeURIComponent(url.pathname);
    if (path === '/' || path === '/index.html') {
      const html = await page(req, url.searchParams.get('room'));
      res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache' }).end(html);
      return;
    }
    const file = normalize(join(DIST, path));
    if (!file.startsWith(DIST + sep) || !(await stat(file)).isFile()) throw new Error('not found');
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
});

const rooms = new Rooms();
const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 2048 });
const alive = new WeakSet<WebSocket>();

wss.on('connection', (ws) => {
  const conn: Conn = {
    send: (msg) => ws.send(JSON.stringify(msg)),
    replaced: () => ws.close(4000, 'opened elsewhere'),
  };
  alive.add(ws);
  ws.on('pong', () => alive.add(ws));
  ws.on('error', () => ws.terminate());
  ws.on('close', () => rooms.drop(conn));
  ws.on('message', (data) => {
    let msg: unknown;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg && typeof msg === 'object') rooms.handle(conn, msg as ClientMessage);
  });
});

// Phones drop off without closing the socket, so check that each one still answers.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.delete(ws)) ws.terminate();
    else ws.ping();
  }
}, 15_000);
setInterval(() => rooms.sweep(), 60_000);

http.listen(PORT, () => {
  console.log(`Ludo is running at http://localhost:${PORT}`);
  for (const net of Object.values(networkInterfaces()).flat()) {
    if (net?.family === 'IPv4' && !net.internal) console.log(`  on this network: http://${net.address}:${PORT}`);
  }
});
