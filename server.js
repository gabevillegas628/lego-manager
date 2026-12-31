import http from 'node:http';
import fs from 'node:fs/promises';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Archive, VALID, parseNumbers, previewName } from './lib/archive.js';
import { Catalog } from './lib/catalog.js';
import { DiskStorage, storageFromEnv } from './lib/storage.js';
import { tar } from './lib/tar.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', wasm: 'application/wasm', woff2: 'font/woff2' };

export async function createApp({ dataDir, storage = new DiskStorage(dataDir), password, fetchFn, delay }) {
  await fs.mkdir(dataDir, { recursive: true });
  const archive = new Archive({ storage, catalog: new Catalog(path.join(dataDir, 'catalog'), fetchFn), fetchFn, delay });
  await archive.open();

  // Kept with the library so a new deploy doesn't sign everyone out.
  let secret = await storage.readText('.secret');
  if (!secret) { secret = randomBytes(32).toString('hex'); await storage.writeText('.secret', secret); }
  const mac = (s) => createHmac('sha256', secret).update(s).digest();
  const token = password ? mac(`session:${password}`).toString('hex') : '';
  const same = (a, b) => timingSafeEqual(mac(a), mac(b));
  const signedIn = (req) => !password || same(/(?:^|;\s*)lm=([^;]*)/.exec(req.headers.cookie ?? '')?.[1] ?? '', token);
  let misses = [];

  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readJson = async (req) => { let s = ''; for await (const c of req) { s += c; if (s.length > 100_000) throw new Error('Too much text'); } return JSON.parse(s || '{}'); };

  async function send(req, res, store, key, headers = {}) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    const range = m && (m[1] || m[2]) ? [m[1], m[2]] : null;
    const f = await store.open(key, range);
    if (!f) return json(res, 404, { error: 'Not found' });
    if (f.invalid) { res.writeHead(416, { 'content-range': `bytes */${f.size}` }); return res.end(); }
    res.writeHead(range ? 206 : 200, {
      'content-type': TYPES[path.extname(key).slice(1)] ?? 'application/octet-stream', 'accept-ranges': 'bytes', 'content-length': f.size ? f.end - f.start + 1 : 0,
      ...(range && { 'content-range': `bytes ${f.start}-${f.end}/${f.size}` }), ...headers,
    });
    if (req.method === 'HEAD') { f.stream.destroy(); return res.end(); }
    await pipeline(f.stream, res).catch(() => {}); // the reader went away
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
        // A failure part-way breaks the download, so it can't pass for a whole backup.
        return pipeline(Readable.from(tar(storage, (await storage.list('sets/')).filter((k) => !k.endsWith('.previews'))), { objectMode: false }), res).catch((e) => console.error('Backup:', e.message));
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
        if (s?.booklets.some((b) => b.file === m[2] && b.previews) && url.searchParams.has('previews')) return send(req, res, storage, archive.key(m[1], previewName(m[2])), { 'cache-control': 'private, max-age=86400' });
        if (s && (s.picture === m[2] || s.booklets.some((b) => b.file === m[2]))) {
          return send(req, res, storage, archive.key(m[1], m[2]), { 'cache-control': 'private, max-age=86400', ...(url.searchParams.has('download') && { 'content-disposition': `attachment; filename="${m[2]}"` }) });
        }
      }
      return json(res, 404, { error: 'Not found' });
    }
    if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { error: 'Not allowed' });
    const [base, rel] = p.startsWith('/pdfjs/') ? [path.join(ROOT, 'node_modules/pdfjs-dist'), p.slice(7)] : [path.join(ROOT, 'public'), p === '/' ? 'index.html' : p.slice(1)];
    if (!within(base, rel)) return json(res, 404, { error: 'Not found' });
    return send(req, res, new DiskStorage(base), rel, { 'cache-control': p.startsWith('/pdfjs/') ? 'public, max-age=604800' : 'no-cache' });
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
  const dataDir = path.resolve(process.env.DATA_DIR ?? 'data');
  const { server } = await createApp({ dataDir, storage: storageFromEnv(process.env, dataDir), password });
  const port = Number(process.env.PORT ?? 3000);
  // With no password, only this computer can reach it.
  server.listen(port, password ? undefined : '127.0.0.1', () => console.log(`Lego manager: http://localhost:${port}`));
}
