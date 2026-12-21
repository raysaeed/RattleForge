# AnTT browser test (RattleForge step 2)

A small page that runs `antt.wasm`, the AnTT proof checker, inside Web Workers in your browser, and reports:

- whether 5 proof checks give exactly the same answer and output as AnTT on Linux,
- how deep a nested term can get before the browser's own call stack runs out, and whether AnTT stops cleanly first,
- how much WebAssembly memory each run reserved.

Nothing is uploaded: the page only loads files from this folder.

## Run it on Windows (Chrome or Edge)

1. On GitHub, open `raysaeed/RattleForge`, switch to the branch `antt-wasm-step2`, then **Code → Download ZIP**. Unzip it.
2. Open the unzipped folder, then `web\antt-test`.
3. Click the address bar of that File Explorer window, type `powershell`, and press Enter. A PowerShell window opens in that folder.
4. Paste this and press Enter (it serves the folder at `http://localhost:8765/`, on your computer only):

   ```
   powershell -ExecutionPolicy Bypass -File serve.ps1
   ```

5. Open **http://localhost:8765/** in Chrome. Leave the two settings as they are and click **Run all tests**. It takes a minute or two. To watch real memory use, press Shift+Esc for Chrome's Task Manager.
6. When it says Done, click **Copy results** and paste the text back to Claude.
7. Press Ctrl+C in the PowerShell window to stop the server.

Chrome or Edge 137 or later is needed (for WebAssembly exception handling). Safari was not available for this test; it needs Safari 18.4 or later.

## Files

| File | What it is |
|---|---|
| `index.html` | The page |
| `worker.mjs` | Runs one antt check in a Web Worker |
| `run-antt.mjs` | Sets up the in-memory files and WASI, runs antt, captures output (shared with the Node check) |
| `tests.json` | The 5 fixtures and the output native Linux antt gave for them |
| `antt.wasm.gz` | The release build of antt for `wasm32-wasip1`, stamped with its build id |
| `vendor/browser_wasi_shim/` | WASI for the browser, [@bjorn3/browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim) 0.4.2, MIT OR Apache-2.0 |
| `node-check.mjs` | The same tests in Node, which uses Chrome's engine (V8) |
| `serve.ps1` | A local web server that needs only Windows PowerShell |

To run the Node version (optionally imitating Chrome's ~1 MB worker stack): `node --experimental-wasm-exnref node-check.mjs antt.wasm --stack 640K --engine-stack-mb 1` (unzip `antt.wasm.gz` first; Node 24 and later need no flag).
