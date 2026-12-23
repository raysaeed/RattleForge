#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// pack.mjs --work WORK --layout LAYOUT --made MADE --program NAME --out DIST [--level 19]     (Node 24 or later)
//
// Makes DIST, what a page downloads once to prove programs with page.mjs: the three modules, the logic and the checked
// library. LAYOUT (layout.py) has to hold some program NAME, whose steps' arguments become those for the page's.
//
// The first `parts.own` pieces are all that a program's own contracts and proofs need. The rest, the library's own
// proofs, is for the final verdict alone, so a page can get it later.
//
// They are one long file, cut into pieces that are compressed by themselves. So a page can show how far it is, go on
// after a break, and check each piece, and no file is over the 25 MiB that Cloudflare's free plan serves.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

const o = { level: "19" };
for (let i = 2; i < process.argv.length; i += 2) o[process.argv[i].slice(2)] = process.argv[i + 1];
const PIECE = 32 * 2 ** 20, LIMIT = 25 * 2 ** 20;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const antt = sha256(fs.readFileSync(path.join(o.work, "antt.wasm")));
if (fs.readFileSync(path.join(o.made, "antt.sha256"), "utf8") !== antt) throw new Error(`Soundness error: ${o.made} was made by another antt.wasm`);

const steps = JSON.parse(fs.readFileSync(path.join(o.layout, "steps.json"), "utf8"));
const known = (name) => steps.find((it) => it.name === name) ?? (() => { throw new Error(`no step ${name}`); })();
const output = (it) => it.args[it.args.indexOf("--output") + 1].replace(/^made\//, "");
const own = [`${o.program}.theorem`, `${o.program}.typing`], last = `${o.program}.verdict`;
const needed = (names) => [...new Set(names.flatMap((name) => known(name).needs))].filter((name) => !own.includes(name)).map((name) => output(known(name)));
const results = needed(own), later = needed([last]).filter((it) => !results.includes(it));

/** The arguments for any program, called `program`: its proof files go before `--untracked`. */
function args(name) {
  const out = [], given = known(name).args;
  for (let i = 0; i < given.length; i++) {
    if (["--antt", "--spec"].includes(given[i])) i++;
    else if (given[i] === "--crate-name") out.push(given[i++], "program");
    else out.push(given[i].replace(`made/${o.program}.`, "made/program.").replace(`src/${o.program}/`, "src/program/"));
  }
  if (name.endsWith(".theorem")) {
    // A program with a static or a constant that calls the library needs these, and Bazel gives them to one with
    // `const_eval = True`. A page can't ask its reader for that, so every program gets them.
    const at = out.indexOf("--checked-logic") + 2;
    out.splice(at, 0, ...out.flatMap((it, i) => (it === "--interface" ? ["--codegen-interface", out[i + 1].replace(/interface$/, "codegen-interface")] : [])));
  }
  if (out.some((it) => it.includes(`/${o.program}`))) throw new Error(`${name} still names ${o.program}`);
  return out;
}

const walk = (dir, at) => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) =>
  e.isDirectory() ? walk(path.join(dir, e.name), `${at}/${e.name}`) : [[`${at}/${e.name}`, path.join(dir, e.name)]]);
const madeFor = (some) => walk(o.made, "made").filter(([name]) => some.some((it) => name === `made/${it}` || name.startsWith(`made/${it}/`)
  || [".below", ".layouts", ".records"].some((end) => name === `made/${it}${end}`)));
const parts = [
  ...["compiler", "glue", "antt"].map((it) => [`${it}.wasm`, path.join(o.work, `${it}.wasm`)]),
  ["logic.hashes", path.join(o.layout, "logic.hashes")],
  ...walk(path.join(o.layout, "logic"), "logic"),
  ["linux.hashes", path.join(o.layout, "linux.hashes")],
  ...madeFor(results),
  ...madeFor(later),
];
for (const it of [...results, ...later]) if (!parts.some(([name]) => name === `made/${it}` || name.startsWith(`made/${it}/`))) throw new Error(`${o.made} lacks ${it}`);

const files = {};
let size = 0, ownSize = 0;
for (const [name, at] of parts) { const it = fs.statSync(at).size; files[name] = [size, it]; size += it; if (!later.some((one) => name === `made/${one}`)) ownSize = size; }

function* pieces() {
  let piece = Buffer.alloc(Math.min(PIECE, size)), used = 0, left = size;
  for (const [, at] of parts) {
    const fd = fs.openSync(at);
    for (let from = 0, end = fs.fstatSync(fd).size; from < end;) {
      const n = fs.readSync(fd, piece, used, Math.min(piece.length - used, end - from), from);
      if (!n) throw new Error(`${at} changed`);
      from += n; used += n; left -= n;
      if (used === piece.length) { yield piece; piece = Buffer.alloc(Math.min(PIECE, left)); used = 0; }
    }
    fs.closeSync(fd);
  }
}
const c = zlib.constants, squeeze = promisify(zlib.zstdCompress);
const params = { [c.ZSTD_c_compressionLevel]: +o.level, [c.ZSTD_c_windowLog]: 25, [c.ZSTD_c_checksumFlag]: 1 };
fs.rmSync(o.out, { recursive: true, force: true });
fs.mkdirSync(o.out, { recursive: true });
const made = [], under = new Set();
for (const piece of pieces()) {
  const job = squeeze(piece, { params }).then((packed) => {
    if (packed.length > LIMIT) throw new Error("a piece is over 25 MiB");
    const it = { name: `prover-${sha256(packed).slice(0, 20)}.zst`, bytes: piece.length, compressed: packed.length, sha256: sha256(piece) };
    fs.writeFileSync(path.join(o.out, it.name), packed);
    under.delete(job);
    return it;
  });
  made.push(job); under.add(job);
  if (under.size >= 4) await Promise.race(under);
}
const chunks = await Promise.all(made), compressed = chunks.reduce((sum, it) => sum + it.compressed, 0);
const first = Math.ceil(ownSize / PIECE), ownCompressed = chunks.slice(0, first).reduce((sum, it) => sum + it.compressed, 0);
const id = sha256(JSON.stringify([chunks.map((it) => it.sha256), files])).slice(0, 20);
fs.writeFileSync(path.join(o.out, "prover.json"), JSON.stringify({ id, bytes: size, compressed, piece: PIECE, parts: { own: first, whole: chunks.length }, steps: { theorem: args(own[0]), typing: args(own[1]), verdict: args(last) }, chunks, files }));
console.log(`${o.out}: ${parts.length} files, ${(size / 1e6).toFixed(0)} MB, to download ${(compressed / 1e6).toFixed(1)} MB in ${chunks.length} pieces (${(ownCompressed / 1e6).toFixed(1)} MB in the first ${first} for a program's own proofs), id ${id}`);
