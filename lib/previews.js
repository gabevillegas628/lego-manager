// Small pictures of every page, packed in one file so the reader can fetch them in one go:
// a JSON list of sizes, a newline, then the JPEGs back to back.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export async function makePreviews(pdf, out) {
  const dir = await fs.mkdtemp(`${out}-`);
  try {
    await promisify(execFile)('pdftoppm', ['-q', '-jpeg', '-jpegopt', 'quality=55', '-scale-to', '420', pdf, path.join(dir, 'p')], { timeout: 10 * 60_000 });
    const files = (await fs.readdir(dir)).sort((a, b) => parseInt(a.slice(2)) - parseInt(b.slice(2)));
    if (!files.length) throw new Error('no pages');
    const pages = await Promise.all(files.map((f) => fs.readFile(path.join(dir, f))));
    await fs.writeFile(out, Buffer.concat([Buffer.from(`${JSON.stringify(pages.map((p) => p.length))}\n`), ...pages]));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
