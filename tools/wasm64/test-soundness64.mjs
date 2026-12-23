#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// test-soundness64.mjs MODULE.wasm DEMO_BUNDLE FOREIGN.iantt [SEGMENT]
//
// The refusals that ../antt-facade-replay/test-soundness.mjs checks, for the 64-bit module. DEMO_BUNDLE is what
// `antt-facade-replay --emit-demo` recorded, and FOREIGN is another build's result for its first check. With SEGMENT, such as 8K, a check goes on with a
// fresh stack each time it has nested that deep. (Node 24+)

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { Files, run } from "./host64.mjs";

const [, , modulePath, bundle, foreign, segment] = process.argv;
let stacks = 0;
const module = await WebAssembly.compile(fs.readFileSync(modulePath));
const dir = path.join(bundle, "checks");
const [m1, m2, m3] = fs.readdirSync(dir).filter((f) => f.endsWith(".manifest.json")).sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));

async function check(m, given) {
  const files = new Files();
  for (const f of fs.readdirSync(bundle, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const at = path.join(f.parentPath, f.name);
    files.put(`bundle/${path.relative(bundle, at)}`, new Uint8Array(fs.readFileSync(at)));
  }
  files.mkdirs("work/cache");
  const args = ["antt-facade-replay", "--bundle", "/bundle", "--rproj", `/bundle/checks/${m.rproj}`, "--cache", "/work/cache",
    "--out-interface", "/work/out.iantt", "--threads", "1"];
  if (given) {
    files.put("in/given.iantt", given);
    for (const { sha256 } of m.input_interfaces) args.push("--map-interface", `${sha256}=/in/given.iantt`);
  }
  const it = await run(module, { args, env: { ANTT_WASM_MEMORY: "1G", ANTT_WASM_STACK: "640K", ...(segment && { ANTT_WASM_SEGMENT: segment }) }, files });
  stacks += it.stacks;
  const line = it.out.trim().split("\n").pop();
  return { code: it.code, err: it.err, result: line.startsWith("{") ? JSON.parse(line) : null, made: files.read("work/out.iantt") };
}

const first = await check(m1);
assert.equal(first.result.accepted, true);
const good = first.made.slice();
assert.equal((await check(m2, good)).result.accepted, true);
assert.equal((await check(m3, good)).result.accepted, false);
console.log("PASS: a good proof is accepted, a wrong proof is refused");

const missing = await check(m2);
assert.equal(missing.code, 2);
assert.match(missing.err, /requires a re-checked interface/);
console.log("PASS (a): a missing result is refused");

const other = await check(m2, new Uint8Array(fs.readFileSync(foreign)));
assert.equal(other.code, 1);
assert.equal(other.result.accepted, false);
assert.match(other.result.errors[0].message, /another build of antt wrote it/);
console.log("PASS (b): another build's result is refused");

let refused = 0;
const places = [0.1, 0.25, 0.5, 0.75, 0.95].map((part) => Math.floor(good.length * part));
for (const at of places) {
  const bad = good.slice();
  bad[at] ^= 1;
  const it = await check(m2, bad).catch((e) => ({ code: String(e) }));
  if (it.result?.accepted !== true) refused++; else console.log(`accepted with byte ${at} of ${good.length} changed`);
}
assert.equal(refused, places.length);
console.log(`PASS (c): a changed result is refused (${refused} of ${places.length} places)`);
if (segment) { assert.ok(stacks > 0); console.log(`PASS: with ${stacks} fresh stacks`); }
