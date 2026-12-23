

/* ======================================================= service worker */
function serve() {
const enc = new TextEncoder(), dec = new TextDecoder();
const store = 'portware-files', kept = 'portware-' + VERSION;

/* ---------- network: many files per Worker request ---------- */
// auto: a short wait gathers what a page asks for at once. saver waits longer, speed hardly at all.
// While one request is still out, the next batch keeps filling until that one is done (or `busy` ms pass).
const MODES = {auto: {wait: 22, max: 40, busy: 130}, saver: {wait: 90, max: 44, busy: 320}, speed: {wait: 3, max: 12, busy: 3}};
let mode = MODES.auto;
const lanes = {a: {q: [], timer: 0, out: 0}, d: {q: [], timer: 0, out: 0}};   // a: page files, d: data requests

// Video and other long streams always travel by themselves: that way they come in only as fast as they're watched,
// and stop the moment the page lets go of them.
const LONG = /\/videoplayback\b|\.(?:m4s|ts|mp4|m4v|m4a|webm|mov|mp3|aac|ogg|flac|cmfv|cmfa|zip|iso|dmg|exe|apk)(?:[?#]|$)/i, STREAM = /^(?:video|audio)\/|yt-ump|mp2t|event-stream/i;
const longs = new Set(), place = url => { const u = new URL(url); return u.host + u.pathname.replace(/[^/]*$/, ''); };
const isLong = url => LONG.test(url) || longs.has(place(url));
const learn = (url, headers) => { const h = n => headers.find(x => x[0].toLowerCase() === n)?.[1] || ''; if (STREAM.test(h('content-type')) || +h('content-length') > 4e6) { if (longs.size > 200) longs.clear(); longs.add(place(url)); } };
function net(job) {
  // job: {url, method, headers: [[k, v]], body: Uint8Array | null, dest, signal}
  const h = name => job.headers.find(x => x[0] === name)?.[1] || '';
  const alone = job.dest === 'document' && !job.inner || job.dest === 'video' || job.dest === 'audio' || h('range') || isLong(job.url) || h('accept').includes('event-stream') || job.body?.length > 262144;
  if (alone) return single(job);
  return new Promise((done, fail) => {
    const lane = job.dest ? lanes.a : lanes.d;
    lane.q.push({job, done, fail});
    // farewell pings can ride along with whatever goes next
    if (job.late && mode !== MODES.speed) { if (!lane.timer) { lane.timer = setTimeout(flush, 4000, lane); lane.lazy = true; } return; }
    if (lane.lazy) { clearTimeout(lane.timer); lane.timer = 0; lane.lazy = false; }
    if (weight(lane) >= mode.max) flush(lane);
    else if (!lane.timer) lane.timer = setTimeout(flush, lane.out ? mode.busy : lane.solo > 2 && mode !== MODES.saver ? 1 : mode.wait, lane);
  });
}
// a page costs the server one extra lookup, so it counts twice
const weight = lane => lane.q.reduce((n, b) => n + (b.job.dest === 'document' ? 2 : 1), 0);
function flush(lane) {
  clearTimeout(lane.timer); lane.timer = 0; lane.lazy = false;
  let k = 0; for (let w = 0; k < lane.q.length; k++) if ((w += lane.q[k].job.dest === 'document' ? 2 : 1) > mode.max) break;
  const batch = lane.q.splice(0, k);
  if (lane.q.length) lane.timer = setTimeout(flush, 0, lane);
  if (!batch.length) return;
  lane.solo = batch.length === 1 ? (lane.solo || 0) + 1 : 0;
  lane.out++;
  const over = () => { lane.out--; if (lane.q.length && lane.timer && !lane.lazy && !lane.out && mode === MODES.auto) flush(lane); };
  if (batch.length === 1) { const {job, done, fail} = batch[0]; single(job).then(done, fail).finally(over); return; }
  many(batch, lane === lanes.a).catch(e => batch.forEach(b => b.fail(e))).finally(over);
}
const brief = j => ({u: j.url, m: j.method, h: j.headers, b: j.body?.length || 0});

async function single(job) {                              // body streams straight through the Worker
  const info = encodeURIComponent(JSON.stringify(brief(job)));
  if (info.length > 14000) return new Promise((done, fail) => many([{job, done, fail}], false).catch(fail));
  const stop = new AbortController(), late = setTimeout(() => stop.abort(), 30000);     // a site that never answers
  if (job.signal?.aborted) stop.abort(); job.signal?.addEventListener('abort', () => stop.abort());
  const r = await fetch('/net/one', {method: 'POST', headers: {'x-ask': info}, body: job.body, signal: stop.signal}).finally(() => clearTimeout(late));
  if (!r.headers.has('x-got')) throw new Error(r.status === 429 || r.status === 503 ? 'limit' : 'network');
  const got = JSON.parse(decodeURIComponent(r.headers.get('x-got')));
  if (got.e) throw new Error(got.e);
  return {status: got.s, text: got.t, headers: got.h, body: r.body, stop};
}

const glue = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
async function many(batch, files) {
  const head = enc.encode(JSON.stringify(batch.map(b => brief(b.job)))), size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, head.length);
  const r = await fetch('/net/many', {method: 'POST', headers: files ? {'x-files': '1'} : {}, body: glue([size, head, ...batch.map(b => b.job.body || new Uint8Array(0))])});
  if (!r.ok) throw new Error(r.status === 429 || r.status === 503 ? 'limit' : 'network');
  // frames come back as they are ready: kind (1 byte), which file (2), length (4), data
  const reader = r.body.getReader(), open = new Map();
  let have = new Uint8Array(0);
  const need = async k => {
    if (have.length >= k) return true;
    const parts = [have]; let total = have.length;
    while (total < k) { const {done, value} = await reader.read(); if (done) return false; parts.push(value); total += value.length; }
    have = new Uint8Array(total); let at = 0;
    for (const p of parts) { have.set(p, at); at += p.length; }
    return true;
  };
  const left = new Set(batch.keys());
  let room = null;                                        // called when the page has read some more
  // when nobody wants what's left, hang up
  const drop = id => { open.delete(id); left.delete(id); room?.(); if (!left.size) reader.cancel().catch(() => {}); };
  try {
    while (await need(7)) {
      const v = new DataView(have.buffer, have.byteOffset), kind = v.getUint8(0), id = v.getUint16(1), len = v.getUint32(3);
      if (!await need(7 + len)) break;
      const data = have.subarray(7, 7 + len); have = have.subarray(7 + len);
      if (kind === 1) {
        const got = JSON.parse(dec.decode(data));
        learn(batch[id].job.url, got.h);
        const body = new ReadableStream({start(c) { open.set(id, c); }, pull() { room?.(); }, cancel() { drop(id); }}, {highWaterMark: 2e6, size: x => x.length});
        batch[id].job.signal?.addEventListener('abort', () => { try { open.get(id)?.error(new DOMException('Aborted', 'AbortError')); } catch {} drop(id); });
        batch[id].done({status: got.s, text: got.t, headers: got.h, body});
      } else if (kind === 2) {
        const c = open.get(id); try { c?.enqueue(data.slice()); } catch {}
        // the last one going shouldn't pile up faster than it's read
        while (left.size === 1 && open.get(id)?.desiredSize <= 0) await new Promise(ok => { room = ok; }); room = null;
      }
      else if (kind === 3) { left.delete(id); try { open.get(id)?.close(); } catch {} open.delete(id); }
      else { left.delete(id); const e = new Error(dec.decode(data) || 'network'); batch[id].fail(e); try { open.get(id)?.error(e); } catch {} open.delete(id); }
    }
  } finally {
    for (const id of left) { const e = new Error('cut off'); batch[id].fail(e); try { open.get(id)?.error(e); } catch {} }
  }
}

/* ---------- cookies: one jar per site, kept in this browser ---------- */
let jar = {};                                             // host -> {name|path: {n, v, p, x, s, o, z}}
let saving = 0;
const db = new Promise((ok, no) => { const r = indexedDB.open('portware', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const kv = (how, ...a) => db.then(d => new Promise((ok, no) => { const r = d.transaction('kv', how === 'get' ? 'readonly' : 'readwrite').objectStore('kv')[how](...a); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }));
const ready = Promise.all([kv('get', 'jar'), kv('get', 'mode')]).then(([j, m]) => { jar = j || {}; mode = MODES[m] || mode; }).catch(() => {});
const keepJar = () => { clearTimeout(saving); saving = setTimeout(() => kv('put', jar, 'jar').catch(() => {}), 150); };

function setCookie(line, url, fromScript) {
  const [pair, ...opts] = line.split(';'), eq = pair.indexOf('='), n = pair.slice(0, eq < 0 ? 0 : eq).trim(), v = pair.slice(eq + 1).trim();
  if (!n && !v) return;
  const o = {}; for (const x of opts) { const k = x.indexOf('='); o[(k < 0 ? x : x.slice(0, k)).trim().toLowerCase()] = k < 0 ? '' : x.slice(k + 1).trim(); }
  if (fromScript && 'httponly' in o) return;
  let host = url.hostname, wide = 0;
  if (o.domain) { const d = o.domain.replace(/^\./, '').toLowerCase(); if (d !== host) { if (!host.endsWith('.' + d) || !d.includes('.')) return; } host = d; wide = 1; }
  if ('secure' in o && url.protocol !== 'https:' && url.hostname !== 'localhost') return;
  const p = o.path?.startsWith('/') ? o.path : url.pathname.replace(/\/[^/]*$/, '') || '/';
  let x = 0;
  if ('max-age' in o) x = Date.now() + Number(o['max-age']) * 1000 || 1; else if (o.expires) x = Date.parse(o.expires) || 0;
  const box = jar[host] || (jar[host] = {}), key = n + '|' + p, old = box[key];
  if (fromScript && old?.o) return;
  if (x && x <= Date.now()) delete box[key];
  else box[key] = {n, v, p, x, w: wide, s: 'secure' in o ? 1 : 0, o: 'httponly' in o ? 1 : 0, z: (o.samesite || 'lax').toLowerCase()[0]};
  keepJar();
}
function cookiesFor(url, {script, cross, nav} = {}) {
  const found = [], now = Date.now(), secure = url.protocol === 'https:' || url.hostname === 'localhost';
  for (let h = url.hostname, first = true; h; first = false, h = h.includes('.') ? h.slice(h.indexOf('.') + 1) : '') {
    for (const [k, c] of Object.entries(jar[h] || {})) {
      if (c.x && c.x <= now) { delete jar[h][k]; continue; }
      if (!first && !c.w || c.s && !secure || script && c.o || cross && !(c.z === 'n' || nav && c.z === 'l')) continue;
      if (url.pathname === c.p || url.pathname.startsWith(c.p.endsWith('/') ? c.p : c.p + '/')) found.push(c);
    }
  }
  return found.sort((a, b) => b.p.length - a.p.length).map(c => c.n ? `${c.n}=${c.v}` : c.v).join('; ');
}
const site = h => /^[\d.]+$/.test(h) ? h : h.split('.').slice(/\.(?:co|com|net|org|gov|ac|edu)\.[a-z]{2}$/.test(h) ? -3 : -2).join('.');

/* ---------- files kept in the browser, so a second visit costs nothing ---------- */
const KEEP = new Set(['script', 'style', 'image', 'font', 'manifest', 'worker', 'track']);
function lifetime(headers, url, dest) {
  const h = n => headers.find(x => x[0].toLowerCase() === n)?.[1] || '', cc = h('cache-control').toLowerCase();
  if (/no-store/.test(cc) || !dest && !/max-age=[1-9]\d/.test(cc)) return 0;
  // a name with a fingerprint in it never changes what's inside
  if (!/no-cache/.test(cc) && (/[._\-\/](?=[a-f]*\d)[0-9a-f]{8,}[._\-\/]/.test(url) || /[._-](?=[^./]*\d)(?=[^./]*[A-Z])(?=[^./]*[a-z])[A-Za-z0-9_-]{8,}\.(?:m?js|css|woff2?)(?:$|\?)/.test(url))) return 604800;
  if (/no-cache/.test(cc) || /\*|cookie|authorization/i.test(h('vary'))) return 0;
  const age = /max-age=(\d+)/.exec(cc);
  const least = dest === 'font' ? 604800 : dest === 'image' ? /favicon|apple-touch/.test(url) ? 86400 : 600 : 300;      // short-lived files still last a little while
  if (age) return +age[1] >= 60 ? Math.max(+age[1], least) : +age[1];
  if (h('expires')) return Math.max(0, (Date.parse(h('expires')) - Date.now()) / 1000) || 0;
  const made = Date.parse(h('last-modified'));               // what browsers do: a tenth of how old it already is
  return Math.max(least, Math.min(86400, made ? (Date.now() - made) / 10000 : 600));
}
const slot = (url, dest) => new Request(`${HOME}/~kept/${dest === 'script' ? 'js' : 'raw'}/${encodeURIComponent(url)}`);
async function recall(url, dest) {
  try {
    const c = await caches.open(kept), k = slot(url, dest), hit = await c.match(k);
    if (!hit) return;
    if (+hit.headers.get('x-until') < Date.now()) { c.delete(k); return; }
    return hit;
  } catch {}
}
let puts = 0;
const soon = new Map(), saved = new Map();              // files on their way, and what to call once they're kept
function remember(url, dest, res, seconds) {
  const copy = res.clone(), h = new Headers(copy.headers);
  h.set('x-until', Date.now() + Math.min(seconds, 2592000) * 1000);
  caches.open(kept).then(async c => {
    const body = await copy.arrayBuffer();      // plain bytes: Safari can lose Blobs when your page sits in a frame
    if (body.byteLength < 8e6) await c.put(slot(url, dest), new Response(body, {status: 200, headers: h}));
    saved.get(url)?.(); saved.delete(url);
    if (++puts % 200 === 0) { const all = await c.keys(); if (all.length > 1500) for (const k of all.slice(0, all.length - 1200)) c.delete(k); }
  }).catch(() => {});
  return res;
}

/* ---------- requests ---------- */
const DROP = /^(?:content-security-policy|content-security-policy-report-only|x-frame-options|set-cookie|content-encoding|content-length|transfer-encoding|strict-transport-security|cross-origin-.*|report-to|reporting-endpoints|nel|clear-site-data|link|permissions-policy|referrer-policy|refresh|alt-svc|service-worker-.*|origin-agent-cluster|document-policy|sourcemap|x-sourcemap|location)$/i;
const HUSH = /^(?:host|cookie|referer|origin|sec-fetch-.*|content-length|connection|accept-encoding|x-forwarded.*|cf-.*|dnt|save-data|upgrade-insecure-requests|service-worker.*|purpose|sec-purpose)$/i;
const where = new Map();                                  // client id -> the real address it shows
const homes = new Set();                                  // your own pages, which are left alone
const EMPTY = new Set([101, 204, 205, 304]);

async function pull(req, url, from, dest, inner) {
  await ready;
  const nav = req.mode === 'navigate';
  let method = req.method, body = method === 'GET' || method === 'HEAD' ? null : new Uint8Array(await req.arrayBuffer());
  if (body && !body.length) body = null;
  const src = from ? new URL(from) : null;
  const plain = [];
  for (const [k, v] of req.headers) if (!HUSH.test(k)) plain.push([k, v]);
  // Safari and Firefox leave these for the browser to add, but the browser isn't the one asking
  if (!req.headers.has('user-agent')) plain.push(['user-agent', navigator.userAgent]);
  if (!req.headers.has('accept-language')) plain.push(['accept-language', (navigator.languages || ['en-US', 'en']).slice(0, 4).map((l, i) => i ? `${l};q=${(1 - i / 10).toFixed(1)}` : l).join(',')]);
  for (let hop = 0, at = new URL(url); ; hop++) {
    const cross = src && site(src.hostname) !== site(at.hostname);
    const headers = plain.slice();
    if (src) headers.push(['referer', src.origin === at.origin ? src.href.split('#')[0] : src.origin + '/']);
    if (src && (method !== 'GET' && method !== 'HEAD' || req.mode === 'cors' && src.origin !== at.origin)) headers.push(['origin', src.origin]);
    headers.push(['sec-fetch-dest', nav ? 'document' : req.destination || 'empty'], ['sec-fetch-mode', nav ? 'navigate' : req.mode === 'same-origin' ? 'cors' : req.mode], ['sec-fetch-site', !src ? 'none' : src.origin === at.origin ? 'same-origin' : cross ? 'cross-site' : 'same-site']);
    if (nav) headers.push(['upgrade-insecure-requests', '1']);
    if (nav || req.credentials !== 'omit') { const c = cookiesFor(at, {cross, nav: nav && method === 'GET'}); if (c) headers.push(['cookie', c]); }
    const r = await net({url: at.href.split('#')[0], method, headers, body, dest, inner: inner && nav, late: req.keepalive && !nav && !dest, signal: dest ? undefined : req.signal});
    const set = r.headers.filter(h => h[0].toLowerCase() === 'set-cookie');
    if (set.length) { for (const [, v] of set) setCookie(v, at); await tellCookies(at.hostname).catch(() => {}); }          // before the reply, so scripts see them right away
    const to = r.status >= 300 && r.status < 400 && r.headers.find(h => h[0].toLowerCase() === 'location')?.[1];
    r.url = at;
    if (!to || nav || req.redirect === 'manual') { r.to = to && join(to, at.href); return r; }
    r.body?.cancel().catch(() => {});
    if (req.redirect === 'error' || hop > 15) throw new Error('redirect');
    const next = new URL(to, at);
    if (!isWeb(next.href)) throw new Error('redirect');
    if (!next.hash) next.hash = at.hash;
    if (r.status === 303 && method !== 'HEAD' || r.status < 303 && method === 'POST') { method = 'GET'; body = null; for (let i = plain.length; i--;) if (/^content-/i.test(plain[i][0])) plain.splice(i, 1); }
    if (next.origin !== at.origin) for (let i = plain.length; i--;) if (plain[i][0].toLowerCase() === 'authorization') plain.splice(i, 1);
    at = next;
  }
}
async function tellCookies(host) {
  for (const c of await self.clients.matchAll({includeUncontrolled: true})) {
    const real = where.get(c.id) || toReal(c.url);
    if (real && site(new URL(real).hostname) === site(host)) c.postMessage({$pw: 'cookie', cookie: cookiesFor(new URL(real), {script: true})});
  }
}
const clean = r => { const h = new Headers(); for (const [k, v] of r.headers) if (!DROP.test(k)) try { h.append(k, v); } catch {} return h; };
const charset = (h, bytes) => { let c = /charset\s*=\s*["']?([\w-]+)/i.exec(h || '')?.[1] || (bytes && /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 2048)))?.[1]) || 'utf-8'; try { return new TextDecoder(c); } catch { return new TextDecoder(); } };

async function frame(e, url) {                            // a page or a frame inside one
  const id = e.resultingClientId, from = toReal(e.request.referrer);
  try {
    const r = await pull(e.request, url, from, 'document', !!from && where.has(e.clientId));
    if (r.to) return new Response(null, {status: r.status === 303 || r.status < 303 ? 302 : r.status, headers: {location: isWeb(r.to) ? toProxy(r.to) : r.to}});
    if (id) where.set(id, url);
    const h = clean(r), type = h.get('content-type') || '';
    if (EMPTY.has(r.status)) return new Response(null, {status: r.status, headers: h});
    if (!/html|^$/i.test(type) || /attachment/i.test(h.get('content-disposition') || '')) return new Response(r.body, {status: r.status, statusText: r.text, headers: h});
    // nothing in here may load a frame that isn't proxied
    h.set('content-security-policy', `frame-src 'self' blob: data:${url.startsWith('http:') && HOME.startsWith('https:') ? '; upgrade-insecure-requests' : ''}`);
    h.set('content-type', 'text/html; charset=utf-8');
    h.set('referrer-policy', 'same-origin');
    h.set('x-dns-prefetch-control', 'off');
    h.set('cache-control', 'no-store');
    const real = new URL(url), html = new HtmlRewriter(url, headFor(url, {from, cookie: cookiesFor(real, {script: true})}));
    let text;
    const body = r.body.pipeThrough(new TransformStream({
      transform(chunk, c) {
        text ||= charset(type, chunk);
        const o = html.push(text.decode(chunk, {stream: true}), false); if (o) c.enqueue(enc.encode(o));
      },
      flush(c) { c.enqueue(enc.encode(html.push(text ? text.decode() : '', true))); }
    }));
    return new Response(body, {status: r.status, statusText: r.text, headers: h});
  } catch (x) {
    return new Response(sorry(url, x.message), {status: 502, headers: {'content-type': 'text/html; charset=utf-8'}});
  }
}
const sorry = (url, why) => {
  const host = new URL(url).hostname.replace(/[<&]/g, '');
  const say = why === 'limit' ? ['Too many requests', 'Try again in a little while.'] : [`${host} didn't load`, "The site may be down, or it may not work through a proxy. Check the address or try again."];
  return `<!doctype html><meta name=viewport content="width=device-width"><title>${say[0]}</title><style>body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:12px;padding:24px;text-align:center;background:#0b0c0d;color:#f1f3f4;font:17px/1.5 system-ui}h1{margin:0;font-size:28px;line-height:1.15}p{margin:0 0 14px;color:#a3abb0;max-width:36ch}button{height:48px;padding:0 26px;border:0;border-radius:24px;font:inherit;background:#f1f3f4;color:#111}</style><h1>${say[0]}</h1><p>${say[1]}</p><button onclick="location.reload()">Try again</button>`;
};

const ASSET = /^[^?#]+\.(?:m?js|css|woff2?|ttf|svg|png|jpe?g|webp|avif|gif|wasm)(?:[?#]|$)/i;
// Safari and Firefox don't always pass it on when a page stops reading, so pages say so themselves.
const streams = new Map(); let streamId = 0;
function drop(client, id) { for (const [k, s] of streams) if (s.client === client && (id === 'all' || id === k)) { streams.delete(k); s.stop.abort(); } }
async function file(e, url, from) {                       // everything a page loads
  const req = e.request, dest = req.destination, js = dest === 'script' || dest === 'worker' || dest === 'sharedworker' || dest === 'serviceworker';
  // an http page's own files get upgraded to https on the way here; put them back
  if (from?.startsWith('http:') && url.startsWith('https:') && new URL(from).host === new URL(url).host) url = 'http' + url.slice(5);
  const fresh = req.cache === 'reload' || req.cache === 'no-store' || req.cache === 'no-cache' || req.headers.has('range');
  // scripts and styles a page fetches by hand are kept too, but only if the site says how long
  const may = req.method === 'GET' && !fresh && (KEEP.has(dest) || !dest && ASSET.test(url));
  if (may) {
    const hit = await recall(url, js ? 'script' : dest); if (hit) return hit;
    if (dest === 'script') {                                // some sites fetch scripts early as if they were pictures
      const early = await (soon.get(url)?.then(() => recall(url, 'image')) || recall(url, 'image'));
      if (early) { const code = await early.text(), h = new Headers(early.headers); let out; try { out = rewriteJs(code, SAFARI ? url : ''); } catch { out = code; } h.set('content-type', 'text/javascript; charset=utf-8'); return remember(url, 'script', new Response(out, {headers: h}), 86400); }
    }
  }
  const asked = pull(req, url, from, dest);
  if (may && !js) { let done; const p = new Promise(ok => { done = ok; }); soon.set(url, p); const end = () => { if (soon.get(url) === p) soon.delete(url); done(); }; saved.set(url, end); asked.catch(end); setTimeout(end, 4000); }
  const r = await asked;
  const h = clean(r);
  h.set('access-control-allow-origin', HOME); h.set('access-control-allow-credentials', 'true');
  if (r.to) return new Response(null, {status: r.status, headers: {location: r.to}});
  if (EMPTY.has(r.status)) return new Response(null, {status: r.status, statusText: r.text, headers: h});
  let body = r.body;
  if (js && r.status < 400) {
    const text = charset(h.get('content-type')).decode(await new Response(body).arrayBuffer()), moved = r.url.href.split('#')[0] !== url.split('#')[0] ? r.url.href : '';
    try { body = rewriteJs(text, SAFARI ? r.url.href : moved); } catch { body = text; }
    // a worker gets the engine built in, which works whichever kind it is; one that imports needs it as an import
    if (dest !== 'script') body = new URL(req.url).pathname.startsWith(PM) ? `import ${JSON.stringify(HOME + ENGINE)};${body}` : `${await (await own()).clone().text()}\n;${body}`;
    h.set('content-type', 'text/javascript; charset=utf-8');
  }
  if (r.stop && e.clientId && isLong(url)) {                // so it can be stopped when the page lets go
    const id = String(++streamId); h.set('x-pw-stream', id); streams.set(id, {stop: r.stop, client: e.clientId});
    if (streams.size > 300) streams.delete(streams.keys().next().value);
  }
  const res = new Response(body, {status: r.status, statusText: r.text, headers: h}), life = may && r.status === 200 ? lifetime(r.headers, url, dest) : 0;
  if (life > 0) return remember(url, js ? 'script' : dest, res, life);
  saved.get(url)?.(); saved.delete(url);
  return res;
}

async function own() {                                    // the engine itself, for proxied pages
  const c = await caches.open(store), hit = await c.match(ENGINE);
  if (hit) return hit;
  const r = await fetch('/portware.js');
  if (r.ok) await c.put(ENGINE, r.clone());
  return r;
}

self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(store).then(async c => { const r = await fetch('/portware.js', {cache: 'reload'}); if (r.ok) await c.put(ENGINE, r);  })); });
self.addEventListener('activate', e => e.waitUntil((async () => { await self.clients.claim(); for (const k of await caches.keys()) if (/^portware-\d/.test(k) && k !== kept) await caches.delete(k); })()));

self.addEventListener('message', e => {
  const m = e.data;
  if (m?.$pw === 'home') { homes.add(e.source.id); e.waitUntil(ready.then(() => { if (MODES[m.mode]) { mode = MODES[m.mode]; kv('put', m.mode, 'mode').catch(() => {}); } if (e.ports[0]) e.ports[0].postMessage(1); })); }
  else if (m?.$pw === 'cookie') { const u = where.get(e.source?.id) || toReal(e.source?.url || '') || m.url; e.waitUntil(ready.then(() => { setCookie(m.set, new URL(u), true); })); }
  else if (m?.$pw === 'forget') e.waitUntil(Promise.all([m.data && kv('put', jar = {}, 'jar'), m.files && caches.delete(kept)]));
});

self.addEventListener('fetch', e => {
  const req = e.request, u = new URL(req.url), ours = u.origin === HOME;
  if (!/^https?:$/.test(u.protocol)) return;
  if (ours && u.pathname === ENGINE) return e.respondWith(own());
  if (ours && u.pathname === '/~drop') { drop(e.clientId, u.search.slice(1)); return e.respondWith(new Response(null, {status: 204})); }
  const real = ours ? toReal(req.url) : null;
  if (req.mode === 'navigate') {
    if (req.destination === 'document') { if (real) e.respondWith(Response.redirect(HOME + '/', 302)); return; }
    if (real) return e.respondWith(frame(e, real));
    // a page tried to go somewhere on its own site and lost the prefix: put it back
    const from = toReal(req.referrer);
    if (ours && from) e.respondWith(Response.redirect(toProxy(join(u.pathname + u.search, from)), 302));
    return;
  }
  if (homes.has(e.clientId) && !real) return;
  e.respondWith((async () => {
    // the referrer answers without asking the page, which matters in Firefox: a worker busy loading a script can't answer
    const url0 = real || (ours ? null : req.url);
    if (real && e.resultingClientId && /worker$/.test(req.destination)) where.set(e.resultingClientId, real);
    let from = where.get(e.clientId) || toReal(req.referrer);
    if (from && e.clientId && !where.has(e.clientId)) where.set(e.clientId, from);
    if (!from) {
      // Firefox can't look up a worker that's waiting for this very answer, so don't wait for it forever
      const c = e.clientId && await Promise.race([self.clients.get(e.clientId), new Promise(ok => setTimeout(ok, 600, 'busy'))]);
      if (c === 'busy') return url0 ? file(e, url0, null) : Response.error();
      from = c ? toReal(c.url) : null;
      if (c && !from && c.url.startsWith(HOME + '/')) { homes.add(e.clientId); if (!real) return fetch(req); }
      if (from) where.set(e.clientId, from);
      else if (!(c && c.type !== 'window' || c?.frameType === 'nested' || real || toReal(req.referrer))) { if (c) homes.add(e.clientId); return fetch(req); }
      else from = toReal(req.referrer);
    }
    const url = real || (ours ? from && join(u.pathname + u.search, from) : req.url);
    if (!url) return Response.error();
    return file(e, url, from);
  })().catch(() => Response.error()));
});
}
