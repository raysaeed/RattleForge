// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Replays recorded checks with the 64-bit module, one at a time, each in a memory of its own.
// It runs in Node, and in a browser's Worker. `io` reads and writes files by name, and `say` reports each check.
//
// state = { interfaces: { native sha256: file }, belowCache, done: [rproj] } names what earlier checks by this very
// module left behind. AnTT itself refuses another build's files.

import { Files, run } from "./host64.mjs";

export async function replay({ module, checks, state, io, say, stack, memory, segment }) {
  for (const m of checks) {
    if (state.done.includes(m.rproj)) continue;
    const id = m.rproj.replace(/\.rproj$/, "");
    const files = new Files();
    const load = async (name, at) => files.put(at, await io.get(name));
    for (const name of io.folders) await load(name, `bundle/${name}`);
    await load(`checks/${m.rproj}`, `bundle/checks/${m.rproj}`);
    const args = ["antt-facade-replay", "--bundle", "/bundle", "--rproj", `/bundle/checks/${m.rproj}`,
      "--cache", "/work/cache", "--out-interface", "/work/out.iantt", "--threads", "1"];
    files.mkdirs("work/cache");
    for (const { sha256 } of m.input_interfaces ?? []) {
      const file = state.interfaces[sha256];
      if (!file) throw new Error(`Soundness error: no re-checked interface for ${sha256}, which ${m.label} needs`);
      await load(`state/${file}`, `in/${file}`);
      args.push("--map-interface", `${sha256}=/in/${file}`);
    }
    if (m.uses_cache && state.belowCache) {
      for (const name of await io.list(`state/${state.belowCache}`)) await load(name, name.replace(/^state\//, "in/"));
      args.push("--below-cache", `/in/${state.belowCache}`);
    }
    const env = { ANTT_WASM_MEMORY: memory, ANTT_WASM_STACK: stack, ...(segment && { ANTT_WASM_SEGMENT: segment }) };
    let result;
    try {
      const it = await run(module, { args, env, files, ownStack: io.ownStack });
      const line = it.out.trim().split("\n").pop();
      if (!line?.startsWith("{")) throw new Error(`exit ${it.code}: ${it.err.slice(-1500)}`);
      result = { ...JSON.parse(line), memory_bytes: it.memoryBytes, stacks: it.stacks, ms: Math.round(it.ms), inputs_read: files.readOf(files.find("in") ?? new Map()) };
    } catch (e) {
      result = { accepted: null, crash: `${e.stack ?? e} ${e.stderr ?? ""}`.slice(0, 2500), memory_bytes: e.memoryBytes };
    }
    const n = m.native_result ?? {};
    result = { label: m.label, rproj: m.rproj, ...result,
      matches_native: result.accepted === n.accepted && result.error_count === n.error_count && result.computed_count === n.computed_count };
    if (result.accepted) {
      if (result.interface_bytes > 0) {
        await io.put(`${id}.iantt`, files.read("work/out.iantt"));
        for (const sha of [n.interface_sha256, n.interface_body_sha256]) if (sha) state.interfaces[sha] = `${id}.iantt`;
      }
      if (m.check_whole?.length) {
        for (const [at, bytes] of files.walk("work/cache")) await io.put(`${id}.cache${at.slice("work/cache".length)}`, bytes);
        state.belowCache = `${id}.cache`;
      }
      state.done.push(m.rproj);
      await io.saveState(state);
    }
    await say(result);
  }
}

// In a browser: files come from the server that gave this page, and go back to it.
if (typeof WorkerGlobalScope !== "undefined") {
  self.onmessage = async ({ data }) => {
    try {
      const { job } = data;
      const module = await WebAssembly.compileStreaming(fetch("/module.wasm"));
      const send = (path, body) => fetch(path, { method: "POST", body });
      const kept = new Map();
      const io = {
        folders: job.folders,
        async get(name) {
          // (nothing writes over a file that was read once)
          if (kept.has(name)) return kept.get(name);
          const r = await fetch(`/file/${encodeURIComponent(name)}`);
          if (!r.ok) throw new Error(name);
          // Large files go to the page's own disk space (OPFS), as an app would keep the library, and are read from there.
          const size = +r.headers.get("content-length");
          if (size < 2 ** 20) return new Uint8Array(await r.arrayBuffer());
          const own = await (await navigator.storage.getDirectory()).getFileHandle(encodeURIComponent(name), { create: true });
          await r.body.pipeTo(await own.createWritable());
          const file = await own.createSyncAccessHandle();
          const readInto = (to, from) => { if (file.read(to, { at: from }) !== to.length) throw new Error(`${name} is cut short`); };
          const it = { size, readInto, read(from, count) { const to = new Uint8Array(count); readInto(to, from); return to; } };
          kept.set(name, it);
          return it;
        },
        async list(name) { return (await fetch(`/list/${encodeURIComponent(name)}`)).json(); },
        put: (name, bytes) => send(`/put/${encodeURIComponent(name)}`, bytes),
        saveState: (state) => send("/state", JSON.stringify(state)),
      };
      await replay({ module, ...job, io, say: (it) => send("/say", JSON.stringify(it)) });
      self.postMessage("done");
    } catch (e) { self.postMessage(`failed: ${e.stack ?? e}`); }
  };
}
