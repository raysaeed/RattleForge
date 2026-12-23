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
| `page.mjs`, `page-worker.mjs` | What a page calls to prove a program. `../../web/app` does |
| `licenses/` | Those of the packages in `antt.wasm`, and of Rust's standard library |
| `programs/` | A small program with contracts, and three wrong versions of it |

```sh
RATTLE=path/to/rattle tools/prover-wasm/build.sh work
tools/prover-wasm/layout.py rattle lay tests/programs/hello $PWD/tools/prover-wasm/programs/split
# the logic and the library, once for each antt.wasm: LIBRARY_TIME and 9 to 10 GB, with a deep stack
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

- **Deep checks:** `build-antt.sh` now gives `antt.wasm` the 1 GiB stack that the library's own proofs need, and with `--segment 600K` a check goes on with a fresh call stack when it nests deep (REPORT-c1.md, section 7). The table is from the build before that. With the new one, `half` is accepted and `half_wrong_code` refused in Chromium; the others are **not run** with it. A page needs no new build for what it does now.

## What an accepted program means, and what is missing

- `theorem` accepts a program if AnTT accepts every contract and proof in it. Functions marked `#[unconfined]` prove nothing, as natively. `typing` is an extra check that Bazel does for libraries only and leaves to the verdict for programs.
- **There is no final verdict.** Upstream's `verdict` step links the program with the theorems of all that it uses and the proof of its x86-64 code. None of that is here, so a page must not say "verified" of a whole program.
- **The library's own proofs aren't checked here.** Its contracts were checked as statements. That its code keeps them is for its seven `theorem` steps and `typing` steps, which didn't run in WebAssembly for this.
- A page trusts the ready-made library results that it downloads. AnTT checks their build and checksum, not their proofs again.
- A program needs a `proofs/` folder with a default tactic, as natively; the examples have one.
- **Not run:** Windows, Chrome and Edge themselves, and `build.sh` from start to finish. Its parts were run one by one.
- **To download:** the three modules are 6.3, 18.4 and 0.01 MB with gzip. The library results that a program needs are 1.14 GB, and 132 MB with zstd (level 9). `pack.mjs` gets all of it, modules included, to 139 MB.
