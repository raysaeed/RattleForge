// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// One antt run in its own Web Worker, so a crash or a long check never touches the page.
// The page sends { module, job: { args, files, env } }; the worker answers with runAntt's result.

import { runAntt } from "./run-antt.mjs";

self.onmessage = async ({ data }) => {
  const { module, job } = data;
  try {
    const result = await runAntt({ module, args: job.args, files: job.files, env: job.env || [] });
    self.postMessage(result);
  } catch (e) {
    self.postMessage({
      exitCode: null,
      stdout: "",
      stderr: "",
      crash: "worker-setup-failed",
      crashText: String((e && (e.stack || e.message)) || e).slice(0, 2000),
      ms: 0,
      memoryBytes: 0,
    });
  }
};
