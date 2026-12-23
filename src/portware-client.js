// The part your own page uses: starts the engine and gives you tabs.
const PREFIX = '/~/';

export function toAddress(text) {
  const t = String(text).trim();
  const url = new URL(/^https?:\/\//i.test(t) ? t : 'https://' + t);
  if (!/^https?:$/.test(url.protocol)) throw new TypeError('Only http and https addresses work');
  return url.href;
}

class Tab extends EventTarget {
  #core; #trail = []; #at = -1;
  url = ''; title = ''; icon = ''; loading = false;
  constructor(core, frame) {
    super();
    this.#core = core; this.frame = frame;
    // A site can only ever move its own frame. It can't open windows or reach the page around it.
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock allow-presentation');
    frame.allow = 'autoplay; fullscreen; clipboard-write; encrypted-media; gamepad; picture-in-picture';
    this.loaded = () => { this.loading = false; this.#say('load'); };
    frame.addEventListener('load', this.loaded);
  }
  get canGoBack() { return this.#at > 0; }
  get canGoForward() { return this.#at < this.#trail.length - 1; }
  #say(type) { this.dispatchEvent(new CustomEvent(type, { detail: { url: this.url, title: this.title, icon: this.icon } })); }
  #load(url) { this.url = url; this.loading = true; this.#say('start'); this.frame.src = PREFIX + url; }
  go(address) { this.#load(toAddress(address)); }
  reload() { if (this.url) this.#load(this.url); }
  #step(by) { const to = this.#trail[this.#at + by]; if (to) { this.#at += by; this.#load(to); } }
  back() { this.#step(-1); }
  forward() { this.#step(1); }
  close() { this.frame.removeEventListener('load', this.loaded); this.frame.remove(); this.#core.tabs.delete(this); }
  // called by the engine inside the page
  seen(url, title, icon, how) {
    const trail = this.#trail, moved = trail[this.#at] !== url;
    if (moved) {
      if (how === 'replace' && this.#at >= 0) trail[this.#at] = url;
      else if (trail[this.#at - 1] === url) this.#at--;
      else if (trail[this.#at + 1] === url) this.#at++;
      else { trail.splice(this.#at + 1); trail.push(url); this.#at = trail.length - 1; }
    }
    const renamed = this.title !== title || this.icon !== icon;
    this.url = url; this.title = title || new URL(url).hostname; this.icon = /^https?:/.test(icon) ? icon : '';
    if (moved) this.#say('navigate');
    if (moved || renamed) this.#say('title');
  }
}

export async function createPortware(options = {}) {
  if (!('serviceWorker' in navigator)) throw new Error('This browser or window has no service workers. Private windows and plain http pages often switch them off.');
  const set = { mode: 'auto', onopen: null, ...options };
  // Second lock on the door: the browser itself refuses to show any other address inside this page's frames.
  const rule = document.createElement('meta');
  rule.httpEquiv = 'Content-Security-Policy'; rule.content = "frame-src 'self' blob: data:";
  document.head.append(rule);
  const core = { tabs: new Set() };
  const findTab = win => [...core.tabs].find(t => t.frame.contentWindow === win);

  // What a proxied page may ask of yours. Nothing else is shared on purpose.
  Object.defineProperty(window, 'portwareHost', { configurable: true, value: Object.freeze({
    open(url) { if (/^https?:/i.test(url)) set.onopen?.(url); },
    now(win, url, title, icon, how) { if (/^https?:/.test(url)) findTab(win)?.seen(url, title, icon, how); },
    touch(win) { findTab(win)?.dispatchEvent(new CustomEvent('touch')); },
  }) });

  const reg = await navigator.serviceWorker.register('/portware.js', { scope: '/', updateViaCache: 'all' });
  const worker = reg.active || reg.installing || reg.waiting;
  if (worker.state !== 'activated') await new Promise((ok, no) => worker.addEventListener('statechange', () => { if (worker.state === 'activated') ok(); else if (worker.state === 'redundant') no(new Error('The engine could not start')); }));

  const greet = () => new Promise(ok => {
    const line = new MessageChannel(); line.port1.onmessage = ok; setTimeout(ok, 1000);
    reg.active?.postMessage({ $pw: 'home', mode: set.mode }, [line.port2]);
  });
  navigator.serviceWorker.addEventListener('controllerchange', greet);
  await greet();

  return {
    get options() { return { ...set }; },
    get tabs() { return [...core.tabs]; },
    open(frame, address) { const tab = new Tab(core, frame); core.tabs.add(tab); if (address) tab.go(address); return tab; },
    async set(changes) { Object.assign(set, changes); await greet(); },
    // Forgets sign-ins and site data, saved files, or both. Close open tabs first, or they may write it back.
    async clear({ data = true, files = true } = {}) {
      reg.active?.postMessage({ $pw: 'forget', data, files });
      if (!data) return;
      for (const box of [localStorage, sessionStorage]) for (const k of Object.keys(box)) if (k.startsWith('pw:')) box.removeItem(k);
      for (const d of await indexedDB.databases?.() ?? []) if (d.name.startsWith('pw:')) indexedDB.deleteDatabase(d.name);
      for (const k of await caches.keys()) if (k.startsWith('pw:')) await caches.delete(k);
    },
  };
}
