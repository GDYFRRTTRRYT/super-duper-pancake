/**
 * Мост интерфейса: HTTP + SSE поверх того же createApi, что использует Electron.
 * Нужен, чтобы UI можно было открыть в браузере (и в превью песочницы), а не только в окне.
 *
 *   node src/ui/server.js --port 3000 --demo
 *   npm run ui            # то же самое
 *   npm run ui:electron   # Electron грузит этот же адрес
 */

import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApi } from './api.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RENDERER = resolve(HERE, '..', '..', 'ui', 'renderer');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.png': 'image/png', '.ico': 'image/x-icon' };

/** простой event-bus для SSE */
export function createBus() {
  const clients = new Set();
  return {
    clients,
    emit(type, data) {
      const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const res of clients) { try { res.write(payload); } catch { clients.delete(res); } }
    },
    add(res) { clients.add(res); return () => clients.delete(res); },
    count: () => clients.size,
  };
}

/** @param {{stack:object, port?:number, host?:string, log?:function}} opts */
export function createUiServer({ stack, port = Number(process.env.PORT ?? 3000), host = '0.0.0.0', log = () => {} } = {}) {
  const bus = createBus();
  const api = createApi({ stack, bus, log });
  const started = Date.now();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
    const send = (code, type, body, extra = {}) => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*', ...extra });
      res.end(body);
    };
    if (req.method === 'OPTIONS') return send(204, 'text/plain', '');
    try {
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'access-control-allow-origin': '*' });
        res.write('retry: 3000\n\n');
        const off = bus.add(res);
        const beat = setInterval(() => { try { res.write(`: beat ${Date.now() - started}ms\n\n`); } catch { off(); } }, 15000);
        req.on('close', () => { clearInterval(beat); off(); });
        return undefined;
      }
      if (url.pathname.startsWith('/api/')) {
        let body = {};
        if (req.method === 'POST') {
          const raw = await readBody(req);
          try { body = raw ? JSON.parse(raw) : {}; } catch { body = { raw }; }
        }
        const out = await api.call(req.method, url.pathname.slice(4) + url.search, body);
        return send(200, MIME['.json'], JSON.stringify(out));
      }
      if (url.pathname === '/voices/' || url.pathname.startsWith('voices/')) {
        const p = join(process.cwd(), normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
        if (!existsSync(p)) return send(404, 'text/plain; charset=utf-8', 'no such clip');
        return send(200, MIME[extname(p)] ?? 'application/octet-stream', readFileSync(p));
      }
      // статика UI
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
      const file = join(RENDERER, normalize(`/${rel}`).replace(/^\/+/, ''));
      if (!file.startsWith(RENDERER) || !existsSync(file) || !statSync(file).isFile()) {
        return send(200, MIME['.html'], fallbackHtml(api, stack));
      }
      return send(200, MIME[extname(file)] ?? 'text/plain; charset=utf-8', readFileSync(file));
    } catch (err) {
      log(`ui: ${err.message}`);
      return send(500, MIME['.json'], JSON.stringify({ ok: false, error: err.message }));
    }
  });

  return new Promise((done) => {
    server.listen(port, host, () => {
      const actual = server.address().port;
      log(`UI: http://${host === '0.0.0.0' ? 'localhost' : host}:${actual} (Electron: npm run ui:electron)`);
      done({ server, api, bus, port: actual, url: `http://127.0.0.1:${actual}`, stop: () => new Promise((r) => server.close(r)) });
    });
  });
}

function readBody(req) {
  return new Promise((done) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 4e6) req.destroy(); });
    req.on('end', () => done(raw));
  });
}

/** если ui/renderer не установлен (npm pack без него) — минимальная рабочая страница */
function fallbackHtml(api, stack) {
  return `<!doctype html><meta charset="utf-8"><title>faircraft</title>
<body style="font:14px ui-monospace,monospace;background:#0d1117;color:#e6edf3;padding:24px">
<h2>faircraft · ${stack.agent.name}</h2>
<p>Renderer не найден (папка <code>ui/renderer</code>). API жив:</p>
<pre>${JSON.stringify(Object.fromEntries(api.list().map((r) => [r, 'ok'])), null, 1)}</pre>
</body>`;
}
