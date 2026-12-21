// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Runs antt.wasm once, in memory, with browser_wasi_shim as its WASI layer. The browser's Web
// Worker (worker.mjs) and the Node check (node-check.mjs) both call this, so the two run the
// same code.

import {
  WASI,
  WASIProcExit,
  File,
  Directory,
  OpenFile,
  ConsoleStdout,
  PreopenDirectory,
} from "./vendor/browser_wasi_shim/index.js";

// (a folder named "/": antt is given absolute paths, which it resolves as it does on Linux)
const PREOPEN = "/";

/** Builds the in-memory tree for `files`: { "path/to/file": Uint8Array | string }. */
function tree(files) {
  const root = new Map();
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/").filter((p) => p !== "" && p !== ".");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      if (!dir.has(part)) dir.set(part, new Directory(new Map()));
      dir = dir.get(part).contents;
    }
    const bytes = typeof contents === "string" ? new TextEncoder().encode(contents) : contents;
    dir.set(parts[parts.length - 1], new File(bytes));
  }
  return root;
}

/** What went wrong, in one of a few kinds, from what `_start` threw. */
function kindOf(error) {
  const text = String(error && (error.stack || error.message || error));
  if (error instanceof RangeError || /call stack|stack size|too much recursion/i.test(text)) {
    return "engine-stack-overflow";
  }
  if (/unreachable/i.test(text)) return "wasm-trap-unreachable";
  if (/out of memory|could not allocate|Cannot allocate|memory/i.test(text)) return "out-of-memory";
  return "other-crash";
}

/**
 * Runs `antt ARGS...` and returns { exitCode, stdout, stderr, crash, crashText, ms, memoryBytes }.
 * exitCode is null when the run crashed; crash then names how.
 */
export async function runAntt({ module, args, files = {}, env = [] }) {
  const out = [];
  const err = [];
  const decoder = () => {
    const d = new TextDecoder();
    return (chunks) => (bytes) => chunks.push(d.decode(bytes, { stream: true }));
  };
  const fds = [
    new OpenFile(new File(new Uint8Array())),
    new ConsoleStdout(decoder()(out)),
    new ConsoleStdout(decoder()(err)),
    new PreopenDirectory(PREOPEN, tree(files)),
  ];
  const wasi = new WASI(["antt", ...args], env, fds, { debug: false });
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: wasi.wasiImport,
  });
  const started = performance.now();
  let exitCode = null;
  let crash = null;
  let crashText = null;
  try {
    exitCode = wasi.start(instance);
  } catch (e) {
    if (e instanceof WASIProcExit) {
      exitCode = e.code;
    } else {
      crash = kindOf(e);
      crashText = String((e && (e.stack || e.message)) || e).slice(0, 2000);
    }
  }
  const ms = performance.now() - started;
  return {
    exitCode,
    stdout: out.join(""),
    stderr: err.join(""),
    crash,
    crashText,
    ms: Math.round(ms),
    memoryBytes: instance.exports.memory.buffer.byteLength,
  };
}

/** The text of a file of N nested `suc (…)`, with its project file: the deep-nesting probe. */
export function deepFiles(n) {
  const body = "suc (".repeat(n) + "zero" + ")".repeat(n);
  return {
    [`deep${n}/Lib.antt`]:
      "data ℕ : Type 0 where\n  zero : ℕ\n  suc : ℕ → ℕ\nabbrev deep : ℕ\ndeep = " + body + "\n",
    [`deep${n}/antt-project.json`]: '{"name": "scratch", "src": "."}\n',
  };
}

/** Whether a run gave native antt's exit status and output, reading "/fixtures/" as "fixtures/". */
export function matchesNative(result, expected) {
  const plain = (text) => text.split("/fixtures/").join("fixtures/");
  return (
    result.exitCode === expected.exitCode &&
    plain(result.stdout) === expected.stdout &&
    plain(result.stderr) === expected.stderr
  );
}
