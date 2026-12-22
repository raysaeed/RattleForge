#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// compare.mjs NATIVE_EMIT WASM_EMIT STEP...
//
// Compares the proof tasks that a step gave AnTT, recorded natively (native.py) and in WebAssembly (prove.mjs --emit).
// Every operation has to have the same bytes in the same order. The one exception is what names an earlier result:
// its hash, length, checksum and records differ, since each carries the build id of the AnTT that made it.

import fs from "node:fs";
import path from "node:path";

const NAMES = ["add_folder", "hold_folder", "check_whole", "accept_axiom", "add_cache", "add_interface", "add_stored_interface",
  "add_files", "redirect", "number_greater_level_by", "type_by", "add_module", "export", "report_alone", "mark_indirect", "compute"];

/** The operations of an .rproj file, as in compiler/antt-facade/src/emit.rs. */
export function operations(bytes) {
  let at = 0;
  const skip = (n) => { const it = bytes.subarray(at, (at += n)); if (it.length !== n) throw new Error("cut short"); return it; };
  const u64 = () => Number(skip(8).readBigUInt64LE()), str = () => skip(u64()), path = () => { for (let n = u64(); n > 0; n--) str(); };
  if (skip(6).toString("latin1") !== "RPRJ\0\x01") throw new Error("not a recording");
  const all = [], count = skip(4).readUInt32LE();
  for (let k = 0; k < count; k++) {
    const start = at, tag = skip(1)[0], name = NAMES[tag];
    let same = null;
    if (tag === 0) { str(); str(); }
    else if (tag === 1) { str(); str(); str(); }
    else if (tag <= 4) str();
    else if (tag === 5) { str(); u64(); same = ""; }
    else if (tag === 6) { str(); str(); u64(); str(); same = skip(2).toString("hex"); }
    else if (tag === 7) { path(); for (let n = u64(); n > 0; n--) { str(); for (let m = u64(); m > 0; m--) { str(); skip(4); } } }
    else if (tag === 8) { path(); path(); }
    else if (tag === 9) { path(); str(); }
    else if (tag === 10) { path(); path(); str(); }
    else if (tag === 11) { path(); str(); }
    else if (tag <= 14) path();
    else if (tag === 15) { path(); str(); }
    else throw new Error(`operation ${tag}`);
    all.push({ name, bytes: same === null ? bytes.subarray(start, at) : Buffer.from(same), size: at - start });
  }
  if (at !== bytes.length) throw new Error("bytes are left over");
  return all;
}

const recorded = (dir) => {
  const checks = path.join(dir, "checks");
  if (!fs.existsSync(checks)) return [];
  return fs.readdirSync(checks).filter((it) => it.endsWith(".manifest.json")).sort().map((it) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(checks, it), "utf8"));
    return { manifest, all: operations(fs.readFileSync(path.join(checks, manifest.rproj))) };
  });
};

if (process.argv[1] === import.meta.filename) {
  const [native, wasm, ...steps] = process.argv.slice(2);
  let different = 0;
  for (const step of steps) {
    const [a, b] = [recorded(path.join(native, step)), recorded(path.join(wasm, step))];
    const wrong = [];
    if (!a.length || a.length !== b.length) wrong.push(`${a.length} checks natively, ${b.length} in WebAssembly`);
    let operations = 0, bytes = 0;
    a.forEach((one, k) => {
      const other = b[k];
      if (!other) return;
      if (one.all.length !== other.all.length) wrong.push(`${one.all.length} and ${other.all.length} operations`);
      one.all.forEach((it, index) => {
        const its = other.all[index];
        if (!its || it.name !== its.name || !it.bytes.equals(its.bytes)) wrong.push(`operation ${index}, ${it.name}, of ${one.manifest.label}`);
        operations++; bytes += it.size;
      });
      const [x, y] = [one.manifest, other.manifest];
      if (x.label !== y.label) wrong.push(`${x.label} and ${y.label}`);
      for (const key of ["accepted", "error_count", "computed_count"]) if (x.native_result?.[key] !== y.native_result?.[key]) wrong.push(`${key}: ${x.native_result?.[key]} and ${y.native_result?.[key]}`);
      if (JSON.stringify(x.native_result?.errors) !== JSON.stringify(y.native_result?.errors)) wrong.push("the errors differ");
    });
    if (wrong.length) different++;
    console.log(`${step}: ${wrong.length ? `DIFFERENT: ${wrong.slice(0, 5).join("; ")}` : `same, ${a.length} checks, ${operations} operations, ${bytes} bytes`} (accepted: ${a.map((it) => it.manifest.native_result?.accepted)})`);
  }
  process.exitCode = different ? 1 : 0;
}
