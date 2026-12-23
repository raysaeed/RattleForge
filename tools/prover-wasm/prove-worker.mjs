// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Runs one step with its files, in Node and in a browser's Worker. `io` gets inputs and puts outputs by name.

import { Files } from "../wasm64/host64.mjs";
import { step } from "./step.mjs";

export async function runStep(modules, { name, args, inputs }, io, settings, ownStack, long = null) {
  const files = new Files();
  files.mkdirs("made");
  for (const it of inputs) files.put(it, await io.get(it));
  if (settings.RATTLE_EMIT_ANTT) files.mkdirs(settings.RATTLE_EMIT_ANTT);
  const out = args[args.indexOf("--output") + 1];
  const { status, reason, text, ms, compilerBytes, anttBytes, error, long: parts } = await step(modules, { args, files, anttEnv: settings, ownStack, long });
  if (status === 0 && reason === "returned") {
    const given = new Set(inputs);
    for (const [at, bytes] of files.walk("made")) {
      if (given.has(at) || at.startsWith(`${out}.cache/`)) continue;
      const whole = parts && at === out ? parts(bytes) : null;
      if (parts && at === out && !whole) throw new Error(`${at} doesn't end in AnTT's result`);
      await io.put(at, whole ?? bytes);
    }
  }
  // (the recorder also copies every interface and folder that the check read)
  for (const [at, bytes] of files.walk("emit/checks")) await io.put(at.replace("emit/", `emit/${name}/`), bytes);
  return { name, status, reason, text: text + (error ? `\n${error.stack}` : ""), ms, compilerBytes, anttBytes };
}

// In a browser: files come from the server that gave this page, and go back to it.
if (typeof WorkerGlobalScope !== "undefined") {
  self.onmessage = async ({ data }) => {
    try {
      const { steps, settings } = data.job;
      const compile = (name) => WebAssembly.compileStreaming(fetch(`/module/${name}`));
      const [compiler, glue, antt] = await Promise.all(["compiler", "glue", "antt"].map(compile));
      const kept = new Map();
      const written = new Map(); // what the steps before gave, which a page keeps itself
      const io = {
        async get(name) {
          if (written.has(name)) return written.get(name);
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
        put: (name, bytes) => (name.startsWith("made/") && written.set(name, bytes.slice()), fetch(`/put/${encodeURIComponent(name)}`, { method: "POST", body: bytes })),
      };
      for (const it of steps) {
        const inputs = [...new Set([...it.inputs, ...written.keys()])];
        const result = await runStep({ compiler, glue, antt }, { ...it, inputs }, io, settings, true);
        await fetch("/say/", { method: "POST", body: JSON.stringify(result) });
        if (result.status !== 0) break;
      }
      self.postMessage("done");
    } catch (e) { self.postMessage(`failed: ${e.stack ?? e}`); }
  };
}
