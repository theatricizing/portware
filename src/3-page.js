
/* ============================================================== runtime */
// What runs inside a proxied page: it answers "where am I?" with the real address and keeps every
// way of leaving (links, forms, new windows, history, sockets) inside the frame.
function base(g) {                                        // shared by pages and web workers
  const real = g.location, known = new WeakMap();
  const read = loc => { const r = toReal(loc.href); return new URL(r || g.$pwUrl || 'about:blank'); };
  const go = (loc, to, how) => {
    const t = String(to);
    if (/^\s*javascript:/i.test(t)) { loc.href = 'javascript:' + rewriteJs(decodeURIComponent(t.replace(/^\s*javascript:/i, ''))); return; }
    const now = read(loc), abs = join(t, how === 'part' ? now : g.document?.baseURI || now);
    if (abs === null) throw new DOMException(`'${t}' is not a valid URL.`, 'SyntaxError');
    const aim = isWeb(abs) ? toProxy(abs) : abs;
    if (how === 'replace') loc.replace(aim); else loc.href = aim;
  };
  function fakeOf(loc) {
    let f = known.get(loc);
    if (f) return f;
    f = Object.create(Object.prototype, {[Symbol.toStringTag]: {value: 'Location'}});
    const def = (k, get, set) => Object.defineProperty(f, k, {get, set, enumerable: true, configurable: false});
    def('href', () => read(loc).href, v => go(loc, v));
    for (const k of ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash']) def(k, () => read(loc)[k], v => { if (k === 'hash') { loc.hash = v; return; } const u = read(loc); u[k] = v; go(loc, u.href, 'part'); });
    def('origin', () => read(loc).origin);
    def('ancestorOrigins', () => Object.assign([], {contains: () => false, item: () => null}));
    f.assign = v => go(loc, v); f.replace = v => go(loc, v, 'replace'); f.reload = () => loc.reload(); f.toString = () => read(loc).href;
    known.set(loc, f);
    return f;
  }
  return {real, fakeOf, read, go};
}
// Workers made out of text (blob: and data: addresses) get the engine too.
function fromText(url, o, here) {
  try {
    const x = new XMLHttpRequest(); x.open('GET', url, false); x.send();
    if (!x.responseText) return url;
    const at = `self.$pwUrl=${JSON.stringify(here)};`, engine = JSON.stringify(HOME + ENGINE), code = rewriteJs(x.responseText, SAFARI ? here : '');
    return URL.createObjectURL(new Blob([o?.type === 'module' ? `import ${engine};${at}${code}` : `${at}importScripts(${engine});${code}`], {type: 'text/javascript'}));
  } catch { return url; }
}
// Asking for your own site's files is fine for the page, but the browser thinks they're somewhere else.
const eased = (i, o) => o?.mode === 'same-origin' ? [i, {...o, mode: 'cors'}] : i instanceof Request && i.mode === 'same-origin' && !o?.mode ? [new Request(i, {mode: 'cors'}), o] : [i, o];
const hide = (o, k, v) => Object.defineProperty(o, k, {value: v, enumerable: false, configurable: true, writable: true});

// Long streams, like video: when the page stops reading one, the service worker is told to stop it as well.
// Firefox sends keepalive requests past the service worker, so only a page that's closing uses one, as a second try.
const hangUp = (f, id) => { for (const keepalive of id === 'all' ? [false, true] : [false]) try { f(HOME + '/~drop?' + id, {method: 'POST', keepalive}).catch(() => {}); } catch {} };
function minded(f, r, signal) {
  const id = r.headers.get('x-pw-stream'), own = id && r.body;
  if (!own) return r;
  minded.used = true;
  signal?.addEventListener('abort', () => hangUp(f, id), {once: true});
  let reader = null, view = null;
  Object.defineProperty(r, 'body', {configurable: true, get() {
    return view ||= new ReadableStream({
      async pull(c) { reader ||= own.getReader(); const {done, value} = await reader.read(); if (done) c.close(); else c.enqueue(value); },
      cancel(why) { hangUp(f, id); (reader ? reader.cancel(why) : own.cancel(why)).catch(() => {}); }
    }, {highWaterMark: 0});
  }});
  return r;
}

function sockets(g, here) {
  const Native = g.WebSocket;
  if (!Native) return;
  const b64 = s => btoa(unescape8(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unescape8 = s => Array.from(new TextEncoder().encode(s), c => String.fromCharCode(c)).join('');
  g.WebSocket = class WebSocket extends Native {
    #url;
    constructor(url, protocols = []) {
      const u = new URL(url, here());
      if (u.protocol === 'https:') u.protocol = 'wss:'; if (u.protocol === 'http:') u.protocol = 'ws:';
      const list = [].concat(protocols).map(String);
      super(HOME.replace(/^http/, 'ws') + '/net/socket', ['portware', 'a.' + b64(JSON.stringify({u: u.href, o: new URL(here()).origin, a: navigator.userAgent})), ...list]);
      this.#url = u.href;
    }
    get url() { return this.#url; }
    get protocol() { const p = super.protocol; return p === 'portware' ? '' : p; }
  };
}
function strings(g, tools) {                              // code that arrives as text
  const Fn = g.Function;
  const wrap = Native => { const w = new Proxy(Native, {construct: (T, a, N) => Reflect.construct(T, fix(a), N === w ? T : N), apply: (T, me, a) => Reflect.apply(T, me, fix(a))}); return w; };
  const fix = a => a.length ? [...a.slice(0, -1), rewriteJs(String(a[a.length - 1]))] : a;
  const F = wrap(Fn); g.Function = F;
  try { hide(Fn.prototype, 'constructor', F); } catch {}
  for (const make of [async function () {}, function* () {}, async function* () {}]) { try { const p = Object.getPrototypeOf(make); hide(p, 'constructor', wrap(p.constructor)); } catch {} }
  for (const k of ['setTimeout', 'setInterval']) { const n = g[k]; g[k] = function (f, ...r) { return n.call(this === undefined ? g : this, typeof f === 'string' ? rewriteJs(f) : f, ...r); }; }
  tools.e = (code) => typeof code === 'string' ? rewriteJs(code) : code;
}

function crew() {                                         // inside a web worker
  const g = self, {real, fakeOf} = base(g), fake = fakeOf(real);
  if (g.$pw) return;
  const tools = {i: (b, run) => (u, o) => run(importUrl(String(u), b || fake.href), o), u: v => toReal(v) || v, d: o => o === g ? new Proxy({}, {get: (_, k) => k === 'location' ? fake : g[k], has: (_, k) => k in g}) : o, l: v => v === real ? fake : v, w: o => o === g ? {get location() { return fake; }} : o, t: (v, set) => ({set v(x) { set(x); }}), p: o => o, start() {}, base() {}};
  hide(g, '$pw', tools);
  strings(g, tools);
  sockets(g, () => fake.href);
  try { Object.defineProperty(g, 'origin', {get: () => fake.origin, configurable: true}); } catch {}
  // relative addresses resolve against the worker's real address
  const at = u => typeof u === 'string' || u instanceof URL ? join(String(u), fake.href) || u : u;
  const f = g.fetch; g.fetch = function fetch(i, o) { return f.call(g, ...eased(i instanceof Request ? i : at(i), o)).then(r => minded(f.bind(g), r, o?.signal || i?.signal)); };
  for (const k of ['Worker', 'SharedWorker']) if (g[k]) g[k] = new Proxy(g[k], {construct: (T, [u, o]) => { const s = String(u); return new T(/^(?:blob|data):/i.test(s) ? fromText(s, o, fake.href) : isWeb(at(s)) ? HOME + (o?.type === 'module' ? PM : P) + at(s) : u, o); }});
  const R = g.Request; g.Request = new Proxy(R, {construct: (T, [i, o]) => new T(i instanceof R ? i : at(i), o)});
  if (g.importScripts) { const n = g.importScripts; g.importScripts = (...u) => n.apply(g, u.map(at)); }
  if (g.XMLHttpRequest) { const o = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u, ...r) { return o.call(this, m, at(u), ...r); }; }
}

function page() {
  const w = window, d = document;
  if (w.$pw) return;
  const {real, fakeOf, read, go} = base(w), fake = fakeOf(real);
  const get = (o, k) => Object.getOwnPropertyDescriptor(o, k);
  const swap = (o, k, make) => { const p = o && get(o, k); if (!p) return; try { Object.defineProperty(o, k, {...p, ...make(p)}); } catch {} };
  const wrap = (o, k, make) => { const n = o?.[k]; if (typeof n === 'function') { const f = make(n); try { Object.defineProperty(f, 'name', {value: k}); } catch {} hide(o, k, f); } };

  /* If the service worker doesn't cover this frame (blank ones that scripts write into), nothing here
     may load from outside. Otherwise it would go straight to the site, past the proxy. */
  const covered = !!navigator.serviceWorker?.controller, GUARD = `<meta http-equiv="Content-Security-Policy" content="default-src 'self' blob: data: 'unsafe-inline' 'unsafe-eval'">`;
  const equiv = get(HTMLMetaElement.prototype, 'httpEquiv').set;
  const guard = () => { if (covered) return; const m = d.createElement('meta'); equiv.call(m, 'Content-Security-Policy'); m.content = /content="([^"]+)/.exec(GUARD)[1]; (d.head || d.documentElement)?.prepend(m); };
  guard();
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport']) try { if (k in w && !(delete w[k] && !(k in w))) Object.defineProperty(w, k, {value: undefined, configurable: true}); } catch {}

  /* sign-in and payment sheets are run by the browser itself, which would contact the site directly */
  if (w.CredentialsContainer) for (const k of ['get', 'create']) try { hide(CredentialsContainer.prototype, k, () => Promise.reject(new DOMException('Not available here.', 'NotAllowedError'))); } catch {}
  for (const k of ['IdentityCredential', 'IdentityProvider', 'PublicKeyCredential', 'PaymentRequest', 'fetchLater']) try { if (k in w) { delete w[k]; if (k in w) Object.defineProperty(w, k, {value: undefined, configurable: true}); } } catch {}

  /* the window above every proxied page is yours; pages are told they are the top one */
  let top = w;
  try { while (top.parent !== top && toReal(top.parent.location.href)) top = top.parent; } catch {}
  let shell = null;
  try { shell = top !== w && top.$pw ? top.$pw.shell : top.parent !== top ? top.parent : null; } catch {}
  const host = () => { try { return shell?.portwareHost || null; } catch { return null; } };
  const isWin = o => { try { return typeof o === 'object' && o !== null && o.window === o; } catch { return false; } };
  const isLoc = o => { try { return Object.prototype.toString.call(o) === '[object Location]' && !known(o); } catch { return false; } };
  const known = o => o === fake;
  const geval = w.eval, sideways = code => geval(typeof code === 'string' ? rewriteJs(code) : code);
  const shims = new WeakMap();
  const shim = o => { let s = shims.get(o); if (!s) shims.set(o, s = {get location() { return fakeOf(o.location); }, set location(v) { go(o.location, v); }}); return s; };
  const tools = {
    i: (b, run) => (u, o) => run(importUrl(String(u), b || d.baseURI), o), u: v => toReal(v) || v,
    d(o) { return isWin(o) || o === d ? new Proxy({}, {get: (_, k) => k === 'location' ? fakeOf(o.location) : tools.l(o[k]), has: (_, k) => k in o}) : o; },
    l(v) { if (typeof v !== 'object' || v === null) return v === geval ? sideways : v; if (v === real) return fake; if (v === shell) return top; return isLoc(v) ? fakeOf(v) : v; },
    w(o) { return o === w || o === d || isWin(o) || o && o.nodeType === 9 && o.defaultView ? shim(o) : o; },
    t(v, set) { return v === real || v === fake ? {set v(x) { go(real, x); }} : {set v(x) { set(x); }}; },
    base(u) { const b = d.querySelector('base'); if (b) b.setAttribute('href', u); }
  };
  Object.defineProperty(tools, 'shell', {value: shell});
  hide(w, '$pw', tools);
  let cookie = '', from = '';
  tools.start = o => {
    if (o.inner) hide(w, '$pwUrl', o.url);
    cookie = o.cookie || (o.inner ? ((() => { try { return w.parent.document.cookie; } catch { return ''; } })()) : '');
    from = o.from || '';
    if (!o.keep) for (const s of [...d.scripts]) s.remove();
  };
  strings(w, tools);
  sockets(w, () => fake.href);

  if (w.parent !== w) { const up = w.parent === shell ? w : w.parent; try { Object.defineProperty(w, 'parent', {get: () => up, set() {}, configurable: true}); } catch {} }
  swap(w, 'frameElement', p => ({get() { return w === top ? null : p.get.call(w); }}));
  try { Object.defineProperty(w, 'origin', {get: () => fake.origin, configurable: true}); } catch {}

  /* document */
  const D = Document.prototype;
  swap(D, 'URL', () => ({get: () => fake.href})); swap(D, 'documentURI', () => ({get: () => fake.href}));
  swap(D, 'domain', () => ({get: () => fake.hostname, set() {}})); swap(D, 'referrer', () => ({get: () => from}));
  const box = navigator.serviceWorker;
  swap(D, 'cookie', () => ({
    get: () => cookie,
    set(line) {
      line = String(line);
      const [pair, ...o] = line.split(';'), i = pair.indexOf('='), n = pair.slice(0, i).trim(), gone = o.some(x => /^\s*max-age\s*=\s*(?:0|-)/i.test(x) || /^\s*expires\s*=/i.test(x) && Date.parse(x.slice(x.indexOf('=') + 1)) < Date.now());
      const list = cookie ? cookie.split('; ').filter(c => c.split('=')[0] !== n) : [];
      if (!gone) list.push(pair.trim());
      cookie = list.join('; ');
      box?.controller?.postMessage({$pw: 'cookie', set: line, url: fake.href});
    }
  }));
  box?.addEventListener('message', e => { if (e.data?.$pw) { e.stopImmediatePropagation(); if (e.data.$pw === 'cookie') cookie = e.data.cookie; } });
  if (w.ServiceWorkerContainer) { const S = ServiceWorkerContainer.prototype; hide(S, 'register', () => Promise.reject(new DOMException('Service workers are off here.', 'SecurityError'))); hide(S, 'getRegistration', async () => undefined); hide(S, 'getRegistrations', async () => []); swap(S, 'controller', () => ({get: () => null})); }
  try { delete Navigator.prototype.serviceWorker; } catch {}                    // sites skip theirs when there's nothing to ask

  /* storage: every site gets its own drawer */
  const drawer = () => 'pw:' + fake.origin + '|';
  for (const k of ['localStorage', 'sessionStorage']) {
    let s; try { s = w[k]; } catch { continue; }
    const mine = () => { const a = [], p = drawer(); for (let i = 0; i < s.length; i++) { const x = s.key(i); if (x.startsWith(p)) a.push(x.slice(p.length)); } return a; };
    const api = {getItem: x => s.getItem(drawer() + x), setItem: (x, v) => s.setItem(drawer() + x, v), removeItem: x => s.removeItem(drawer() + x), clear: () => mine().forEach(x => s.removeItem(drawer() + x)), key: i => mine()[i] ?? null};
    const view = new Proxy(Object.create(w.Storage.prototype), {
      get: (t, x) => x === 'length' ? mine().length : typeof x === 'symbol' ? Reflect.get(t, x) : api[x] || (s.getItem(drawer() + x) ?? (x in Object.prototype ? t[x] : undefined)),
      set: (t, x, v) => (api.setItem(x, v), true), deleteProperty: (t, x) => (api.removeItem(x), true), has: (t, x) => x in api || s.getItem(drawer() + String(x)) !== null,
      ownKeys: () => mine(), getOwnPropertyDescriptor: (t, x) => { const v = typeof x === 'string' ? s.getItem(drawer() + x) : null; return v === null ? undefined : {value: v, enumerable: true, configurable: true, writable: true}; }
    });
    try { Object.defineProperty(w, k, {get: () => view, configurable: true}); } catch {}
  }
  if (w.IDBFactory) {
    const I = IDBFactory.prototype;
    wrap(I, 'open', n => function (name, ...v) { return n.call(this, drawer() + name, ...v); });
    wrap(I, 'deleteDatabase', n => function (name) { return n.call(this, drawer() + name); });
    swap(IDBDatabase.prototype, 'name', p => ({get() { const n = p.get.call(this), x = drawer(); return n.startsWith(x) ? n.slice(x.length) : n; }}));
    wrap(I, 'databases', n => async function () { const p = drawer(); return (await n.call(this)).filter(x => x.name.startsWith(p)).map(x => ({...x, name: x.name.slice(p.length)})); });
  }
  if (w.CacheStorage) { const C = CacheStorage.prototype; for (const k of ['open', 'has', 'delete']) wrap(C, k, n => function (name) { return n.call(this, drawer() + name); }); wrap(C, 'keys', n => async function () { const p = drawer(); return (await n.call(this)).filter(x => x.startsWith(p)).map(x => x.slice(p.length)); }); }
  if (w.BroadcastChannel) w.BroadcastChannel = new Proxy(BroadcastChannel, {construct: (T, [n]) => new T(drawer() + n)});

  /* messages between windows */
  const post = w.postMessage;
  const deliver = (to, m, a, b) => {
    const o = a && typeof a === 'object' && !Array.isArray(a) ? a : {targetOrigin: typeof a === 'string' ? a : '*', transfer: Array.isArray(a) ? a : b};
    const want = o.targetOrigin;
    if (want && want !== '*' && want !== '/') { let is; try { is = read(to.location).origin; } catch {} if (is && is !== 'null' && is !== join('/', want)?.slice(0, -1)) return; }
    return post.call(to, m, {transfer: o.transfer || [], targetOrigin: '*'});
  };
  hide(w, 'postMessage', function postMessage(m, a, b) { return deliver(w, m, a, b); });
  tools.p = o => isWin(o) ? {postMessage: (m, a, b) => deliver(o === shell ? top : o, m, a, b)} : o;
  swap(MessageEvent.prototype, 'origin', p => ({get() { const o = p.get.call(this); if (o !== HOME) return o; try { const s = this.source; return s && s.location ? read(s.location).origin : fake.origin; } catch { return fake.origin; } }}));

  /* history */
  for (const k of ['pushState', 'replaceState']) wrap(History.prototype, k, n => function (s, t, u) {
    if (u === undefined || u === null) return n.call(this, s, t);
    const abs = join(String(u), d.baseURI);
    if (!abs || new URL(abs).origin !== fake.origin) throw new DOMException('A history state object with that URL cannot be created here.', 'SecurityError');
    const r = n.call(this, s, t, toProxy(abs)); tellHost(k === 'replaceState' ? 'replace' : ''); return r;
  });
  // left out completely, so sites use the history they'd use in an older browser
  // It's still useful here: it catches a page that found some odd way to head straight for a real address.
  try {
    if (w.navigation) w.EventTarget.prototype.addEventListener.call(w.navigation, 'navigate', e => {
      const to = e.destination.url;
      if (!isWeb(to) || to.startsWith(HOME + '/') || !e.cancelable) return;
      e.preventDefault(); if (!e.formData) setTimeout(() => { real.href = toProxy(to); });
    });
  } catch {}
  for (const k of ['navigation', 'Navigation', 'NavigateEvent']) try { delete w[k]; } catch {}

  /* new windows go to your page as `open`, never to real ones */
  const own = t => !t || /^_(?:self|top|parent|unfencedtop)$/i.test(t);
  const inner = name => { try { for (let i = 0; i < top.frames.length; i++) if (top.frames[i].name === name) return top.frames[i]; } catch {} return name === w.name ? w : null; };
  const goal = t => /^_(?:top|unfencedtop)$/i.test(t || '') ? top : /^_parent$/i.test(t || '') ? w.parent : own(t) ? w : inner(t);
  function aim(url, target) {                             // returns true when something here takes it
    const win = goal(target);
    if (win) { go(win.location, url); return win; }
    host()?.open(url); return null;
  }
  hide(w, 'open', function open(url = '', target = '_blank') {
    const abs = url === '' ? '' : join(String(url), d.baseURI);
    if (goal(target)) return abs ? aim(abs, target) : goal(target);
    if (abs && isWeb(abs)) host()?.open(abs);
    // sites often open a blank window first and send it somewhere after
    let there = abs || 'about:blank';
    const send = v => { const u = join(String(v), d.baseURI); if (u && isWeb(u)) { there = u; host()?.open(u); } };
    const loc = {get href() { return there; }, set href(v) { send(v); }, assign: send, replace: send, toString: () => there};
    return {closed: false, close() { this.closed = true; }, focus() {}, blur() {}, postMessage() {}, opener: w, get location() { return loc; }, set location(v) { send(v); }, document: {write() {}, close() {}, open() {}}};
  });

  const linkOf = e => e.composedPath().find(n => n.nodeType === 1 && (n.localName === 'a' || n.localName === 'area') && (n.href?.baseVal ?? n.href));
  function follow(a, e) {
    const url = join(a.href?.baseVal ?? a.href, d.baseURI), t = typeof a.target === 'string' && a.target || d.querySelector('base[target]')?.target || '';
    if (!url) return;
    if (/^javascript:/i.test(url)) { e?.preventDefault(); const code = decodeURIComponent(url.slice(11)); if (code.trim() && !/^void\s*\(?0\)?;?$/.test(code.trim())) (0, eval)(rewriteJs(code)); return; }
    if (!isWeb(url)) return;
    if (a.hasAttribute('download')) { const was = a.getAttribute('href'); a.setAttribute('href', toProxy(url)); setTimeout(() => a.setAttribute('href', was)); return; }
    e?.preventDefault();
    if (e && (e.ctrlKey || e.metaKey || e.button === 1)) return host()?.open(url);
    if (own(t) && url.split('#')[0] === fake.href.split('#')[0] && url.includes('#')) { real.hash = new URL(url).hash; return; }
    aim(url, t);
  }
  // Runs after the page's own handlers even if they stop the event. The browser's own navigation
  // can't get out meanwhile: the frame isn't allowed to open windows or load unproxied pages.
  const late = e => { const a = linkOf(e); if (a && !e.defaultPrevented) follow(a, e); };
  const listen = w.EventTarget.prototype.addEventListener;
  for (const k of ['click', 'auxclick']) listen.call(w, k, e => {
    if (k === 'auxclick' && e.button !== 1) return;
    const a = linkOf(e); if (!a) return;
    const stop = e.stopPropagation, now = e.stopImmediatePropagation;
    let ran = false; const once = () => { if (!ran) { ran = true; late(e); } };
    e.stopPropagation = function () { stop.call(e); queueLate(); }; e.stopImmediatePropagation = function () { now.call(e); queueLate(); };
    const queueLate = () => { if (!ran) { const p = e.preventDefault; let blocked = e.defaultPrevented; p.call(e); ran = true; e.preventDefault = () => { blocked = true; }; setTimeout(() => { if (!blocked) follow(a, {preventDefault() {}, ctrlKey: e.ctrlKey, metaKey: e.metaKey, button: e.button}); }); } };
    listen.call(w, k, once, {once: true});
    setTimeout(() => w.removeEventListener(k, once));
  }, true);
  wrap(HTMLElement.prototype, 'click', n => function () { if (!this.isConnected && this.localName === 'a' && isWeb(this.href) && !this.hasAttribute('download')) return follow(this); return n.call(this); });

  /* forms */
  const send = HTMLFormElement.prototype.submit;
  function prepare(form, button) {
    const act = button?.hasAttribute('formaction') ? button.formAction : form.getAttribute('action') ? join(form.getAttribute('action'), d.baseURI) : fake.href;
    if (!act || !isWeb(act)) return;
    const how = (button?.getAttribute('formmethod') || form.getAttribute('method') || 'get').toLowerCase(), t = button?.getAttribute('formtarget') || form.getAttribute('target') || '';
    if (how === 'dialog') return;
    if (how !== 'post') {
      const u = new URL(act), q = new URLSearchParams(); let data; try { data = new FormData(form, button || undefined); } catch { data = new FormData(form); }
      for (const [k, v] of data) q.append(k, typeof v === 'string' ? v : v.name);
      u.search = q; u.hash = ''; aim(u.href, t); return true;
    }
    const was = [form.getAttribute('action'), form.getAttribute('target'), button?.getAttribute('formaction')];
    form.setAttribute('action', toProxy(act)); button?.removeAttribute('formaction');
    if (!goal(t) || own(t)) form.setAttribute('target', '_self');
    setTimeout(() => { was[0] === null ? form.removeAttribute('action') : form.setAttribute('action', was[0]); was[1] === null ? form.removeAttribute('target') : form.setAttribute('target', was[1]); if (was[2] != null) button.setAttribute('formaction', was[2]); });
  }
  listen.call(w, 'submit', e => { if (!e.defaultPrevented && prepare(e.target, e.submitter)) e.preventDefault(); });
  hide(HTMLFormElement.prototype, 'submit', function submit() { if (!prepare(this)) send.call(this); });

  /* blank frames: scripts write into them or borrow clean functions from them, so they get the engine too */
  const winOf = get(HTMLIFrameElement.prototype, 'contentWindow').get;
  function adopt(f) {
    let x; try { x = winOf.call(f); if (!x || x.$pw || !/^about:/.test(x.location.href)) return x; } catch { return x; }
    try { x.eval(`(${engine})()`); x.$pw.start({url: d.baseURI, inner: true, keep: true}); } catch {}
    return x;
  }
  const adoptIn = x => { if (x?.nodeType === 1) for (const f of x.localName === 'iframe' ? [x] : x.getElementsByTagName('iframe')) if (f.isConnected) adopt(f); };
  swap(HTMLIFrameElement.prototype, 'contentWindow', () => ({get() { return adopt(this); }}));
  swap(HTMLIFrameElement.prototype, 'contentDocument', p => ({get() { adopt(this); return p.get.call(this); }}));

  /* frames and scripts added later */
  const frameUrl = v => { const u = join(String(v), d.baseURI); return u && isWeb(u) ? toReal(u) ? u : toProxy(u) : v; };
  for (const [T, k] of [['HTMLIFrameElement', 'src'], ['HTMLFrameElement', 'src'], ['HTMLEmbedElement', 'src'], ['HTMLObjectElement', 'data']]) swap(w[T]?.prototype, k, p => ({get() { const v = p.get.call(this); return toReal(v) || v; }, set(v) { p.set.call(this, frameUrl(v)); }}));
  swap(HTMLIFrameElement.prototype, 'srcdoc', p => ({set(v) { p.set.call(this, rewriteDoc(String(v), d.baseURI)); }}));
  swap(HTMLScriptElement.prototype, 'integrity', () => ({set() {}, get: () => ''})); swap(HTMLLinkElement.prototype, 'integrity', () => ({set() {}, get: () => ''}));
  // a site's own security rules only know its own address, so here they'd block its own files
  const RULES = /^\s*content-security-policy/i;
  swap(HTMLMetaElement.prototype, 'httpEquiv', p => ({set(v) { if (!RULES.test(v)) p.set.call(this, v); }}));
  const rawAttr = Element.prototype.getAttribute;
  const FRAMES = {IFRAME: 'src', FRAME: 'src', EMBED: 'src', OBJECT: 'data'};
  wrap(Element.prototype, 'setAttribute', n => function (k, v) {
    const key = String(k).toLowerCase();
    if (key === 'http-equiv' && this.tagName === 'META' && RULES.test(v)) return;
    if (key === 'integrity' || key === 'sandbox' && this.tagName === 'IFRAME') return;
    if (FRAMES[this.tagName] === key) v = frameUrl(v); else if (key === 'srcdoc' && this.tagName === 'IFRAME') v = rewriteDoc(String(v), d.baseURI);
    else if (key.startsWith('on') && typeof v === 'string') v = rewriteJs(v);
    return n.call(this, k, v);
  });
  wrap(Element.prototype, 'getAttribute', n => function (k) { const v = n.call(this, k); return v && FRAMES[this.tagName] === String(k).toLowerCase() ? toReal(v) || v : v; });
  const plain = HTMLIFrameElement.prototype.setAttribute, look = rawAttr;
  new MutationObserver(list => { for (const m of list) for (const x of m.addedNodes) if (x.nodeType === 1) for (const f of FRAMES[x.tagName] ? [x] : x.getElementsByTagName('iframe')) { const v = look.call(f, FRAMES[f.tagName]); if (v && isWeb(join(v, d.baseURI) || '') && !toReal(v)) plain.call(f, FRAMES[f.tagName], v); f.removeAttribute('sandbox'); if (f.localName === 'iframe') adopt(f); } }).observe(d, {childList: true, subtree: true});
  const done = new WeakSet(), textOf = get(Node.prototype, 'textContent');
  const ready = s => { if (s?.nodeType === 1) for (const x of s.localName === 'script' ? [s] : s.getElementsByTagName ? s.getElementsByTagName('script') : []) if (!done.has(x) && !x.src) { done.add(x); const t = x.type || ''; if (/^(?:|module|(?:text|application)\/(?:x-)?javascript)$/i.test(t)) { const c = textOf.get.call(x), r = c && rewriteJs(c, SAFARI ? d.baseURI : ''); if (r && r !== c) textOf.set.call(x, r); } } };
  for (const k of ['appendChild', 'insertBefore', 'replaceChild']) wrap(Node.prototype, k, n => function (x, ...r) { ready(x); const kids = x?.nodeType === 11 ? [...x.childNodes] : [x], out = n.call(this, x, ...r); kids.forEach(adoptIn); return out; });
  for (const T of [Element.prototype, Document.prototype, DocumentFragment.prototype]) for (const k of ['append', 'prepend', 'before', 'after', 'replaceWith', 'replaceChildren']) if (T[k]) wrap(T, k, n => function (...x) { x.forEach(ready); const out = n.apply(this, x); x.forEach(adoptIn); return out; });
  let writer = null; const writeRaw = D.write;
  for (const k of ['write', 'writeln']) wrap(D, k, n => function (...x) { writer ||= new HtmlRewriter(d.baseURI, covered ? '' : GUARD); return n.call(this, writer.push(x.join(''), false) + (k === 'writeln' ? '\n' : '')); });

  wrap(D, 'open', n => function (...a) { if (a.length > 2) return w.open(...a); writer = null; const out = n.apply(this, a); guard(); return out; });
  wrap(D, 'close', n => function () { const rest = writer?.push('', true); writer = null; if (rest) writeRaw.call(this, rest); return n.call(this); });

  /* web workers must come from this address */
  const near = (u, o) => { if (/^(?:blob|data):/i.test(String(u))) return fromText(String(u), o, fake.href); const a = join(String(u), d.baseURI); return a && isWeb(a) ? HOME + (o?.type === 'module' ? PM : P) + a : u; };
  for (const k of ['Worker', 'SharedWorker']) if (w[k]) w[k] = new Proxy(w[k], {construct: (T, [u, o]) => new T(near(u, o), o)});
  wrap(w, 'fetch', n => {
    const plain = n.bind(w);
    listen.call(w, 'pagehide', () => { if (minded.used) hangUp(plain, 'all'); });
    wrap(w.XMLHttpRequest.prototype, 'abort', a => function () { let id; try { id = this.getResponseHeader('x-pw-stream'); } catch {} if (id) hangUp(plain, id); return a.call(this); });
    return function (i, o) { return n.call(w, ...eased(i, o)).then(r => minded(plain, r, o?.signal || i?.signal)); };
  });
  if (w.Notification) try { w.Notification.requestPermission = async () => 'denied'; } catch {}

  listen.call(w, 'pointerdown', () => { try { host()?.touch(top); } catch {} }, true);

  /* tell your page what the tab shows */
  let said = '';
  const rawAttr2 = Element.prototype.getAttribute;
  function tellHost(how) {
    if (w !== top) return;
    const t = d.title, now = fake.href + '\n' + t;
    if (now === said) return;
    said = now;
    const link = d.querySelector('link[rel~="icon" i]'), icon = join(link && rawAttr2.call(link, 'href') || '/favicon.ico', d.baseURI) || '';
    try { host()?.now(w, fake.href, t, icon, typeof how === 'string' ? how : ''); } catch {}
  }
  if (w === top) {
    listen.call(w, 'DOMContentLoaded', () => { tellHost(); new MutationObserver(tellHost).observe(d.head || d.documentElement, {childList: true, subtree: true, characterData: true}); });
    for (const k of ['load', 'popstate', 'hashchange', 'pageshow']) listen.call(w, k, tellHost);
    tellHost();
  }
}

if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) serve(); else if (typeof window !== 'undefined') page(); else if (typeof WorkerGlobalScope !== 'undefined') crew();
})();
