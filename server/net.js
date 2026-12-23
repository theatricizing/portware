// ---- Portware network ----
// The browser does all the rewriting, so this only fetches and passes bytes along.
const enc = new TextEncoder(), dec = new TextDecoder();
const SKIP = new Set(['host', 'connection', 'content-length', 'accept-encoding', 'cf-connecting-ip', 'x-real-ip']);

export async function net(request, ctx, path) {
  // Only pages on this same address may use this, so other sites can't spend your requests.
  const self = new URL(request.url), origin = request.headers.get('origin');
  if (origin ? origin !== self.origin : request.headers.get('sec-fetch-site') !== 'same-origin') return new Response('No', { status: 403 });
  if (path === '/net/socket') return socket(request, self);
  if (request.method !== 'POST') return new Response('No', { status: 405 });
  if (path === '/net/many') return many(request, ctx, self);
  return path === '/net/one' ? one(request, self) : new Response('Not found', { status: 404 });
}

async function reach(ask, body, self) {
  const url = new URL(ask.u);
  if (!/^https?:$/.test(url.protocol) || url.host === self.host) throw new Error('address');
  const headers = new Headers();
  for (const [k, v] of ask.h) if (!SKIP.has(k.toLowerCase())) try { headers.append(k, v); } catch {}
  return fetch(url, { method: ask.m, headers, body: ask.m === 'GET' || ask.m === 'HEAD' ? null : body, redirect: 'manual' });
}
const why = e => e.message === 'address' ? e.message : 'network';
// the browser part drops these anyway, and some sites send huge ones
const UNUSED = /^(?:set-cookie|content-security-policy.*|permissions-policy|report-to|reporting-endpoints|nel|link|strict-transport-security|cross-origin-.*|x-frame-options|referrer-policy|alt-svc|server-timing|cf-ray|x-served-by|x-timer|x-cache.*|surrogate-.*|via)$/i;
function tell(r) {
  const h = [];
  for (const [k, v] of r.headers) if (!UNUSED.test(k)) h.push([k, v]);
  for (const v of r.headers.getSetCookie()) h.push(['set-cookie', v]);
  return { s: r.status, t: r.statusText, h };
}

// One file: the body is handed straight on without being touched.
async function one(request, self) {
  try {
    const ask = JSON.parse(decodeURIComponent(request.headers.get('x-ask')));
    const r = await reach(ask, ask.b ? request.body : null, self);
    const headers = { 'x-got': encodeURIComponent(JSON.stringify(tell(r))), 'cache-control': 'no-store', 'content-type': r.headers.get('content-type') || 'application/octet-stream' };
    const packed = r.headers.get('content-encoding');
    if (packed) headers['content-encoding'] = packed;
    return new Response(ask.m === 'HEAD' ? null : r.body, { headers });
  } catch (e) {
    return new Response(null, { headers: { 'x-got': encodeURIComponent(JSON.stringify({ e: why(e) })) } });
  }
}

// Many files in one request: each comes back in pieces, as soon as it arrives.
async function many(request, ctx, self) {
  const raw = new Uint8Array(await request.arrayBuffer());
  const size = new DataView(raw.buffer).getUint32(0), asks = JSON.parse(dec.decode(raw.subarray(4, 4 + size)));
  if (asks.length > 45) return new Response('Too many', { status: 413 });
  const { readable, writable } = new TransformStream(), out = writable.getWriter();
  const send = (kind, id, data) => {
    const head = new Uint8Array(7), v = new DataView(head.buffer);
    v.setUint8(0, kind); v.setUint16(1, id); v.setUint32(3, data ? data.length : 0);
    const a = out.write(head);
    return data && data.length ? out.write(data) : a;
  };
  let at = 4 + size;
  const jobs = asks.map((ask, id) => {
    const body = ask.b ? raw.slice(at, at += ask.b) : null;
    return (async () => {
      try {
        const r = await reach(ask, body, self);
        await send(1, id, enc.encode(JSON.stringify(tell(r))));
        if (r.body) for (const reader = r.body.getReader(); ;) { const { done, value } = await reader.read(); if (done) break; await send(2, id, value); }
        await send(3, id);
      } catch (e) { await send(4, id, enc.encode(why(e))).catch(() => {}); }
    })();
  });
  ctx.waitUntil(Promise.all(jobs).then(() => out.close()).catch(() => {}));
  // page files can be squeezed on the way out; live data must not wait for a full buffer
  return new Response(readable, { headers: { 'cache-control': request.headers.has('x-files') ? 'no-store' : 'no-store, no-transform', 'content-type': request.headers.has('x-files') ? 'text/plain' : 'application/octet-stream' } });
}

// A whole WebSocket conversation counts as one request.
async function socket(request, self) {
  try {
    const list = request.headers.get('sec-websocket-protocol').split(/,\s*/), ask = JSON.parse(dec.decode(Uint8Array.from(atob(list[1].slice(2).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));
    const url = new URL(ask.u.replace(/^ws/, 'http'));
    if (url.host === self.host) throw 0;
    const headers = { upgrade: 'websocket', origin: ask.o, 'user-agent': ask.a };
    if (list.length > 2) headers['sec-websocket-protocol'] = list.slice(2).join(', ');
    const r = await fetch(url, { headers });
    if (!r.webSocket) return new Response(null, { status: 502 });
    return new Response(null, { status: 101, webSocket: r.webSocket, headers: { 'sec-websocket-protocol': r.headers.get('sec-websocket-protocol') || 'portware' } });
  } catch { return new Response(null, { status: 502 }); }
}
