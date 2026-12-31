// Reads LEGO's public building-instructions page for a set.
const PAGE = (id) => `https://www.lego.com/en-us/service/building-instructions/${id}`;
const PDF_URL = /https:\/\/(?:assets\.prod\.dbix\.i\.lego\.com\/pdf\/[^"'\\\s<>?]+?\.pdf|www\.lego\.com\/cdn\/product-assets\/product\.bi\.[a-z.]*pdf\/[^"'\\\s<>?]+?\.pdf)/gi;
const IMG_URL = /https:\/\/imageresizer\.prod\.dbix\.i\.lego\.com\/legocdn\/[^"'\\\s<>?]+?\.(?:png|jpe?g|webp)/gi;

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', reg: '®', trade: '™' };
export function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
const text = (html) => decode(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

export function parseSetPage(html, id) {
  // URLs can sit in attributes or in JSON, where slashes and ampersands are escaped.
  const flat = html.replace(/\\u002[fF]/g, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const pdfs = [...new Set(flat.match(PDF_URL) ?? [])];
  const images = [...new Set(flat.match(IMG_URL) ?? [])];
  const image = images.find((u) => new RegExp(`/${id}[_.-][^/]*$`, 'i').test(u)) ?? images[0] ?? null;
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const body = text(html);
  const pieces = body.match(/([\d,]+)\s*(?:pieces|pcs)\b/i) ?? body.match(/\bpieces:?\s*([\d,]+)/i);
  const year = body.match(/\byear:?\s*((?:19|20)\d\d)\b/i);
  if (!h1) throw new Error('the page had no set details');
  // Labels read "Titanic (2/3)": the total tells us if we missed a booklet.
  const expected = Math.max(0, ...[...body.matchAll(/\(\d{1,2}\/(\d{1,2})\)\s*Download/gi)].map((m) => Number(m[1])));
  if (!pdfs.length) return { name: null, pieces: null, year: null, image: null, pdfs, expected };
  return {
    expected,
    name: text(h1[1]),
    pieces: pieces ? Number(pieces[1].replace(/,/g, '')) || null : null,
    year: year ? Number(year[1]) : null,
    image,
    pdfs,
  };
}

export async function lookup(number, fetchFn = fetch) {
  const id = number.split('-')[0];
  const url = PAGE(id);
  const res = await fetchFn(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; personal-instructions-archive)', accept: 'text/html', 'accept-language': 'en-US,en' },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 404) return { url, found: false, pdfs: [] };
  if (!res.ok) throw new Error(`LEGO's site answered ${res.status}`);
  const info = parseSetPage(await res.text(), id);
  return { url, found: info.pdfs.length > 0, ...info };
}
