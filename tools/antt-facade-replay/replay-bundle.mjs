#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Replays an emitted RATTLE_EMIT_ANTT bundle (checks/*.rproj + folders/ + interfaces/)
// in topological dependency order under:
//   --mode native    (native Linux antt-facade-replay binary)
//   --mode wasmtime  (Desktop Wasm via wasmtime CLI)
//   --mode node      (V8 + browser_wasi_shim)
//   --mode chrome    (real headless Chrome via Playwright + Web Worker + browser_wasi_shim)
//
// --mode node --save-state <dir> keeps what each accepted check left behind (checked-logic caches and
// interfaces), and --load-state <dir> skips those checks in --mode node or chrome. Only files that this very
// .wasm wrote are taken: the state names its SHA-256, and AnTT itself refuses another build's files.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function parseArgs(argv) {
  const opts = {
    mode: "native",
    bundle: null,
    bin: path.join(__dirname, "target/release/antt-facade-replay"),
    wasm: path.join(__dirname, "target-wasm/wasm32-wasip1/release/antt-facade-replay.wasm"),
    wasmtime: process.env.WASMTIME || "wasmtime",
    chrome: process.env.CHROME || "/opt/google/chrome/chrome",
    stack: process.env.ANTT_WASM_STACK || "640K",
    memory: process.env.ANTT_WASM_MEMORY || "1G",
    threads: 1,
    jsonOut: null,
    saveState: null,
    loadState: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--mode") opts.mode = argv[++i];
    else if (a === "--bundle") opts.bundle = path.resolve(argv[++i]);
    else if (a === "--bin") opts.bin = path.resolve(argv[++i]);
    else if (a === "--wasm") opts.wasm = path.resolve(argv[++i]);
    else if (a === "--wasmtime") opts.wasmtime = argv[++i];
    else if (a === "--chrome") opts.chrome = argv[++i];
    else if (a === "--stack") opts.stack = argv[++i];
    else if (a === "--memory") opts.memory = argv[++i];
    else if (a === "--threads") opts.threads = Number(argv[++i]);
    else if (a === "--json-out") opts.jsonOut = path.resolve(argv[++i]);
    else if (a === "--save-state") opts.saveState = path.resolve(argv[++i]);
    else if (a === "--load-state") opts.loadState = path.resolve(argv[++i]);
    else {
      console.error(`Unknown arg: ${a}`);
      process.exit(2);
    }
  }
  if (!opts.bundle) {
    console.error("Usage: replay-bundle.mjs --bundle <dir> [--mode native|wasmtime|node|chrome]");
    process.exit(2);
  }
  return opts;
}

/**
 * Wasm passes an i32 to JavaScript as a signed number, so a pointer past 2 GiB arrives negative and the shim
 * reads the wrong bytes ("Invalid argument"). Every number in a WASI call is unsigned; the 64-bit ones are BigInts.
 */
function unsignedImports(imports) {
  const wrapped = {};
  for (const [name, call] of Object.entries(imports)) {
    wrapped[name] = (...args) => call(...args.map((it) => (typeof it === "number" ? it >>> 0 : it)));
  }
  return wrapped;
}

/** Reads checks/*.manifest.json and returns them in topological dependency order. */
function loadChecksInOrder(bundleDir) {
  const checksDir = path.join(bundleDir, "checks");
  const files = fs
    .readdirSync(checksDir)
    .filter((f) => f.endsWith(".manifest.json"))
    .sort();
  const manifests = files.map((f) => {
    const full = path.join(checksDir, f);
    const data = JSON.parse(fs.readFileSync(full, "utf8"));
    return { file: f, ...data };
  });

  // Index producers by full and post-records body SHA-256.
  const producerBySha = new Map();
  for (const m of manifests) {
    const nr = m.native_result || {};
    if (nr.interface_sha256) producerBySha.set(nr.interface_sha256, m.rproj);
    if (nr.interface_body_sha256) producerBySha.set(nr.interface_body_sha256, m.rproj);
  }

  const byRproj = new Map(manifests.map((m) => [m.rproj, m]));
  const visited = new Set();
  const ordered = [];

  // Logic (check_whole) checks come first so their cache can be shared via --below-cache.
  const sortedKeys = [
    ...manifests.filter((m) => (m.check_whole || []).length > 0).map((m) => m.rproj),
    ...manifests.filter((m) => (m.check_whole || []).length === 0).map((m) => m.rproj),
  ];

  function visit(rproj) {
    if (visited.has(rproj)) return;
    visited.add(rproj);
    const m = byRproj.get(rproj);
    if (!m) return;
    for (const inp of m.input_interfaces || []) {
      const dep = producerBySha.get(inp.sha256);
      if (dep && dep !== rproj) visit(dep);
    }
    ordered.push(m);
  }
  for (const k of sortedKeys) visit(k);
  return ordered;
}

function collectFilesRecursively(dir, prefix, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) collectFilesRecursively(full, rel, out);
    else if (entry.isFile()) out[rel] = fs.readFileSync(full);
  }
}

function checkMatchesNative(res, manifest) {
  const nr = manifest.native_result || {};
  return (
    res.accepted === nr.accepted &&
    res.error_count === nr.error_count &&
    res.computed_count === nr.computed_count
  );
}

function wasmHash(opts) {
  return createHash("sha256").update(fs.readFileSync(opts.wasm)).digest("hex");
}

/** What earlier checks by the same .wasm left: { done, interfaces: [[sha, path]], belowCache, files }. */
function loadState(opts) {
  if (!opts.loadState) return { done: [], interfaces: [], belowCache: null, files: {} };
  const state = JSON.parse(fs.readFileSync(path.join(opts.loadState, "state.json"), "utf8"));
  if (state.wasm_sha256 !== wasmHash(opts)) {
    throw new Error(`Soundness error: ${opts.loadState} was written by another .wasm (${state.wasm_sha256})`);
  }
  const files = {};
  collectFilesRecursively(path.join(opts.loadState, "files"), "", files);
  return { ...state, files };
}

function saveState(opts, done, ifaceMap, belowCache, newFiles) {
  if (!opts.saveState) return;
  for (const [rel, bytes] of Object.entries(newFiles)) {
    const to = path.join(opts.saveState, "files", rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, bytes);
  }
  fs.mkdirSync(opts.saveState, { recursive: true });
  const state = { wasm_sha256: wasmHash(opts), done, interfaces: [...ifaceMap], belowCache };
  fs.writeFileSync(path.join(opts.saveState, "state.json"), JSON.stringify(state, null, 2) + "\n");
}

/** The files and interfaces that one check reads, so that the others take up no memory. */
function filesFor(m, baseFiles, generatedFiles, ifaceMap, belowCache) {
  const files = {};
  const mapped = [];
  for (const [rel, bytes] of Object.entries(baseFiles)) {
    if (!rel.startsWith("bundle/checks/") || rel === `bundle/checks/${m.rproj}`) files[rel] = bytes;
  }
  for (const { sha256 } of m.input_interfaces || []) {
    const guest = ifaceMap.get(sha256);
    mapped.push([sha256, guest]);
    files[guest.slice(1)] = generatedFiles[guest.slice(1)];
  }
  if (belowCache && m.uses_cache) {
    for (const [rel, bytes] of Object.entries(generatedFiles)) {
      if (rel.startsWith(`${belowCache.slice(1)}/`)) files[rel] = bytes;
    }
  }
  return { files, mapped };
}

function runNativeOrWasmtime(opts, checks) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `rattle-replay-${opts.mode}-`));
  const ifaceDir = path.join(workDir, "interfaces");
  const cacheRoot = path.join(workDir, "caches");
  fs.mkdirSync(ifaceDir, { recursive: true });
  fs.mkdirSync(cacheRoot, { recursive: true });

  let belowCache = null;
  const ifaceMap = new Map(); // native sha -> replayed file path (host or guest)
  const results = [];

  for (let i = 0; i < checks.length; i++) {
    const m = checks[i];
    for (const inp of m.input_interfaces || []) {
      if (!ifaceMap.has(inp.sha256)) {
        throw new Error(
          `Soundness error: missing re-checked interface for native hash ${inp.sha256} required by ${m.rproj} (${m.label}); refusing to reuse un-rechecked Linux bundle interfaces`
        );
      }
    }
    const cacheDir = path.join(cacheRoot, `c_${i}`);
    fs.mkdirSync(cacheDir, { recursive: true });
    const outIface = path.join(ifaceDir, `out_${i}.iantt`);

    let cmd;
    let args;
    const env = { ...process.env };
    if (opts.mode === "native") {
      cmd = opts.bin;
      args = [
        "--bundle",
        opts.bundle,
        "--rproj",
        path.join(opts.bundle, "checks", m.rproj),
        "--cache",
        cacheDir,
        "--out-interface",
        outIface,
        "--threads",
        String(opts.threads),
      ];
      if (belowCache && m.uses_cache) args.push("--below-cache", belowCache);
      for (const [sha, p] of ifaceMap.entries()) {
        args.push("--map-interface", `${sha}=${p}`);
      }
    } else {
      // wasmtime (Desktop Wasm)
      cmd = opts.wasmtime;
      args = [
        "run",
        "-W",
        "exceptions=y",
        "--dir",
        `${opts.bundle}::/bundle`,
        "--dir",
        `${workDir}::/work`,
        "--env",
        `ANTT_WASM_MEMORY=${opts.memory}`,
        "--env",
        `ANTT_WASM_STACK=${opts.stack}`,
        opts.wasm,
        "--bundle",
        "/bundle",
        "--rproj",
        `/bundle/checks/${m.rproj}`,
        "--cache",
        `/work/caches/c_${i}`,
        "--out-interface",
        `/work/interfaces/out_${i}.iantt`,
        "--threads",
        "1",
      ];
      if (belowCache && m.uses_cache) args.push("--below-cache", belowCache);
      for (const [sha, guestPath] of ifaceMap.entries()) {
        args.push("--map-interface", `${sha}=${guestPath}`);
      }
    }

    const t0 = performance.now();
    const proc = spawnSync(cmd, args, { env, encoding: "utf8", maxBuffer: 50 * 1024 * 1024 });
    const wallMs = Math.round(performance.now() - t0);
    if (proc.error) throw proc.error;

    const line = (proc.stdout || "").trim().split("\n").pop();
    if (!line || !line.startsWith("{")) {
      throw new Error(
        `Unexpected output for ${m.rproj} (exit ${proc.status}):\nstdout: ${proc.stdout}\nstderr: ${proc.stderr}`
      );
    }
    const parsed = JSON.parse(line);
    const matches = checkMatchesNative(parsed, m);
    results.push({
      rproj: m.rproj,
      label: m.label,
      mode: opts.mode,
      matches_native: matches,
      wall_ms: wallMs,
      ...parsed,
    });

    const nr = m.native_result || {};
    if (parsed.accepted && parsed.interface_bytes > 0) {
      const mappedPath = opts.mode === "native" ? outIface : `/work/interfaces/out_${i}.iantt`;
      if (nr.interface_sha256) ifaceMap.set(nr.interface_sha256, mappedPath);
      if (nr.interface_body_sha256) ifaceMap.set(nr.interface_body_sha256, mappedPath);
    }
    if ((m.check_whole || []).length > 0 && parsed.accepted) {
      belowCache = opts.mode === "native" ? cacheDir : `/work/caches/c_${i}`;
    }
  }

  fs.rmSync(workDir, { recursive: true, force: true });
  return results;
}

async function runNodeWasi(opts, checks) {
  const shimPath = path.join(REPO_ROOT, "web/antt-test/vendor/browser_wasi_shim/index.js");
  const { WASI, WASIProcExit, File, Directory, OpenFile, ConsoleStdout, PreopenDirectory } =
    await import(shimPath);

  const wasmBytes = fs.readFileSync(opts.wasm);
  const module = await WebAssembly.compile(wasmBytes);

  // Never mount bundle/interfaces into Wasm VFS: every interface must come from this binary's own replay.
  const baseFiles = {};
  collectFilesRecursively(path.join(opts.bundle, "folders"), "bundle/folders", baseFiles);
  for (const m of checks) {
    baseFiles[`bundle/checks/${m.rproj}`] = fs.readFileSync(
      path.join(opts.bundle, "checks", m.rproj)
    );
  }

  const state = loadState(opts);
  const generatedFiles = state.files; // "work/interfaces/out_0.iantt" -> Uint8Array
  const ifaceMap = new Map(state.interfaces);
  let belowCache = state.belowCache;
  const done = [...state.done];
  const results = [];

  function buildTree(fileMap) {
    const root = new Map();
    for (const [p, bytes] of Object.entries(fileMap)) {
      const parts = p.split("/").filter(Boolean);
      let dir = root;
      for (const part of parts.slice(0, -1)) {
        if (!dir.has(part)) dir.set(part, new Directory(new Map()));
        dir = dir.get(part).contents;
      }
      const file = new File(new Uint8Array());
      file.data = bytes; // not a copy: a check only reads its inputs
      dir.set(parts[parts.length - 1], file);
    }
    for (const dirPath of ["work/interfaces", "work/caches"]) {
      const parts = dirPath.split("/");
      let dir = root;
      for (const part of parts) {
        if (!dir.has(part)) dir.set(part, new Directory(new Map()));
        dir = dir.get(part).contents;
      }
    }
    return root;
  }

  function readVfsFile(root, relPath) {
    const parts = relPath.split("/").filter(Boolean);
    let node = { contents: root };
    for (const p of parts) {
      if (!node || !node.contents || !node.contents.has(p)) return null;
      node = node.contents.get(p);
    }
    return node && node.data ? new Uint8Array(node.data) : null;
  }

  for (let i = 0; i < checks.length; i++) {
    const m = checks[i];
    if (state.done.includes(m.rproj)) continue;
    const id = m.rproj.replace(/\.rproj$/, "");
    for (const inp of m.input_interfaces || []) {
      if (!ifaceMap.has(inp.sha256)) {
        throw new Error(
          `Soundness error: missing re-checked interface for native hash ${inp.sha256} required by ${m.rproj} (${m.label}); refusing to reuse un-rechecked Linux bundle interfaces`
        );
      }
    }
    const { files, mapped } = filesFor(m, baseFiles, generatedFiles, ifaceMap, belowCache);
    const newFiles = {};
    const rootMap = buildTree(files);
    // Ensure cache dir exists in VFS
    rootMap.get("work").contents.get("caches").contents.set(`c_${id}`, new Directory(new Map()));

    const out = [];
    const err = [];
    const decOut = new TextDecoder();
    const decErr = new TextDecoder();
    const fds = [
      new OpenFile(new File(new Uint8Array())),
      new ConsoleStdout((b) => out.push(decOut.decode(b, { stream: true }))),
      new ConsoleStdout((b) => err.push(decErr.decode(b, { stream: true }))),
      new PreopenDirectory("/", rootMap),
    ];

    const args = [
      "antt-facade-replay",
      "--bundle",
      "/bundle",
      "--rproj",
      `/bundle/checks/${m.rproj}`,
      "--cache",
      `/work/caches/c_${id}`,
      "--out-interface",
      `/work/interfaces/out_${id}.iantt`,
      "--threads",
      "1",
    ];
    if (belowCache && m.uses_cache) args.push("--below-cache", belowCache);
    for (const [sha, p] of mapped) {
      args.push("--map-interface", `${sha}=${p}`);
    }
    const env = [`ANTT_WASM_MEMORY=${opts.memory}`, `ANTT_WASM_STACK=${opts.stack}`];
    const wasi = new WASI(args, env, fds, { debug: false });
    const instance = await WebAssembly.instantiate(module, {
      wasi_snapshot_preview1: unsignedImports(wasi.wasiImport),
    });

    const t0 = performance.now();
    let exitCode = 0;
    try {
      exitCode = wasi.start(instance);
    } catch (e) {
      if (e instanceof WASIProcExit) exitCode = e.code;
      else throw e;
    }
    const wallMs = Math.round(performance.now() - t0);
    const memoryBytes = instance.exports.memory.buffer.byteLength;

    const line = out.join("").trim().split("\n").pop();
    if (!line || !line.startsWith("{")) {
      throw new Error(
        `Node WASI unexpected output for ${m.rproj} (exit ${exitCode}):\nstdout: ${out.join("")}\nstderr: ${err.join("")}`
      );
    }
    const parsed = JSON.parse(line);
    const matches = checkMatchesNative(parsed, m);
    results.push({
      rproj: m.rproj,
      label: m.label,
      mode: "node",
      matches_native: matches,
      wall_ms: wallMs,
      memory_bytes: memoryBytes,
      ...parsed,
    });

    const nr = m.native_result || {};
    if (parsed.accepted && parsed.interface_bytes > 0) {
      const outBytes = readVfsFile(rootMap, `work/interfaces/out_${id}.iantt`);
      if (outBytes) {
        generatedFiles[`work/interfaces/out_${id}.iantt`] = outBytes;
        newFiles[`work/interfaces/out_${id}.iantt`] = outBytes;
        const guestPath = `/work/interfaces/out_${id}.iantt`;
        if (nr.interface_sha256) ifaceMap.set(nr.interface_sha256, guestPath);
        if (nr.interface_body_sha256) ifaceMap.set(nr.interface_body_sha256, guestPath);
      }
    }
    if ((m.check_whole || []).length > 0 && parsed.accepted) {
      // Persist checked-logic cache files for subsequent checks in VFS.
      const saveDir = (dirNode, prefix) => {
        for (const [name, child] of dirNode.contents.entries()) {
          if (child.contents) saveDir(child, `${prefix}/${name}`);
          else if (child.data) {
            generatedFiles[`${prefix}/${name}`] = newFiles[`${prefix}/${name}`] = child.data;
          }
        }
      };
      const cacheNode = rootMap.get("work").contents.get("caches").contents.get(`c_${id}`);
      if (cacheNode) {
        saveDir(cacheNode, `work/caches/c_${id}`);
        belowCache = `/work/caches/c_${id}`;
      }
    }
    if (parsed.accepted) {
      done.push(m.rproj);
      saveState(opts, done, ifaceMap, belowCache, newFiles);
    }
    console.error(`  ${m.label}: accepted=${parsed.accepted} ${wallMs} ms, ${Math.round(memoryBytes / 2 ** 20)} MiB`);
  }
  return results;
}

async function runChrome(opts, checks) {
  const vendorDir = path.join(REPO_ROOT, "web/antt-test/vendor");
  // Never mount bundle/interfaces into Chrome VFS: every interface must come from this binary's own replay.
  const baseFiles = {};
  collectFilesRecursively(path.join(opts.bundle, "folders"), "bundle/folders", baseFiles);
  for (const m of checks) {
    baseFiles[`bundle/checks/${m.rproj}`] = fs.readFileSync(
      path.join(opts.bundle, "checks", m.rproj)
    );
  }
  const state = loadState(opts);
  Object.assign(baseFiles, state.files);
  const manifestPayload = JSON.stringify({
    checks: checks.filter((m) => !state.done.includes(m.rproj)),
    files: Object.keys(baseFiles),
    generated: Object.keys(state.files),
    interfaces: state.interfaces,
    belowCache: state.belowCache,
    stack: opts.stack,
    memory: opts.memory,
  });

  const workerJs = `
import { WASI, WASIProcExit, File, Directory, OpenFile, ConsoleStdout, PreopenDirectory }
  from "/vendor/browser_wasi_shim/index.js";

${unsignedImports}

${filesFor}

function buildTree(fileMap) {
  const root = new Map();
  for (const [p, bytes] of Object.entries(fileMap)) {
    const parts = p.split("/").filter(Boolean);
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      if (!dir.has(part)) dir.set(part, new Directory(new Map()));
      dir = dir.get(part).contents;
    }
    const file = new File(new Uint8Array());
    file.data = bytes; // not a copy: a check only reads its inputs
    dir.set(parts[parts.length - 1], file);
  }
  for (const dirPath of ["work/interfaces", "work/caches"]) {
    const parts = dirPath.split("/");
    let dir = root;
    for (const part of parts) {
      if (!dir.has(part)) dir.set(part, new Directory(new Map()));
      dir = dir.get(part).contents;
    }
  }
  return root;
}

function readVfsFile(root, relPath) {
  const parts = relPath.split("/").filter(Boolean);
  let node = { contents: root };
  for (const p of parts) {
    if (!node || !node.contents || !node.contents.has(p)) return null;
    node = node.contents.get(p);
  }
  return node && node.data ? new Uint8Array(node.data) : null;
}

self.onmessage = async () => {
  try {
    const tCompile0 = performance.now();
    const [wasmResp, metaResp] = await Promise.all([
      fetch("/antt-facade-replay.wasm"),
      fetch("/manifest.json"),
    ]);
    const meta = await metaResp.json();
    const wasmBytes = await wasmResp.arrayBuffer();
    const module = await WebAssembly.compile(wasmBytes);
    const compileMs = Math.round(performance.now() - tCompile0);

    const baseFiles = {};
    for (const rel of meta.files) {
      const r = await fetch("/vfs/" + encodeURI(rel));
      baseFiles[rel] = new Uint8Array(await r.arrayBuffer());
    }

    const generatedFiles = {};
    for (const rel of meta.generated) {
      generatedFiles[rel] = baseFiles[rel];
      delete baseFiles[rel];
    }
    const ifaceMap = new Map(meta.interfaces);
    let belowCache = meta.belowCache;
    const results = [];

    for (let i = 0; i < meta.checks.length; i++) {
      const m = meta.checks[i];
      for (const inp of m.input_interfaces || []) {
        if (!ifaceMap.has(inp.sha256)) {
          throw new Error(
            "Soundness error: missing re-checked interface for native hash " +
              inp.sha256 + " required by " + m.rproj + " (" + m.label + ")"
          );
        }
      }
      const id = m.rproj.replace(".rproj", "");
      const { files, mapped } = filesFor(m, baseFiles, generatedFiles, ifaceMap, belowCache);
      const rootMap = buildTree(files);
      rootMap.get("work").contents.get("caches").contents.set("c_" + id, new Directory(new Map()));

      const out = [];
      const err = [];
      const decOut = new TextDecoder();
      const decErr = new TextDecoder();
      const fds = [
        new OpenFile(new File(new Uint8Array())),
        new ConsoleStdout((b) => out.push(decOut.decode(b, { stream: true }))),
        new ConsoleStdout((b) => err.push(decErr.decode(b, { stream: true }))),
        new PreopenDirectory("/", rootMap),
      ];
      const args = [
        "antt-facade-replay",
        "--bundle", "/bundle",
        "--rproj", "/bundle/checks/" + m.rproj,
        "--cache", "/work/caches/c_" + id,
        "--out-interface", "/work/interfaces/out_" + id + ".iantt",
        "--threads", "1",
      ];
      if (belowCache && m.uses_cache) args.push("--below-cache", belowCache);
      for (const [sha, p] of mapped) args.push("--map-interface", sha + "=" + p);
      const env = ["ANTT_WASM_MEMORY=" + meta.memory, "ANTT_WASM_STACK=" + meta.stack];
      const wasi = new WASI(args, env, fds, { debug: false });
      const instance = await WebAssembly.instantiate(module, {
        wasi_snapshot_preview1: unsignedImports(wasi.wasiImport),
      });

      const t0 = performance.now();
      let exitCode = 0;
      let crash = null;
      try {
        exitCode = wasi.start(instance);
      } catch (e) {
        if (e instanceof WASIProcExit) exitCode = e.code;
        else crash = String(e && (e.stack || e.message) || e);
      }
      const wallMs = Math.round(performance.now() - t0);
      const memoryBytes = instance.exports.memory.buffer.byteLength;
      if (crash) throw new Error("Crash on " + m.rproj + ": " + crash);

      const line = out.join("").trim().split("\\n").pop();
      const parsed = JSON.parse(line);
      const nr = m.native_result || {};
      const matches =
        parsed.accepted === nr.accepted &&
        parsed.error_count === nr.error_count &&
        parsed.computed_count === nr.computed_count;
      results.push({
        rproj: m.rproj,
        label: m.label,
        mode: "chrome",
        matches_native: matches,
        wall_ms: wallMs,
        memory_bytes: memoryBytes,
        compile_ms: compileMs,
        ...parsed,
      });

      if (parsed.accepted && parsed.interface_bytes > 0) {
        const outBytes = readVfsFile(rootMap, "work/interfaces/out_" + id + ".iantt");
        if (outBytes) {
          generatedFiles["work/interfaces/out_" + id + ".iantt"] = outBytes;
          const guestPath = "/work/interfaces/out_" + id + ".iantt";
          if (nr.interface_sha256) ifaceMap.set(nr.interface_sha256, guestPath);
          if (nr.interface_body_sha256) ifaceMap.set(nr.interface_body_sha256, guestPath);
        }
      }
      if ((m.check_whole || []).length > 0 && parsed.accepted) {
        const saveDir = (dirNode, prefix) => {
          for (const [name, child] of dirNode.contents.entries()) {
            if (child.contents) saveDir(child, prefix + "/" + name);
            else if (child.data) generatedFiles[prefix + "/" + name] = new Uint8Array(child.data);
          }
        };
        const cacheNode = rootMap.get("work").contents.get("caches").contents.get("c_" + id);
        if (cacheNode) {
          saveDir(cacheNode, "work/caches/c_" + id);
          belowCache = "/work/caches/c_" + id;
        }
      }
    }
    self.postMessage({ ok: true, results });
  } catch (e) {
    self.postMessage({ ok: false, error: String(e && (e.stack || e.message) || e) });
  }
};
`;

  const indexHtml = `<!doctype html><html><body><script type="module">
const w = new Worker("/worker.mjs", { type: "module" });
window.__done = new Promise((resolve) => { w.onmessage = (e) => resolve(e.data); });
w.postMessage("start");
</script></body></html>`;

  const server = http.createServer((req, res) => {
    const urlPath = decodeURI((req.url || "/").split("?")[0]);
    if (urlPath === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(indexHtml);
    } else if (urlPath === "/worker.mjs") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(workerJs);
    } else if (urlPath === "/manifest.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(manifestPayload);
    } else if (urlPath === "/antt-facade-replay.wasm") {
      res.writeHead(200, { "content-type": "application/wasm" });
      fs.createReadStream(opts.wasm).pipe(res);
    } else if (urlPath.startsWith("/vendor/")) {
      const p = path.join(vendorDir, urlPath.slice("/vendor/".length));
      if (!fs.existsSync(p)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      fs.createReadStream(p).pipe(res);
    } else if (urlPath.startsWith("/vfs/")) {
      const rel = urlPath.slice("/vfs/".length);
      const data = baseFiles[rel];
      if (!data) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(data);
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const pyScript = `
import json, sys
from playwright.sync_api import sync_playwright
port, exe = int(sys.argv[1]), sys.argv[2]
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=exe, headless=True, args=["--no-sandbox"])
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")
    result = page.evaluate("() => window.__done")
    version = browser.version
    browser.close()
print(json.dumps({"browser_version": version, "page_errors": errors, "payload": result}))
`;

  try {
    const proc = await new Promise((resolve, reject) => {
      const child = spawn("python3", ["-c", pyScript, String(port), opts.chrome], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
    if (proc.status !== 0) {
      throw new Error(`Playwright failed (${proc.status}):\n${proc.stderr}\n${proc.stdout}`);
    }
    const out = JSON.parse(proc.stdout.trim());
    if (!out.payload || !out.payload.ok) {
      throw new Error(`Chrome worker failed: ${JSON.stringify(out)}`);
    }
    return out.payload.results.map((r) => ({ ...r, browser_version: out.browser_version }));
  } finally {
    server.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const checks = loadChecksInOrder(opts.bundle);
  if (checks.length === 0) {
    console.error(`No checks/*.manifest.json found in ${opts.bundle}`);
    process.exit(2);
  }

  let results;
  if (opts.mode === "native" || opts.mode === "wasmtime") {
    results = runNativeOrWasmtime(opts, checks);
  } else if (opts.mode === "node") {
    results = await runNodeWasi(opts, checks);
  } else if (opts.mode === "chrome") {
    results = await runChrome(opts, checks);
  } else {
    console.error(`Unknown mode: ${opts.mode}`);
    process.exit(2);
  }

  const allMatch = results.every((r) => r.matches_native);
  for (const r of results) {
    const mem = r.memory_bytes ? ` mem=${(r.memory_bytes / (1024 * 1024)).toFixed(1)}MiB` : "";
    console.log(
      `[${r.mode}] ${r.rproj} (${r.label}): accepted=${r.accepted} errors=${r.error_count} iface=${r.interface_bytes}B time=${r.wall_ms}ms${mem} matches_native=${r.matches_native}`
    );
  }
  if (opts.jsonOut) {
    fs.writeFileSync(opts.jsonOut, JSON.stringify(results, null, 2) + "\n");
  }
  if (!allMatch) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
