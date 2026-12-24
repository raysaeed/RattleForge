// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Keeps one whole version of the page on this device, and answers from it, so the page opens, edits and runs
// with no internet. It asks only the site it came from, and only for the files of its own list.
//
// Each version has a cache of its own. A file goes in only if its hash is the listed one, and a version is used
// only once all of its files are there. So the page of one version never meets the engine of another.
//
// The prover's big files (*.zst) aren't kept here: the prover unpacks them to its own place on the disk.

/** { version, packs, headers, files: { path: sha256 } }. scripts/offline.mjs puts it here at each build. */
const BUILD = null;

const HOME = self.registration.scope;
/** The rest of the site may have caches too. Only those that start like this are ours. */
const OURS = `rattleforge ${HOME} `;
const NAME = OURS + BUILD.version;
const address = (path) => new URL(path, HOME).href;

/** Which listed file an address stands for, or null. The page itself is ''. */
function listed(url) {
  const { origin, pathname } = new URL(url);
  if (!(origin + pathname).startsWith(HOME)) return null;
  const path = decodeURI((origin + pathname).slice(HOME.length));
  if (path === 'index.html') return '';
  // (some hosts, Cloudflare among them, show licenses.html as /licenses)
  return [path, `${path}.html`].find((one) => Object.hasOwn(BUILD.files, one)) ?? null;
}

class OtherVersion extends Error {}

/** Gets a file from the site. What isn't exactly the listed file is refused. */
async function get(path) {
  const response = await fetch(address(path), { cache: 'no-cache' });
  if (!response.ok) throw new Error(`can't load ${path}: ${response.status}`);
  const bytes = await response.arrayBuffer();
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hash !== BUILD.files[path]) throw new OtherVersion(`${path || 'the page'} is of another version`);
  // A new answer, as a kept one may not say that it was redirected, and has to carry the headers that isolate the page.
  return new Response(bytes, { headers: { 'Content-Type': response.headers.get('Content-Type') ?? 'application/octet-stream', ...BUILD.headers } });
}

/** The same, with a few more tries where the line broke or the site was unwell. What is of another version stays so. */
async function getPatiently(path) {
  for (const wait of [1000, 4000, 10_000]) {
    try { return await get(path); } catch (error) {
      if (error instanceof OtherVersion || !self.navigator.onLine) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return get(path);
}

/** Gets every file that isn't there yet, so one that broke off goes on where it was. */
async function fill() {
  const cache = await caches.open(NAME);
  const there = new Set((await cache.keys()).map(({ url }) => url));
  await Promise.all(Object.keys(BUILD.files).filter((path) => !there.has(address(path))).map(async (path) => cache.put(address(path), await getPatiently(path))));
}

self.addEventListener('install', (event) => event.waitUntil(fill()));

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith(OURS) && name !== NAME) await caches.delete(name);
})()));

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const path = listed(event.request.url);
  if (path === null) return;
  event.respondWith((async () => {
    const cache = await caches.open(NAME);
    const kept = await cache.match(address(path));
    if (kept) return kept;
    // Something cleared it. The same file from the site will do, but not another version's.
    try {
      const fresh = await get(path);
      event.waitUntil(cache.put(address(path), fresh.clone()).catch(() => {}));
      return fresh;
    } catch (error) {
      // A whole new page may come instead. It sees that this worker isn't its own (src/offline.ts).
      if (event.request.mode === 'navigate') return fetch(event.request);
      throw error;
    }
  })());
});

const messages = {
  /** What this version is. */
  about: () => ({ version: BUILD.version, packs: BUILD.packs }),

  /** From a page: is everything kept? If the page is of this version, it is answered from here from now on. */
  async hello({ version }) {
    try {
      await fill();
    } catch (error) {
      return { version: BUILD.version, whole: false, other: error instanceof OtherVersion };
    }
    if (version === BUILD.version) await self.clients.claim();
    return { version: BUILD.version, whole: true };
  },

  /** Replaces the version in use, which nothing but the page that asks may be using. */
  async replace() {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (pages.filter(({ url }) => listed(url) === '').length > 1) return { others: true };
    await self.skipWaiting();
    return { others: false };
  },
};
self.addEventListener('message', (event) => {
  const { type, ...data } = event.data ?? {};
  if (!Object.hasOwn(messages, type)) return;
  event.waitUntil(Promise.resolve(messages[type](data)).then((answer) => event.ports[0]?.postMessage(answer)));
});
