#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// prove.mjs --work WORK --layout LAYOUT --made DIR [--mode node|chrome] [--step NAME]... [--memory 6G] [--stack 12M] [--segment 600K]
//           [--emit DIR] [--json-out FILE] [--chrome PATH] [--long BYTES]
//
// Runs steps of LAYOUT/steps.json (layout.py) with WORK's compiler.wasm, glue.wasm and antt.wasm, each in memories of
// its own, and keeps what they write in DIR. With no --step, runs all that DIR lacks. DIR belongs to one antt.wasm:
// another is refused here, and by AnTT itself, since each result carries the build id of the AnTT that wrote it.
// --emit also records each check, as RATTLE_EMIT_ANTT does natively. Needs Node 24 or later.
//
// In Node, run it with a deep stack for the library: ulimit -s 2000000; node --stack-size=1900000 ...
// Results of AnTT's from 64 MB, or --long, then stay out of the compiler's memory (long-results.mjs).

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { runStep } from "./prove-worker.mjs";

const o = { mode: "node", memory: "6G", stack: "12M", step: [], chrome: process.env.CHROME ?? "/opt/google/chrome/chrome" };
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i].slice(2);
  if (key === "step") o.step.push(process.argv[i + 1]); else o[key] = process.argv[i + 1];
}
const here = import.meta.dirname;

fs.mkdirSync(o.made, { recursive: true });
const stamp = path.join(o.made, "antt.sha256"), own = createHash("sha256").update(fs.readFileSync(path.join(o.work, "antt.wasm"))).digest("hex");
if (!fs.existsSync(stamp)) fs.writeFileSync(stamp, own);
if (fs.readFileSync(stamp, "utf8") !== own) throw new Error(`Soundness error: ${o.made} was made by another antt.wasm`);

const steps = JSON.parse(fs.readFileSync(path.join(o.layout, "steps.json"), "utf8"));
const output = (it) => it.args[it.args.indexOf("--output") + 1].replace(/^made\//, "");
const chosen = o.step.length ? steps.filter((it) => o.step.includes(it.name)) : steps.filter((it) => !fs.existsSync(path.join(o.made, output(it))));
if (o.step.some((it) => !steps.some((known) => known.name === it))) throw new Error(`no such step: ${o.step}`);

const walk = (dir, at) => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(dir, e.name), `${at}/${e.name}`) : [`${at}/${e.name}`]);
const place = (name) => name.startsWith("made/") ? path.join(o.made, name.slice(5)) : path.join(o.layout, name);

/** The files that a step reads: the logic, sources, and what the steps that it needs wrote. */
function inputs(it) {
  const made = it.needs.map((need) => output(steps.find((known) => known.name === need)));
  const all = walk(o.made, "made").filter((file) => made.some((known) => file === `made/${known}` || file.startsWith(`made/${known}/`) || /^\.(below|layouts|records)$/.test(file.slice(5 + known.length)) && file.startsWith(`made/${known}`)));
  const crate = it.args.at(-1).match(/^src\/([^/]+)\//)?.[1];
  return ["logic.hashes", "linux.hashes", ...walk(path.join(o.layout, "logic"), "logic"), ...(crate ? walk(path.join(o.layout, "src", crate), `src/${crate}`) : []), ...all];
}
const save = (name, bytes) => {
  const root = name.startsWith("emit/") ? o.emit : o.made, to = path.resolve(root, name.replace(/^(made|emit)\//, ""));
  if (!to.startsWith(path.resolve(root) + path.sep)) throw new Error(name);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const file = fs.openSync(to, "w");
  try { for (const part of Array.isArray(bytes) ? bytes : [bytes]) for (let n = 0; n < part.length;) n += fs.writeSync(file, part, n, Math.min(part.length - n, 2 ** 28)); } finally { fs.closeSync(file); }
};
const results = [];
const say = (it) => {
  results.push(it);
  const mb = (n) => `${Math.round(n / 2 ** 20)} MiB`;
  console.log(`[${o.mode}] ${it.name}: status ${it.status} (${it.reason}) ${(it.ms / 1000).toFixed(1)} s, compiler ${mb(it.compilerBytes)}, AnTT ${mb(it.anttBytes)}${it.text ? `\n${it.text}` : ""}`);
};
const settings = { ANTT_WASM_MEMORY: o.memory, ANTT_WASM_STACK: o.stack, ...(o.segment && { ANTT_WASM_SEGMENT: o.segment }), ...(o.emit ? { RATTLE_EMIT_ANTT: "emit" } : {}) };

/** A file that is read a piece at a time. */
function source(name) {
  const at = place(name);
  return { size: fs.statSync(at).size, read(from, count) {
    const to = new Uint8Array(count), fd = fs.openSync(at);
    try { for (let n = 0; n < count;) n += fs.readSync(fd, to, n, count - n, from + n) || (() => { throw new Error(at); })(); } finally { fs.closeSync(fd); }
    return to;
  } };
}

if (o.mode === "node") {
  const compile = (name) => WebAssembly.compile(fs.readFileSync(path.join(o.work, `${name}.wasm`)));
  const modules = { compiler: await compile("compiler"), glue: await compile("glue"), antt: await compile("antt") };
  for (const it of chosen) {
    const io = { get: (name) => (fs.statSync(place(name)).size < 2 ** 20 ? new Uint8Array(fs.readFileSync(place(name))) : source(name)), put: save };
    const result = await runStep(modules, { ...it, inputs: inputs(it) }, io, settings, o.stack1mb === "yes", o.stack1mb === "yes" || o.segment ? null : Number(o.long ?? 64e6));
    say(result);
    if (result.status !== 0) break;
  }
  console.log(`peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`);
} else {
  const body = async (req) => { const all = []; for await (const it of req) all.push(it); return Buffer.concat(all); };
  const root = path.join(here, "..");
  const server = http.createServer(async (req, res) => {
    const [, kind, ...rest] = req.url.split("/");
    const name = decodeURIComponent(rest.join("/"));
    const isolated = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
    const stream = (type, file) => { res.writeHead(200, { "content-type": type, "content-length": fs.statSync(file).size, ...isolated }); fs.createReadStream(file).pipe(res); };
    const text = (type, it) => { res.writeHead(200, { "content-type": type, ...isolated }); res.end(it); };
    try {
      if (kind === "") text("text/html", "<!doctype html><title>prove</title>");
      else if (kind === "module") stream("application/wasm", path.join(o.work, `${path.basename(name)}.wasm`));
      else if (kind === "tools" && /^[\w/-]+\.mjs$/.test(name)) stream("text/javascript", path.join(root, name));
      else if (kind === "file") stream("application/octet-stream", place(name));
      else if (kind === "put") { save(name, await body(req)); text("text/plain", ""); }
      else if (kind === "say") { say(JSON.parse(await body(req))); text("text/plain", ""); }
      else { res.writeHead(404); res.end(); }
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const script = `
import json, sys, tempfile
from playwright.sync_api import sync_playwright
port, exe, job = sys.argv[1], sys.argv[2], open(sys.argv[3]).read()
# (a private window would keep the page's files in memory, so this is a profile on disk)
with sync_playwright() as p, tempfile.TemporaryDirectory() as profile:
    browser = p.chromium.launch_persistent_context(profile, executable_path=exe, headless=True, args=["--no-sandbox"])
    page = browser.new_page()
    page.set_default_timeout(0)
    page.goto(f"http://127.0.0.1:{port}/")
    end = page.evaluate("""(job) => new Promise((done) => {
      const w = new Worker("/tools/prover-wasm/prove-worker.mjs", { type: "module" });
      w.onmessage = (e) => done(e.data); w.onerror = (e) => done("failed: " + e.message);
      w.postMessage({ job });
    })""", json.loads(job))
    print("browser", page.evaluate("navigator.userAgent").split("Chrome/")[-1].split(" ")[0], end)
    browser.close()
    sys.exit(end != "done")
`;
  const jobFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prove-")), "job.json");
  fs.writeFileSync(jobFile, JSON.stringify({ steps: chosen.map((it) => ({ ...it, inputs: inputs(it) })), settings }));
  const child = spawn("python3", ["-c", script, String(server.address().port), o.chrome, jobFile], { stdio: ["ignore", "inherit", "inherit"] });
  if (await new Promise((done) => child.on("close", done))) process.exitCode = 1;
  server.close();
}
if (o["json-out"]) fs.writeFileSync(o["json-out"], JSON.stringify(results, null, 1));
if (results.length !== chosen.length || results.some((it) => it.status !== 0)) process.exitCode = 1;
