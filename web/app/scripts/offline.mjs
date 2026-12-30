// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The last step of a build: writes dist/sw.js, with a list of what dist/ holds. Every file is in it, whoever put
// it there, but for the prover's packed files (*.zst), which are large and which the prover keeps by itself, and what
// only other sites read: the picture for posts, and the two files for search engines. (Cloudflare may put lines of its
// own in robots.txt, which would then never be the listed file.)
//
//   node scripts/offline.mjs [FOLDER]     dist/ if none is given

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(process.argv[2] ?? join(app, 'dist'));
const FILE_LIMIT = 25 * 2 ** 20; // Cloudflare's, for one file
const COUNT_LIMIT = 20_000; // Cloudflare's, for a site on its free plan
const KEPT_LIMIT = 20 * 2 ** 20; // ours: every visitor downloads this much
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const all = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((one) => one.isFile())
  .map((one) => join(one.parentPath, one.name).slice(dist.length + 1).replaceAll('\\', '/')).filter((path) => path !== 'sw.js').sort();
const large = all.filter((path) => statSync(join(dist, path)).size > FILE_LIMIT);
if (large.length) throw new Error(`over 25 MiB, more than Cloudflare serves: ${large.join(', ')}`);
if (all.length >= COUNT_LIMIT) throw new Error(`${all.length} files, more than Cloudflare's free plan takes`);

const packs = all.filter((path) => path.endsWith('.zst'));
const files = {};
let kept = 0;
for (const path of all) {
  if (['_headers', 'link-preview.png', 'robots.txt', 'sitemap.xml'].includes(path) || path.endsWith('.zst')) continue;
  const bytes = readFileSync(join(dist, path));
  files[path === 'index.html' ? '' : path] = sha256(bytes);
  kept += bytes.length;
}
if (kept > KEPT_LIMIT) throw new Error(`${(kept / 1e6).toFixed(1)} MB would be downloaded by every visitor. What only the prover needs has to be a .zst that the prover keeps itself.`);

// The headers that Cloudflare gives every file. An answer from the device has to carry them too.
const headers = Object.fromEntries(readFileSync(join(dist, '_headers'), 'utf8').split(/\r?\n(?=\S)/)
  .find((rule) => rule.startsWith('/*\n') || rule.startsWith('/*\r')).split(/\r?\n/).slice(1).filter((line) => line.trim())
  .map((line) => { const cut = line.indexOf(':'); return [line.slice(0, cut).trim(), line.slice(cut + 1).trim()]; }));
for (const name of ['Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy']) if (!headers[name]) throw new Error(`_headers lacks ${name}`);

// The page says which version it is, and which prover it goes with, so that it notices a worker of another one.
const worker = readFileSync(join(app, 'sw.js'), 'utf8');
delete files['']; // (it gets its version from the others)
const page = readFileSync(join(dist, 'index.html'), 'utf8').replace(/<meta name="version" [^>]*>/, '<meta name="version" content="">');
// (by the names of its pieces, however many files each of them comes in)
const packed = sha256([...new Set(packs.map((path) => path.replace(/\.\d+\.zst$/, '.zst')))].join('\n')).slice(0, 16);
const version = sha256(JSON.stringify([page, files, headers, packed, worker])).slice(0, 16);
const marked = page.replace('<meta name="version" content="">', `<meta name="version" content="${version}" data-packs="${packed}">`);
if (marked === page) throw new Error('index.html has no place for its version');
writeFileSync(join(dist, 'index.html'), marked);
files[''] = sha256(marked);

const filled = worker.replace('const BUILD = null;', () => `const BUILD = ${JSON.stringify({ version, packs: packed, headers, files })};`);
if (filled === worker) throw new Error('sw.js has no place for the list');
writeFileSync(join(dist, 'sw.js'), filled);
const size = (paths) => (paths.reduce((sum, path) => sum + statSync(join(dist, path)).size, 0) / 1e6).toFixed(1);
console.log(`dist/sw.js: version ${version} keeps ${Object.keys(files).length} files, ${(kept / 1e6).toFixed(1)} MB. The prover's own: ${packs.length} files, ${size(packs)} MB.`);
