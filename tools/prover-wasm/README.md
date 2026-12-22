# Proofs from source, in WebAssembly only

These scripts run the compiler's prover in a page. It takes a program's source, specs and proofs, makes the proof tasks from them, and has AnTT check them, with no server and no native tool.

```
source, specs, proofs -> compiler.wasm -> glue.wasm -> antt.wasm -> accepted, or the open goals
                         32-bit memory                 64-bit memory
```

- **`compiler.wasm`** is upstream's own front end and prover, compiled by `rattle mir` and `../rattle-wasm`. Its sources are unchanged but for `main.rt`, which has only the steps that prove and stays on one thread.
- **`antt.wasm`** is AnTT with the C functions that `rattle shims` writes, those that the native compiler calls too. It is built like `../wasm64`.
- **`glue.wasm`** has a wrapper for each of those functions, which copies text and handles from one memory to the other. `glue.mjs` writes it from the shims, so a shim of a kind that it doesn't know stops the build.

PLAN.md planned about 12 large calls between the two halves, since 141 small ones between JavaScript and WebAssembly seemed too slow and too fragile. Here the calls go from WebAssembly to WebAssembly, so they need neither JavaScript nor a change to the compiler.

| File | What it does |
|---|---|
| `build.sh WORK` | Makes the three modules |
| `layout.py TREE OUT [PACKAGE...]` | Lays out the logic, the standard library and some programs, with the list of steps that Bazel would run |
| `prove.mjs` | Runs steps of that list with the modules, in Node 24 or in Chromium |
| `native.py RATTLE LAYOUT EMIT` | Runs the same list with the native compiler, and records each proof task |
| `compare.mjs` | Compares the recorded tasks of both, byte for byte |
| `step.mjs` | One step: what a page would call |
| `programs/` | A small program with contracts, and three wrong versions of it |

```sh
RATTLE=path/to/rattle tools/prover-wasm/build.sh work
tools/prover-wasm/layout.py rattle lay tests/programs/hello $PWD/tools/prover-wasm/programs/split
# the logic and the library, once for each antt.wasm: some 25 minutes and 8 GB, with a deep stack
ulimit -s 2000000
node --stack-size=1900000 tools/prover-wasm/prove.mjs --work work --layout lay --made made
# a program on top of it, in Chromium
node tools/prover-wasm/prove.mjs --work work --layout lay --made made --mode chrome --chrome /path/to/chrome \
  --step split.theorem --step split.typing --memory 1500M
```
