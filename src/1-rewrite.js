// Portware, a web proxy engine that runs in the browser.
// One file, three jobs: rewriters (shared), service worker, and the page runtime.
(function engine() {
'use strict';
const VERSION = 4, HOME = self.origin, P = '/~/', PM = '/~m/', ENGINE = '/portware.js';

/* ------------------------------------------------------------------ urls */
// A proxied page lives at /~/https://site/path. Everything inside it keeps its real address.
const toProxy = u => HOME + P + u;
const toReal = href => {                                   // PM marks a worker that's a module
  const p = href.startsWith(HOME + P) ? P : href.startsWith(HOME + PM) ? PM : null;
  if (!p) return null;
  const raw = href.slice(HOME.length + p.length).replace(/^(https?):\/*/i, '$1://');
  return /^https?:\/\/[^/]/i.test(raw) ? raw : null;
};
const join = (u, base) => { try { return new URL(u, base).href; } catch { return null; } };
const isWeb = u => /^https?:/i.test(u);
// In Safari, files a module imports skip the service worker unless they're on the page's own address.
// So there, and only there, imports are given their /~/ address.
const SAFARI = /AppleWebKit/.test(self.navigator?.userAgent || '') && !/Chrom(?:e|ium)\//.test(navigator.userAgent);
const NEAR = /^(?:\.{0,2}\/|https?:)/i;
const importUrl = (name, base) => { const abs = NEAR.test(name) ? join(name, base) : null; return abs && isWeb(abs) && !abs.startsWith(HOME + '/') ? toProxy(abs) : name; };

/* ------------------------------------------------------------ javascript */
// Only four things in a script can tell it is proxied or let it leave: location, top, eval and
// postMessage. This makes one pass over the
// source, with no syntax tree, and wraps the *value*: `x.location` becomes `$pw.l(x.location)`.
// $pw.l hands back anything that isn't a real Location untouched, so local variables and
// properties that happen to share the name keep working and no scope analysis is needed.
const HINT = /\blocation\b|\btop\b|\beval\b|\bpostMessage\b/;
const KIND = new Uint8Array(128);                       // 1 name, 2 digit, 3 space
for (let c = 0; c < 128; c++) {
  const s = String.fromCharCode(c);
  KIND[c] = /[A-Za-z_$\\#]/.test(s) ? 1 : /[0-9]/.test(s) ? 2 : /[ \t\n\r\v\f]/.test(s) ? 3 : 0;
}
const BEFORE_VALUE = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'instanceof', 'else', 'do', 'yield', 'await', 'extends', 'default', 'var', 'let', 'const']);
const TEST_PAREN = new Set(['if', 'while', 'for', 'with', 'switch', 'catch']);

function rewriteJs(src, base) {
  if (!HINT.test(src) && !((base || SAFARI) && /\bfrom\b|\bimport\b/.test(src))) return src;
  const n = src.length, edits = [];
  // One frame per open bracket. t: ( [ { or `   kind: what the bracket is   cs: start of the current a.b(c).d chain
  let f = {t: '', kind: 'block', cs: -1, opt: false, decl: false, held: null, evalAt: -1, up: null};
  let i = 0, prev = '', prev2 = '', value = false, nl = false;
  const put = (at, text, open) => edits.push({at, text, open, n: edits.length, off: false});
  const hold = (...made) => { (f.held || (f.held = [])).push(...made); };
  const skip = k => {                                   // next significant character
    for (;;) {
      const c = src.charCodeAt(k);
      if (c < 128 ? KIND[c] === 3 : c === 160 || c === 65279 || c === 8232 || c === 8233) { k++; continue; }
      if (c === 47 && src.charCodeAt(k + 1) === 42) { k = src.indexOf('*/', k + 2) + 2; if (k < 2) return n; continue; }
      if (c === 47 && src.charCodeAt(k + 1) === 47) { k = src.indexOf('\n', k); if (k < 0) return n; continue; }
      return k;
    }
  };
  const isMethod = k => { let deep = 0; for (; k < n; k++) { const c = src.charCodeAt(k); if (c === 40) deep++; else if (c === 41 && !--deep) return src.charCodeAt(skip(k + 1)) === 123; } return false; };
  const text = (k) => {                                 // inside a template, until ${ or `
    for (; k < n; k++) {
      const c = src.charCodeAt(k);
      if (c === 92) k++;
      else if (c === 96) { value = true; prev2 = prev; prev = '`'; return k + 1; }
      else if (c === 36 && src.charCodeAt(k + 1) === 123) {
        f = {t: '`', kind: 'expr', cs: -1, opt: false, decl: false, held: null, evalAt: -1, up: f};
        value = false; prev = '${'; return k + 2;
      }
    }
    return n;
  };
  const isAssign = k => src.charCodeAt(k) === 61 && src.charCodeAt(k + 1) !== 61 && src.charCodeAt(k + 1) !== 62;
  const isUpdate = k => /^(?:\+\+|--|(?:[-+*/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)=)/.test(src.substr(k, 4));

  while (i < n) {
    const c = src.charCodeAt(i);
    if (c < 128 && KIND[c] === 3) { if (c === 10) nl = true; i++; continue; }

    /* names */
    if (c > 127 ? c !== 160 && c !== 65279 && c !== 8232 && c !== 8233 : KIND[c] === 1) {
      const at = i++;
      for (;;) { const d = src.charCodeAt(i); if (d > 127 || KIND[d] === 1 || KIND[d] === 2) { if (d === 92 && src.charCodeAt(i + 1) === 117 && src.charCodeAt(i + 2) === 123) i = src.indexOf('}', i); i++; } else break; }
      const w = src.slice(at, i), member = prev === '.' || prev === '?.';
      if (!member) {
        if (w === 'var' || w === 'let' || w === 'const') f.decl = true;
        else if (nl && f.kind === 'block' && (w === 'if' || w === 'for' || w === 'return' || w === 'function')) f.decl = false;
        f.cs = at; f.opt = false;
      }
      if (w === 'postMessage' && member && f.cs >= 0 && f.csPrev !== 'new' && src.charCodeAt(skip(i)) === 40) {
        put(f.cs, '$pw.p(', true); put(f.dot, ')', false);       // so the message carries the right sender
      }
      if (w === 'location' || w === 'top' || w === 'eval' && !member) {
        const nx = skip(i), d = src.charCodeAt(nx), d2 = src.charCodeAt(nx + 1);
        if (member) {
          const cs = f.cs, before = f.csPrev;
          if (cs >= 0 && d !== 40 && before !== 'new' && before !== 'delete' && before !== '++' && before !== '--' && !isUpdate(nx)) {   // any x.top may be a window: scripts climb frames with short names
            if (isAssign(nx)) {
              if (w === 'location') { put(cs, '$pw.w(', true); put(f.dot, ')', false); hold(edits[edits.length - 1], edits[edits.length - 2]); }
            } else {
              put(cs, '$pw.l(', true); put(i, f.opt && d === 46 ? ')?' : ')', false);
              hold(edits[edits.length - 1], edits[edits.length - 2]);
            }
          }
        } else if (!(d === 40 || d === 61 && d2 === 62 || prev === 'function' || prev === 'class' || prev === 'var' || prev === 'let' || prev === 'const' || prev === 'as' || prev === 'get' || prev === 'set' || prev === 'static' || prev === 'async' || prev === '*' && prev2 === 'function' || prev === '++' || prev === '--' || prev === 'break' || prev === 'continue' || isUpdate(nx))) {
          const key = prev === '{' || prev === ',', obj = f.kind === 'object' || f.kind === 'class';
          const word = src.substr(nx, 3);
          const label = d === 58 && f.kind === 'block' && /^(?:[;{})]|else|do|)$/.test(prev) || prev === 'break' || prev === 'continue';
          if (label || f.kind === 'class' || key && d === 58 || obj && key && (d === 44 || d === 125 || d === 61) || f.decl && prev === ',' || /^as\b/.test(word) || /^(?:of|in)\b/.test(word) && prev === '(') { /* a key, a declaration or a loop variable */ }
          else if (isAssign(nx)) {
            if (w === 'location') { edits.push({at, end: nx + 1, text: '$pw.t(location,$=>location=$).v=', n: edits.length, off: false}); hold(edits[edits.length - 1]); }
          } else { put(at, '$pw.l(', true); put(i, ')', false); hold(edits[edits.length - 1], edits[edits.length - 2]); }
        }
      }
      if (!member) f.csPrev = prev;
      if (SAFARI && w === 'import' && !member && src.startsWith('import.meta.url', i - 6) && !(KIND[src.charCodeAt(i + 9)] === 1 || KIND[src.charCodeAt(i + 9)] === 2)) edits.push({at: i - 6, end: i + 9, text: ' $pw.u(import.meta.url)', open: true, n: edits.length, off: false});
      prev2 = prev; prev = w; nl = false;
      value = member || !BEFORE_VALUE.has(w);
      if (!member && w === 'class') f.classNext = true;
      continue;
    }

    /* numbers */
    if (c < 128 && KIND[c] === 2 || c === 46 && KIND[src.charCodeAt(i + 1)] === 2 && !value) {
      const at = i++;
      const hex = c === 48 && /[xob]/i.test(src[i]);
      for (;;) { const d = src.charCodeAt(i); if (d < 128 && (KIND[d] === 2 || KIND[d] === 1 && d !== 35 && d !== 92) || d === 46) i++; else if (!hex && (d === 43 || d === 45) && /[eE]/.test(src[i - 1])) i++; else break; }
      f.cs = at; f.csPrev = prev; f.opt = false; prev2 = prev; prev = '0'; value = true; nl = false; continue;
    }

    /* strings and templates */
    if (c === 34 || c === 39) {
      const at = i++;
      for (; i < n; i++) { const d = src.charCodeAt(i); if (d === 92) i++; else if (d === c || d === 10) break; }
      i++;
      if (base && (prev === 'from' || prev === 'import')) {        // only after a redirect moved the module
        const s = src.slice(at + 1, i - 1);
        if (SAFARI ? NEAR.test(s) : /^\.{0,2}\//.test(s)) edits.push({at, end: i, text: JSON.stringify(SAFARI ? importUrl(s, base) : join(s, base)), n: edits.length, off: false});
      }
      f.cs = at; f.csPrev = prev; f.opt = false; prev2 = prev; prev = '"'; value = true; nl = false; continue;
    }
    if (c === 96) { if (!value) { f.cs = i; f.csPrev = prev; f.opt = false; } i = text(i + 1); nl = false; continue; }

    /* comments, regular expressions, division */
    if (c === 47) {
      const d = src.charCodeAt(i + 1);
      if (d === 47) { i = src.indexOf('\n', i); if (i < 0) i = n; continue; }
      if (d === 42) { const e = src.indexOf('*/', i + 2); if (e < 0) { i = n; continue; } if (src.slice(i, e).includes('\n')) nl = true; i = e + 2; continue; }
      if (!value) {
        const at = i++;
        for (let set = false; i < n; i++) { const r = src.charCodeAt(i); if (r === 92) i++; else if (r === 91) set = true; else if (r === 93) set = false; else if (r === 47 && !set || r === 10) break; }
        i++;
        while (KIND[src.charCodeAt(i)] === 1) i++;
        f.cs = at; f.csPrev = prev; f.opt = false; prev2 = prev; prev = '/r/'; value = true; nl = false; continue;
      }
    }

    /* opening brackets */
    if (c === 40 || c === 91 || c === 123) {
      const chained = value && c !== 123;                          // a call or an index continues the chain
      let kind = 'expr';
      if (c === 123) {
        if (f.classNext) { kind = 'class'; f.classNext = false; }
        else kind = value && prev !== ')' && prev !== '}' && prev !== ']' && !/^(?:else|try|finally|do)$/.test(prev) && !(nl || prev2 === 'class') && f.kind !== 'class' ? 'block'
          : prev === ')' || prev === '=>' || prev === ';' || prev === '{' || prev === '}' || prev === '' || prev === 'else' || prev === 'try' || prev === 'finally' || prev === 'do' || prev === ':' && f.kind === 'block' && f.caseAt ? 'block' : 'object';
        if (prev === 'import' || prev === 'export') kind = 'object';
      }
      const up = f;
      if (!chained) { up.cs = i; up.csPrev = prev; up.opt = false; }
      f = {t: String.fromCharCode(c), kind, cs: -1, opt: false, decl: false, held: null, evalAt: -1, up, at: i, chained, word: prev, word2: prev2, wasValue: value};
      if (SAFARI && c === 40 && prev === 'import' && prev2 !== '.' && prev2 !== '?.' && !isMethod(i)) {
        const at = src.lastIndexOf('import', i - 1), more = /\b(?:with|assert)\s*:/.test(src);
        edits.push({at, end: at + 6, text: ` $pw.i(${JSON.stringify(base || '')},${more ? '(u,o)=>import(u,o)' : 'u=>import(u)'})`, open: true, n: edits.length, off: false});
      }
      if (c === 40 && prev === 'eval' && prev2 !== '.' && prev2 !== '?.' && prev2 !== 'function' && src.charCodeAt(skip(i + 1)) !== 41) f.evalAt = i + 1;
      if (f.kind === 'block' && prev !== ':') up.caseAt = false;
      prev2 = prev; prev = f.t; value = false; nl = false; i++; continue;
    }

    /* closing brackets */
    if (c === 41 || c === 93 || c === 125) {
      const g = f;
      if (!g.up) { i++; value = true; continue; }
      f = g.up;
      if (g.t === '`') { i = text(i + 1); continue; }
      const nx = skip(i + 1), arrow = src.charCodeAt(nx) === 61 && src.charCodeAt(nx + 1) === 62;
      let pattern = false;
      if (c === 41) pattern = arrow || src.charCodeAt(nx) === 123 && !TEST_PAREN.has(g.word) || g.word === 'catch' || g.word === 'function' || g.word2 === 'function';
      else if (g.kind !== 'block' && g.kind !== 'class') pattern = isAssign(nx) && !g.chained || f.decl && !g.wasValue && /^(?:of|in)\b/.test(src.substr(nx, 3)) || g.word === 'import' || g.word === 'export' || /^from\b/.test(src.substr(nx, 5));
      // const {location} = window: take it apart from a stand-in that knows the real address
      if (pattern && c === 125 && isAssign(nx) && /\b(?:location|top|parent)\b/.test(src.slice(g.at, i))) {
        const m = /^=\s*(window|self|globalThis|document|top|parent)\b(?!\s*(?:[.(\[?=]|\|\||&&))/.exec(src.substr(nx, 60));
        if (m) { const a = nx + m[0].length - m[1].length; put(a, '$pw.d(', true); put(a + m[1].length, ')', false); }
      }
      if (pattern) { if (g.held) for (const e of g.held) e.off = true; }
      else if (g.held && g.kind !== 'block' && g.kind !== 'class') hold(...g.held);    // may still be inside an outer pattern
      if (g.evalAt >= 0 && !pattern) { put(g.evalAt, '$pw.e(', true); put(i, ')', false); }
      if (c === 125) {
        const expr = g.kind === 'object' || g.kind === 'class';
        value = expr || g.word === ')' && !g.up.stmt && false;
        if (g.kind === 'block') { f.cs = -1; value = false; f.decl = f.decl && !nl && /^[,;=.)\]]/.test(src[nx] || ''); if (/^[.(\[,;)]/.test(src[nx] || '') || /^(?:\?|\|\||&&)/.test(src.substr(nx, 2))) value = true; }
        if (g.kind === 'class') f.cs = -1;
      } else value = !(c === 41 && TEST_PAREN.has(g.word) && g.word2 !== '.');
      prev2 = c === 41 ? g.word : prev; prev = String.fromCharCode(c); nl = false; i++; continue;
    }

    /* punctuation */
    if (c === 46) {
      if (src.charCodeAt(i + 1) === 46) { i += 3; prev2 = prev; prev = '...'; value = false; continue; }
      f.dot = i++; prev2 = prev; prev = '.'; value = false; continue;
    }
    if (c === 63 && src.charCodeAt(i + 1) === 46 && KIND[src.charCodeAt(i + 2)] !== 2) {
      f.dot = i; i += 2; f.opt = true; prev2 = prev; prev = '?.';
      const d = src.charCodeAt(skip(i));
      value = d === 40 || d === 91; continue;                     // a?.(b) and a?.[b] continue the chain
    }
    if ((c === 43 || c === 45) && src.charCodeAt(i + 1) === c) { prev2 = prev; prev = c === 43 ? '++' : '--'; i += 2; continue; }
    if (c === 61 && src.charCodeAt(i + 1) === 62) { prev2 = prev; prev = '=>'; i += 2; value = false; nl = false; continue; }
    if (c === 59) f.decl = false;
    if (c === 58 && f.kind === 'block') f.caseAt = true;
    if (c === 60 && src.startsWith('<!--', i)) { i = src.indexOf('\n', i); if (i < 0) i = n; continue; }
    prev2 = prev; prev = String.fromCharCode(c); value = false; nl = false; i++;
  }

  const live = edits.filter(e => !e.off);
  if (!live.length) return src;
  // same spot: closings first in order, then openings with the outermost first
  live.sort((a, b) => a.at - b.at || (a.open ? 1 : 0) - (b.open ? 1 : 0) || (a.open ? b.n - a.n : a.n - b.n));
  const out = [];
  let from = 0;
  for (const e of live) { const c = src.charCodeAt(e.at - 1), glued = e.open && from !== e.at && (c > 127 || KIND[c] === 1 || KIND[c] === 2); out.push(src.slice(from, e.at), glued ? ' ' + e.text : e.text); from = e.end || e.at; }
  out.push(src.slice(from));
  return out.join('');
}

/* ------------------------------------------------------------------ html */
const unescape = s => s.replace(/&(?:amp|#38|#x26);/gi, '&').replace(/&(?:quot|#34|#x22);/gi, '"').replace(/&(?:#39|#x27|apos);/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
const escape = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, 'i').exec(tag); return m && unescape(/^["']/.test(m[1]) ? m[1].slice(1, -1) : m[1]); };
const setAttr = (tag, name, v) => tag.replace(new RegExp(`(\\s)${name}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+))?(?=[\\s/>])`, 'i'), (_, s) => v === null ? s : `${s}${name}="${escape(v)}"`);
const SCRIPTS = /^(?:|module|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/i;
const HANDLER = /\son[a-z]+\s*=\s*(?:"[^"]*\b(?:location|top)\b|'[^']*\b(?:location|top)\b)/i;

// Works on a stream: feed it text as it arrives and it returns what is ready.
class HtmlRewriter {
  constructor(url, head) { this.url = this.base = url; this.head = head; this.buf = ''; this.raw = ''; this.tag = ''; }
  push(more, last) {
    this.buf += more;
    const s = this.buf, n = s.length;
    let out = '', i = 0;
    const inject = () => { const h = this.head; this.head = ''; return h; };
    while (i < n) {
      if (this.raw) {                                          // inside script, style, textarea, title
        const end = new RegExp(`</${this.raw}(?=[\\s/>])`, 'ig'); end.lastIndex = i;
        const m = end.exec(s);
        if (!m && !last) { if (this.raw === 'script') break; const safe = Math.max(i, n - this.raw.length - 3); out += s.slice(i, safe); i = safe; break; }
        const body = s.slice(i, m ? m.index : n);
        if (this.mapped) { this.mapped = false; out += this.importMap(body); }
        else out += this.raw === 'script' && this.js ? this.script(body) : body;
        i = m ? m.index : n; this.raw = ''; continue;
      }
      const lt = s.indexOf('<', i);
      if (lt < 0) { if (this.head && s.slice(i).trim()) out += inject(); out += s.slice(i); i = n; break; }
      if (lt > i) { const t = s.slice(i, lt); if (this.head && t.trim()) out += inject(); out += t; i = lt; }
      if (s.startsWith('<!--', i)) { const e = s.indexOf('-->', i + 4); if (e < 0) { if (!last) break; out += s.slice(i); i = n; break; } out += s.slice(i, e + 3); i = e + 3; continue; }
      if (!last && n - i < 4) break;
      const c = s.charCodeAt(i + 1) | 32;
      if (!(c >= 97 && c <= 122) && s[i + 1] !== '/' && s[i + 1] !== '!') { out += '<'; i++; continue; }
      let e = i + 1, q = 0;                                     // end of the tag, minding quotes
      for (; e < n; e++) { const d = s.charCodeAt(e); if (q) { if (d === q) q = 0; } else if (d === 62) break; else if ((d === 34 || d === 39) && /[=\s]/.test(s[e - 1])) q = d; }
      if (e >= n) { if (!last) break; out += s.slice(i); i = n; break; }
      let tag = s.slice(i, e + 1); i = e + 1;
      if (tag[1] === '!' ) { out += tag; continue; }
      const name = /^<\/?([a-z][^\s/>]*)/i.exec(tag)?.[1].toLowerCase() || '';
      if (tag[1] === '/') { out += tag; continue; }
      if (this.head && name !== 'html' && name !== 'head') out += inject();
      out += this.open(tag, name);
      if (this.head && name === 'head') out += inject();
    }
    this.buf = s.slice(i);
    if (last && this.head) out += inject();
    return out;
  }
  importMap(text) {
    try {
      const all = JSON.parse(text), near = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [importUrl(k, this.base), typeof v === 'string' ? importUrl(v, this.base) : v]));
      if (all.scopes) all.scopes = Object.fromEntries(Object.entries(all.scopes).map(([k, v]) => [importUrl(k, this.base), near(v)]));
      return JSON.stringify({...all, imports: near(all.imports)}).replace(/</g, '\\u003c');
    } catch { return text; }
  }
  script(code) { try { return rewriteJs(code, SAFARI ? this.base : '').replace(/<\/script/gi, '<\\/script'); } catch { return code; } }
  open(tag, name) {
    switch (name) {
      case 'script': {
        const type = (attr(tag, 'type') || '').trim();
        this.raw = 'script'; this.js = SCRIPTS.test(type);
        if (type === 'speculationrules') tag = setAttr(tag, 'type', 'off');
        if (SAFARI && type.toLowerCase() === 'importmap') this.mapped = true;
        return / integrity/i.test(tag) ? setAttr(tag, 'integrity', null) : tag;
      }
      case 'style': case 'textarea': case 'title': case 'xmp': case 'noembed': this.raw = name; break;
      case 'link': if (SAFARI && /\srel\s*=\s*["']?modulepreload\b/i.test(tag) && attr(tag, 'href')) tag = setAttr(tag, 'href', importUrl(attr(tag, 'href'), this.base)); if (/\srel\s*=\s*["']?(?:dns-prefetch|preconnect|prerender|prefetch)\b/i.test(tag)) return ''; return / integrity/i.test(tag) ? setAttr(tag, 'integrity', null) : tag;
      case 'base': {
        const href = attr(tag, 'href');
        if (href === null) return tag;
        this.base = join(href, this.url) || this.url;
        return `<script>$pw.base(${JSON.stringify(this.base).replace(/</g, '\\u003c')})</script>`;
      }
      case 'meta': {
        const h = (attr(tag, 'http-equiv') || '').toLowerCase();
        if (h.startsWith('content-security-policy') || h === 'x-frame-options') return '';
        if (h === 'refresh') { const m = /^\s*([\d.]*)\s*[;,]?\s*(?:url\s*=\s*)?["']?([^"']*)/i.exec(attr(tag, 'content') || ''); if (m && m[2]) return setAttr(tag, 'content', `${m[1] || 0};url=${this.frame(m[2])}`); }
        return /charset/i.test(tag) ? '' : tag;                 // everything leaves here as UTF-8
      }
      case 'iframe': case 'frame': case 'embed': case 'object': {
        const key = name === 'object' ? 'data' : 'src', v = attr(tag, key);
        if (v) tag = setAttr(tag, key, this.frame(v));
        if (name === 'iframe') {
          tag = setAttr(setAttr(tag, 'sandbox', null), 'csp', null);
          const doc = attr(tag, 'srcdoc');
          if (doc !== null) tag = setAttr(tag, 'srcdoc', rewriteDoc(doc, this.base));
        }
        break;
      }
    }
    if (HANDLER.test(tag)) tag = tag.replace(/(\son[a-z]+\s*=\s*)("[^"]*"|'[^']*')/gi, (_, a, v) => `${a}"${escape(rewriteJs(unescape(v.slice(1, -1))))}"`);
    return tag;
  }
  frame(u) { const abs = join(u.trim(), this.base); return abs && isWeb(abs) ? toProxy(abs) : u; }
}
const headFor = (url, extra) => `<script src="${HOME}${ENGINE}"></script><script>$pw.start(${JSON.stringify({url, ...extra}).replace(/</g, '\\u003c')})</script><base href="${escape(url)}">`;
const rewriteDoc = (html, url) => new HtmlRewriter(url, headFor(url, {inner: true})).push(html, true);

