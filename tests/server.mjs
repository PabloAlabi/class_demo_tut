// Serves the app plus two test schools, at the same kind of addresses Supabase uses.
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const jwt = (claims, secret) => {
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
};
export const schools = Object.fromEntries(['a', 'b'].map((n, i) => [n, {
  url: `http://127.0.0.1:8080/school-${n}`,
  key: jwt({ role: 'anon', exp: 4102444800 }, `test-only-secret-for-school-${n}-0123456789abcdef`),
  auth: 9101 + i, rest: 9201 + i, storage: 9301 + i,
}]));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png' };

export const serve = () => new Promise((ready) => {
  const server = http.createServer(async (req, res) => {
    const api = req.url.match(/^\/school-([ab])\/(auth|rest|storage)\/v1(.*)/);
    if (api) {
      const [, n, kind, rest] = api;
      req.pipe(http.request({ host: '127.0.0.1', port: schools[n][kind], path: rest || '/', method: req.method, headers: req.headers },
        (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }).on('error', () => res.writeHead(502).end()));
      return;
    }
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/\/$/, '/index.html');
    if (path === '/schools.js') return res.writeHead(200, { 'content-type': types['.js'] }).end(`window.SCHOOLS=${JSON.stringify({ a: { ...schools.a, colour: '#1f6b45', logo: 'logos/greenfield.png' }, b: { ...schools.b, colour: '#f2c230' } })}`);
    try { res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }).end(await readFile(join(root, path))); } catch { res.writeHead(404).end(); }
  });
  server.listen(8080, '127.0.0.1', () => ready(server));
});
