// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// The worker of page.mjs. It does one job and is then ended, so all of its memory is free again.
//
// The logic and the checked library are one long file on the page's own disk space (OPFS), `prover-ID`. Beside it,
// `prover-ID.count` holds how many pieces of it are there. AnTT reads from it straight into its own memory.

import { Files } from "../wasm64/host64.mjs";
import { step } from "./step.mjs";

const say = (type, more = {}, transfer = []) => self.postMessage({ type, ...more }, transfer);
const hex = (buffer) => Array.from(new Uint8Array(buffer), (it) => it.toString(16).padStart(2, "0")).join("");

// Asking for one piece after the other leaves the network idle for a moment at each, which added up to a third or more of
// the time. So the next one is asked for while what is still to come would arrive within a second. On a fast network
// that makes a few at once, and on a slow one hardly ever more than two, since those that a cut leaves half done start over.
const MOST = 5, EARLY = 1000;

/** Downloads those of the first `until` pieces that aren't there yet. */
async function install({ base, until, manifest: { id, piece, chunks, bytes: whole } }) {
  const root = await navigator.storage.getDirectory();
  for await (const name of root.keys()) {
    // (an older version's files, unless another tab still reads them)
    if (name.startsWith("prover-") && !name.startsWith(`prover-${id}`)) await root.removeEntry(name).catch(() => {});
  }
  const count = await (await root.getFileHandle(`prover-${id}.count`, { create: true })).createSyncAccessHandle();
  try {
    const seen = new Uint8Array(4), number = new DataView(seen.buffer);
    let there = count.read(seen, { at: 0 }) === 4 ? number.getUint32(0) : 0;
    // (the long file may be gone or cut although its count is there, where something cleared part of the disk space)
    const { size: found } = await (await root.getFileHandle(`prover-${id}`, { create: true })).getFile();
    if (found < Math.min(there * piece, whole)) there = 0;
    if (there >= until) return;
    const size = (n) => chunks.slice(0, n).reduce((sum, it) => sum + it.compressed, 0);
    const compressed = size(until);
    let done = size(there);
    say("download", { done, total: compressed });

    const { ZSTDDecoder } = await import("./zstddec.mjs");
    const decoder = new ZSTDDecoder();
    await decoder.init();
    const file = await (await root.getFileHandle(`prover-${id}`, { create: true })).createSyncAccessHandle();
    try {
      const get = async ({ name, compressed: length }) => {
        const response = await fetch(new URL(name, base));
        if (!response.ok) throw new Error(`can't load ${name}: ${response.status}`);
        const bytes = new Uint8Array(length);
        let at = 0;
        for (const reader = response.body.getReader(); ;) {
          const part = await reader.read();
          if (part.done) break;
          if (at + part.value.length > length) throw new Error(`${name} is longer than it should be`);
          bytes.set(part.value, at);
          at += part.value.length;
          done += part.value.length;
          since ??= performance.now();
          say("download", { done, total: compressed });
          ask();
        }
        if (at !== length) throw new Error(`${name} came incomplete`);
        return bytes;
      };
      const began = done, coming = [];
      let asked = there, since;
      function ask() {
        while (asked < until && coming.length < MOST) {
          const left = size(asked) - done, speed = since ? (done - began) / (performance.now() - since) : 0;
          if (left > speed * EARLY) return;
          const next = get(chunks[asked++]);
          next.catch(() => {}); // (it is told when its turn comes)
          coming.push(next);
        }
      }
      while (there < until) {
        ask();
        const packed = await coming[0], it = chunks[there];
        coming.shift();
        const bytes = decoder.decode(packed, it.bytes), right = crypto.subtle.digest("SHA-256", bytes);
        // It is written while it's checked, and only counts as there once it is right.
        if (file.write(bytes, { at: there * piece }) !== bytes.length) throw new DOMException("the disk is full", "QuotaExceededError");
        file.flush();
        if (bytes.length !== it.bytes || hex(await right) !== it.sha256) throw new Error(`${it.name} is damaged`);
        number.setUint32(0, ++there);
        count.write(seen, { at: 0 });
        count.flush();
      }
    } finally { file.close(); }
  } finally { count.close(); }
}

/** Compiles the three modules. The page keeps them, so that the next proof starts sooner. */
async function compile({ manifest: { id, files } }) {
  const file = await (await (await navigator.storage.getDirectory()).getFileHandle(`prover-${id}`)).getFile();
  const module = ([start, size]) => WebAssembly.compileStreaming(new Response(file.slice(start, start + size), { headers: { "content-type": "application/wasm" } }));
  const [compiler, glue, antt] = await Promise.all(["compiler.wasm", "glue.wasm", "antt.wasm"].map((name) => module(files[name])));
  return { compiler, glue, antt };
}

/** Runs one step of the compiler over the page's files and `program`, a list of [path, bytes]. */
async function prove({ manifest: { id, files: library }, modules, args, program, output, settings }) {
  const handle = await (await navigator.storage.getDirectory()).getFileHandle(`prover-${id}`);
  // (more than one tab may read it)
  const pack = await handle.createSyncAccessHandle({ mode: "read-only" });
  const files = new Files();
  files.mkdirs("made");
  for (const [name, [start, size]] of Object.entries(library)) {
    const readInto = (to, from) => { if (pack.read(to, { at: start + from }) !== to.length) throw new Error(`${name} is cut short`); };
    files.put(name, { size, readInto, read(from, count) { const to = new Uint8Array(count); readInto(to, from); return to; } });
  }
  for (const [name, bytes] of program) files.put(name, bytes);
  const { status, reason, text, ms, compilerBytes, anttBytes } = await step(modules, { args, files, anttEnv: settings });
  pack.close();
  const made = output && status === 0 && reason === "returned" ? files.read(output)?.slice() : undefined;
  return { status, reason, text, ms, compilerBytes, anttBytes, made };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.job === "install") {
      // Two tabs don't write at once. The second finds that nothing is left to do.
      await navigator.locks.request("rattleforge-prover", () => install(data));
      say("done", { modules: data.compiles ? await compile(data) : null });
    } else {
      const result = await prove(data);
      say("done", result, result.made ? [result.made.buffer] : []);
    }
  } catch (error) { say("broke", { name: error?.name ?? "", message: String(error?.message ?? error) }); }
};
