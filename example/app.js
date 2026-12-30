// A small browser made with Portware: tabs, an address bar, back, forward and reload.
import { createPortware, toAddress } from './portware-client.js';

const $ = id => document.getElementById(id);
let portware, active = null;

function draw() {
  $('tabs').replaceChildren(...portware.tabs.map(tab => {
    const box = document.createElement('div'), name = document.createElement('button'), shut = document.createElement('button');
    box.className = 'tab'; name.className = 'name'; shut.className = 'shut';
    box.setAttribute('role', 'tab'); box.setAttribute('aria-selected', tab === active);
    name.textContent = tab.title || 'Loading'; shut.textContent = '×'; shut.ariaLabel = `Close ${tab.title}`;
    name.onclick = () => show(tab); shut.onclick = () => close(tab);
    box.append(name, shut);
    return box;
  }));
  $('back').disabled = !active?.canGoBack; $('forward').disabled = !active?.canGoForward; $('reload').disabled = !active;
  $('empty').hidden = !!active;
  if (document.activeElement !== $('address')) $('address').value = active?.url || '';
}
function show(tab) {
  active = tab;
  for (const t of portware.tabs) t.frame.hidden = t !== tab;
  draw();
}
function close(tab) { tab.close(); if (tab === active) show(portware.tabs.at(-1) || null); else draw(); }
function open(address) {
  const frame = document.createElement('iframe');
  $('pages').append(frame);
  const tab = portware.open(frame);
  for (const type of ['start', 'navigate', 'title', 'load']) tab.addEventListener(type, draw);
  tab.go(address);
  show(tab);
}

$('bar').onsubmit = e => {
  e.preventDefault();
  const text = $('address').value.trim();
  if (!text || !portware) return;
  $('address').blur();
  // words become a search, anything with a dot is an address
  let address = 'https://duckduckgo.com/?q=' + encodeURIComponent(text);
  if (/^https?:\/\//i.test(text) || /^[^\s]+\.[^\s]{2,}$/.test(text)) try { address = toAddress(text); } catch {}
  active ? active.go(address) : open(address);
};
$('back').onclick = () => active.back();
$('forward').onclick = () => active.forward();
$('reload').onclick = () => active.reload();

try {
  portware = await createPortware({ onopen: open });
  $('empty').textContent = 'Open a site to get started';
} catch (e) { $('empty').textContent = e.message; }
