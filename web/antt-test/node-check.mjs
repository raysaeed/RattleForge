// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// The browser test, run in Node instead (Node uses V8, Chrome's engine). Each test runs in a
// fresh worker thread, as each runs in a fresh Web Worker in the page.
//
//   node --experimental-wasm-exnref node-check.mjs PATH/TO/antt.wasm [--deep 100,1000,...] [--stack 512K] [--engine-stack-mb 1]
//
// (Node 24 and later need no flag.) Prints one JSON line per test.

import { readFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { runAntt, deepFiles, matchesNative } from "./run-antt.mjs";

const here = fileURLToPath(import.meta.url);
const ENV = ["ANTT_WASM_MEMORY=1G"];
const stackAt = process.argv.indexOf("--stack");
if (stackAt > 0) ENV.push(`ANTT_WASM_STACK=${process.argv[stackAt + 1]}`);
const engineStackAt = process.argv.indexOf("--engine-stack-mb");
const engineStackMb = engineStackAt > 0 ? Number(process.argv[engineStackAt + 1]) : null;

if (!isMainThread) {
  const { wasmPath, job, env } = workerData;
  const module = await WebAssembly.compile(readFileSync(wasmPath));
  const result = await runAntt({ module, args: job.args, files: job.files, env });
  parentPort.postMessage(result);
} else {
  const wasmPath = process.argv[2];
  const deepAt = process.argv.indexOf("--deep");
  const ladder = deepAt > 0 ? process.argv[deepAt + 1].split(",").map(Number) : [100, 250, 500, 1000, 2000, 5000];
  const spec = JSON.parse(readFileSync(new URL("./tests.json", import.meta.url), "utf8"));
  const jobs = spec.tests.map((t) => ({ name: t.name, args: t.args, files: spec.files, expected: t.expected }));
  for (const n of ladder) {
    jobs.push({ name: `deep${n}`, args: ["check", "-j", "1", "--no-cache", `/deep${n}/Lib.antt`], files: deepFiles(n) });
  }
  const resourceLimits =
    engineStackMb != null && Number.isFinite(engineStackMb) && engineStackMb > 0
      ? { stackSizeMb: engineStackMb }
      : undefined;
  for (const job of jobs) {
    const result = await new Promise((resolve) => {
      const w = new Worker(here, { workerData: { wasmPath, job, env: ENV }, resourceLimits });
      w.once("message", resolve);
      w.once("error", (e) => resolve({ crash: "worker-error", crashText: String(e && (e.stack || e)) }));
    });
    const line = { name: job.name, exitCode: result.exitCode, crash: result.crash, ms: result.ms, memoryMiB: result.memoryBytes && Math.round(result.memoryBytes / 2 ** 20) };
    if (job.expected) {
      line.matchesNative = matchesNative(result, job.expected);
    } else {
      line.out = (result.stdout + result.stderr).slice(0, 300);
    }
    if (result.crash) line.crashText = result.crashText.slice(0, 300);
    console.log(JSON.stringify(line));
  }
}
