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
const BUILD = {"version":"2cd76d2503994d42","packs":"a9341eadb318815c","headers":{"Cross-Origin-Opener-Policy":"same-origin","Cross-Origin-Embedder-Policy":"require-corp","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"},"files":{"assets/bricolage-grotesque-latin-ext-wght-normal-CcLUaPy7.woff2":"e808f16b56f84dc7933e498cc8a41d4a5cd853adc6eef154584baa5de1008b15","assets/bricolage-grotesque-latin-wght-normal-DLoelf7F.woff2":"a97804dc9fbe5fc972a08018c5eda4dab7ef2346f64c57e61419d05e6de4ea1c","assets/bricolage-grotesque-vietnamese-wght-normal-BUzh504Q.woff2":"33ae5254fa09938c5abef5f1acaf848c0303aa21e3eb5632edb7d434deb3f572","assets/index-Bu9YcpPi.css":"82f6b13f8e2def677a043a9e311c2f6c07a9dcfeb47b933c54aabefca24aff1e","assets/index-CXmnHXaI.js":"870bc35d96adb7bfae6ef06e56cec20863ec803cca050fedab8e7fe21920e240","assets/inter-cyrillic-ext-wght-normal-BOeWTOD4.woff2":"ca157063339ac4ad418f214f3abfed119b0798ab4d377386ce5c9e5a7a435ebd","assets/inter-cyrillic-wght-normal-DqGufNeO.woff2":"71d5ee93cc1e9f1d520a3a8b66456de18c7879d8df09d57fcd2eaff75fef0075","assets/inter-greek-ext-wght-normal-DlzME5K_.woff2":"6e9e020a25f9b56d418f2c085b1d3c09725a4da23fe693a5b463064606732190","assets/inter-greek-wght-normal-CkhJZR-_.woff2":"1be3448e292fbf05ffe176fe1e43f135013d50b1e7d324ad1a558f623d3bb6f6","assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2":"34b9c504cab7a73e37b746343a449132e56cf7b5481af2cb81dc74dcff25c956","assets/inter-latin-wght-normal-Dx4kXJAl.woff2":"3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62","assets/inter-vietnamese-wght-normal-CBcvBZtf.woff2":"5c66f9e07e90c6d4ac4922cc68d60de26c17b1858e677fb5e603fce3952b3ff2","assets/jetbrains-mono-cyrillic-ext-wght-normal-EocZY2iu.woff2":"593ccd6fe36e299e151aeae4521be9bfe83ac487d96d7cdb44f50be4a04041c7","assets/jetbrains-mono-cyrillic-wght-normal-D73BlboJ.woff2":"d274604c40757f98f07df623a8b8fb5194508a6fa4f5413a7a107f09e3b7452a","assets/jetbrains-mono-greek-wght-normal-Bw9x6K1M.woff2":"ee863198077f3093ffa81c072581cc4bd608a04e60a8a9c0b846396ce4f14109","assets/jetbrains-mono-latin-ext-wght-normal-DBQx-q_a.woff2":"79bfdab9ba467e26eea4122e6f2567e188dd8a09a8c730d501fc487c4ab99c6e","assets/jetbrains-mono-latin-wght-normal-B9CIFXIH.woff2":"18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e","assets/jetbrains-mono-vietnamese-wght-normal-Bt-aOZkq.woff2":"2288795da89dd97e648954b96e22b4501bd85dfc453264460b252f888b582ca2","engine/browser-run/compile-worker.mjs":"60130c1b567f24405ff5f8515e4798ba52d5d8831e5fdf69236043634e70aea6","engine/browser-run/dist/library.pack.gz":"eb95ac12805ce9d997963dde94ac3fe2f7f609a619fa38961a3b23eb5935bbd9","engine/browser-run/dist/manifest.json":"a48ea31c4fde6ba79bc73adf42789ec59a140568da38743b5d4685df1131a267","engine/browser-run/dist/rattle-frontend.wasm.gz":"cc4cd9f4ef63cebcfac02f5841e5180ac66efdaa8adb9c6b4cf63990617cdf05","engine/browser-run/dist/rattle-wasm.wasm.gz":"7ec10402ef143e3a19dace8a8e57c150e6aabd080a0f4d0b5a19700663c7e090","engine/browser-run/rattle.mjs":"14c5c570af54a2edb7e4a8de60beba3bd6a4fd286584af492e2274f30d07364f","engine/prover-wasm/antt-host.mjs":"eaaad088f9740ebcae747cb5a21b544df290428fcb94b8a34d4edf442eec60e5","engine/prover-wasm/dist/prover.json":"385fa4c622428c8f1d4292552872100bd3a68b77f9f8ed009ba30a931cfc2a1b","engine/prover-wasm/long-results.mjs":"a53954bf762fdcbaeacc0eea3e082757cd56af67829d8d4e44dd903fa28ad92c","engine/prover-wasm/page-worker.mjs":"86ea56a2e27abc928cc7e70358b0a34e8a37baf6128aabc52d3d905bdda6d6f9","engine/prover-wasm/page.mjs":"6d86877bd75f7a8189564de37f69450a5ade830fcff7d06db3f8ef5013027401","engine/prover-wasm/step.mjs":"264b33c8350410529dd04317224fd94ce60edd8ffbe35e3450c209952e4625ea","engine/prover-wasm/zstddec.mjs":"0757a0bb9bfbc5ae968f7eae0d6cdd6083da1e2e45d23e3af34d1a27e062fb80","engine/rattle-wasm/host/files.mjs":"fe3100243a2f2bc6517cb230bae1176c836932f2d629cc4d7c5bd4fea995a595","engine/rattle-wasm/host/host.mjs":"a46699fb7fe09feb11ebfacebbfa1ed2e039f1ce528a57d219154b6c6821ee19","engine/rattle-wasm/host/streams.mjs":"317ab527c2ffaeb2659d60d6b63d94c4644625dc77fc265400de6728f4470a63","engine/rattle-wasm/host/threads.mjs":"332743c129537ba1dcdf3a9d49b63d29620935ad362da2c183ff8ee0e8948179","engine/rattle-wasm/host/worker.mjs":"49fe5a32b6fdfe882e73b056419bbece177f1b9d821456ecab748e2bc00ee179","engine/wasm64/host64.mjs":"fc2e12005e1a616a3d8411be930afecb1b3d3eda0409a0c66841c6ab25b3ef15","icon.svg":"45b94134a9d0fe31a531c73f8996612d87d60e017f160012e04835519ecea9e6","icons/192.png":"9c140d6c9ce1e9e338adc09307a10ccf2409d1e6480a1c12664a7c76c60189a1","icons/512.png":"ecefc1ec2f62e907bd251f7ef88925580fcf816be38dbd2ff706a56367d7be87","icons/apple-180.png":"c988eb5ed233d70277a2256405a04414eec3f8d522dbf4903e44082a8f0639e3","icons/maskable-512.png":"c944035b3acc041ee9c0acf9d8d6453e586fc05a0e53f6400ccfac151e20f732","licenses.html":"e16a67865413de117a0a49a105400a974af7f9e26cfa60beaa16df1d5f03df32","manifest.webmanifest":"df6c0c2e129005af04986d65d64b16eddb4dd56f51789ec5cc68d3ecc7880a59","pages.css":"98ea522111e32c691ee82a2bbc2ad82ccae90efb152a5c93c62d6f41da54c72f","privacy.html":"1c95421c84e41a6df124dbb33cbd82a7406a166a1e5c4c5c52dfe63b725b1755","theme.js":"aa3005ab342a1e825afda98e746d30bf1df9f75d6f9562e36f78d3157579c2f2","":"56ac0092fd5679d0b8e7c23111900c5bed0324fdd3d989a014d344d696303bd4"}};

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
