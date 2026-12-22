#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// test.mjs PAGE_FOLDER CHROME [SHOTS_FOLDER]: presses the button in a real browser. Serves the page as windows/serve.ps1 does,
// memory included (from /proc, so on Linux only). Needs Python's playwright.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";

const [, , page, chrome, shots = ""] = process.argv;
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".txt": "text/plain" };

function memory() {
  let browser = 0;
  for (const pid of fs.readdirSync("/proc").filter((it) => /^\d+$/.test(it))) {
    try {
      if (!fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").startsWith(chrome)) continue;
      browser += 1024 * +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))[1];
    } catch {}
  }
  const of = (name) => 1024 * +new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(fs.readFileSync("/proc/meminfo", "utf8"))[1];
  return JSON.stringify({ browser, total: of("MemTotal"), free: of("MemAvailable") });
}

const server = http.createServer((req, res) => {
  const name = decodeURIComponent(req.url.split("?")[0]).slice(1) || "index.html";
  if (name === "memory") { res.writeHead(200, { "content-type": "application/json" }); return res.end(memory()); }
  let file = path.join(page, name);
  const headers = { "content-type": types[path.extname(name)] ?? "application/octet-stream", "cache-control": "no-cache" };
  if (fs.existsSync(`${file}.zst`)) { file += ".zst"; headers["content-encoding"] = "zstd"; }
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { ...headers, "content-length": fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const script = `
import sys, tempfile
from playwright.sync_api import sync_playwright
url, exe, shots = sys.argv[1:4]
with sync_playwright() as p, tempfile.TemporaryDirectory() as profile:
    c = p.chromium.launch_persistent_context(profile, executable_path=exe, headless=True, args=["--no-sandbox"], viewport={"width": 900, "height": 1250})
    page = c.new_page()
    page.set_default_timeout(0)
    page.on("pageerror", lambda e: print("page error:", e))
    page.on("console", lambda m: m.type == "error" and print("console:", m.text))
    page.goto(url)
    page.wait_for_selector("#go:not([disabled])")
    if shots: page.screenshot(path=shots + "/1-start.png")
    good = True
    for turn in range(2):
        page.click("#go")
        page.wait_for_selector("#report:not([hidden])")
        print(page.inner_text("#lines"))
        good = good and "good" in page.get_attribute("#verdict", "class")
    if shots:
        page.click("#wrong summary")
        page.screenshot(path=shots + "/2-end.png", full_page=True)
    page.click("#remove")
    page.wait_for_function("document.getElementById('now').textContent.includes('removed')")
    print("PASS" if good else "FAIL")
    c.close()
    sys.exit(0 if good else 1)
`;
const child = spawn("python3", ["-c", script, `http://127.0.0.1:${server.address().port}/`, chrome, shots], { stdio: "inherit" });
process.exitCode = await new Promise((done) => child.on("close", done));
server.close();
