// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// One check in one worker, so that its memory is free again when the worker ends.
// The library is one file on the page's own disk space (OPFS), and is read from there a piece at a time.

import { replay } from "./replay-worker.mjs";

self.onmessage = async ({ data: { which } }) => {
  const say = (type, more) => self.postMessage({ type, ...more });
  try {
    const pack = await (await fetch("pack.json")).json();
    const root = await navigator.storage.getDirectory();
    const mark = `library-${pack.sha256.slice(0, 16)}`;
    let ready = true;
    try { await root.getFileHandle(`${mark}.ready`); } catch { ready = false; }
    if (!ready) {
      for await (const name of root.keys()) await root.removeEntry(name, { recursive: true });
      const response = await fetch("library.pack");
      if (!response.ok) throw new Error(`the library is missing (${response.status})`);
      const handle = await (await root.getFileHandle(mark, { create: true })).createSyncAccessHandle();
      let at = 0;
      try {
        for (const reader = response.body.getReader(); ;) {
          const { done, value } = await reader.read();
          if (done) break;
          at += handle.write(value, { at });
          say("library", { done: at / pack.size });
        }
        handle.flush();
      } finally { handle.close(); }
      if (at !== pack.size) throw new Error(`the library came incomplete (${at} of ${pack.size} bytes)`);
      await root.getFileHandle(`${mark}.ready`, { create: true });
    }
    if (which === "library") return say("ready");

    const file = await (await root.getFileHandle(mark)).createSyncAccessHandle();
    const compiling = performance.now();
    const module = await WebAssembly.compileStreaming(fetch("checker.wasm"));
    const started = performance.now();
    say("checking", { loadMs: started - compiling });
    const source = (name) => {
      const it = pack.files[name];
      if (!it) throw new Error(`${name} is not in the library`);
      const [start, size] = it;
      const readInto = (to, from) => { if (file.read(to, { at: start + from }) !== to.length) throw new Error(`${name} is cut short`); };
      const read = (from, count) => { const to = new Uint8Array(count); readInto(to, from); return to; };
      return size < 2 ** 20 ? read(0, size) : { size, read, readInto };
    };
    let result;
    await replay({
      module, checks: [pack.checks[which]], state: structuredClone(pack.state), stack: "12M", memory: "1500M",
      io: {
        folders: Object.keys(pack.files).filter((name) => name.startsWith("folders/")),
        get: source,
        list: (prefix) => Object.keys(pack.files).filter((name) => name.startsWith(`${prefix}/`)),
        put() {}, saveState() {},
      },
      say(it) { result = it; },
    });
    file.close();
    say("result", { result, ms: performance.now() - started });
  } catch (e) { say("failed", { message: String(e?.message ?? e) }); }
};
