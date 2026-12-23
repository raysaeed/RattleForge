#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// test-verdict.mjs --work WORK --layout LAYOUT --made MADE --program NAME --other NAME     (Node 24 or later)
//
// Checks that a program gets its final verdict, and that it gets none when any of what that rests on is wrong: a file
// with one bit changed, another crate's theorem, another program's, or one left out. MADE has all the results that
// NAME.verdict needs, and OTHER.theorem. Runs as in a page, with a call stack of about 1 MB and fresh ones after that.

import fs from "node:fs";
import path from "node:path";
import { runStep } from "./prove-worker.mjs";

const o = {};
for (let i = 2; i < process.argv.length; i += 2) o[process.argv[i].slice(2)] = process.argv[i + 1];
const steps = JSON.parse(fs.readFileSync(path.join(o.layout, "steps.json"), "utf8"));
const verdict = steps.find((it) => it.name === `${o.program}.verdict`);
const walk = (dir, at) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), `${at}/${e.name}`) : [`${at}/${e.name}`]));
const theorems = verdict.args.filter((it) => it.endsWith(".theorem"));
const inputs = ["linux.hashes", ...walk(path.join(o.layout, "logic"), "logic"), ...walk(path.join(o.made, "checked"), "made/checked"), ...theorems];
const place = (name) => (name.startsWith("made/") ? path.join(o.made, name.slice(5)) : path.join(o.layout, name));
const compile = (name) => WebAssembly.compile(fs.readFileSync(path.join(o.work, `${name}.wasm`)));
const modules = { compiler: await compile("compiler"), glue: await compile("glue"), antt: await compile("antt") };
const settings = { ANTT_WASM_MEMORY: "1500M", ANTT_WASM_STACK: "64M", ANTT_WASM_SEGMENT: "600K" };

/** `file` is read in place of `name`, if given, and the bit at `flip`, a share of the file, is the other one. */
function source(name, file = place(name), flip = null) {
  const { size } = fs.statSync(file), wrong = flip === null ? -1 : Math.min(size - 1, Math.floor(size * flip));
  return { size, read(from, count) {
    const to = new Uint8Array(count), fd = fs.openSync(file);
    try { for (let n = 0; n < count;) n += fs.readSync(fd, to, n, count - n, from + n); } finally { fs.closeSync(fd); }
    if (wrong >= from && wrong < from + count) to[wrong - from] ^= 1;
    return to;
  } };
}
let failures = 0;
async function check(name, accepts, change = {}, without = null) {
  let written = null;
  const io = { get: (it) => source(it, ...(change[it] ?? [])), put: (it, bytes) => { if (it.endsWith(".verdict")) written = Buffer.from(bytes).toString(); } };
  const given = inputs.filter((it) => it !== without);
  const args = without ? verdict.args.filter((it) => it !== without) : verdict.args;
  const { status, reason, text, ms } = await runStep(modules, { ...verdict, args, inputs: given }, io, settings, true);
  const accepted = status === 0 && reason === "returned" && written === "verified\n";
  if (accepted !== accepts || (!accepted && written !== null)) failures++;
  console.log(`${accepted === accepts ? "ok   " : "WRONG"} ${name}: ${accepted ? "verified" : `refused (${status}, ${reason})`}, ${(ms / 1000).toFixed(1)} s${accepted ? "" : `\n      ${text.trim().split("\n").slice(0, 2).join(" ").slice(0, 200)}`}`);
}

const own = `made/${o.program}.theorem`, [core, std] = ["made/core.theorem", "made/std.theorem"];
await check("the program", true);
await check("another program's theorem in place of its own", false, { [own]: [path.join(o.made, `${o.other}.theorem`)] });
await check("std's theorem in place of core's", false, { [core]: [place(std)] });
await check("without std's theorem", false, {}, std);
for (const [name, share] of [[own, 0.02], [own, 0.5], [own, 0.98], [std, 0.001], [std, 0.5], [core, 0.98]]) await check(`${name} with one bit changed, at ${share * 100}%`, false, { [name]: [place(name), share] });
console.log(failures ? `${failures} WRONG` : "all as expected");
process.exitCode = failures ? 1 : 0;
