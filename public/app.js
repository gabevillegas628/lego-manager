const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null && k !== false)); return n; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(1)} MB`);
const fileUrl = (s, f) => `/files/${s.number}/${encodeURIComponent(f)}`;
let sets = [], filter = 'all', openSet = null, timer, shown = '';

async function api(path, opts = {}) {
  let res;
  try { res = await fetch(path, opts); } catch { throw new Error("Can't reach the library. Check your connection."); }
  if (res.status === 401 && path !== '/api/login') { $('app').hidden = true; $('login').hidden = false; $('pw').focus(); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? 'Something went wrong.');
  return body;
}

const busy = (s) => s.status === 'queued' || s.status === 'fetching';
const label = (s) => ({ queued: 'Waiting', fetching: 'Downloading', saved: `${plural(s.booklets.length, 'booklet')} saved`, missing: 'Not found, keep paper', error: 'Incomplete, keep paper' })[s.status];

async function load() {
  clearTimeout(timer);
  try {
    ({ sets } = await api('/api/sets'));
    $('login').hidden = true; $('app').hidden = false;
    render();
    timer = setTimeout(load, sets.some(busy) ? 2000 : 30000);
  } catch (e) { if ($('login').hidden) { $('app').hidden = false; $('addNote').textContent = e.message; timer = setTimeout(load, 10000); } }
}

const FILTERS = [['all', 'All', () => true], ['saved', 'Saved', (s) => s.status === 'saved'], ['keep', 'Keep paper', (s) => s.status === 'missing' || s.status === 'error'], ['busy', 'In progress', busy]];

function picture(s) { return el('div', { className: 'pic' }, s.picture ? el('img', { src: fileUrl(s, s.picture), alt: '', loading: 'lazy' }) : el('span', { textContent: s.number })); }

function render() {
  const now = JSON.stringify([sets, filter, $('search').value, $('sort').value]);
  if (now === shown) return;
  shown = now;
  if (filter === 'busy' && !sets.some(busy)) filter = 'all';
  $('filters').replaceChildren(...FILTERS.filter(([k]) => k !== 'busy' || sets.some(busy)).map(([k, name, test]) =>
    Object.assign(el('button', { type: 'button', textContent: `${name} ${sets.filter(test).length}`, onclick: () => { filter = k; render(); } }), { ariaPressed: String(k === filter) })));
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean), by = $('sort').value;
  const list = sets.filter(FILTERS.find(([k]) => k === filter)[2])
    .filter((s) => { const t = `${s.number} ${s.name ?? ''} ${s.theme ?? ''} ${s.year ?? ''}`.toLowerCase(); return words.every((w) => t.includes(w)); })
    .sort((a, b) => by === 'added' ? b.addedAt.localeCompare(a.addedAt) : by === 'number' ? parseInt(a.number) - parseInt(b.number) : by === 'year' ? (b.year ?? 0) - (a.year ?? 0) : (a[by] ?? '~').localeCompare(b[by] ?? '~') || (a.name ?? '').localeCompare(b.name ?? ''));
  const focus = document.activeElement?.dataset?.n;
  $('grid').replaceChildren(...list.map((s) => {
    const b = el('button', { className: 'card', type: 'button', onclick: () => detail(s.number) }, picture(s),
      el('span', { className: 'meta' }, el('span', { className: 'num', textContent: s.number }), el('b', { textContent: s.name ?? `Set ${s.number}` }), el('small', { textContent: [s.theme, s.year].filter(Boolean).join(', ') }), el('span', { className: `tag ${s.status}`, textContent: label(s) })));
    b.dataset.n = s.number;
    return el('li', {}, b);
  }));
  if (focus) document.querySelector(`[data-n="${CSS.escape(focus)}"]`)?.focus();
  $('empty').hidden = list.length > 0;
  $('empty').textContent = sets.length ? 'No sets match.' : 'Add your first set number above to start the library.';
  $('total').textContent = `${plural(sets.length, 'set')}, ${mb(sets.flatMap((s) => s.booklets).reduce((t, b) => t + b.bytes, 0))} of instructions.`;
  if (openSet) sets.some((s) => s.number === openSet) ? detail(openSet) : $('detail').close();
}

let detailShown = '';
function detail(n, message) {
  const s = sets.find((x) => x.number === n);
  const key = JSON.stringify([s, message]);
  if (openSet === n && key === detailShown) return;
  openSet = n; detailShown = key;
  const act = (fn) => async () => { try { await fn(); await load(); } catch (e) { detail(n, e.message); } };
  const upload = el('input', { type: 'file', className: 'vh', accept: 'application/pdf,image/jpeg,image/png,image/webp', multiple: true, onchange: act(async () => {
    const files = [...upload.files];
    for (const [i, f] of files.entries()) { detail(n, `Uploading ${i + 1} of ${files.length}`); await api(`/api/sets/${n}/upload`, { method: 'POST', headers: { 'content-type': f.type }, body: f }); }
    detail(n);
  }) });
  const advice = {
    saved: 'Check that these booklets match your paper ones before you recycle them.',
    missing: "LEGO's site has no instructions for this set. Keep the paper, or scan it and add the scan here.",
    error: `${s.problem ?? ''} Keep the paper for now and try again.`,
    queued: 'Waiting its turn.', fetching: 'Downloading from LEGO.',
  }[s.status];
  $('detail').replaceChildren(picture(s), el('div', { className: 'body' },
    el('div', {}, el('h2', { id: 'dName', textContent: s.name ?? `Set ${s.number}` }), el('p', { className: 'facts', textContent: [`Set ${s.number}`, s.theme, s.year, s.pieces && plural(s.pieces, 'piece')].filter(Boolean).join(', ') })),
    el('p', { className: `note tag ${s.status}`, textContent: advice }),
    el('ul', { className: 'books' }, ...s.booklets.map((b, i) => el('li', {},
      el('button', { type: 'button', className: 'primary open', onclick: () => view(s, b, i) }, `${b.from === 'you' ? 'Your scan' : 'Booklet'} ${i + 1}`, el('small', { textContent: mb(b.bytes) })),
      el('a', { className: 'btn', href: `${fileUrl(s, b.file)}?download`, textContent: 'Download', ariaLabel: `Download booklet ${i + 1}` })))),
    message && el('p', { role: 'status', textContent: message }),
    el('div', { className: 'acts' },
      el('button', { type: 'button', textContent: 'Check LEGO again', disabled: busy(s), onclick: act(() => api(`/api/sets/${n}/retry`, { method: 'POST' })) }),
      el('label', { className: 'btn' }, 'Add a scan', upload),
      el('button', { type: 'button', className: 'danger', textContent: 'Remove', onclick: (e) => {
        if (e.target.dataset.sure) return act(() => api(`/api/sets/${n}`, { method: 'DELETE' }))();
        e.target.dataset.sure = 1; e.target.textContent = 'Remove set and files?';
      } }),
      el('button', { type: 'button', textContent: 'Close', onclick: () => $('detail').close() }))));
  if (!$('detail').open) $('detail').showModal();
}
$('detail').addEventListener('close', () => { openSet = null; detailShown = ''; });
$('detail').addEventListener('click', (e) => { if (e.target === $('detail')) $('detail').close(); });

// ---- Page-by-page reader, which remembers where you stopped ----
// The page and its two neighbours sit side by side and slide together. Dragging the slider
// ("scrubbing") shows quick small renders instead, and the sharp page follows on release.
const GAP = 24, PREVIEW = 420, PREVIEWS_KEPT = 60;
let pdfjs, doc, page = 1, zoom = false, place, viewId = 0;
let pack = null, slides = new Map(), previews = new Map(), scrub = null, job = null, pumping = false, settle;

async function view(s, b) {
  const id = ++viewId;
  reset(); place = `page:${s.number}:${b.file}`;
  $('vMsg').textContent = ''; $('vPage').textContent = 'Opening';
  $('vImg').hidden = true; $('vImg').classList.remove('big');
  for (const c of ['vPrev', 'vNext', 'vRange']) $(c).disabled = true;
  $('viewer').showModal();
  if (!b.file.endsWith('.pdf')) { $('vImg').src = fileUrl(s, b.file); $('vImg').hidden = false; $('vPage').textContent = 'Scan'; return; }
  try {
    if (!pdfjs) { pdfjs = await import('/pdfjs/legacy/build/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/legacy/build/pdf.worker.min.mjs'; }
    const d = await pdfjs.getDocument({ url: fileUrl(s, b.file), disableAutoFetch: true, disableStream: true, rangeChunkSize: 524288, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/' }).promise;
    if (id !== viewId) return void d.loadingTask.destroy();
    doc = d; if (b.previews) loadPack(fileUrl(s, b.file), d);
    $('vRange').max = d.numPages; $('vRange').disabled = false;
    go(Math.min(Number(localStorage.getItem(place)) || 1, d.numPages));
  } catch (e) { if (id === viewId) failed(e); }
}
// The server's page previews, all in one small file. Without them, previews are drawn from the PDF, slowly.
async function loadPack(url, d) {
  try {
    const res = await fetch(`${url}?previews`);
    if (!res.ok) return;
    const buf = await res.arrayBuffer(), head = new Uint8Array(buf).indexOf(10);
    let at = head + 1;
    const pages = JSON.parse(new TextDecoder().decode(buf.slice(0, head))).map((n) => new Blob([buf.slice(at, at += n)], { type: 'image/jpeg' }));
    if (d !== doc || pages.length !== d.numPages) return;
    pack = pages;
    for (const s of slides.values()) placeholder(s);
  } catch (e) { console.warn('Previews:', e.message); }
}
async function placeholder(s) {
  if (!pack || s.drawn || scrub !== null) return;
  const d = doc, image = await createImageBitmap(pack[s.n - 1]).catch(() => null);
  if (image && d === doc && !s.drawn && scrub === null) { s.base ??= image; paint(s.canvas, image); size(s); }
}
function failed(e) { console.error(e); $('vPage').textContent = ''; $('vMsg').textContent = "This booklet didn't open here. Close this and use Download instead."; }
function reset() {
  job?.task?.cancel(); clearTimeout(settle);
  doc?.loadingTask.destroy(); doc = null; pack = null; scrub = null; zoom = false;
  slides.clear(); previews.clear(); $('vSlides').replaceChildren(); $('vSlides').classList.remove('gliding');
  $('vStage').classList.remove('zoomed', 'waiting'); $('vZoom').ariaPressed = 'false';
}

function position(s, dx = 0) { s.box.style.transform = `translateX(calc(${(s.n - page) * 100}% + ${(s.n - page) * GAP + dx}px))`; }
const arrange = (dx) => { for (const s of slides.values()) position(s, dx); };
function mount(n) {
  if (n < 1 || n > doc.numPages || slides.has(n)) return;
  const canvas = el('canvas'), s = { n, canvas, box: el('div', { className: 'slide' }, canvas), base: slides.get(page)?.base ?? null, drawn: '' };
  slides.set(n, s);
  const small = previews.get(n);
  if (small) { s.base = small.base; paint(canvas, small.canvas); }
  size(s); position(s); $('vSlides').append(s.box);
  if (!small) placeholder(s);
}
function trim() { for (const [n, s] of slides) if (Math.abs(n - page) > 1) { s.box.remove(); slides.delete(n); } }
function paint(to, from) { to.width = from.width; to.height = from.height; to.getContext('2d').drawImage(from, 0, 0); }

const zoomed = (n) => zoom && scrub === null && n === page;
function scaleFor(base, big) { const st = $('vStage'); return Math.min(st.clientWidth / base.width, st.clientHeight / base.height) * (big ? 2.2 : 1); }
function size(s) { if (!s.base) return; const k = scaleFor(s.base, zoomed(s.n)); s.canvas.style.width = `${s.base.width * k}px`; s.canvas.style.height = `${s.base.height * k}px`; }
const want = (s) => `${$('vStage').clientWidth}x${$('vStage').clientHeight}${zoomed(s.n) ? 'z' : ''}`;

function go(n, glide = false) {
  if (!doc || n < 1 || n > doc.numPages) return;
  const near = glide && Math.abs(n - page) === 1 && slides.has(page);
  clearTimeout(settle);
  if (near) { mount(n); void $('vSlides').offsetWidth; } // place it beside the old page, then slide both
  else for (const [k, s] of slides) if (k !== n) { s.box.remove(); slides.delete(k); }
  $('vSlides').classList.toggle('gliding', near);
  page = n; localStorage.setItem(place, n);
  mount(n);
  arrange();
  for (const s of slides.values()) { size(s); if (s.n !== n) s.box.scrollTo(0, 0); }
  const ready = () => { trim(); mount(n + 1); mount(n - 1); pump(); };
  if (near) settle = setTimeout(() => { $('vSlides').classList.remove('gliding'); ready(); }, 320); else ready();
  $('vRange').value = n; $('vPage').textContent = `${n} of ${doc.numPages}`;
  $('vPrev').disabled = n === 1; $('vNext').disabled = n === doc.numPages;
  pump();
}
const turn = (by) => go(page + by, true);

// One render at a time, always the one that matters most right now.
function next() {
  if (scrub !== null) return previews.has(scrub) ? null : { n: scrub, small: true };
  for (const n of [page, page + 1, page - 1]) { const s = slides.get(n); if (s && s.drawn !== want(s)) return { n, key: want(s), big: zoomed(n) }; }
  return null;
}
async function pump() {
  // Stop a sharp render that no longer matters. Previews always finish, so scrubbing keeps showing pages.
  if (job && !job.small && (scrub !== null || !slides.has(job.n) || job.key !== want(slides.get(job.n)))) job.task?.cancel();
  if (pumping) return;
  pumping = true;
  try {
    for (let j; doc && (j = next());) {
      const d = doc;
      job = j;
      try {
        if (j.small && pack) {
          const image = await createImageBitmap(pack[j.n - 1]);
          if (d === doc) keepPreview(j.n, { canvas: image, base: image });
          continue;
        }
        const p = await d.getPage(j.n), base = p.getViewport({ scale: 1 });
        if (d !== doc || (!j.small && scrub !== null)) continue;
        const css = scaleFor(base, j.big), longest = Math.max(base.width, base.height);
        const scale = j.small ? PREVIEW / longest : Math.min(css * (window.devicePixelRatio || 1), 4096 / longest);
        const vp = p.getViewport({ scale }), off = el('canvas', { width: Math.floor(vp.width), height: Math.floor(vp.height) });
        j.task = p.render({ canvas: off, canvasContext: off.getContext('2d'), viewport: vp });
        await j.task.promise;
        if (d !== doc) continue;
        if (j.small) {
          keepPreview(j.n, { canvas: off, base });
        } else {
          const s = slides.get(j.n);
          if (s) { s.base = base; s.drawn = j.key; paint(s.canvas, off); size(s); }
        }
      } catch (e) {
        if (d !== doc || e?.name === 'RenderingCancelledException') continue;
        if (!j.small) { failed(e); break; }
        console.error(e); break;
      }
    }
  } finally { pumping = false; job = null; }
}

function keepPreview(n, preview) {
  previews.set(n, preview);
  if (previews.size > PREVIEWS_KEPT) previews.delete(previews.keys().next().value);
  if (scrub !== null) showPreview(n);
}
// While scrubbing, one slide shows the newest preview; the label shows where the slider is.
function showPreview(n) {
  const small = previews.get(n), s = slides.get(page);
  if (small && s) { s.base = small.base; s.drawn = ''; paint(s.canvas, small.canvas); size(s); }
  $('vStage').classList.toggle('waiting', n !== scrub);
}
$('vRange').oninput = (e) => {
  if (!doc) return;
  if (scrub === null) { clearTimeout(settle); $('vSlides').classList.remove('gliding'); for (const [k, s] of slides) if (k !== page) { s.box.remove(); slides.delete(k); } arrange(); }
  scrub = Number(e.target.value);
  $('vPage').textContent = `${scrub} of ${doc.numPages}`;
  if (previews.has(scrub)) showPreview(scrub); else $('vStage').classList.add('waiting');
  pump();
};
$('vRange').onchange = (e) => {
  if (!doc) return;
  const n = Number(e.target.value);
  scrub = null; $('vStage').classList.remove('waiting');
  const s = slides.get(page); // it is showing a preview, so it must be drawn again
  if (s) { s.box.remove(); slides.delete(page); }
  go(n);
};

$('vPrev').onclick = () => turn(-1);
$('vNext').onclick = () => turn(1);
$('vClose').onclick = () => $('viewer').close();
$('vZoom').onclick = () => {
  zoom = !zoom; $('vZoom').ariaPressed = String(zoom); $('vStage').classList.toggle('zoomed', zoom); $('vImg').classList.toggle('big', zoom);
  if (doc) { for (const s of slides.values()) size(s); pump(); }
};
$('viewer').addEventListener('close', () => { viewId++; immerse(false); reset(); $('vImg').removeAttribute('src'); });
$('viewer').addEventListener('keydown', (e) => { if (e.target.id !== 'vRange') { if (e.key === 'ArrowRight') turn(1); if (e.key === 'ArrowLeft') turn(-1); } });

// Full screen hides the controls; a tap brings them back. Pages wider than tall turn the phone sideways.
let hint, dragged = false;
const frame = $('vFrame'), immersive = () => frame.classList.contains('immersive');
async function immerse(on) {
  if (on === immersive()) return;
  frame.classList.toggle('immersive', on); frame.classList.remove('controls');
  $('vFull').textContent = on ? 'Exit' : 'Full screen'; $('vFull').ariaLabel = on ? 'Exit full screen' : 'Full screen';
  clearTimeout(hint); $('vHint').hidden = !on;
  if (!on) { if (document.fullscreenElement) await document.exitFullscreen().catch(() => {}); return; }
  hint = setTimeout(() => { $('vHint').hidden = true; }, 2500);
  try {
    // Where a browser can't do this (some iPhones), hiding the controls still gives the page the whole window.
    await frame.requestFullscreen?.({ navigationUI: 'hide' });
    const { base } = slides.get(page) ?? {};
    if (document.fullscreenElement && base && base.width > base.height) await screen.orientation?.lock?.('landscape');
  } catch { /* a refused lock or full screen changes nothing else */ }
  if (!immersive() && document.fullscreenElement) document.exitFullscreen().catch(() => {}); // left while it was opening
}
$('vFull').onclick = () => immerse(!immersive());
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) immerse(false); });
$('vStage').addEventListener('click', () => { if (immersive() && !dragged) { frame.classList.toggle('controls'); $('vHint').hidden = true; } });

let drag = null;
$('vStage').addEventListener('pointerdown', (e) => {
  dragged = false;
  if (!doc || zoom || scrub !== null) return;
  if (drag) return release(false); // a second finger ends the swipe
  if (e.button) return;
  drag = { id: e.pointerId, x: e.clientX, dx: 0, at: e.timeStamp, speed: 0 };
  $('vStage').setPointerCapture(e.pointerId);
});
$('vStage').addEventListener('pointermove', (e) => {
  if (e.pointerId !== drag?.id) return;
  let dx = e.clientX - drag.x;
  if (Math.abs(dx) < 4 && !drag.dx) return;
  if ((dx > 0 && page === 1) || (dx < 0 && page === doc.numPages)) dx /= 3; // nothing further that way
  const dt = e.timeStamp - drag.at;
  if (dt > 0) drag.speed = 0.6 * ((dx - drag.dx) / dt) + 0.4 * drag.speed;
  dragged = true; drag.dx = dx; drag.at = e.timeStamp;
  $('vSlides').classList.remove('gliding');
  arrange(dx);
});
function release(turnPage, now = 0) {
  const { dx, speed, at } = drag; drag = null;
  if (!doc || !dx) return;
  const flick = now - at < 80 && Math.abs(speed) > 0.35 && Math.sign(speed) === Math.sign(dx);
  const to = page - Math.sign(dx);
  if (turnPage && to >= 1 && to <= doc.numPages && (flick || Math.abs(dx) > $('vStage').clientWidth * 0.25)) return turn(to - page);
  $('vSlides').classList.add('gliding'); arrange();
}
$('vStage').addEventListener('pointerup', (e) => { if (e.pointerId === drag?.id) release(true, e.timeStamp); });
$('vStage').addEventListener('pointercancel', (e) => { if (e.pointerId === drag?.id) release(false); });
let sizing; new ResizeObserver(() => { clearTimeout(sizing); sizing = setTimeout(() => { if (doc) { for (const s of slides.values()) size(s); pump(); } }, 150); }).observe($('vStage'));

$('add').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('numbers').value.trim()) return;
  try {
    const r = await api('/api/sets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ numbers: $('numbers').value }) });
    $('addNote').textContent = [r.added.length && `Added ${plural(r.added.length, 'set')}.`, r.already.length && `Already here: ${r.already.join(', ')}.`, r.bad.length && `Not set numbers: ${r.bad.join(', ')}.`].filter(Boolean).join(' ');
    $('numbers').value = r.bad.join(' '); $('numbers').focus();
    if (r.added.length) { filter = 'all'; $('search').value = ''; }
    load();
  } catch (err) { $('addNote').textContent = err.message; }
});
$('numbers').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('add').requestSubmit(); } });
$('numbers').addEventListener('input', (e) => { e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight + 2}px`; });
$('look').value = localStorage.getItem('look') ?? 'auto';
$('look').onchange = (e) => { localStorage.setItem('look', e.target.value); applyLook(); };
$('search').oninput = $('sort').onchange = render;
$('login').addEventListener('submit', async (e) => {
  e.preventDefault(); $('loginError').textContent = '';
  try { await api('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('pw').value }) }); $('pw').value = ''; shown = ''; load(); } catch (err) { $('loginError').textContent = err.message; }
});
load();
