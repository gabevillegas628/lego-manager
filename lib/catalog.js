// Name, year, theme and picture for sets, from Rebrickable's free catalog downloads.
// LEGO's own site has nothing for many older sets, so this fills the gaps.
import { gunzipSync } from 'node:zlib';
import fs from 'node:fs/promises';
import path from 'node:path';

const BASE = 'https://cdn.rebrickable.com/media/downloads/';
const WEEK = 7 * 24 * 3600 * 1000;

export function parseCsv(src) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...rest] = rows;
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

export class Catalog {
  constructor(dir, fetchFn = fetch) { this.dir = dir; this.fetch = fetchFn; this.loaded = 0; }

  async #file(name) {
    const file = path.join(this.dir, name);
    const age = await fs.stat(file).then((s) => Date.now() - s.mtimeMs, () => Infinity);
    if (age > WEEK) {
      try {
        const res = await this.fetch(BASE + name, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`catalog answered ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        gunzipSync(buf); // never replace a good copy with a broken one
        await fs.mkdir(this.dir, { recursive: true });
        await fs.writeFile(file + '.part', buf);
        await fs.rename(file + '.part', file);
      } catch (e) { if (age === Infinity) throw e; }
    }
    return parseCsv(gunzipSync(await fs.readFile(file)).toString('utf8'));
  }

  async #load() {
    const [sets, themes] = [await this.#file('sets.csv.gz'), await this.#file('themes.csv.gz')];
    const byId = new Map(themes.map((t) => [t.id, t]));
    const top = (id) => { let t = byId.get(id); while (t?.parent_id && byId.has(t.parent_id)) t = byId.get(t.parent_id); return t?.name ?? null; };
    this.sets = new Map(sets.map((s) => [s.set_num, {
      name: s.name, year: Number(s.year) || null, pieces: Number(s.num_parts) || null, theme: top(s.theme_id), image: s.img_url || null,
    }]));
    this.loaded = Date.now();
  }

  async get(number) {
    if (Date.now() - this.loaded > WEEK) await this.#load();
    return this.sets.get(number.includes('-') ? number : `${number}-1`) ?? null;
  }
}
