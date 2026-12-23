<p align="center"><img src="docs/logo.svg" alt="Portware" width="300"></p>

<p align="center">A web proxy engine that runs in the browser, meant to be an alternative to Scramjet or Ultraviolet.</p>
<p align="center">Want to see portware in action? Check out a proxy that uses it, <a href="https://porthole.gallium.workers.dev/">Porthole</a>!</p>

## What it does

- **Rewrites in the browser.** A service worker handles HTML, CSS and JavaScript. The server only passes bytes along.
- **Groups requests.** Many small files share one server request, which keeps usage low.
- **Runs real sites.** History, cookies, storage, forms, popups, workers, modules and WebSockets all work inside the frame.
- **Keeps pages in.** Links that want a new window come to you as an event, and sites can't move the page around them.
- **Streams video.** Long videos come in as they're watched and stop when the page lets go of them.

## Try it

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
npm install
npm run dev
```

Open <http://localhost:8787>. That's the example app: tabs, an address bar, back, forward and reload.

To put it online on Cloudflare Workers:

```sh
npm run deploy
```

## Use it in your own page

Serve everything in `dist/` from the top level of your site, then:

```html
<iframe id="view"></iframe>
<script type="module">
  import { createPortware } from '/portware-client.js';

  const portware = await createPortware({
    onopen: url => console.log('a site wants a new tab:', url),
  });

  const tab = portware.open(document.getElementById('view'), 'https://example.com');
  tab.addEventListener('title', e => { document.title = e.detail.title; });
</script>
```

The [example app](example/app.js) is about 50 lines and shows the rest.

### Options

Pass these to `createPortware()`, or change them later with `portware.set({ ... })`.

| Option | Default | What it does |
| --- | --- | --- |
| `mode` | `'auto'` | How requests are grouped. `'saver'` waits longer and uses fewer server requests, `'speed'` hardly waits |
| `onopen` | `null` | Called with an address when a site wants a new tab |

### Portware

| | |
| --- | --- |
| `open(iframe, address?)` | Makes a tab from an iframe |
| `set(options)` | Changes options |
| `clear({ data, files })` | Forgets sign-ins and site data, saved files, or both |
| `tabs`, `options` | What's open and what's set |

### Tab

| | |
| --- | --- |
| `go(address)`, `back()`, `forward()`, `reload()`, `close()` | Moves around |
| `url`, `title`, `icon`, `loading`, `canGoBack`, `canGoForward` | What it shows now |
| Events: `start`, `navigate`, `title`, `load`, `touch` | `event.detail` has `url`, `title` and `icon` |

## What doesn't work

- Sites with their own bot checks. TikTok and Instagram turned it away, at least in testing.
- Signing in with Google, passkeys or payment popups. These are switched off on purpose, because they can't be kept inside the frame.
- Browsers or private windows with service workers switched off.

It was tested in Chromium, Firefox and WebKit, the engine behind Safari. It hasn't been tried on a real iPhone or in Safari itself.

## Before you put it online

- **Give it its own domain.** Every site opened through Portware shares your page's address as far as the browser is concerned. Don't keep an admin page or anything private there.
- **It isn't a privacy tool.** Sites see your server's address, but whoever runs the server can see the traffic.
- **The server only answers its own pages.** Browsers on other sites are refused, but a program can fake that check.

## Licence

[MIT](LICENSE)
