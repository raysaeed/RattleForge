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

// The packed pieces come in files of at most half a megabyte (scripts/engine.mjs cuts them), as the host can't send the
// rest of a file. Each is kept as it arrives, in `prover-ID.parts`: a ring with room for the pieces that are under way,
// and at its start which piece each place holds and which of its files are there. So a cut costs only what was in the
// middle of its way, also when the page is closed, and what is counted is what is kept.
//
// Asking for one file after the other leaves the network idle for a moment at each. So more are asked for while what is
// still to come would arrive within EARLY milliseconds: many at once on a fast network, and two on a slow one.
const PLACES = 8, MOST = 24, LEAST = 2, EARLY = 700;
// A file that doesn't come is asked for again after these waits, or as the browser says that it's online again. Only one
// is tried meanwhile, and any that arrives begins them anew. A line that says nothing for SILENCE counts as cut.
const WAITS = [1000, 2000, 4000, 8000, 15000], SILENCE = 25_000;

const pause = (ms) => new Promise((resolve) => {
  const end = () => { clearTimeout(timer); removeEventListener("online", end); resolve(); };
  const timer = setTimeout(end, ms);
  addEventListener("online", end);
});
/** What the network did, and not the page: it's worth trying again. */
const broken = (error) => Object.assign(new Error(String(error?.message ?? error)), { name: "download" });

/** Downloads those of the first `until` pieces that aren't there yet. */
async function install({ base, until, manifest: { id, piece, cut, chunks, bytes: whole } }) {
  const root = await navigator.storage.getDirectory(), at = async (name) => (await root.getFileHandle(name, { create: true })).createSyncAccessHandle();
  for await (const name of root.keys()) {
    // (an older version's files, unless another tab still reads them)
    if (name.startsWith("prover-") && !name.startsWith(`prover-${id}`)) await root.removeEntry(name).catch(() => {});
  }
  const CUT = cut ?? Number.MAX_SAFE_INTEGER, opened = [], handle = async (name) => { const it = await at(name); opened.push(it); return it; };
  const all = new AbortController(); // (ends what is still under way)
  let watch = 0, finished = false;
  try {
    const count = await handle(`prover-${id}.count`);
    const seen = new Uint8Array(4), number = new DataView(seen.buffer);
    let there = count.read(seen, { at: 0 }) === 4 ? number.getUint32(0) : 0;
    // (the long file may be gone or cut although its count is there, where something cleared part of the disk space)
    const { size: found } = await (await root.getFileHandle(`prover-${id}`, { create: true })).getFile();
    if (found < Math.min(there * piece, whole)) there = 0;
    if (there >= until) { finished = true; return; }

    const file = await handle(`prover-${id}`), ring = await handle(`prover-${id}.parts`);
    const size = (n) => chunks.slice(0, n).reduce((sum, it) => sum + it.compressed, 0), total = size(until);
    const PLACE = Math.max(...chunks.map((it) => it.compressed)), START = 8 * PLACES;
    const note = new Uint8Array(8), words = new DataView(note.buffer);

    /** The pieces that are under way: their bytes, and as bits which of their files are there or asked for. */
    const some = new Map();
    const files = (n) => Math.ceil(chunks[n].compressed / CUT);
    const lengthOf = (n, k) => Math.min(CUT, chunks[n].compressed - k * CUT);
    const full = (n) => 2 ** files(n) - 1;
    function remember(n, bits) {
      words.setUint32(0, n + 1);
      words.setUint32(4, bits);
      ring.write(note, { at: 8 * (n % PLACES) });
    }
    function open(n) {
      let it = some.get(n);
      if (it) return it;
      it = { bytes: new Uint8Array(chunks[n].compressed), bits: 0, asked: 0 };
      it.ready = new Promise((resolve) => { it.isReady = resolve; });
      const place = n % PLACES;
      if (ring.read(note, { at: 8 * place }) === 8 && words.getUint32(0) === n + 1) {
        it.bits = words.getUint32(4) & full(n);
        if (it.bits) ring.read(it.bytes, { at: START + place * PLACE });
      } else remember(n, 0);
      it.asked = it.bits;
      if (it.bits === full(n)) it.isReady();
      some.set(n, it);
      return it;
    }
    const kept = (n, { bits } = open(n)) => { let sum = 0; for (let k = 0; k < files(n); k++) if (bits & (1 << k)) sum += lengthOf(n, k); return sum; };

    let done = size(there), lost = false;
    for (let n = there; n < Math.min(there + PLACES, until); n++) done += kept(n);
    const tell = () => say("download", { done, total, lost });
    tell();

    let fail;
    const failed = new Promise((_, reject) => { fail = reject; });
    failed.catch(() => {}); // (it is told when its turn comes)

    // The line
    let tries = new AbortController(), heard = performance.now(), arrived = false, cutOff = null;
    watch = setInterval(() => {
      if (!under.size) heard = performance.now();
      if (performance.now() - heard < SILENCE) return;
      heard = performance.now();
      tries.abort(new Error("the connection went silent"));
      tries = new AbortController();
    }, 1000);
    /** Does something that needs the line, again and again while it's cut. */
    async function through(job) {
      for (let n = 0, mine = null; ; n++) {
        try {
          const it = await job(n);
          arrived = true;
          if (mine) { cutOff = null; mine.back(); }
          if (lost) { lost = false; began = came = 0; tell(); }
          return it;
        } catch (error) {
          if (all.signal.aborted) throw error;
          // Without a line from the start, there is nothing to wait for. The page says so at once.
          if (error.final || (!arrived && navigator.onLine === false) || n > 10 * WAITS.length) { mine?.give(error); throw broken(error); }
          if (cutOff && cutOff !== mine) { await cutOff.over.catch((error) => { throw broken(error); }); continue; }
          if (!mine) { mine = { waits: 0 }; mine.over = new Promise((resolve, reject) => { mine.back = resolve; mine.give = reject; }); mine.over.catch(() => {}); cutOff = mine; }
          if (mine.waits === WAITS.length) { mine.give(error); throw broken(error); }
          if (!lost) { lost = true; tell(); }
          await pause(Math.max(WAITS[mine.waits++], error.after ?? 0));
        }
      }
    }

    const under = new Set();
    let began = 0, came = 0;
    async function get(n, k, fresh) {
      const length = lengthOf(n, k), name = !cut ? chunks[n].name : chunks[n].name.replace(/(?=\.zst$)/, `.${k}`);
      const it = { left: length };
      under.add(it);
      try {
        const bytes = await through(async (n) => {
          it.left = length;
          heard = performance.now();
          const response = await fetch(new URL(name, base), { signal: AbortSignal.any([tries.signal, all.signal]), ...(fresh || n ? { cache: "reload" } : {}) });
          heard = performance.now();
          if (!response.ok) {
            const { status, headers } = response, again = status >= 500 || [408, 425, 429].includes(status);
            throw Object.assign(new Error(`can't load ${name}: ${status}`), { final: !again, after: Math.min(30, Number(headers.get("retry-after")) || 0) * 1000 });
          }
          const bytes = new Uint8Array(length);
          let at = 0;
          for (const reader = response.body.getReader(); ;) {
            const part = await reader.read();
            if (part.done) break;
            heard = performance.now();
            if (at + part.value.length > length) throw new Error(`${name} is longer than it should be`);
            bytes.set(part.value, at);
            at += part.value.length;
            it.left -= part.value.length;
            came += part.value.length;
            began ||= heard;
            ask();
          }
          if (at !== length) throw new Error(`${name} came incomplete`);
          return bytes;
        });
        if (all.signal.aborted) return;
        const one = open(n);
        one.bytes.set(bytes, k * CUT);
        ring.write(bytes, { at: START + (n % PLACES) * PLACE + k * CUT });
        one.bits |= 1 << k;
        remember(n, one.bits);
        done += length;
        tell();
        if (one.bits === full(n)) one.isReady();
      } finally { under.delete(it); }
      ask();
    }
    const refused = new Set();
    function ask() {
      if (all.signal.aborted) return;
      let coming = 0;
      for (const { left } of under) coming += left;
      const speed = began ? came / Math.max(1, performance.now() - began) : 0;
      for (let n = there; n < Math.min(there + PLACES, until); n++) {
        const it = open(n);
        for (let k = 0; k < files(n); k++) {
          if (it.asked & (1 << k)) continue;
          if (lost || under.size >= MOST || (under.size >= LEAST && coming > speed * EARLY)) return;
          it.asked |= 1 << k;
          coming += lengthOf(n, k);
          get(n, k, refused.has(n)).catch((error) => fail(error));
        }
      }
    }

    ask();
    const { ZSTDDecoder } = await through((n) => import(`./zstddec.mjs${n ? `?${n}` : ""}`).catch((error) => { throw broken(error); }));
    const decoder = new ZSTDDecoder();
    await decoder.init();
    while (there < until) {
      ask();
      const one = open(there), it = chunks[there];
      await Promise.race([one.ready, failed]);
      let right = false;
      try {
        const bytes = decoder.decode(one.bytes, it.bytes), hash = crypto.subtle.digest("SHA-256", bytes);
        // It is written while it's checked, and only counts as there once it is right.
        if (bytes.length === it.bytes) {
          if (file.write(bytes, { at: there * piece }) !== bytes.length) throw new DOMException("the disk is full", "QuotaExceededError");
          file.flush();
          right = hex(await hash) === it.sha256;
        }
      } catch (error) { if (error?.name === "QuotaExceededError") throw error; }
      if (!right) {
        // Nobody can say which of its files is wrong, so all of them go, and come once more.
        if (refused.has(there)) throw broken(new Error(`${it.name} is damaged`));
        refused.add(there);
        some.delete(there);
        remember(there, 0);
        done -= it.compressed;
        tell();
        continue;
      }
      some.delete(there);
      number.setUint32(0, ++there);
      count.write(seen, { at: 0 });
      count.flush();
    }
    finished = true;
  } finally {
    clearInterval(watch);
    all.abort();
    for (const it of opened) it.close();
    if (finished) await root.removeEntry(`prover-${id}.parts`).catch(() => {});
  }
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
// The page sent its job already. This tells it that nothing of this worker was lost on its way.
say("here");
