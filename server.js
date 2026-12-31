import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Archive, VALID, parseNumbers } from './lib/archive.js';
import { Catalog } from './lib/catalog.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', wasm: 'application/wasm' };

export async function createApp({ dataDir, password, fetchFn, delay }) {
  await fs.mkdir(dataDir, { recursive: true });
  const archive = new Archive({ dir: dataDir, catalog: new Catalog(path.join(dataDir, 'catalog'), fetchFn), fetchFn, delay });
  await archive.open();

  const secretFile = path.join(dataDir, '.secret');
  const secret = await fs.readFile(secretFile, 'utf8').catch(async () => { const s = randomBytes(32).toString('hex'); await fs.writeFile(secretFile, s, { mode: 0o600 }); return s; });
  const mac = (s) => createHmac('sha256', secret).update(s).digest();
  const token = password ? mac(`session:${password}`).toString('hex') : '';
  const same = (a, b) => timingSafeEqual(mac(a), mac(b));
  const signedIn = (req) => !password || same(/(?:^|;\s*)lm=([^;]*)/.exec(req.headers.cookie ?? '')?.[1] ?? '', token);
  let misses = [];

  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readJson = async (req) => { let s = ''; for await (const c of req) { s += c; if (s.length > 100_000) throw new Error('Too much text'); } return JSON.parse(s || '{}'); };

  async function sendFile(req, res, file, headers = {}) {
    const st = await fs.stat(file).catch(() => null);
    if (!st?.isFile()) return json(res, 404, { error: 'Not found' });
    const h = { 'content-type': TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream', 'accept-ranges': 'bytes', 'last-modified': st.mtime.toUTCString(), ...headers };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0, end = st.size - 1, code = 200;
    if (m && (m[1] || m[2])) {
      start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
      if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
      if (start > end) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      code = 206; h['content-range'] = `bytes ${start}-${end}/${st.size}`;
    }
    h['content-length'] = end - start + 1;
    res.writeHead(code, h);
    if (req.method === 'HEAD' || !st.size) return res.end();
    await pipeline(createReadStream(file, { start, end }), res).catch(() => {}); // the reader went away
  }

  const within = (base, rel) => { const f = path.resolve(base, rel); return f.startsWith(base + path.sep) ? f : null; };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname), key = `${req.method} ${p}`;
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-robots-tag', 'noindex, nofollow');
    res.setHeader('referrer-policy', 'no-referrer');

    if (key === 'GET /healthz') return json(res, 200, { ok: true });
    if (key === 'POST /api/login') {
      misses = misses.filter((t) => t > Date.now() - 15 * 60_000);
      if (misses.length >= 20) return json(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
      if (!password || !same(String((await readJson(req)).password ?? ''), password)) { misses.push(Date.now()); return json(res, 401, { error: 'That password is not right.' }); }
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('set-cookie', `lm=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`);
      return json(res, 200, { ok: true });
    }
    if (p.startsWith('/api/') || p.startsWith('/files/')) {
      if (!signedIn(req)) return json(res, 401, { error: 'Sign in first.' });
      if (key === 'GET /api/sets') return json(res, 200, { sets: [...archive.sets.values()] });
      if (key === 'POST /api/sets') {
        const { good, bad } = parseNumbers((await readJson(req)).numbers ?? '');
        const added = [], already = [];
        for (const n of good.slice(0, 500)) ((await archive.add(n)) ? added : already).push(n);
        return json(res, 200, { added, already, bad });
      }
      if (key === 'GET /api/backup') {
        res.writeHead(200, { 'content-type': 'application/x-tar', 'content-disposition': `attachment; filename="lego-library-${new Date().toISOString().slice(0, 10)}.tar"` });
        const tar = spawn('tar', ['-C', dataDir, '--exclude=*.part', '-cf', '-', 'sets'], { stdio: ['ignore', 'pipe', 'inherit'] });
        // A failed tar must break the download, not end it as if it were whole.
        tar.on('error', () => res.destroy());
        tar.on('close', (code) => (code === 0 || code === 1 ? res.end() : res.destroy()) /* 1 only means a set changed meanwhile */);
        res.on('close', () => tar.kill());
        return tar.stdout.pipe(res, { end: false });
      }
      let m = /^\/api\/sets\/([\d-]+)(?:\/(retry|upload))?$/.exec(p);
      if (m && VALID.test(m[1])) {
        const [, n, act] = m;
        if (!archive.sets.has(n)) return json(res, 404, { error: 'Set not found' });
        if (req.method === 'DELETE' && !act) { await archive.remove(n); return json(res, 200, { ok: true }); }
        if (req.method === 'POST' && act === 'retry') { await archive.retry(n); return json(res, 200, { ok: true }); }
        if (req.method === 'POST' && act === 'upload') return json(res, 200, await archive.upload(n, req.headers['content-type'], req));
      }
      m = /^\/files\/([\d-]+)\/([\w.-]+)$/.exec(p);
      if (m && VALID.test(m[1]) && ['GET', 'HEAD'].includes(req.method)) {
        const s = archive.sets.get(m[1]);
        if (s && (s.picture === m[2] || s.booklets.some((b) => b.file === m[2]))) {
          return sendFile(req, res, path.join(archive.folder(m[1]), m[2]), { 'cache-control': 'private, max-age=86400', ...(url.searchParams.has('download') && { 'content-disposition': `attachment; filename="${m[2]}"` }) });
        }
      }
      return json(res, 404, { error: 'Not found' });
    }
    if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { error: 'Not allowed' });
    const file = p.startsWith('/pdfjs/') ? within(path.join(ROOT, 'node_modules/pdfjs-dist'), p.slice(7)) : within(path.join(ROOT, 'public'), p === '/' ? 'index.html' : p.slice(1));
    if (!file) return json(res, 404, { error: 'Not found' });
    return sendFile(req, res, file, { 'cache-control': p.startsWith('/pdfjs/') ? 'public, max-age=604800' : 'no-cache' });
  }

  const server = http.createServer((req, res) => handle(req, res).catch((e) => {
    console.error(req.method, req.url.split('?')[0], e.message);
    if (res.headersSent) res.destroy(); else json(res, 400, { error: e.code === 'ENOSPC' ? 'The library is out of storage space.' : e.message });
  }));
  server.requestTimeout = 0; // scans can be large and phones slow
  return { server, archive };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const password = process.env.APP_PASSWORD;
  if (!password && process.env.NODE_ENV === 'production') { console.error('Set APP_PASSWORD before putting this online.'); process.exit(1); }
  const { server } = await createApp({ dataDir: path.resolve(process.env.DATA_DIR ?? 'data'), password });
  const port = Number(process.env.PORT ?? 3000);
  // With no password, only this computer can reach it.
  server.listen(port, password ? undefined : '127.0.0.1', () => console.log(`Lego manager: http://localhost:${port}`));
}
