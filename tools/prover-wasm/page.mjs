// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Proves a program in a page, with no server but the one that gives the files of pack.mjs.
//
//   const prover = await loadProver({ base: '/engine/prover-wasm/dist/' });
//   const result = await prover.prove({ 'src/main.rt': source, 'proofs/Lib.antt': proofs }, { signal, onStage, onDownload });
//
// The page has to be isolated (COOP and COEP), and its browser needs what `missing()` lists.

/** What this browser lacks. Chrome and Edge have all of it from version 137 on. */
export function missing() {
  const module = (...it) => new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...it]), out = [];
  if (typeof WebAssembly !== "object") return ["WebAssembly"];
  // (a memory with 64-bit addresses, and a function with an empty try_table)
  if (!WebAssembly.validate(module(5, 3, 1, 4, 1))) out.push("64-bit memory");
  if (!WebAssembly.validate(module(1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 10, 8, 1, 6, 0, 0x1f, 0x40, 0, 0x0b, 0x0b))) out.push("WebAssembly exceptions");
  if (!WebAssembly.promising) out.push("WebAssembly stacks");
  if (!navigator.storage?.getDirectory || !navigator.locks) out.push("storage for pages");
  return out;
}

/** What a program gets if it has no proofs of its own: the library's tactic, tried on each goal. */
export const DEFAULT_PROOFS = "pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic\n";

// AnTT's own limits, which hold before the browser's do.
const SETTINGS = { ANTT_WASM_MEMORY: "1500M", ANTT_WASM_STACK: "12M" };

export async function loadProver({ base }) {
  const home = new URL(base, document.baseURI).href;
  const response = await fetch(new URL("prover.json", home), { cache: "no-cache" });
  if (!response.ok) throw new Error(`can't load prover.json: ${response.status}`);
  const manifest = await response.json();
  let modules = null;

  /** Sends one job to a worker of its own, which ends with it. A stopped one gives null. */
  function work(job, signal, onMessage = () => {}) {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(null);
      const worker = new Worker(new URL("./page-worker.mjs", import.meta.url), { type: "module" });
      const end = (answer) => { worker.terminate(); signal?.removeEventListener("abort", stop); resolve(answer); };
      const stop = () => end(null);
      signal?.addEventListener("abort", stop);
      worker.onmessage = ({ data }) => (data.type === "done" || data.type === "broke" ? end(data) : onMessage(data));
      worker.onerror = (event) => { event.preventDefault?.(); end({ type: "broke", name: "", message: event.message || "the worker ended" }); };
      worker.onmessageerror = () => end({ type: "broke", name: "", message: "an answer was too large" });
      worker.postMessage({ ...job, manifest, base: home });
    });
  }

  /**
   * `sources` is the program by path: src/main.rt, and any files of proofs/ and specs/. Its crate is `program`.
   *
   * Always resolves, to { outcome, text, message, times, memory }:
   *   accepted  AnTT accepted every contract and proof of the program, and the types of its compiled code. It says
   *             nothing of what the program assumes: see README.md
   *   refused   the compiler or AnTT refused it, and `text` says why. A limit of AnTT's is a refusal too
   *   stopped   by `signal`
   *   broke     it could not finish, and `message` says why: `kind` is 'disk', 'memory', 'network' or ''
   */
  async function prove(sources, { signal, onStage = () => {}, onDownload = () => {} } = {}) {
    const times = {}, memory = {}, began = performance.now();
    const finish = (it) => ({ text: "", message: "", kind: "", times: { ...times, total: performance.now() - began }, memory, ...it });
    const broke = ({ name = "", message }) => finish({ outcome: "broke", message, kind: name === "QuotaExceededError" ? "disk"
      : /out of memory|allocat|could not grow/i.test(message) ? "memory" : modules ? "" : "network" });

    if (!modules) {
      onStage("load");
      const ready = await work({ job: "install" }, signal, ({ done, total }) => onDownload(done, total));
      if (!ready) return finish({ outcome: "stopped" });
      if (ready.type === "broke") return broke(ready);
      ({ modules } = ready);
      times.load = performance.now() - began;
    }

    const all = { "proofs/Lib.antt": DEFAULT_PROOFS, ...sources }, encoder = new TextEncoder();
    const program = Object.entries(all).map(([name, text]) => [`src/program/${name}`, encoder.encode(text)]);
    const given = (option, folder) => Object.keys(all).filter((it) => it.startsWith(`${folder}/`) && it.endsWith(".antt")).sort()
      .flatMap((it) => [option, `${it.slice(folder.length + 1)}=src/program/${it}`]);
    const theorem = manifest.steps.theorem.slice();
    theorem.splice(theorem.indexOf("--untracked"), 0, ...given("--antt", "proofs"), ...given("--spec", "specs"));

    const output = "made/program.theorem";
    let made;
    for (const [name, args, more] of [["theorem", theorem, () => []], ["typing", manifest.steps.typing, () => [[output, made]]]]) {
      onStage(name);
      const result = await work({ job: "prove", modules, args, program: [...program, ...more()], output: name === "theorem" ? output : null, settings: SETTINGS }, signal);
      if (!result) return finish({ outcome: "stopped" });
      if (result.type === "broke") return broke(result);
      times[name] = result.ms;
      memory[name] = { compiler: result.compilerBytes, antt: result.anttBytes };
      if (result.reason !== "returned") return broke({ message: result.reason + (result.text ? `\n${result.text}` : "") });
      if (result.status !== 0) return finish({ outcome: "refused", step: name, text: result.text });
      made = result.made;
      if (name === "theorem" && !made?.length) return broke({ message: "the prover wrote nothing" });
    }
    return finish({ outcome: "accepted" });
  }

  return { download: manifest.compressed, disk: manifest.bytes, prove };
}

/** Frees the disk space. Fails if a proof runs. */
export async function removeProver() {
  const root = await navigator.storage.getDirectory();
  for await (const name of root.keys()) if (name.startsWith("prover-")) await root.removeEntry(name);
}
