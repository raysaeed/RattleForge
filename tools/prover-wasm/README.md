# Proofs from source, in WebAssembly only

These scripts run the compiler's prover in a page. It takes a program's source, specs and proofs, makes the proof tasks from them, and has AnTT check them, with no server and no native tool.

```
source, specs, proofs -> compiler.wasm -> glue.wasm -> antt.wasm -> accepted, or the open goals
                         32-bit memory                 64-bit memory
```

- **`compiler.wasm`** is upstream's own front end and prover, compiled by `rattle mir` and `../rattle-wasm`. Its sources are unchanged but for `main.rt`, which has only the steps that prove and stays on one thread, and `verdict.rt`, the final verdict without the executable that upstream makes after it.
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
| `step.mjs` | One step |
| `long-results.mjs` | Keeps the library's largest results out of the compiler's 4 GiB |
| `test-verdict.mjs` | What the final verdict accepts, and what it refuses |
| `pack.mjs` | Packs the modules, the logic and the checked library for a page, in pieces under 25 MB |
| `page.mjs`, `page-worker.mjs` | What a page calls to prove a program. `../../web/app` does. The download goes on where it broke off. If `prover.json` has `cut`, each piece `NAME.zst` comes as files `NAME.0.zst`, `NAME.1.zst` and so on, of that many bytes |
| `licenses/` | Those of the packages in `antt.wasm`, and of Rust's standard library |
| `programs/` | A small program with contracts, and three wrong versions of it |

```sh
RATTLE=path/to/rattle tools/prover-wasm/build.sh work
tools/prover-wasm/layout.py rattle lay tests/programs/hello $PWD/tools/prover-wasm/programs/split
# the logic and the library, once for each antt.wasm: some 2 hours one by one on 4 cores, and up to 15 GB of memory with swap, with a deep stack
ulimit -s 2000000
for step in $(node -p "JSON.parse(fs.readFileSync('lay/steps.json')).map((it) => it.name).filter((it) => !/^(hello|split)\\./.test(it)).join(' ')"); do
  node --stack-size=1900000 tools/prover-wasm/prove.mjs --work work --layout lay --made made --step $step --memory 8100M --stack 1024M
done
# a program on top of it, in Chromium
node tools/prover-wasm/prove.mjs --work work --layout lay --made made --mode chrome --chrome /path/to/chrome \
  --step split.theorem --step split.typing --step split.verdict --memory 1500M --stack 64M --segment 600K
```

For a page, `page.mjs` needs `zstddec` 0.3.4 from npm beside it, as `zstddec.mjs`; `web/app/scripts/engine.mjs` puts it there.

```sh
node tools/prover-wasm/pack.mjs --work work --layout lay --made made --program split --out dist
```

**A foreign function's contract is an axiom.** `theorem` accepts a program that relies on an `extern` block and says nothing of it, since upstream leaves that to the verdict. Whoever calls `page.mjs` has to look for one.

## Results, 22 December 2026

In Chromium 158 on Linux, 4 cores and 16 GB, with a stack of about 1 MB as in any page. "Memory" is all of Chromium's processes, summed, so shared pages count more than once. Other builds ran at the same time for some rows, so the times are upper bounds.

This table is from the build of that day, which had no final verdict.

| Program | `theorem`: contracts and proofs | `typing` |
|---|---|---|
| `programs/half`, without the standard library | accepted, 8.2 s | accepted, 5.5 s |
| `tests/programs/hello` | accepted, 14.6 s | accepted, 2.8 s |
| `programs/split` | accepted, 13.1 s | accepted, 2.6 s |
| `tests/programs/cat` | accepted, 11.9 s | accepted, 2.7 s |
| `tests/programs/counter` | accepted, 14.7 s | accepted, 2.9 s |
| `shape`, a library, after its `contracts` (10.3 s) | accepted, 12.1 s | accepted, 2.6 s |
| `shapes-app`, on top of it | accepted, 11.8 s | accepted, 3.2 s |
| `vec`, a library, after its `contracts` (9.1 s) | accepted, 11.6 s | accepted, 3.1 s |
| `vec-app`, on top of it | accepted, 12.3 s | accepted, 4.1 s |
| `half_wrong_code`, `split_wrong_code`, `split_wrong_promise`, `split_wrong_proof` | **refused**, 11 to 21 s | not run |

- **Memory:** 1.9 GB for `half`, 2.2 to 3.5 GB for the others.
- **The same proof tasks as natively.** Every check of the table was recorded natively and in WebAssembly, and `compare.mjs` finds the same operations and bytes in all of them. The refusals have the same words too. (In WebAssembly the recordings are from Node with a stack of 1 MB, and for `half` from Chromium.)
- **The library** (the logic, and the contracts of the seven crates) was checked by this `antt.wasm` in Node with a deep stack: some 22 minutes, up to 8.7 GB. A page can't do that, so it has to be made ahead of time.
- **Library results of another build are refused**, tried with `std`'s results from the native AnTT ("another build of antt wrote it"). So are results with one bit flipped, tried in `std` and in `core` ("an interface is damaged").

## The final verdict, 23 December 2026

The same machine, with the call stack of a page (1 MB, and a fresh one after each 600K). Each program is proved from its source first.

| Program | `verdict` in Node | |
|---|---|---|
| `programs/half` | 13.5 s | verified, no axiom |
| `tests/programs/cat` | 20.7 s | verified, no axiom |
| `tests/programs/counter` | 23.4 s | verified, no axiom |
| `programs/split` | 31.2 s, and 23 to 27 s in Chromium | verified, no axiom |
| `tests/programs/hello` | 33.3 s | verified, no axiom |

- **Refused** (`test-verdict.mjs`): another program's theorem in place of its own, `std`'s in place of `core`'s, none for `std`, and one bit changed at six places in the program's, `std`'s and `core`'s theorems.
- **The library's own proofs** were checked by this `antt.wasm` in Node: `core` in 46 minutes and `std` in 42, side by side and with swap, the other five in 9 minutes together. AnTT's memory grew to 14.7 GB of the 16 GB that 64-bit memories can have. `long-results.mjs` is for these two: AnTT's results have 870 MB, and the compiler's copies of them didn't fit in its 4 GiB.
- **Memory:** up to 2.4 GB for all of Chromium.
- **To download:** 290 MB in 93 pieces, of which the first 38, 141 MB, are for a program's own proofs. Unpacked, 3.10 GB and 1.28 GB.

## What an accepted program means, and what is missing

- `theorem` accepts a program if AnTT accepts every contract and proof in it. Functions marked `#[unconfined]` prove nothing, as natively. `typing` is an extra check that Bazel does for libraries only and leaves to the verdict for programs.
- `verdict` accepts a program if AnTT accepts upstream's own statement `IsVerified` of it, made from the program's theorem and those of the library that it uses. It writes `verified`, and any axiom that the proof rests on, and `page.mjs` takes only a bare `verified`.
- **The machine code isn't covered.** Upstream's `verdict` also links the program with the proof of its x86-64 code and writes the executable. This build has no such code to prove, and the WebAssembly that a page runs comes from `../rattle-wasm`, which has no proof.
- A page trusts the ready-made library results that it downloads. AnTT checks their build and checksum, not their proofs again.
- A program needs a `proofs/` folder with a default tactic, as natively; the examples have one.
- **Not run:** Windows, Chrome and Edge themselves, and `build.sh` from start to finish. Its parts were run one by one.
