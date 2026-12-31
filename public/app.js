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
      el('span', { className: 'meta' }, el('b', { textContent: s.name ?? `Set ${s.number}` }), el('small', { textContent: [s.number, s.theme, s.year].filter(Boolean).join(', ') }), el('span', { className: `tag ${s.status}`, textContent: label(s) })));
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
let pdfjs, doc, page = 1, zoom = false, place, drawing, viewId = 0;
async function view(s, b) {
  const id = ++viewId;
  doc = null; zoom = false; place = `page:${s.number}:${b.file}`;
  $('vZoom').ariaPressed = 'false'; $('vMsg').textContent = ''; $('vPage').textContent = 'Opening';
  $('vCanvas').hidden = $('vImg').hidden = true;
  $('vImg').classList.remove('big');
  for (const c of ['vPrev', 'vNext', 'vRange']) $(c).disabled = true;
  $('viewer').showModal();
  if (!b.file.endsWith('.pdf')) { $('vImg').src = fileUrl(s, b.file); $('vImg').hidden = false; $('vPage').textContent = 'Scan'; return; }
  try {
    if (!pdfjs) { pdfjs = await import('/pdfjs/legacy/build/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/legacy/build/pdf.worker.min.mjs'; }
    const d = await pdfjs.getDocument({ url: fileUrl(s, b.file), disableAutoFetch: true, disableStream: true, rangeChunkSize: 524288, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/' }).promise;
    if (id !== viewId) return void d.loadingTask.destroy();
    doc = d; $('vRange').max = d.numPages; $('vRange').disabled = false; $('vCanvas').hidden = false;
    await go(Math.min(Number(localStorage.getItem(place)) || 1, d.numPages));
  } catch (e) { if (id === viewId) { console.error(e); $('vPage').textContent = ''; $('vMsg').textContent = "This booklet didn't open here. Close this and use Download instead."; } }
}
async function go(n) {
  if (!doc || n < 1 || n > doc.numPages) return;
  page = n; localStorage.setItem(place, n);
  $('vRange').value = n; $('vPage').textContent = `Page ${n} of ${doc.numPages}`;
  $('vPrev').disabled = n === 1; $('vNext').disabled = n === doc.numPages;
  await draw();
}
async function draw() {
  const d = doc, n = page;
  drawing?.cancel();
  const p = await d.getPage(n);
  if (d !== doc || n !== page) return;
  const base = p.getViewport({ scale: 1 }), st = $('vStage');
  const fit = Math.min(st.clientWidth / base.width, st.clientHeight / base.height) * (zoom ? 2.2 : 1);
  const ratio = Math.min(window.devicePixelRatio || 1, 4096 / (Math.max(base.width, base.height) * fit));
  const vp = p.getViewport({ scale: fit * ratio });
  // Draw off screen so the old page stays up until the new one is ready.
  const off = el('canvas', { width: Math.floor(vp.width), height: Math.floor(vp.height) });
  const task = (drawing = p.render({ canvas: off, canvasContext: off.getContext('2d'), viewport: vp }));
  try { await task.promise; } catch (e) { if (e?.name === 'RenderingCancelledException') return; throw e; }
  if (d !== doc || n !== page) return;
  const c = $('vCanvas');
  c.width = off.width; c.height = off.height; c.style.width = `${off.width / ratio}px`; c.style.height = `${off.height / ratio}px`;
  c.getContext('2d').drawImage(off, 0, 0);
  if (n < d.numPages) d.getPage(n + 1).catch(() => {});
}
const turn = (by) => go(page + by).catch(console.error);
$('vPrev').onclick = () => turn(-1);
$('vNext').onclick = () => turn(1);
$('vRange').oninput = (e) => { $('vPage').textContent = `Page ${e.target.value} of ${doc.numPages}`; };
$('vRange').onchange = (e) => go(Number(e.target.value)).catch(console.error);
$('vClose').onclick = () => $('viewer').close();
$('vZoom').onclick = () => { zoom = !zoom; $('vZoom').ariaPressed = String(zoom); $('vImg').classList.toggle('big', zoom); if (doc) draw().catch(console.error); };
$('viewer').addEventListener('close', () => { viewId++; drawing?.cancel(); doc?.loadingTask.destroy(); doc = null; $('vImg').removeAttribute('src'); });
$('viewer').addEventListener('keydown', (e) => { if (e.target.id !== 'vRange') { if (e.key === 'ArrowRight') turn(1); if (e.key === 'ArrowLeft') turn(-1); } });
let touch;
$('vStage').addEventListener('touchstart', (e) => { touch = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
$('vStage').addEventListener('touchend', (e) => { if (!touch || zoom) return; const t = e.changedTouches[0], x = t.clientX - touch[0], y = t.clientY - touch[1]; if (Math.abs(x) > 50 && Math.abs(x) > 2 * Math.abs(y)) turn(x < 0 ? 1 : -1); });
let sizing; addEventListener('resize', () => { clearTimeout(sizing); sizing = setTimeout(() => doc && draw().catch(console.error), 150); });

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
$('search').oninput = $('sort').onchange = render;
$('login').addEventListener('submit', async (e) => {
  e.preventDefault(); $('loginError').textContent = '';
  try { await api('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('pw').value }) }); $('pw').value = ''; shown = ''; load(); } catch (err) { $('loginError').textContent = err.message; }
});
load();
