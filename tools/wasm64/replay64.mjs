#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// replay64.mjs --module M.wasm --bundle DIR --state DIR [--mode node|chrome] [--label L]... [--chrome PATH]
//              [--stack 640K] [--segment 400K] [--memory 6G] [--js-flags F] [--json-out F]
//
// Replays a bundle that tools/c1-record.sh made with the 64-bit build of antt-facade-replay. With --label, only the
// checks with that label, and those they need. STATE keeps each accepted check's results, for the same module only.
// Needs Node 24 or later. Chrome mode needs Python's playwright.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { replay } from "./replay-worker.mjs";

const o = { mode: "node", stack: "640K", memory: "6G", chrome: process.env.CHROME ?? "/opt/google/chrome/chrome", label: [], "js-flags": "" };
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i].slice(2);
  if (key === "label") o.label.push(process.argv[i + 1]); else o[key] = process.argv[i + 1];
}
const here = import.meta.dirname;

function order() {
  const dir = path.join(o.bundle, "checks");
  const all = fs.readdirSync(dir).filter((f) => f.endsWith(".manifest.json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  const made = new Map();
  for (const m of all) for (const k of ["interface_sha256", "interface_body_sha256"]) if (m.native_result?.[k]) made.set(m.native_result[k], m);
  const out = new Set();
  const visit = (m) => {
    if (out.has(m)) return;
    for (const { sha256 } of m.input_interfaces ?? []) if (made.has(sha256) && made.get(sha256) !== m) visit(made.get(sha256));
    out.add(m);
  };
  all.filter((m) => m.check_whole?.length).forEach(visit);
  all.filter((m) => !m.check_whole?.length && (!o.label.length || o.label.includes(m.label) || o.label.includes(m.rproj))).forEach(visit);
  return [...out];
}

const walk = (dir, at) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(dir, e.name), `${at}/${e.name}`) : [`${at}/${e.name}`]);
const place = (name) => name.startsWith("state/") ? path.join(o.state, name.slice(6)) : path.join(o.bundle, name);

fs.mkdirSync(o.state, { recursive: true });
const moduleHash = createHash("sha256").update(fs.readFileSync(o.module)).digest("hex");
const stateFile = path.join(o.state, "state.json");
let state = { module: moduleHash, interfaces: {}, belowCache: null, done: [] };
if (fs.existsSync(stateFile)) {
  state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  if (state.module !== moduleHash) throw new Error(`Soundness error: ${o.state} was written by another module`);
}
const put = (name, bytes) => {
  const to = path.join(o.state, name);
  if (!path.resolve(to).startsWith(path.resolve(o.state) + path.sep)) throw new Error(name);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, bytes);
};
const saveState = (it) => fs.writeFileSync(stateFile, JSON.stringify({ ...it, module: moduleHash }, null, 1));
const results = [];
const say = (it) => {
  results.push(it);
  const mem = it.memory_bytes ? `${Math.round(it.memory_bytes / 2 ** 20)} MiB` : "?";
  const read = it.inputs_read?.[1] ? `, read ${it.inputs_read.map((n) => (n / 1e6).toFixed(1)).join(" of ")} MB` : "";
  console.log(`[${o.mode}] ${it.label}: accepted=${it.accepted} matches=${it.matches_native} ${it.ms ?? "?"} ms ${mem}${read}${it.crash ? ` CRASH ${it.crash}` : ""}${it.errors?.length ? ` ${it.errors[0].message.slice(-300)}` : ""}`);
};
const job = { checks: order(), state, folders: walk(path.join(o.bundle, "folders"), "folders"), stack: o.stack, memory: o.memory, segment: o.segment };

/** A file that is read a piece at a time. It is not kept open, since a cache has thousands. */
function source(name) {
  const at = place(name);
  return {
    size: fs.statSync(at).size,
    read(from, count) {
      const to = new Uint8Array(count), fd = fs.openSync(at);
      try { for (let n = 0; n < count;) n += fs.readSync(fd, to, n, count - n, from + n) || (() => { throw new Error(at); })(); } finally { fs.closeSync(fd); }
      return to;
    },
  };
}

if (o.mode === "node") {
  const io = { folders: job.folders, ownStack: false, get: source, list: (name) => walk(place(name), name), put, saveState };
  await replay({ module: await WebAssembly.compile(fs.readFileSync(o.module)), ...job, io, say });
  console.log(`peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`);
} else {
  const body = async (req) => { const all = []; for await (const it of req) all.push(it); return Buffer.concat(all); };
  const server = http.createServer(async (req, res) => {
    const [, kind, ...rest] = req.url.split("/");
    const name = decodeURIComponent(rest.join("/"));
    const send = (type, data) => { res.writeHead(200, { "content-type": type }); res.end(data); };
    const stream = (type, file) => { res.writeHead(200, { "content-type": type, "content-length": fs.statSync(file).size }); fs.createReadStream(file).pipe(res); };
    try {
      if (kind === "") send("text/html", "<!doctype html><title>replay64</title>");
      else if (kind === "module.wasm") stream("application/wasm", o.module);
      else if (kind.endsWith(".mjs")) stream("text/javascript", path.join(here, path.basename(kind)));
      else if (kind === "file") stream("application/octet-stream", place(name));
      else if (kind === "list") send("application/json", JSON.stringify(walk(place(name), name)));
      else if (kind === "put") { put(name, await body(req)); send("text/plain", ""); }
      else if (kind === "state") { saveState(JSON.parse(await body(req))); send("text/plain", ""); }
      else if (kind === "say") { say(JSON.parse(await body(req))); send("text/plain", ""); }
      else { res.writeHead(404); res.end(); }
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const script = `
import json, sys, tempfile
from playwright.sync_api import sync_playwright
port, exe, job, flags = sys.argv[1], sys.argv[2], open(sys.argv[3]).read(), sys.argv[4]
# (a private window would keep the page's files in memory, so this is a profile on disk)
with sync_playwright() as p, tempfile.TemporaryDirectory() as profile:
    browser = p.chromium.launch_persistent_context(profile, executable_path=exe, headless=True, args=["--no-sandbox"] + (["--js-flags=" + flags] if flags else []))
    page = browser.new_page()
    page.set_default_timeout(0)
    page.goto(f"http://127.0.0.1:{port}/")
    end = page.evaluate("""(job) => new Promise((done) => {
      const w = new Worker("/replay-worker.mjs", { type: "module" });
      w.onmessage = (e) => done(e.data); w.onerror = (e) => done("failed: " + e.message);
      w.postMessage({ job });
    })""", json.loads(job))
    print("browser", browser.browser.version if browser.browser else "", end)
    browser.close()
`;
  const jobFile = path.join(o.state, "job.json");
  fs.writeFileSync(jobFile, JSON.stringify(job));
  const child = spawn("python3", ["-c", script, String(server.address().port), o.chrome, jobFile, o["js-flags"]], { stdio: ["ignore", "inherit", "inherit"] });
  await new Promise((done) => child.on("close", done));
  server.close();
}
if (o["json-out"]) fs.writeFileSync(o["json-out"], JSON.stringify(results, null, 1));
process.exitCode = results.every((it) => it.matches_native) ? 0 : 1;
