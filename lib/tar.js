// Streams stored files as one plain .tar, reading one file at a time.
function header(name, size) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148); h.write('0', 156); h.write('ustar\0' + '00', 257);
  h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
export async function* tar(storage, keys) {
  for (const key of keys) {
    const f = await storage.open(key);
    if (!f) continue; // removed since the backup began
    yield header(key, f.size);
    let sent = 0;
    for await (const c of f.stream) { sent += c.length; yield c; }
    if (sent !== f.size) throw new Error(`${key} changed during the backup`);
    if (sent % 512) yield Buffer.alloc(512 - (sent % 512));
  }
  yield Buffer.alloc(1024);
}
