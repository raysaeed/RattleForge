// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

const $ = (id) => document.getElementById(id);
const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;
const seconds = (ms) => `${(ms / 1000).toFixed(1)} seconds`;

/** What this browser lacks. Each is a tiny module or a function that Chrome and Edge have from version 137 on. */
async function lacks() {
  const bytes = (...it) => new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...it]);
  const missing = [];
  // (memory 64-bit, at least one page)
  if (!WebAssembly.validate(bytes(5, 3, 1, 4, 1))) missing.push("64-bit memory");
  // (a function with an empty try_table)
  if (!WebAssembly.validate(bytes(1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 10, 8, 1, 6, 0, 0x1f, 0x40, 0, 0x0b, 0x0b))) missing.push("WebAssembly exceptions");
  if (!WebAssembly.promising) missing.push("WebAssembly stacks");
  if (!navigator.storage?.getDirectory) missing.push("page storage");
  return missing;
}

async function browserName() {
  const data = navigator.userAgentData;
  if (!data) return navigator.userAgent;
  const { fullVersionList = [], platform, platformVersion } = await data.getHighEntropyValues(["fullVersionList", "platformVersion"]);
  const one = fullVersionList.find((it) => /Edge|Chrome/.test(it.brand)) ?? fullVersionList.find((it) => /Chromium/.test(it.brand));
  // (Windows 11 calls itself 13 or later here)
  const system = platform === "Windows" ? `Windows ${+platformVersion.split(".")[0] >= 13 ? 11 : 10}` : platform;
  return `${one ? `${one.brand} ${one.version}` : "unknown browser"} on ${system}`;
}

/** What serve.ps1 sees of the PC's memory, or nothing. A page itself can't see how much real memory it takes. */
async function memory() {
  try { const r = await fetch("memory", { cache: "no-store" }); return r.ok ? await r.json() : null; } catch { return null; }
}

/** Runs one worker, and samples memory while it checks. */
async function work(which, on) {
  let most = 0, least = Infinity, over = false;
  const watching = (async () => {
    while (!over) {
      const it = which === "library" ? null : await memory();
      if (it) { most = Math.max(most, it.browser); least = Math.min(least, it.free); }
      await new Promise((go) => setTimeout(go, 700));
    }
  })();
  const worker = new Worker("worker.js", { type: "module" });
  const end = await new Promise((done) => {
    worker.onmessage = ({ data }) => (["ready", "result", "failed"].includes(data.type) ? done(data) : on?.(data));
    worker.onerror = (e) => done({ type: "failed", message: e.message || "the checker stopped" });
    worker.postMessage({ which });
  });
  over = true;
  await watching;
  worker.terminate();
  return { ...end, most, least };
}

const lines = [];
function show(id, shouldAccept, end, before) {
  const card = $(id), facts = card.querySelector("dl");
  const answered = end.type === "result" && typeof end.result.accepted === "boolean";
  const asExpected = answered && end.result.accepted === shouldAccept && end.result.matches_native;
  card.classList.add(asExpected ? "good" : "bad");
  const word = !answered ? "The check did not finish" : end.result.accepted ? "Accepted" : "Refused";
  card.querySelector(".result").textContent = `${asExpected ? "✓" : "✗"} ${word}${answered ? asExpected ? ", as it should be" : ", which is wrong" : ""}`;
  const add = (name, value) => { facts.append(Object.assign(document.createElement("dt"), { textContent: name }), Object.assign(document.createElement("dd"), { textContent: value })); };
  const used = before && end.most ? Math.max(0, end.most - before.browser) : null;
  if (end.ms) add("Time", seconds(end.ms));
  if (used !== null) add("Memory", `${gb(used)} more than before the test`);
  if (end.result?.memory_bytes) add("Set aside", `${gb(end.result.memory_bytes)} by the checker, not all of it used`);
  if (before && end.least < Infinity) add("PC memory left", `${gb(end.least)} of ${gb(before.total)} at the lowest`);
  const said = end.message ?? end.result?.crash ?? end.result?.errors?.map((it) => it.message).join("\n\n");
  const box = card.querySelector("details");
  if (said && box) { box.hidden = false; box.querySelector("pre").textContent = said; }
  if (said && !box) add("Reason", said.slice(0, 300));
  lines.push(`${id}: ${word}${asExpected ? " (as it should be)" : " (WRONG)"}, ${end.ms ? seconds(end.ms) : "no time"}, memory ${used === null ? "not measured" : gb(used)}, set aside ${end.result?.memory_bytes ? gb(end.result.memory_bytes) : "?"}, least left ${end.least < Infinity ? gb(end.least) : "?"}${answered ? "" : `, ${String(said).slice(0, 300)}`}`);
  return asExpected;
}

async function run() {
  $("go").disabled = $("remove").disabled = true;
  lines.length = 0;
  $("verdict").hidden = $("report").hidden = true;
  for (const id of ["right", "wrong"]) {
    $(id).classList.remove("good", "bad");
    $(id).querySelector(".result").textContent = "Waiting";
    $(id).querySelector("dl").replaceChildren();
  }
  const bar = $("bar"), now = (text) => { $("now").textContent = text; };
  const pc = await memory();
  lines.push(await browserName(), `PC memory: ${pc ? `${gb(pc.total)}, ${gb(pc.free)} free at the start` : "not measured"}`);

  bar.hidden = false; bar.value = 0;
  now("Unpacking the library…");
  const began = performance.now();
  const library = await work("library", (it) => { if (it.type === "library") { bar.value = it.done; now(`Unpacking the library… ${Math.round(it.done * 100)}%`); } });
  lines.push(`library: ${library.type === "ready" ? `ready in ${seconds(performance.now() - began)}` : `failed, ${library.message}`}`);
  let fine = library.type === "ready";
  if (fine) {
    bar.removeAttribute("value");
    const before = await memory();
    for (const [id, accept, text] of [["right", true, "Checking the right program…"], ["wrong", false, "Checking the one with the mistake…"]]) {
      $(id).querySelector(".result").textContent = "Checking…";
      const start = performance.now(), clock = setInterval(() => now(`${text} ${Math.round((performance.now() - start) / 1000)} s`), 500);
      now(text);
      const end = await work(id);
      clearInterval(clock);
      fine = show(id, accept, end, before) && fine;
    }
  }
  bar.hidden = true;
  now("");
  const verdict = $("verdict");
  verdict.hidden = false;
  verdict.className = `card ${fine ? "good" : "bad"}`;
  verdict.textContent = fine ? "✓ Proof checking works on this PC" : library.type === "ready" ? "✗ Something isn't right on this PC" : "✗ The library could not be unpacked";
  verdict.append(Object.assign(document.createElement("small"), { textContent: fine
    ? "The right program was accepted, and the one with the mistake was refused."
    : library.type === "ready" ? "Please send me the lines at the bottom." : `${library.message}. There may be too little disk space. Please send me the lines at the bottom.` }));
  $("lines").textContent = lines.join("\n");
  $("report").hidden = false;
  $("go").textContent = "Check again";
  $("go").disabled = $("remove").disabled = false;
}

$("go").onclick = run;
$("copy").onclick = async () => {
  await navigator.clipboard.writeText($("lines").textContent);
  $("copy").textContent = "Copied";
  setTimeout(() => { $("copy").textContent = "Copy"; }, 2000);
};
$("remove").onclick = async () => {
  const root = await navigator.storage.getDirectory();
  for await (const name of root.keys()) await root.removeEntry(name, { recursive: true });
  $("now").textContent = "The library is removed from this browser.";
};

const missing = await lacks();
if (missing.length) {
  $("old").hidden = false;
  $("old").textContent = `This browser can't check proofs. It lacks ${missing.join(", ")}. Update Chrome or Edge to version 137 or later, then open this page again.`;
} else {
  $("go").disabled = false;
}
