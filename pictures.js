/* Keeps pictures out of the notes. A note holds only <img data-pic="fingerprint">; the picture itself is kept on
   this device and in the person's private folder at their school. Without a school this file does nothing,
   and pictures stay inside the notes as before. */
window.Pictures = (() => {
  const INLINE = /^data:image\/(jpeg|png|gif|webp);base64,/, DAY = 864e5;
  let bucket = null, folder, cacheName;
  const urls = new Map();              // fingerprint -> address of the picture for this visit
  let online = null, listed = 0;       // names in the online folder -> when they were added; and when we last looked

  const at = (id) => `/pictures/${id}`;
  const open = () => caches.open(cacheName);
  const must = ({ data, error }) => { if (error) throw error; return data; };
  const parse = (html) => { const t = document.createElement('template'); t.innerHTML = html || ''; return t; };   // a template loads nothing
  const used = (html) => [...new Set([...(html || '').matchAll(/data-pic="([0-9a-f]{64})"/g)].map((m) => m[1]))];
  const remember = (id, blob) => { if (!urls.has(id)) urls.set(id, URL.createObjectURL(blob)); return urls.get(id); };

  function start(client, userId, name) { bucket = client.storage.from('pictures'); folder = userId; cacheName = name; }

  /* ---------- on this device ---------- */
  // Takes a picture as text and keeps it. Null means it couldn't be kept, so it has to stay inside the note.
  async function add(dataUrl) {
    if (!bucket || !INLINE.test(dataUrl)) return null;
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
      await (await open()).put(at(id), new Response(blob, { headers: { 'content-type': blob.type } }));
      return { id, url: remember(id, blob) };
    } catch (e) { console.warn('Picture kept inside the note:', e.message); return null; }
  }
  async function load(id) {
    if (!bucket) return null;
    const cache = await open(), kept = await cache.match(at(id));
    if (kept) return kept.blob();
    if (!navigator.onLine) return null;
    const { data } = await bucket.download(`${folder}/${id}`);
    if (data) await cache.put(at(id), new Response(data, { headers: { 'content-type': data.type } })).catch(() => {});
    return data;
  }
  // Gets a note's pictures ready to show. Those that can't be reached are left out.
  const ready = (html) => (bucket ? Promise.all(used(html).filter((id) => !urls.has(id)).map(async (id) => {
    try { const blob = await load(id); if (blob) remember(id, blob); } catch (e) { console.warn('Picture not available:', e.message); }
  })) : Promise.resolve());
  const fill = (root) => root.querySelectorAll('img[data-pic]').forEach((img) => { const url = urls.get(img.dataset.pic); if (url && img.getAttribute('src') !== url) img.src = url; });
  const show = async (root) => { fill(root); await ready(root.innerHTML); fill(root); };
  // The note as it is saved: without this visit's addresses
  function clean(root) {
    if (!bucket || !root.querySelector('img[data-pic]')) return root.innerHTML;
    const t = parse(root.innerHTML);
    t.content.querySelectorAll('img[data-pic]').forEach((img) => img.removeAttribute('src'));
    return t.innerHTML;
  }
  // Moves pictures that are still inside a note out of it
  const hasInline = (html) => !!bucket && /src="data:image\/(jpeg|png|gif|webp);base64,/.test(html || '');
  async function unpack(html) {
    if (!hasInline(html)) return html;
    const t = parse(html);
    for (const img of t.content.querySelectorAll('img[src^="data:image/"]')) {
      const kept = await add(img.getAttribute('src'));
      if (kept) { img.dataset.pic = kept.id; img.removeAttribute('src'); }
    }
    return t.innerHTML;
  }
  // ...and back in, for an export that stands on its own
  async function pack(html) {
    if (!bucket || !used(html).length) return html;
    const t = parse(html);
    for (const img of t.content.querySelectorAll('img[data-pic]')) {
      const blob = await load(img.dataset.pic).catch(() => null); if (!blob) continue;
      img.src = await new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsDataURL(blob); });
      img.removeAttribute('data-pic');
    }
    return t.innerHTML;
  }

  /* ---------- online ---------- */
  async function look() {
    const found = new Map();
    for (let offset = 0; ; offset += 1000) {
      const files = must(await bucket.list(folder, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }));
      for (const f of files) found.set(f.name, Date.parse(f.created_at));
      if (files.length < 1000) break;
    }
    online = found; listed = Date.now();
  }
  // Called before a note is saved online, so a note never arrives before its pictures. `again`: look afresh.
  async function send(html, again) {
    const ids = used(html); if (!bucket || !ids.length) return;
    if (!online || again || Date.now() - listed > 36e5) await look();
    for (const id of ids) {
      if (online.has(id)) continue;
      const kept = await (await open()).match(at(id));
      if (!kept) { console.warn('Picture is no longer on this device:', id); continue; }
      const blob = await kept.blob(), { error } = await bucket.upload(`${folder}/${id}`, blob, { contentType: blob.type, cacheControl: '31536000' });
      if (error && !/exists|duplicate/i.test(`${error.message} ${error.error}`)) throw error;
      online.set(id, Date.now());
    }
  }
  // Pictures no lesson uses any more. Only call this when every lesson is here and sent.
  async function tidy(notes) {
    await look();
    const inUse = new Set(notes.flatMap(used));
    const extra = [...online].filter(([id, added]) => !inUse.has(id) && Date.now() - added > DAY).map(([id]) => id);
    for (let i = 0; i < extra.length; i += 100) must(await bucket.remove(extra.slice(i, i + 100).map((id) => `${folder}/${id}`)));
    extra.forEach((id) => online.delete(id));
    for (const note of notes) await send(note);   // in case another device removed one this device still uses
    const cache = await open();
    for (const r of await cache.keys()) { const id = r.url.split('/').pop(); if (!inUse.has(id) && !urls.has(id)) await cache.delete(r); }
  }
  // Fetches pictures ahead of time, so these notes open whole without a connection
  async function fetchAhead(notes) {
    const cache = await open();
    for (const id of new Set(notes.flatMap(used))) if (bucket && !await cache.match(at(id))) await load(id);
  }
  // Signing out. Without a bucket nothing still under way can put a picture back.
  const clear = async () => { if (bucket) { bucket = null; await caches.delete(cacheName); } };
  return { start, add, show, ready, fill, clean, unpack, hasInline, pack, send, tidy, fetchAhead, clear };
})();
