// Where the library lives: a local folder, or an S3-compatible bucket.
// Both use the same keys, sets/<number>/<file>.
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { AwsClient } from 'aws4fetch';

export class DiskStorage {
  constructor(dir) { this.dir = path.resolve(dir); }
  #path(key) { return path.join(this.dir, key); }
  async list(prefix) {
    const names = await fs.readdir(this.#path(prefix), { recursive: true, withFileTypes: true }).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
    return names.filter((d) => d.isFile() && !d.name.endsWith('.part')).map((d) => path.relative(this.dir, path.join(d.parentPath, d.name)).split(path.sep).join('/'));
  }
  async readText(key) { return fs.readFile(this.#path(key), 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; }); }
  async writeText(key, text) {
    const tmp = `${this.#path(key)}.${process.hrtime.bigint()}.part`;
    await fs.mkdir(path.dirname(tmp), { recursive: true });
    await fs.writeFile(tmp, text, { mode: 0o600 });
    await fs.rename(tmp, this.#path(key));
  }
  async putFile(key, file) {
    const tmp = `${this.#path(key)}.part`;
    await fs.mkdir(path.dirname(tmp), { recursive: true });
    await fs.copyFile(file, tmp); // the temp folder can be on another disk
    await fs.rename(tmp, this.#path(key));
  }
  // Returns { size, start, end, stream }, null when absent, or { size, invalid: true } for a bad range.
  async open(key, range) {
    const st = await fs.stat(this.#path(key)).catch(() => null);
    if (!st?.isFile()) return null;
    const size = st.size;
    let start = 0, end = size - 1;
    if (range) {
      start = range[0] === '' ? Math.max(0, size - Number(range[1])) : Number(range[0]);
      if (range[0] !== '' && range[1] !== '') end = Math.min(end, Number(range[1]));
      if (start > end) return { size, invalid: true };
    }
    return { size, start, end, stream: size ? createReadStream(this.#path(key), { start, end }) : Readable.from([]) };
  }
  async removeAll(prefix) { await fs.rm(this.#path(prefix), { recursive: true, force: true }); }
}

const decodeXml = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]);

export class BucketStorage {
  constructor({ endpoint, bucket, region, accessKeyId, secretAccessKey, pathStyle = false }) {
    const u = new URL(endpoint);
    this.base = pathStyle ? `${u.origin}/${bucket}` : `${u.protocol}//${bucket}.${u.host}`;
    this.aws = new AwsClient({ accessKeyId, secretAccessKey, region: region || 'auto', service: 's3', retries: 4 });
  }
  #url(key) { return `${this.base}/${key.split('/').map(encodeURIComponent).join('/')}`; }
  async #ok(res, what) {
    if (res.ok) return res;
    await res.body?.cancel();
    throw new Error(`Storage ${what} failed (${res.status})`);
  }
  async list(prefix) {
    const keys = [];
    for (let token = null; ;) {
      const q = new URLSearchParams({ 'list-type': '2', prefix, ...(token && { 'continuation-token': token }) });
      const xml = await (await this.#ok(await this.aws.fetch(`${this.base}/?${q}`), 'list')).text();
      for (const m of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) keys.push(decodeXml(m[1]));
      token = /<IsTruncated>true</.test(xml) ? decodeXml(/<NextContinuationToken>([\s\S]*?)</.exec(xml)?.[1] ?? '') : null;
      if (!token) return keys;
    }
  }
  async readText(key) {
    const res = await this.aws.fetch(this.#url(key));
    if (res.status === 404) { await res.body?.cancel(); return null; }
    return (await this.#ok(res, 'read')).text();
  }
  async writeText(key, text) { await (await this.#ok(await this.aws.fetch(this.#url(key), { method: 'PUT', body: text }), 'write')).body?.cancel(); }
  async putFile(key, file) {
    const { size } = await fs.stat(file);
    for (let i = 1; ; i++) {
      try {
        // Sign first, then stream: the file never has to fit in memory.
        const req = await this.aws.sign(this.#url(key), { method: 'PUT', headers: { 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' } });
        const headers = Object.fromEntries(req.headers);
        const res = await fetch(req.url, { method: 'PUT', headers: { ...headers, 'content-length': String(size) }, body: createReadStream(file), duplex: 'half' });
        await (await this.#ok(res, 'write')).body?.cancel();
        break;
      } catch (e) { if (i >= 3) throw e; await new Promise((r) => setTimeout(r, 500 * i)); }
    }
    const head = await this.#ok(await this.aws.fetch(this.#url(key), { method: 'HEAD' }), 'check');
    if (Number(head.headers.get('content-length')) !== size) throw new Error('Storage kept an incomplete file');
  }
  async open(key, range) {
    // fetch adds its own "identity" to ranged requests; a second one here would break the signature.
    const headers = range ? { range: `bytes=${range[0]}-${range[1]}` } : { 'accept-encoding': 'identity' };
    const res = await this.aws.fetch(this.#url(key), { headers });
    if (res.status === 404) { await res.body?.cancel(); return null; }
    if (res.status === 416) { await res.body?.cancel(); return { size: Number(res.headers.get('content-range')?.split('/')[1]) || 0, invalid: true }; }
    await this.#ok(res, 'read');
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
    const size = m ? Number(m[3]) : Number(res.headers.get('content-length'));
    return { size, start: m ? Number(m[1]) : 0, end: m ? Number(m[2]) : size - 1, stream: res.body ? Readable.fromWeb(res.body) : Readable.from([]) };
  }
  async removeAll(prefix) {
    for (const key of await this.list(prefix)) await (await this.#ok(await this.aws.fetch(this.#url(key), { method: 'DELETE' }), 'delete')).body?.cancel();
  }
}

export function storageFromEnv(env, dataDir) {
  if (!env.BUCKET_NAME) return new DiskStorage(dataDir);
  for (const k of ['BUCKET_ENDPOINT', 'BUCKET_ACCESS_KEY_ID', 'BUCKET_SECRET_ACCESS_KEY']) if (!env[k]) throw new Error(`BUCKET_NAME is set but ${k} is missing`);
  return new BucketStorage({ endpoint: env.BUCKET_ENDPOINT, bucket: env.BUCKET_NAME, region: env.BUCKET_REGION, accessKeyId: env.BUCKET_ACCESS_KEY_ID, secretAccessKey: env.BUCKET_SECRET_ACCESS_KEY, pathStyle: env.BUCKET_PATH_STYLE === 'true' });
}
