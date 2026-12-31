// The archive is plain folders: data/sets/<number>/ holds set.json, the picture and the PDFs,
// so it stays readable without this app.
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { lookup } from './lego.js';

export const VALID = /^\d{3,7}(-\d{1,2})?$/;
const UPLOADS = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const hostOk = (u) => { const { protocol, hostname: h } = new URL(u); return protocol === 'https:' && (h === 'lego.com' || h.endsWith('.lego.com') || h === 'cdn.rebrickable.com'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseNumbers(input) {
  const good = [], bad = [];
  for (const t of String(input).split(/[\s,;]+/).map((s) => s.replace(/^#/, '')).filter(Boolean)) (VALID.test(t) ? good : bad).push(t);
  return { good: [...new Set(good.map((n) => n.replace(/-1$/, '')))], bad };
}

// A cut-off download must never count as a saved booklet.
export async function checkPdf(file) {
  const h = await fs.open(file);
  try {
    const { size } = await h.stat();
    const head = Buffer.alloc(1024), tail = Buffer.alloc(Math.min(size, 4096));
    await h.read(head, 0, 1024, 0);
    await h.read(tail, 0, tail.length, size - tail.length);
    if (!head.includes('%PDF-')) throw new Error('the file is not a PDF');
    if (!tail.includes('%%EOF')) throw new Error('the PDF is cut off');
    return size;
  } finally { await h.close(); }
}

export class Archive {
  constructor({ dir, catalog, fetchFn = fetch, delay = 1500 }) {
    Object.assign(this, { dir: path.join(dir, 'sets'), catalog, fetch: fetchFn, delay });
    this.sets = new Map(); this.queue = []; this.running = null;
  }

  async open() {
    await fs.mkdir(this.dir, { recursive: true });
    for (const n of await fs.readdir(this.dir)) {
      if (!VALID.test(n)) continue;
      try { this.sets.set(n, JSON.parse(await fs.readFile(path.join(this.dir, n, 'set.json'), 'utf8'))); } catch (e) { console.error(`Skipping ${n}: ${e.message}`); }
    }
    // Pick up anything a restart interrupted.
    for (const s of this.sets.values()) if (s.status === 'queued' || s.status === 'fetching') this.enqueue(s.number);
  }

  folder(n) { if (!VALID.test(n)) throw new Error('bad set number'); return path.join(this.dir, n); }

  async save(s) {
    const dir = this.folder(s.number);
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `set.json.${process.hrtime.bigint()}.part`);
    await fs.writeFile(tmp, JSON.stringify(s, null, 2));
    await fs.rename(tmp, path.join(dir, 'set.json'));
  }

  async add(n) {
    if (this.sets.has(n)) return false;
    const s = { number: n, status: 'queued', addedAt: new Date().toISOString(), name: null, year: null, pieces: null, theme: null, picture: null, booklets: [], problem: null };
    this.sets.set(n, s);
    await this.save(s);
    this.enqueue(n);
    return true;
  }

  async retry(n) {
    const s = this.sets.get(n);
    if (!s || s.status === 'queued' || s.status === 'fetching') return;
    s.status = 'queued'; await this.save(s); this.enqueue(n);
  }

  async remove(n) {
    if (this.sets.get(n)?.status === 'fetching') throw new Error('This set is downloading. Try again in a moment.');
    this.sets.delete(n);
    this.queue = this.queue.filter((q) => q !== n);
    await fs.rm(this.folder(n), { recursive: true, force: true });
  }

  enqueue(n) { if (!this.queue.includes(n)) this.queue.push(n); this.running ??= this.#run().finally(() => { this.running = null; }); }

  async #run() {
    await null;
    while (this.queue.length) {
      const s = this.sets.get(this.queue.shift());
      if (!s) continue;
      try { await this.#collect(s); } catch (e) { s.status = 'error'; s.problem = e.message; await this.save(s).catch(() => {}); }
      if (this.queue.length) await sleep(this.delay); // one at a time, gently
    }
  }

  async #download(url, file, tries = 3) {
    if (!hostOk(url)) throw new Error('unexpected download address');
    for (let i = 1; ; i++) {
      try {
        const res = await this.fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
        if (!res.ok) throw new Error(`download answered ${res.status}`);
        await pipeline(Readable.fromWeb(res.body), createWriteStream(file));
        const want = Number(res.headers.get('content-length'));
        if (want && !res.headers.get('content-encoding') && (await fs.stat(file)).size !== want) throw new Error('download was cut off');
        return res.headers.get('content-type')?.split(';')[0] ?? '';
      } catch (e) {
        await fs.rm(file, { force: true });
        if (i >= tries) throw e;
        await sleep(this.delay * i);
      }
    }
  }

  async #collect(s) {
    s.status = 'fetching'; s.problem = null;
    await this.save(s);
    const dir = this.folder(s.number), problems = [];
    let lego = null, cat = null;
    try { lego = await lookup(s.number, this.fetch); } catch (e) { problems.push(`Couldn't check LEGO's site: ${e.message}`); }
    try { cat = await this.catalog.get(s.number); } catch (e) { console.error('Catalog:', e.message); }
    // LEGO's page is per base number, so a variant such as 1234-2 takes its details from the catalog first.
    const [first, second] = s.number.includes('-') ? [cat, lego] : [lego, cat];
    for (const k of ['name', 'year', 'pieces']) s[k] = first?.[k] ?? second?.[k] ?? s[k];
    s.theme = cat?.theme ?? s.theme;
    if (lego?.found) s.source = lego.url;

    for (const url of [lego?.image, cat?.image].filter(Boolean)) {
      if (s.picture) break;
      try {
        const tmp = path.join(dir, 'picture.part');
        const type = await this.#download(url, tmp);
        const ext = IMAGE_EXT[type];
        if (!ext) { await fs.rm(tmp, { force: true }); continue; }
        await fs.rename(tmp, path.join(dir, `picture.${ext}`));
        s.picture = `picture.${ext}`;
      } catch (e) { console.error(`${s.number} picture:`, e.message); }
    }

    for (const url of lego?.pdfs ?? []) {
      if (s.booklets.some((b) => b.url === url)) continue;
      const name = `${s.number}-${path.basename(decodeURIComponent(new URL(url).pathname)).replace(/[^\w.-]/g, '_')}`;
      try {
        const tmp = path.join(dir, `${name}.part`);
        await this.#download(url, tmp);
        const bytes = await checkPdf(tmp).catch(async (e) => { await fs.rm(tmp, { force: true }); throw e; });
        await fs.rename(tmp, path.join(dir, name));
        s.booklets.push({ file: name, url, bytes, from: 'lego' });
        await this.save(s);
      } catch (e) { problems.push(`A booklet didn't download: ${e.message}`); }
    }

    if (lego?.expected > lego?.pdfs.length) problems.push(`LEGO lists ${lego.expected} booklets but only ${lego.pdfs.length} could be found.`);

    s.checkedAt = new Date().toISOString();
    s.problem = problems.join(' ') || null;
    s.status = problems.length ? 'error' : s.booklets.length ? 'saved' : 'missing';
    await this.save(s);
  }

  async upload(n, type, stream) {
    const s = this.sets.get(n), ext = UPLOADS[type];
    if (!s) throw new Error('Set not found');
    if (!ext) throw new Error('Choose a PDF, JPG, PNG or WebP file');
    const name = `${n}-scan-${Date.now()}-${s.booklets.length + 1}.${ext}`, tmp = path.join(this.folder(n), `${name}.part`);
    try {
      await pipeline(stream, createWriteStream(tmp));
      const bytes = ext === 'pdf' ? await checkPdf(tmp) : (await fs.stat(tmp)).size;
      if (!bytes) throw new Error('That file is empty');
      await fs.rename(tmp, path.join(this.folder(n), name));
      s.booklets.push({ file: name, bytes, from: 'you' });
    } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
    if (s.status === 'missing') s.status = 'saved';
    await this.save(s);
    return s;
  }
}
