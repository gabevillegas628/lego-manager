import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseSetPage } from '../lib/lego.js';
import { parseNumbers } from '../lib/archive.js';
import { parseCsv } from '../lib/catalog.js';
import http from 'node:http';
import { Archive } from '../lib/archive.js';
import { BucketStorage } from '../lib/storage.js';
import { createApp } from '../server.js';

const A = 'https://assets.prod.dbix.i.lego.com/pdf/7965/';
const page = (n, total = n) => `<h1>Falcon&trade;</h1><p>1,254 pieces</p><p>Year: <!-- -->2011</p>${Array.from({ length: n }, (_, i) => `<span>Falcon (${i + 1}/${total})</span><a href="${A}${i + 1}.pdf">Download</a>`).join('')}
<a href="https://www.lego.com/cdn/cs/sustainability/assets/x/Statement.pdf">x</a><img src="https://imageresizer.prod.dbix.i.lego.com/legocdn/live/a/7965_box.png?w=1">`;
const PDF = '%PDF-1.4\nhello\n%%EOF\n';
const waitFor = async (fn) => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };

// A small S3 stand-in that lists two keys a page, so paging is exercised.
async function fakeBucket(t) {
  const objects = new Map();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), key = decodeURIComponent(u.pathname).replace(/^\/lib\/?/, '');
    assert.match(req.headers.authorization ?? '', /^AWS4-HMAC-SHA256/);
    const chunks = []; for await (const c of req) chunks.push(c);
    if (req.method === 'PUT') { assert.ok(req.headers['content-length']); objects.set(key, Buffer.concat(chunks)); return res.end(); }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
    if (u.searchParams.has('list-type')) {
      const all = [...objects.keys()].filter((k) => k.startsWith(u.searchParams.get('prefix'))).sort(), at = Number(u.searchParams.get('continuation-token') ?? 0);
      return res.end(`<R><IsTruncated>${all.length > at + 2}</IsTruncated>${all.length > at + 2 ? `<NextContinuationToken>${at + 2}</NextContinuationToken>` : ''}${all.slice(at, at + 2).map((k) => `<Key>${k}</Key>`).join('')}</R>`);
    }
    if (req.method === 'GET' && !u.searchParams.has('list-type') && /pdf$/.test(key)) assert.equal(req.headers['accept-encoding'], 'identity');
    const o = objects.get(key);
    if (!o) { res.writeHead(404); return res.end(); }
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? ''), part = m ? o.subarray(+m[1], +m[2] + 1) : o;
    res.writeHead(m ? 206 : 200, { 'content-length': part.length, ...(m && { 'content-range': `bytes ${m[1]}-${m[2]}/${o.length}` }) });
    res.end(req.method === 'HEAD' ? undefined : part);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return new BucketStorage({ endpoint: `http://127.0.0.1:${server.address().port}`, bucket: 'lib', accessKeyId: 'a', secretAccessKey: 'b', pathStyle: true });
}

async function start(t, routes, password = 'pw') {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lego-'));
  const fetchFn = async (url) => {
    if (url.endsWith('sets.csv.gz')) return new Response(gzipSync('set_num,name,year,theme_id,num_parts,img_url\n6990-1,"Monorail, Futuron",1987,2,731,\n'));
    if (url.endsWith('themes.csv.gz')) return new Response(gzipSync('id,name,parent_id\n1,Space,\n2,Futuron,1\n'));
    if (url.endsWith('.png')) return new Response('img', { headers: { 'content-type': 'image/png' } });
    const r = routes(url);
    return r instanceof Response ? r : new Response(r);
  };
  const storage = t.bucket ? await fakeBucket(t) : undefined;
  const { server, archive } = await createApp({ dataDir, storage, password, fetchFn, delay: 1 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); server.close(); await waitFor(() => !archive.running && !archive.previewing); await fs.rm(dataDir, { recursive: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ password }) });
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  const call = (p, o = {}) => fetch(base + p, { ...o, headers: { cookie, ...o.headers } });
  const add = async (n) => { await call('/api/sets', { method: 'POST', body: JSON.stringify({ numbers: n }) }); await waitFor(() => !archive.running); return archive.sets.get(n); };
  return { base, call, add, archive, storage: archive.storage };
}

test('reads a set page and ignores unrelated PDFs', () => {
  const p = parseSetPage(page(2), '7965');
  assert.deepEqual([p.name, p.pieces, p.year, p.expected, p.pdfs], ['Falcon™', 1254, 2011, 2, [`${A}1.pdf`, `${A}2.pdf`]]);
  assert.match(p.image, /7965_box\.png$/);
});

test('sorts set numbers from typos', () => {
  assert.deepEqual(parseNumbers('#75149, 10255-1\n10255 x12 1234-2'), { good: ['75149', '10255', '1234-2'], bad: ['x12'] });
  assert.equal(parseCsv('a,b\n"x ""y"", z",2\n')[0].a, 'x "y", z');
});

for (const bucket of [false, true]) test(`saves, serves ranges, backs up, reloads and removes (${bucket ? 'bucket' : 'disk'})`, async (t) => {
  t.bucket = bucket;
  const { base, call, add, storage } = await start(t, (u) => (u.endsWith('.pdf') ? PDF : page(2)));
  const s = await add('7965');
  assert.equal(s.status, 'saved');
  assert.equal(s.booklets.length, 2);
  const url = `/files/7965/${s.booklets[0].file}`;
  assert.equal((await fetch(base + url)).status, 401);
  assert.equal((await fetch(`${base}/api/backup`)).status, 401);
  const r = await call(url, { headers: { range: 'bytes=0-4' } });
  assert.equal(r.status, 206);
  assert.equal(await r.text(), '%PDF-');
  assert.equal((await call('/files/7965/set.json')).status, 404);
  assert.equal((await fetch(`${base}/..%2fserver.js`)).status, 404);
  const tar = Buffer.from(await (await call('/api/backup')).arrayBuffer());
  assert.ok(tar.includes('7965-1.pdf') && !tar.includes('.secret'));
  const reopened = new Archive({ storage });
  await reopened.open();
  assert.equal(reopened.sets.get('7965').booklets.length, 2);
  assert.equal((await call('/api/sets/7965', { method: 'DELETE' })).status, 200);
  assert.deepEqual(await storage.list('sets/'), []);
});

test('packs a preview of every page, and leaves previews out of backups', async (t) => {
  const real = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj
4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;
  const { add, call, archive } = await start(t, (u) => (u.endsWith('.pdf') ? real : page(1)));
  const s = await add('7965');
  await waitFor(() => !archive.previewing);
  assert.equal(s.booklets[0].previews, true);
  const buf = Buffer.from(await (await call(`/files/7965/${s.booklets[0].file}?previews`)).arrayBuffer()), head = buf.indexOf(10);
  const sizes = JSON.parse(buf.subarray(0, head));
  assert.equal(sizes.length, 2);
  assert.equal(buf.length, head + 1 + sizes[0] + sizes[1]);
  assert.equal(buf.readUInt16BE(head + 1), 0xffd8);
  assert.ok(!Buffer.from(await (await call('/api/backup')).arrayBuffer()).includes('.previews'));
});

test('never calls a cut-off or absent booklet saved', async (t) => {
  const { add } = await start(t, (u) => (u.endsWith('2.pdf') ? '%PDF-1.4 cut' : u.endsWith('.pdf') ? PDF : u.endsWith('/111') ? page(1, 2) : page(2)));
  const cut = await add('7965');
  assert.deepEqual([cut.status, cut.booklets.length], ['error', 1]);
  assert.match(cut.problem, /cut off/);
  assert.equal((await add('111')).status, 'error');
});

test('a set LEGO lacks keeps catalog details, and takes a scan', async (t) => {
  const { add, call } = await start(t, () => '<h1>Building Instructions - Download: #</h1>');
  const s = await add('6990');
  assert.deepEqual([s.status, s.name, s.theme], ['missing', 'Monorail, Futuron', 'Space']);
  assert.equal((await call('/api/sets/6990/upload', { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: 'nope' })).status, 400);
  assert.equal((await call('/api/sets/6990/upload', { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: PDF })).status, 200);
  assert.equal(s.status, 'saved');
});

test('a site failure is an error, not "missing"', async (t) => {
  const { add } = await start(t, () => new Response('', { status: 403 }));
  assert.equal((await add('7965')).status, 'error');
});
