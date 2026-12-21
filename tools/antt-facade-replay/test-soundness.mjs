#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Soundness test suite verifying all 3 required rejection cases across native Linux
// antt-facade-replay, antt-facade-replay.wasm, and replay-bundle.mjs:
//   (a) Missing re-checked interface (must hard-error, never fall back to Linux bundle)
//   (b) Interface from a different build (Native -> Wasm AND Wasm -> Native; verifies AnTT itself refuses)
//   (c) Tampered interface (1 flipped byte in a validly re-checked interface)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const NATIVE_BIN = path.join(__dirname, "target/release/antt-facade-replay");
const WASM_BIN = path.join(__dirname, "target-wasm/wasm32-wasip1/release/antt-facade-replay.wasm");
const REPLAY_BUNDLE = path.join(__dirname, "replay-bundle.mjs");

const { WASI, WASIProcExit, File, Directory, OpenFile, ConsoleStdout, PreopenDirectory } =
  await import(path.join(REPO_ROOT, "web/antt-test/vendor/browser_wasi_shim/index.js"));

async function runWasmOnce(module, vfsFiles, args) {
  const root = new Map();
  for (const [p, bytes] of Object.entries(vfsFiles)) {
    const parts = p.split("/").filter(Boolean);
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      if (!dir.has(part)) dir.set(part, new Directory(new Map()));
      dir = dir.get(part).contents;
    }
    dir.set(parts.at(-1), new File(new Uint8Array(bytes)));
  }
  for (const d of ["work/cache", "work/out"]) {
    let cur = root;
    for (const part of d.split("/")) {
      if (!cur.has(part)) cur.set(part, new Directory(new Map()));
      cur = cur.get(part).contents;
    }
  }
  const out = [];
  const err = [];
  const decOut = new TextDecoder();
  const decErr = new TextDecoder();
  const fds = [
    new OpenFile(new File(new Uint8Array())),
    new ConsoleStdout((b) => out.push(decOut.decode(b, { stream: true }))),
    new ConsoleStdout((b) => err.push(decErr.decode(b, { stream: true }))),
    new PreopenDirectory("/", root),
  ];
  const wasi = new WASI(
    ["antt-facade-replay", ...args],
    ["ANTT_WASM_STACK=640K", "ANTT_WASM_MEMORY=1G"],
    fds,
    { debug: false }
  );
  const inst = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport });
  let exitCode = 0;
  try {
    exitCode = wasi.start(inst);
  } catch (e) {
    if (e instanceof WASIProcExit) exitCode = e.code;
    else throw e;
  }
  const readOut = (rel) => {
    let cur = { contents: root };
    for (const part of rel.split("/").filter(Boolean)) {
      if (!cur.contents || !cur.contents.has(part)) return null;
      cur = cur.contents.get(part);
    }
    return cur.data ? new Uint8Array(cur.data) : null;
  };
  return { exitCode, stdout: out.join(""), stderr: err.join(""), readOut };
}

function runNativeOnce(args) {
  const proc = spawnSync(NATIVE_BIN, args, { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { exitCode: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "rattle-soundness-"));
  try {
    const bundle = path.join(work, "bundle");
    const demoWork = path.join(work, "demo");
    const emitProc = spawnSync(NATIVE_BIN, ["--emit-demo", demoWork], {
      env: { ...process.env, RATTLE_EMIT_ANTT: bundle },
      encoding: "utf8",
    });
    assert.equal(emitProc.status, 0, `emit-demo failed: ${emitProc.stderr}`);

    const checksDir = path.join(bundle, "checks");
    const manifests = fs
      .readdirSync(checksDir)
      .filter((f) => f.endsWith(".manifest.json"))
      .sort()
      .map((f) => JSON.parse(fs.readFileSync(path.join(checksDir, f), "utf8")));
    assert.equal(manifests.length, 3);
    const [m1, m2, m3] = manifests;
    const sha1Full = m1.native_result.interface_sha256;
    const sha1Body = m1.native_result.interface_body_sha256;

    const wasmModule = await WebAssembly.compile(fs.readFileSync(WASM_BIN));
    const baseVfs = {
      "bundle/folders/SampleLogic/Lib.antt": fs.readFileSync(
        path.join(bundle, "folders/SampleLogic/Lib.antt")
      ),
      [`bundle/checks/${m1.rproj}`]: fs.readFileSync(path.join(checksDir, m1.rproj)),
      [`bundle/checks/${m2.rproj}`]: fs.readFileSync(path.join(checksDir, m2.rproj)),
      [`bundle/checks/${m3.rproj}`]: fs.readFileSync(path.join(checksDir, m3.rproj)),
    };

    // Produce genuine step-1 interfaces from BOTH native Linux and Wasm binaries.
    const nativeIface1 = path.join(work, "native_iface1.iantt");
    const n1 = runNativeOnce([
      "--bundle", bundle,
      "--rproj", path.join(checksDir, m1.rproj),
      "--cache", path.join(work, "nc1"),
      "--out-interface", nativeIface1,
    ]);
    assert.equal(n1.exitCode, 0, n1.stderr);
    const nativeIface1Bytes = fs.readFileSync(nativeIface1);

    const w1 = await runWasmOnce(wasmModule, baseVfs, [
      "--bundle", "/bundle",
      "--rproj", `/bundle/checks/${m1.rproj}`,
      "--cache", "/work/cache",
      "--out-interface", "/work/out/wasm_iface1.iantt",
    ]);
    assert.equal(w1.exitCode, 0, w1.stderr);
    const wasmIface1Bytes = w1.readOut("work/out/wasm_iface1.iantt");
    assert.ok(wasmIface1Bytes && wasmIface1Bytes.length > 0);
    const wasmIface1Path = path.join(work, "wasm_iface1.iantt");
    fs.writeFileSync(wasmIface1Path, wasmIface1Bytes);

    // ------------------------------------------------------------------
    // (a) Missing re-checked interface MUST fail hard (native, wasm, AND replay-bundle.mjs).
    // ------------------------------------------------------------------
    const nMissingStored = runNativeOnce([
      "--bundle", bundle,
      "--rproj", path.join(checksDir, m2.rproj),
      "--cache", path.join(work, "nc_miss2"),
    ]);
    assert.equal(nMissingStored.exitCode, 2, "native missing stored must exit 2");
    assert.match(nMissingStored.stderr, /requires a re-checked interface/);

    const wMissingStored = await runWasmOnce(wasmModule, baseVfs, [
      "--bundle", "/bundle",
      "--rproj", `/bundle/checks/${m2.rproj}`,
      "--cache", "/work/cache",
    ]);
    assert.equal(wMissingStored.exitCode, 2, "wasm missing stored must exit 2");
    assert.match(wMissingStored.stderr, /requires a re-checked interface/);

    // Test replay-bundle.mjs when step 1 manifest is removed (orphaned downstream bundle)
    const brokenBundle = path.join(work, "broken_bundle");
    fs.cpSync(bundle, brokenBundle, { recursive: true });
    fs.unlinkSync(path.join(brokenBundle, "checks", m1.rproj.replace(".rproj", ".manifest.json")));
    for (const mode of ["native", "node"]) {
      const rb = spawnSync("node", [REPLAY_BUNDLE, "--mode", mode, "--bundle", brokenBundle], {
        encoding: "utf8",
      });
      assert.notEqual(rb.status, 0, `replay-bundle.mjs --mode ${mode} must fail on missing upstream`);
      assert.match(rb.stderr, /Soundness error: missing re-checked interface/);
    }
    console.log("PASS (a): missing re-checked interface rejected (native, wasm, replay-bundle.mjs)");

    // ------------------------------------------------------------------
    // (b) Interface from a different build MUST be refused by AnTT itself (both directions!).
    // ------------------------------------------------------------------
    // Direction 1: Native Linux interface fed into antt-facade-replay.wasm
    const wCross = await runWasmOnce(
      wasmModule,
      { ...baseVfs, "foreign/native_iface1.iantt": nativeIface1Bytes },
      [
        "--bundle", "/bundle",
        "--rproj", `/bundle/checks/${m2.rproj}`,
        "--cache", "/work/cache",
        "--map-interface", `${sha1Body}=/foreign/native_iface1.iantt`,
      ]
    );
    assert.equal(wCross.exitCode, 1, "wasm must reject native interface");
    const wCrossJson = JSON.parse(wCross.stdout.trim().split("\n").pop());
    assert.equal(wCrossJson.accepted, false);
    assert.match(wCrossJson.errors[0].message, /another build of antt wrote it/);

    // Direction 2: Wasm interface fed into native Linux antt-facade-replay
    const nCross = runNativeOnce([
      "--bundle", bundle,
      "--rproj", path.join(checksDir, m2.rproj),
      "--cache", path.join(work, "nc_cross"),
      "--map-interface", `${sha1Body}=${wasmIface1Path}`,
    ]);
    assert.equal(nCross.exitCode, 1, "native must reject wasm interface");
    const nCrossJson = JSON.parse(nCross.stdout.trim().split("\n").pop());
    assert.equal(nCrossJson.accepted, false);
    assert.match(nCrossJson.errors[0].message, /another build of antt wrote it/);
    console.log(
      `PASS (b): cross-build interface refused by AnTT itself in BOTH directions ("${wCrossJson.errors[0].message}")`
    );

    // ------------------------------------------------------------------
    // (c) Tampered interface (1 flipped byte) MUST be refused cleanly (native + wasm).
    // ------------------------------------------------------------------
    const tamperedNative = Buffer.from(nativeIface1Bytes);
    tamperedNative[tamperedNative.length - 40] ^= 0xff;
    const tamperedNativePath = path.join(work, "tampered_native.iantt");
    fs.writeFileSync(tamperedNativePath, tamperedNative);
    const nTamp = runNativeOnce([
      "--bundle", bundle,
      "--rproj", path.join(checksDir, m2.rproj),
      "--cache", path.join(work, "nc_tamp"),
      "--map-interface", `${sha1Body}=${tamperedNativePath}`,
    ]);
    assert.equal(nTamp.exitCode, 1, "native must reject tampered interface");
    const nTampJson = JSON.parse(nTamp.stdout.trim().split("\n").pop());
    assert.equal(nTampJson.accepted, false);
    assert.match(nTampJson.errors[0].message, /damaged/);

    const tamperedWasm = Buffer.from(wasmIface1Bytes);
    tamperedWasm[tamperedWasm.length - 40] ^= 0xff;
    const wTamp = await runWasmOnce(
      wasmModule,
      { ...baseVfs, "work/tampered_wasm.iantt": tamperedWasm },
      [
        "--bundle", "/bundle",
        "--rproj", `/bundle/checks/${m2.rproj}`,
        "--cache", "/work/cache",
        "--map-interface", `${sha1Body}=/work/tampered_wasm.iantt`,
      ]
    );
    assert.equal(wTamp.exitCode, 1, "wasm must reject tampered interface");
    const wTampJson = JSON.parse(wTamp.stdout.trim().split("\n").pop());
    assert.equal(wTampJson.accepted, false);
    assert.match(wTampJson.errors[0].message, /damaged/);

    // Also test tampered inline interface (step 3) on wasm
    const wTampInline = await runWasmOnce(
      wasmModule,
      { ...baseVfs, "work/tampered_wasm.iantt": tamperedWasm },
      [
        "--bundle", "/bundle",
        "--rproj", `/bundle/checks/${m3.rproj}`,
        "--cache", "/work/cache",
        "--map-interface", `${sha1Full}=/work/tampered_wasm.iantt`,
      ]
    );
    assert.equal(wTampInline.exitCode, 1);
    const wTampInlineJson = JSON.parse(wTampInline.stdout.trim().split("\n").pop());
    assert.equal(wTampInlineJson.accepted, false);
    assert.match(wTampInlineJson.errors[0].message, /damaged/);
    console.log("PASS (c): tampered interface rejected (native stored + wasm stored & inline)");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
