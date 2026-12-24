// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Copies the compiler into public/engine, laid out as in tools/, so its workers find each other.
//
//   ENGINE=path/to/dist   what tools/browser-run/build.sh made; it isn't in the repository
//   PROVER=path/to/dist   what tools/prover-wasm/pack.mjs made; it isn't either

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tools = resolve(app, '../../tools');
const built = resolve(process.env.ENGINE ?? join(tools, 'browser-run/dist'));
const prover = resolve(process.env.PROVER ?? join(tools, 'prover-wasm/dist'));
const out = join(app, 'public/engine');

if (!existsSync(join(built, 'manifest.json'))) {
  console.error(`No compiler in ${built}. Make it with tools/browser-run/build.sh, then set ENGINE to its dist folder.`);
  process.exit(1);
}
if (!existsSync(join(prover, 'prover.json'))) {
  console.error(`No prover in ${prover}. Make it with tools/prover-wasm/pack.mjs, then set PROVER to its folder.`);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'browser-run/dist'), { recursive: true });

/** Copies a module and all that it imports by a relative path. */
const copied = new Set();
function copyModule(path) {
  if (copied.has(path)) return;
  copied.add(path);
  const from = join(tools, path);
  mkdirSync(dirname(join(out, path)), { recursive: true });
  cpSync(from, join(out, path));
  const text = readFileSync(from, 'utf8');
  for (const [, name] of text.matchAll(/^(?!\s*(?:\/\/|\*)).*?(?:from|import\(new URL\(|new URL\()\s*['"](\.[^'"]*\.mjs)['"]/gm)) copyModule(join(dirname(path), name));
}
copyModule('browser-run/rattle.mjs');
copyModule('prover-wasm/page.mjs');
cpSync(join(app, 'node_modules/zstddec/dist/zstddec.mjs'), join(out, 'prover-wasm/zstddec.mjs'));

const LIMIT = 25 * 1024 * 1024; // the largest file that Cloudflare's free plan serves
const { files } = JSON.parse(readFileSync(join(built, 'manifest.json'), 'utf8'));
for (const [name, { compressed, sha256 }] of Object.entries(files)) {
  if (name !== basename(name)) throw new Error(`${name} is not a plain file name`);
  const bytes = readFileSync(join(built, name));
  const hash = createHash('sha256').update(gunzipSync(bytes)).digest('hex');
  if (bytes.length !== compressed || hash !== sha256) throw new Error(`${name} is not the file that manifest.json names`);
  if (bytes.length > LIMIT) throw new Error(`${name} is over 25 MiB, so it has to be split`);
  cpSync(join(built, name), join(out, 'browser-run/dist', name));
}
cpSync(join(built, 'manifest.json'), join(out, 'browser-run/dist/manifest.json'));

// The host can't send the rest of a file that broke off (https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/),
// so each piece goes there in files of at most this size, and a break costs no more than those that were under way.
const CUT = 512 * 1024;
const manifest = JSON.parse(readFileSync(join(prover, 'prover.json'), 'utf8'));
const { chunks, compressed } = manifest;
let cuts = 0;
mkdirSync(join(out, 'prover-wasm/dist'));
for (const { name, compressed: length } of chunks) {
  if (name !== basename(name)) throw new Error(`${name} is not a plain file name`);
  const bytes = readFileSync(join(prover, name));
  // (the name has the hash of the packed bytes, and the page checks that of the unpacked ones)
  if (bytes.length !== length || !name.includes(createHash('sha256').update(bytes).digest('hex').slice(0, 20))) throw new Error(`${name} is not the file that prover.json names`);
  if (length > LIMIT) throw new Error(`${name} is over 25 MiB`);
  if (length > 31 * CUT) throw new Error(`${name} is too large for page-worker.mjs, which counts its files in 32 bits`);
  for (let k = 0; k * CUT < length; k++, cuts++) writeFileSync(join(out, 'prover-wasm/dist', name.replace(/\.zst$/, `.${k}.zst`)), bytes.subarray(k * CUT, (k + 1) * CUT));
}
writeFileSync(join(out, 'prover-wasm/dist/prover.json'), JSON.stringify({ ...manifest, cut: CUT }));
console.log(`the prover: ${chunks.length} pieces in ${cuts} files, ${(compressed / 1e6).toFixed(1)} MB`);
console.log(`public/engine: ${[...copied].join(', ')} and ${Object.keys(files).join(', ')}`);
