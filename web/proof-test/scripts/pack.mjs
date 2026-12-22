#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// pack.mjs --module M.wasm --bundle DIR --state DIR --right RPROJ --wrong-bundle DIR --out DIR   (Node 24+)
//
// Makes the test page and its zip. BUNDLE holds the proofs that tools/c1-record.sh recorded, and STATE the library's
// results from tools/wasm64/replay64.mjs with that same MODULE. The page refuses results of another module, as AnTT does.
// WRONG-BUNDLE holds one check: the same program recorded with a mistake in it, which the compiler refused.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const o = {};
for (let i = 2; i < process.argv.length; i += 2) o[process.argv[i].slice(2)] = process.argv[i + 1];
const here = path.resolve(import.meta.dirname, ".."), root = path.resolve(here, "../..");
const folder = path.join(o.out, "RattleForge-proof-test"), page = path.join(folder, "page");
fs.rmSync(folder, { recursive: true, force: true });
fs.mkdirSync(page, { recursive: true });

const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const manifest = (bundle, rproj) => json(path.join(bundle, "checks", rproj.replace(/\.rproj$/, ".manifest.json")));
const right = manifest(o.bundle, o.right);
const [wrongRproj] = fs.readdirSync(path.join(o["wrong-bundle"], "checks")).filter((f) => f.endsWith(".rproj"));
const wrong = manifest(o["wrong-bundle"], wrongRproj);
if (!right.native_result.accepted || wrong.native_result.accepted) throw new Error("the compiler has to accept the right one and refuse the wrong one");

const state = json(path.join(o.state, "state.json"));
const moduleBytes = fs.readFileSync(o.module);
if (state.module !== createHash("sha256").update(moduleBytes).digest("hex")) throw new Error("another module made this state");
const needed = new Set([right, wrong].flatMap((m) => m.input_interfaces.map((it) => it.sha256)));
const interfaces = Object.fromEntries([...needed].map((sha) => {
  if (!state.interfaces[sha]) throw new Error(`the state lacks ${sha}`);
  return [sha, state.interfaces[sha]];
}));

// One file with everything after each other, and where each part starts.
const walk = (dir, at) => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) =>
  e.isDirectory() ? walk(path.join(dir, e.name), `${at}/${e.name}`) : [[`${at}/${e.name}`, path.join(dir, e.name)]]);
const parts = [
  ...walk(path.join(o.bundle, "folders"), "folders"),
  ...walk(path.join(o.state, state.belowCache), `state/${state.belowCache}`),
  ...[...new Set(Object.values(interfaces))].map((name) => [`state/${name}`, path.join(o.state, name)]),
  [`checks/${right.rproj}`, path.join(o.bundle, "checks", right.rproj)],
  [`checks/${wrong.rproj}`, path.join(o["wrong-bundle"], "checks", wrong.rproj)],
];
const files = {}, hash = createHash("sha256");
let size = 0;
for (const [name, at] of parts) { const it = fs.statSync(at).size; files[name] = [size, it]; size += it; }

const c = zlib.constants;
// (browsers unpack zstd only with a window of up to 8 MB)
const squeeze = (level) => zlib.createZstdCompress({ params: { [c.ZSTD_c_compressionLevel]: level, [c.ZSTD_c_windowLog]: 23 } });
await pipeline(Readable.from((async function* () {
  for (const [, at] of parts) for await (const it of fs.createReadStream(at, { highWaterMark: 2 ** 20 })) { hash.update(it); yield it; }
})()), squeeze(+(o.level ?? 19)), fs.createWriteStream(path.join(page, "library.pack.zst")));
await pipeline(fs.createReadStream(o.module), squeeze(+(o.level ?? 19)), fs.createWriteStream(path.join(page, "checker.wasm.zst")));

fs.writeFileSync(path.join(page, "pack.json"), JSON.stringify({
  size, sha256: hash.digest("hex"), checks: { right, wrong }, state: { interfaces, belowCache: state.belowCache, done: [] }, files,
}));
fs.cpSync(path.join(here, "page"), page, { recursive: true });
for (const name of ["host64.mjs", "replay-worker.mjs"]) fs.copyFileSync(path.join(root, "tools/wasm64", name), path.join(page, name));
fs.copyFileSync(path.join(root, "antt/LICENSE"), path.join(page, "LICENSE.txt"));
fs.writeFileSync(path.join(page, "NOTICE.txt"), ["NOTICE", "NOTICE.md", "antt/NOTICE.md", "rattle/NOTICE.md", "rattle/NOTICE"]
  .map((name) => path.join(root, name)).filter((at) => fs.existsSync(at)).map((at) => fs.readFileSync(at, "utf8")).join("\n\n----\n\n"));
for (const name of fs.readdirSync(path.join(here, "windows"))) {
  // Windows needs its own line endings in a .cmd.
  fs.writeFileSync(path.join(folder, name), fs.readFileSync(path.join(here, "windows", name), "utf8").replace(/\r?\n/g, "\r\n"));
}
const zip = path.join(path.resolve(o.out), "RattleForge-proof-test.zip");
fs.rmSync(zip, { force: true });
execFileSync("zip", ["-q", "-r", "-X", "-n", ".zst", zip, "RattleForge-proof-test"], { cwd: o.out });
const mb = (at) => `${(fs.statSync(at).size / 1e6).toFixed(1)} MB`;
console.log(`library ${(size / 1e6).toFixed(0)} MB, packed ${mb(path.join(page, "library.pack.zst"))}; checker ${mb(path.join(page, "checker.wasm.zst"))}; zip ${mb(zip)}`);
