// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Proves a program in a page, with no server but the one that gives the files of pack.mjs.
//
// `onDownload(done, total, lost)` counts what is kept on this device, so it's never less after a break. While `lost`, the
// line is cut and it's trying again. `onLost(lost)` says the same of a worker's own code.
//
//   const prover = await loadProver({ base: '/engine/prover-wasm/dist/' });
//   const result = await prover.prove({ 'src/main.rt': source, 'proofs/Lib.antt': proofs }, { signal, onStage, onDownload });
//   const whole = result.outcome === 'accepted' && await prover.verify(result.theorem, { signal, onStage, onDownload });
//
// The page has to be isolated (COOP and COEP), and its browser needs what `missing()` lists.

/**
 * What this browser lacks for `prove`, or for `verify` with 'whole'. Chrome and Edge have all of it from version 137 on,
 * Firefox from 153 (all that `prove` needs from 134) and Safari from 27.3, by MDN's data and caniuse.com. A verdict can't
 * do without fresh call stacks. `prove` can.
 */
export function missing(whole) {
  const module = (...it) => new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...it]), out = [];
  if (typeof WebAssembly !== "object") return ["WebAssembly"];
  // (a memory with 64-bit addresses, and a function with an empty try_table)
  if (!WebAssembly.validate(module(5, 3, 1, 4, 1))) out.push("64-bit memory");
  // (two memories, as glue.mjs copies between the compiler's and AnTT's)
  if (!WebAssembly.validate(module(5, 5, 2, 0, 1, 0, 1))) out.push("more than one memory");
  if (!WebAssembly.validate(module(1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 10, 8, 1, 6, 0, 0x1f, 0x40, 0, 0x0b, 0x0b))) out.push("WebAssembly exceptions");
  if (whole && !(WebAssembly.promising && WebAssembly.Suspending)) out.push("WebAssembly stacks");
  if (!navigator.storage?.getDirectory || !navigator.locks) out.push("storage for pages");
  return out;
}

/** What a program gets if it has no proofs of its own: the library's tactic, tried on each goal. */
export const DEFAULT_PROOFS = "pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic\n";

// AnTT's own limits, which hold before the browser's do. A page's call stack has about 1 MB, and a verdict nests deeper,
// so after each 600K a check goes on with a fresh one.
const settings = (manifest) => ({ ANTT_WASM_MEMORY: "1500M", ANTT_WASM_STACK: manifest.steps.verdict ? "64M" : "12M", ...(WebAssembly.promising && { ANTT_WASM_SEGMENT: "600K" }) });
/** All that the verdict step writes if the proofs assume no axiom. */
const VERIFIED = "verified\n";

/**
 * `again` does a job that needs the network, and does it again if that broke: again(job, { signal, onLost }). The job
 * throws a TypeError then, as `fetch` does. A page that has none of its own tries once.
 */
export async function loadProver({ base, again = (job) => job() }) {
  const home = new URL(base, document.baseURI).href;
  const manifest = await again(async () => {
    const response = await fetch(new URL("prover.json", home), { cache: "no-cache" });
    // (a site that is overloaded is worth another try, and one that says no isn't)
    if (!response.ok) throw new (response.status >= 500 || response.status === 429 ? TypeError : Error)(`can't load prover.json: ${response.status}`);
    return response.json();
  });
  // (a pack from before the final verdict has neither)
  manifest.parts ??= { own: manifest.chunks.length, whole: manifest.chunks.length };
  let modules = null, there = 0;

  /** Sends one job to a worker of its own, which ends with it. A stopped one gives null. */
  async function work(job, signal, onMessage = () => {}, onLost = () => {}) {
    try {
      return await again(() => once(job, signal, onMessage), { signal, onLost });
    } catch (error) { return signal?.aborted ? null : { type: "broke", name: "download", message: error.message }; }
  }
  function once(job, signal, onMessage) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return resolve(null);
      let here = false;
      const worker = new Worker(new URL("./page-worker.mjs", import.meta.url), { type: "module" });
      const close = () => { worker.terminate(); signal?.removeEventListener("abort", stop); };
      const end = (answer) => { close(); resolve(answer); };
      const stop = () => end(null);
      signal?.addEventListener("abort", stop);
      worker.onmessage = ({ data }) => {
        if (data.type === "here") here = true;
        else if (data.type === "done" || data.type === "broke") end(data);
        else onMessage(data);
      };
      worker.onerror = (event) => {
        event.preventDefault?.();
        // One that never began couldn't get its own code, which is the network's doing. Later, it's a crash.
        if (!here) { close(); reject(new TypeError("the worker's code didn't arrive")); }
        else end({ type: "broke", name: "", message: event.message || "the worker ended" });
      };
      worker.onmessageerror = () => end({ type: "broke", name: "", message: "an answer was too large" });
      worker.postMessage({ ...job, manifest, base: home });
    });
  }

  /** What `prove` and `verify` share: times, the memory that each step took, and answers of one shape. */
  function record() {
    const times = {}, memory = {}, began = performance.now();
    const finish = (it) => ({ text: "", message: "", kind: "", theorem: null, times: { ...times, total: performance.now() - began }, memory, ...it });
    const broke = ({ name = "", message }) => finish({ outcome: "broke", message, kind: name === "QuotaExceededError" ? "disk"
      : /out of memory|allocat|could not grow/i.test(message) ? "memory" : name === "download" ? "network" : "" });

    /** Gets the pieces up to `until`, and the modules. Gives an answer only if that ends the work. */
    async function ready(until, { signal, onStage, onDownload, onLost }) {
      if (modules && there >= until) return null;
      onStage("load");
      const from = performance.now();
      const it = await work({ job: "install", until, compiles: !modules }, signal, ({ done, total, lost }) => onDownload(done, total, lost), onLost);
      if (!it) return finish({ outcome: "stopped" });
      if (it.type === "broke") return broke(it);
      modules ??= it.modules;
      there = Math.max(there, until);
      times.load = performance.now() - from;
      return null;
    }

    /** Runs one step. Gives { made } or { answer }, which ends the work. */
    async function run(name, args, program, output, { signal, onStage, onLost }) {
      onStage(name);
      const result = await work({ job: "prove", modules, args, program, output, settings: settings(manifest) }, signal, undefined, onLost);
      if (!result) return { answer: finish({ outcome: "stopped" }) };
      if (result.type === "broke") return { answer: broke(result) };
      times[name] = result.ms;
      memory[name] = { compiler: result.compilerBytes, antt: result.anttBytes };
      if (result.reason !== "returned") return { answer: broke({ message: result.reason + (result.text ? `\n${result.text}` : "") }) };
      if (result.status !== 0) return { answer: finish({ outcome: "refused", step: name, text: result.text }) };
      if (output && !result.made?.length) return { answer: broke({ message: "the prover wrote nothing" }) };
      return { made: result.made };
    }
    return { finish, broke, ready, run };
  }

  const OUTPUT = "made/program.theorem", RESULT = "made/program.verdict", quiet = { onStage() {}, onDownload() {}, onLost() {} };

  /**
   * `sources` is the program by path: src/main.rt, and any files of proofs/ and specs/. Its crate is `program`.
   *
   * Always resolves, to { outcome, text, message, kind, theorem, times, memory }:
   *   accepted  AnTT accepted every contract and proof of the program, and the types of its compiled code. It says
   *             nothing of what the program assumes: see README.md. `theorem` is for `verify`
   *   refused   the compiler or AnTT refused it, and `text` says why. A limit of AnTT's is a refusal too
   *   stopped   by `signal`
   *   broke     it could not finish, and `message` says why: `kind` is 'disk', 'memory', 'network' or ''
   */
  async function prove(sources, options = {}) {
    const given = { ...quiet, ...options }, { finish, ready, run } = record();
    const early = await ready(manifest.parts.own, given);
    if (early) return early;

    const all = { "proofs/Lib.antt": DEFAULT_PROOFS, ...sources }, encoder = new TextEncoder();
    const program = Object.entries(all).map(([name, text]) => [`src/program/${name}`, encoder.encode(text)]);
    const words = (option, folder) => Object.keys(all).filter((it) => it.startsWith(`${folder}/`) && it.endsWith(".antt")).sort()
      .flatMap((it) => [option, `${it.slice(folder.length + 1)}=src/program/${it}`]);
    const args = manifest.steps.theorem.slice();
    args.splice(args.indexOf("--untracked"), 0, ...words("--antt", "proofs"), ...words("--spec", "specs"));

    const proved = await run("theorem", args, program, OUTPUT, given);
    if (proved.answer) return proved.answer;
    const typed = await run("typing", manifest.steps.typing, [[OUTPUT, proved.made]], null, given);
    return typed.answer ?? finish({ outcome: "accepted", theorem: proved.made });
  }

  /**
   * The final verdict, on the `theorem` that `prove` gave: it links the program's theorem with those of all of the
   * library that it uses, and checks the types of all that. It needs the library's own proofs, a second download.
   *
   * Resolves as `prove` does. Its `accepted` means that AnTT accepted upstream's statement `IsVerified` of the program,
   * with no axiom. `kind` is 'axioms' if it `broke` since there was one, which `text` lists.
   */
  async function verify(theorem, options = {}) {
    const given = { ...quiet, ...options }, { finish, ready, run } = record();
    const early = await ready(manifest.parts.whole, given);
    if (early) return early;
    if (!manifest.steps.verdict) return finish({ outcome: "broke", message: "this pack of the prover has no library proofs" });
    const { made, answer } = await run("verdict", manifest.steps.verdict, [[OUTPUT, theorem]], RESULT, given);
    if (answer) return answer;
    const text = new TextDecoder().decode(made);
    return text === VERIFIED ? finish({ outcome: "accepted" }) : finish({ outcome: "broke", kind: "axioms", message: "the verdict rests on axioms", text });
  }

  /**
   * Gets all that `prove` needs, and with `whole` what `verify` does too, so that later ones need no network. Proves
   * nothing. Resolves as `prove` does, with `ready` in place of `accepted` and `refused`.
   */
  async function prepare({ whole, ...options } = {}) {
    const { finish, ready } = record();
    return await ready(whole ? manifest.parts.whole : manifest.parts.own, { ...quiet, ...options }) ?? finish({ outcome: "ready" });
  }

  /** How much of the download is on this device, for `prove` and for `verify` too, each as { done, total } in bytes. */
  async function held() {
    let pieces = 0, more = [];
    try {
      const root = await navigator.storage.getDirectory(), file = async (name) => (await root.getFileHandle(name)).getFile();
      const [pack, count] = await Promise.all([file(`prover-${manifest.id}`), file(`prover-${manifest.id}.count`)]);
      pieces = new DataView(await count.arrayBuffer()).getUint32(0);
      if (pack.size < Math.min(pieces * manifest.piece, manifest.bytes)) pieces = 0;
      // (what is there of the pieces after those: see page-worker.mjs)
      const places = new DataView(await (await file(`prover-${manifest.id}.parts`)).slice(0, 64).arrayBuffer());
      for (let i = 0; i + 8 <= places.byteLength; i += 8) more.push([places.getUint32(i) - 1, places.getUint32(i + 4)]);
    } catch { /* (nothing yet) */ }
    const size = (n) => manifest.chunks.slice(0, n).reduce((sum, it) => sum + it.compressed, 0);
    const rest = (until) => more.reduce((sum, [n, bits]) => {
      for (let k = 0; n >= pieces && n < until && k < 32; k++) if (bits & (1 << k)) sum += Math.min(manifest.cut ?? Infinity, manifest.chunks[n].compressed - (k && k * manifest.cut));
      return sum;
    }, 0);
    const of = (until) => ({ done: size(Math.min(pieces, until)) + rest(until), total: size(until) });
    return { own: of(manifest.parts.own), whole: of(manifest.parts.whole) };
  }

  return { download: manifest.compressed, disk: manifest.bytes, prepare, held, prove, verify };
}

/** Frees the disk space. Fails if a proof runs. */
export async function removeProver() {
  const root = await navigator.storage.getDirectory();
  for await (const name of root.keys()) if (name.startsWith("prover-")) await root.removeEntry(name);
}
