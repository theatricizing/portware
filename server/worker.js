// Portware on Cloudflare Workers. Files in dist/ are served for free; this only runs for /net/.
import { net } from './net.js';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/net/')) return net(request, ctx, pathname);
    return env.ASSETS.fetch(request);
  },
};
