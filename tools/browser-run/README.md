# Compile and run Rattle in the browser

`rattle.mjs` takes a program's source and gives back its errors, or what it printed. Everything happens in WebAssembly in the page's own workers: no server and no native tool. **It does not check proofs or contracts**, so nothing it says means that a program is proved.

```
source -> rattle-frontend.wasm (`rattle mir`) -> rattle-wasm.wasm (MIR to a module) -> the program, in a worker that can be stopped
```

| File | What it is |
|---|---|
| `rattle.mjs` | `loadRattle()` once, then `run(source, options)`. The comments there give each option and field |
| `compile-worker.mjs` | One compilation, in a worker |
| `build.sh`, `pack.mjs` | Make `dist/`, what a page downloads. rattle-wasm is compiled to WebAssembly by itself, and the result has to compile itself to the same bytes again |
| `test.mjs` | 67 programs in Node, compared with native: module bytes, output, messages, exit code, errors |
| `sweep.mjs` | Upstream's one-file test programs, compiled only: the module or the errors, compared with native |
| `page-test.html`, `page-test.mjs` | `test.mjs`'s programs in a browser. Run with headless Chromium 158 from the npm package `@sparticuz/chromium` 158.0.1 |
| `native.mjs`, `check.mjs`, `cases.mjs`, `programs/` | The native answers, the comparison and the programs |
| `node-worker.mjs` | Lets the same workers run in Node |

```
export RATTLE=path/to/rattle                       # built from upstream 3237c149
FRONTEND=path/to/rattle-frontend.wasm.gz tools/browser-run/build.sh work
node tools/browser-run/test.mjs work
node tools/browser-run/sweep.mjs work 1/3          # and 2/3 and 3/3, at the same time
CHROME=path/to/chrome node tools/browser-run/page-test.mjs work
```

A page has to be cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`), since threads and input need shared memory.

## Programs without `#![dialect(Rust)]`

In the Rust dialect, an index out of range or an overflow panics. Without that line at the top, Rattle leaves such mistakes to the proofs and checks nothing while the program runs, natively too. Proofs are not checked here, so the program just carries on with wrong values. `result.guarded` is false for such a program, and a page should say so.

## What does not run as it does natively

- **Deep recursion.** The engine's stack is about 1 MB where Linux gives 8. A small function can call itself about 2,800 times in Chromium 158, and more than 50,000 natively. The user is told that the stack ran out.
- **Functions written in C.** The program compiles, with a warning, and stops with a clear message if it calls one.
- **The network.** Calls fail with an error that the program sees.
- **More than 4 GB of memory.** The program stops as it does natively when memory runs out.
- **Files** exist only while the program runs, and start out empty.
- **Input** is given whole before the program starts.
- Programs of several files or crates are not supported yet.
- What `../rattle-wasm/README.md` marks as "trap".
