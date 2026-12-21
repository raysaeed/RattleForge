# RattleForge Step 2 Report: can AnTT really run in a browser?

- **Branch:** `antt-wasm-step2`, from `antt-wasm` (`6a902a80a`, Neon's step 1). Base: `anthropics/rattle` `3237c1496`.
- **Done by:** Claude, 2026-12-21, on a 4-vCPU / 15 GiB x86-64 Linux cloud machine with no desktop browser.
- **Toolchain:** `nightly-2026-08-15` (`rustc 1.99.0-nightly (d453bdd8f 2026-08-14)`), pinned by `antt/rust-toolchain.toml`.
- **Runtimes:** Wasmtime 51.0.2, built from crates.io with `cargo install wasmtime-cli --version 51.0.2 --locked`; Node 22.24.0 (V8 12.4.254.21), run with `--experimental-wasm-exnref`, as a stand-in for Chrome's engine.
- **Tags:** **[CONFIRMED]** = measured or read here. **[GUESS]** = estimate, not measured.

Common wasm build command (as in step 1):

```bash
cd antt
RUSTFLAGS="-Cpanic=unwind -Ctarget-feature=+exception-handling -Cllvm-args=-wasm-use-legacy-eh=false -Clink-arg=-zstack-size=16777216" \
  cargo build [--release] -p antt --target wasm32-wasip1 -Zbuild-std=std,panic_unwind
python3 tools/wasm-build-id/stamp.py target/wasm32-wasip1/release/antt.wasm   # new in step 2, always the last step
```

---

## Summary

| Step | Result |
|---|---|
| 1. Re-run step 1 checks | **[CONFIRMED]** 5 of 5 Wasmtime proof checks match native byte for byte (exit code, stdout, stderr), on the debug and the release build. Native suite: **927 passed, 0 failed, 1 ignored**. |
| 2. Release build | **[CONFIRMED]** `antt.wasm` release: **52.16 MiB** (54,690,076 bytes); **16.59 MiB gzip -9**. Without the `name` section 46.8 MiB / 15.8 MiB gzip. wasm-opt not run (see §2). |
| 3. Deterministic stamp, pre-checked library | **[CONFIRMED]** Fixed. A library checked once by `antt.wasm` loads from the cache in a new process: 0.23 s instead of 13.9 s. A second Rattle library checked against it took 62 of its 80 dependency modules from the cache. |
| 4. Growable term storage (issue 1) | **[CONFIRMED]** Fixed, as far as WebAssembly allows. Rattle's separation-logic library (`logic/sep`, 776 modules, 15,270 declarations) now passes on wasm under a 2 GiB cap with output identical to native; step 1's build left **1,398 declarations unchecked** there ("term arena is full"). |
| 5. Real Rattle "hello" | **Blocked here, and not only here**: a hello proof is made inside the Rattle compiler, which only runs on x86-64 Linux and has no way to hand its proof obligations to a standalone `antt`. Instead I checked Rattle's own proof libraries on wasm (§5). |
| 6. Browser test (issue 2) | **[CONFIRMED in real headless Chrome 158 & Node V8]** All 5 checks match native byte-for-byte. After lowering `ANTT_WASM_STACK` down to 64 KiB (with proportional margin + scaled wasm kernel/evaluator cushions), default **`ANTT_WASM_STACK=640K`** passes `100`–`250` and stops cleanly (`ResourceLimit`, exit 3) at `500`, `1000`, `2000`, `5000` in real headless Chrome 158 with **zero crashes**, while passing `logic/sep` (15,270 decls) and `logic/semantics/integers` (3,651 decls) 100%. Safari not tested (not available). |

**Verdict: GO for AnTT itself in the browser**, with two conditions and one large open question (§7).

---

## 1. Step 1 checks, re-run

### 1.1 Wasmtime vs native, 5 fixtures **[CONFIRMED]**

Native: `antt/target/debug/antt` (dev profile, opt-level 1). Wasm: `wasmtime run --dir=. -W max-wasm-stack=16777216 antt.wasm ARGS`. Script: compares exit code, stdout and stderr byte for byte.

| Test (args) | Native exit / RSS | Wasm debug (this branch) | Wasm release (this branch) | Same? |
|---|---|---|---|---|
| `check -j 1 --no-cache fixtures/accept/cubical/AbsurdFaces.core.antt` | 0 / 15 MiB | 0, 0.82 s | 0, 0.51 s | yes |
| `check … fixtures/surface/accept/hits/AccumulatorBeneathPendingCube.antt` | 0 / 43 MiB | 0, 1.00 s | 0, 0.58 s | yes |
| `nf … AccumulatorBeneathPendingCube.antt probe` | 0 / 45 MiB | 0, 1.19 s | 0, 0.58 s | yes |
| `check … fixtures/reject/core/AClosedCallIsNoStuckTerm.core.antt` | 1 / 25 MiB | 1, 1.02 s | 1, 0.51 s | yes |
| `check … --step-limit 10 AccumulatorBeneathPendingCube.antt` | 3 / 47 MiB | 3, 1.07 s | 3, 0.67 s | yes |

Wasmtime's own peak RSS is about 715 MiB with the debug module and 476 MiB with the release module, for every test, including `--help` (which needs under 32 MiB of guest memory). So that figure is Wasmtime handling a 50–100 MiB module, not AnTT. First run of a new module compiles it: 31 s (debug) and 33 s (release) of wall time here; later runs use Wasmtime's cache.

### 1.2 Native test suite **[CONFIRMED]**

Same three commands as step 1, run after all step 2 changes (every change is wasm-only, so native code is unchanged):

| Command | Result |
|---|---|
| `cargo test -j 2 --workspace --lib --exclude antt-elab` | 792 passed, 0 failed, 1 ignored (23 test binaries) |
| `cargo test -j 2 -p antt-judge -p antt-proved -p antt-values --tests` | 147 passed, 0 failed (115 integration + 32 lib tests already counted above) |
| `cargo test -j 2 -p antt --test front_page --test small_texts` | 20 passed, 0 failed |
| **Total, as step 1 counts it** | **927 passed, 0 failed, 1 ignored** |

Not run, as in step 1: `antt-elab`'s own unit tests, the other `crates/antt/tests/*`, `devloop.sh` and Miri.

---

## 2. Release build **[CONFIRMED]**

`cargo build --release` (workspace profile: `lto = "fat"`, `codegen-units = 1`, `opt-level = 3`, `overflow-checks = true`), 14–16 minutes here.

| | Bytes | MiB |
|---|---|---|
| Debug build (step 1) | 112,070,541 | 106.88 |
| Release, whole file | 54,690,076 | 52.16 |
| — code section | | 45.40 |
| — data section | | 1.35 |
| — `name` section (function names for backtraces) | | 5.36 |
| Release without `name` | 49,073,515 | 46.80 |
| Release, `gzip -9` | 17,392,760 | 16.59 |
| Release without `name`, `gzip -9` | 16,552,817 | 15.79 |

- The test page ships the gzip of the full release file (`web/antt-test/antt.wasm.gz`) and unpacks it with the browser's `DecompressionStream`. The names are kept on purpose, so a crash in the browser says which function it was in.
- **Not done:** `wasm-opt`. It wasn't installed, and the npm build of Binaryen (`binaryen` 132.0.0 on npm) runs as JavaScript, which I judged too slow for a 52 MiB module on this machine. **[GUESS]** `wasm-opt -Oz` and `opt-level = "s"` together could cut the code by a third or more; both should be measured, and checked for speed loss, before launch.
- **[GUESS]** Brotli at the web server would be some 15–25% smaller than gzip. Not measured (no brotli tool here).

---

## 3. Deterministic build stamp: the pre-checked library now loads on wasm

### What was wrong **[CONFIRMED]**

AnTT's cache only trusts files written by the very same build: `src-<source hash>.bid-<linker build id>`, where the build id is read from the running ELF file through `/proc/self/exe` (`antt-elab/src/artifact.rs`, `build_stamp`). A wasm module has neither, so every run was `unidentified-0-<nanoseconds>` and used no cache.

### The fix (commit `7b3a3b73e`, tool fixed in `ca5922da8`)

- `antt.wasm` now carries a slot in its data: the mark `antt-wasm-build-id:v1:` and 64 ASCII zeros (a static of atomics, so the compiler can't fold the zeros into the code).
- `antt/tools/wasm-build-id/stamp.py FILE.wasm` takes the SHA-256 of the whole file with the slot zeroed and writes it into the slot. `--check` verifies it. Like the linker's build id, it is a hash of the file that runs: copies share it, and any change to code or data changes it.
- On wasm, antt reads the slot; zeros mean "not stamped": no cache, with a clear message, exactly as before. Linux is untouched.

### Why not load the cache written by native Linux antt

The task asked for "the pre-checked standard library built on Linux". Native antt and antt.wasm are different builds, so antt correctly refuses each other's cache, and I kept it that way: accepting another build's results would mean trusting work this checker never did. Instead the library is pre-checked **on Linux by the same `antt.wasm`, run under Wasmtime**, and the browser then loads those files. Same build id, full trust chain kept.

### Proof it works **[CONFIRMED]**

Release build `d752d832…` (the one on the test page), Wasmtime, 2 GiB cap, `ANTT_WASM_MEMORY=1G`, cache folder preopened as `/cache`:

```text
$ wasmtime run … --env ANTT_CACHE_DIR=/cache final.wasm check -j 1 /w/rattle/logic/semantics/machine
  9 libraries checked together: 216 module(s), 4994 declaration(s) admitted, 0 not, in 13.33 s   (wall 13.9 s)
$ … final.wasm check -j 1 /w/rattle/logic/assertions
  library `RattleAssertions`: 8 module(s), 50 declaration(s) admitted, 0 not, with 80 module(s) of its
  dependencies (18 elaborated and 62 loaded from the cache (elaboration taken from it)) …   (wall 11.2 s)
$ … final.wasm check -j 1 /w/rattle/logic/assertions      # again
  12 libraries checked together: 442 module(s), 9929 declaration(s) admitted, 0 not, in 0.23 s   (wall 0.72 s)
```

The debug build showed the same, plus three negative checks **[CONFIRMED]**:

| Case | Result |
|---|---|
| Cache written by native Linux antt, given to antt.wasm | Ignored; everything checked again (16.5 s), as intended |
| antt.wasm cache copied to a new folder (as a website would ship it) | Used: 0.27 s |
| Unstamped antt.wasm | `antt cannot tell which build it is: this WebAssembly module was not stamped … So it runs without the cache … Verdicts are unaffected.` |
| Rattle's `logic/semantics/integers` checked by native vs antt.wasm | Same output, apart from timings |

Note: files loaded from the cache are admitted "on trust" (antt says so in its output). In a playground that means visitors trust the pre-checked library files that the site serves, built by the published `antt.wasm`. That is the normal trade for a pre-checked library, but it should be stated on the site.

---

## 4. Growable term storage (issue 1)

### What was wrong **[CONFIRMED]**

Two things, one of which step 1 did not know about:

1. **Every reserved byte was really used.** Step 1 replaced `mmap` with `alloc_zeroed`. On `wasm32-wasip1` that is wasi-libc's `calloc`, which writes zeros over the whole block. A probe program here: `alloc_zeroed(1 GiB)` with nothing touched made Wasmtime's resident memory **1,066 MiB**; `memory.grow` by 1 GiB with nothing touched, **28 MiB**; touching 256 MiB of it, **280 MiB**. So pages from `memory.grow` are backed only when touched, like `mmap`, and calloc's are not.
2. **The term tables could never grow.** On Linux, `Words` (the kernel's and the evaluator's term storage) start small at an address with room behind them and map more there on need. On wasm that second mapping is impossible, and step 1's `Words` started at a quarter of their ceiling (judge: 2²³ of 2²⁵ words) and stayed there. A big library then stopped with "term arena is full" (a safe stop, never a wrong answer).

WebAssembly has no way to reserve address space without allocating it, so a region can't grow in place once other memory sits behind it. That part is impossible, and the fix works around it.

### The fix (commit `66c59bd17`)

- New `antt-appendvec/src/wasm_pages.rs`, included into antt-appendvec, antt-values and antt-judge on wasm32 only. Regions of 1 MiB or more come straight from `memory.grow`, so they are backed only when touched. Given-back regions are kept and reused, zeroed, for a request of the same size (linear memory never shrinks).
- `Words` on wasm take their whole ceiling at once, the same path Linux takes where address space is free. With lazy pages this costs address space, not memory.
- The planning budget is `ANTT_WASM_MEMORY` (e.g. `1G`), default 512 MiB as in step 1. Tables are sized from it as Linux sizes them from `ulimit -v`.

### Results **[CONFIRMED]**

Rattle's separation-logic library, `rattle/logic/sep` with all its dependencies, `--no-cache`, Wasmtime with `-W max-memory-size=2147483648` (2 GiB cap):

| Build | Budget | Result | Time |
|---|---|---|---|
| Native (dev profile) | — | 15,270 admitted, 0 not; peak RSS 291 MiB | 29.7 s |
| Step 1 wasm (debug) | 512 MiB fixed | 13,872 admitted, **1,398 not**: "the session's term arena is full" | 57.7 s |
| Step 2 wasm (debug) | 512 MiB | same 1,398 not (the arena is still sized from 512 MiB) | 56.0 s |
| Step 2 wasm (debug) | **1G** | **15,270 admitted, 0 not; output identical to native** | 61.0 s |
| Step 2 wasm (release) | **1G** | **15,270 admitted, 0 not; output identical to native** | **38.4 s** |
| Step 2 wasm (debug) | 2G, cap 2 GiB | **crash**: "memory allocation of 163840 bytes failed", abort | 2 s |

So the budget must leave room under the real memory cap: a budget of half the cap works; a budget equal to the cap leaves the ordinary allocator nothing, and Rust aborts on that (a crash, no verdict). The test page uses `1G`.

Also measured: with the fix, Wasmtime's peak for the five fixtures fell from 800–1,006 MiB to its 715 MiB baseline (debug), because the arenas are no longer zero-filled up front.

---

## 5. Real Rattle "hello" on wasm: blocked

**[CONFIRMED]** The proof of a Rattle program is made inside the Rattle compiler: it lowers the program to MIR, generates the proof obligations and checks them with the AnTT it links in. Rattle only runs on x86-64 Linux (rattle/README.md, "Limitations"), there is no wasm build, and I found no option that writes a program's obligations out as `.antt` files for a separate `antt` to check (`bootstrap/recheck/` does something close for a whole build, but needs the full bootstrap and about 33 GB). The compiler binary on Ray's Drive would not change this.

What would unblock it, in order of effort **[GUESS]**:
1. A Rattle flag that writes one crate's generated proof obligations as an AnTT module. Then a server (or Ray's Colab) compiles, and the browser checks. Not browser-only.
2. Porting the Rattle compiler itself to wasm. It is written in Rattle and compiled by its own x86-64 backend, so this needs a wasm backend or a different bootstrap route. A large project.

**What I ran instead [CONFIRMED]:** Rattle's own proof libraries (the logic every Rattle proof rests on) are plain AnTT, so they are a real Rattle workload for `antt.wasm`:

| Library (with dependencies) | Native | Wasm release, Wasmtime, 2 GiB cap, budget 1G |
|---|---|---|
| `logic/semantics/integers` (126 modules, 3,651 decls) | 6.8 s, 121 MiB | debug build 16.2 s; same output |
| `logic/semantics/machine` (216 modules, 4,994 decls) | 5.2 s (part cached) | 13.9 s cold |
| `logic/assertions` on the cached `machine` | — | 11.2 s, then 0.72 s when fully cached |
| `logic/sep` (776 modules, 15,270 decls) | 29.7 s, 291 MiB | 38.4 s; identical output |

Ray measured `//tests/programs/hello` at about 1.16 GB peak with a warm cache on Linux. **[GUESS]** The AnTT part of that should fit in the browser on desktop, given that `logic/sep` fits under 2 GiB, but that can only be confirmed once obligations can leave the compiler.

---

## 6. Browser test and stack depth (issue 2)

### The test page (commit `e6a7fa72b`) — `web/antt-test/`

`index.html` compiles `antt.wasm.gz` once, then runs each test in a fresh module Web Worker (`worker.mjs`) using [@bjorn3/browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim) 0.4.2 (vendored, MIT OR Apache-2.0, both licenses kept). It runs the 5 fixtures and compares them with native output (`tests.json`), then a nesting ladder (1,000 to 30,000 levels) with no stack setting and with `ANTT_WASM_STACK` = 2M, 4M and 8M, and shows a "Copy results" box. `serve.ps1` serves the folder on `localhost:8765` with nothing but Windows PowerShell. Steps for Ray are in `web/antt-test/README.md`.

`node-check.mjs` runs the same `run-antt.mjs` code in Node worker threads (V8). That is where the numbers below come from. **Chrome itself has not run it yet.**

### Results in V8 (Node 22.24, worker threads) **[CONFIRMED]**

Release build, `ANTT_WASM_MEMORY=1G`:

| Test | Result | Time | Wasm memory reserved |
|---|---|---|---|
| accept | same as native | 178 ms | 572 MiB |
| hit | same as native | 591 ms | 964 MiB |
| nf | same as native | 569 ms | 1,132 MiB |
| reject | same as native | 189 ms | 902 MiB |
| step limit (unwinding in two crates) | same as native | 567 ms | 1,292 MiB |

"Wasm memory reserved" is the size of linear memory, most of it never touched; the real resident figure is for Chrome's Task Manager to show.

Nesting ladder (term `suc (suc (… zero))`, checked from a one-file library). Native Linux accepts 100,000 levels (1 GiB stack). V8 workers have a 4 MB stack by default ([Node docs](https://nodejs.org/api/worker_threads.html): `stackSizeMb` "Default: 4"):

| Setting | 1,000 | 3,000 | 5,000 | 6,000 | 10,000 | 100,000 |
|---|---|---|---|---|---|---|
| none | ok | ok | ok | **crash** | **crash** | **crash** |
| `ANTT_WASM_STACK=2M` | clean stop | clean stop | clean stop | clean stop | clean stop | clean stop |
| `ANTT_WASM_STACK=4M` | ok | clean stop | clean stop | clean stop | clean stop | clean stop |
| `ANTT_WASM_STACK=6M` | — | ok | clean stop | clean stop | **crash** | **crash** |
| `ANTT_WASM_STACK=8M` | — | ok | ok | **crash** | **crash** | **crash** |

"Crash" = `RangeError: Maximum call stack size exceeded` thrown out of the module: the worker's run is over, with no verdict and no AnTT message. "Clean stop" = AnTT's own `ResourceLimit: deep nesting: … needs more than the 4 MiB of stack the checker runs with`, exit status 3, verdict `out-of-stack` ("nothing here was found wrong").

Wasmtime shows the same problem with a big stack: with `-W max-wasm-stack=16777216`, 10,000 levels pass and 30,000 crash with `wasm trap: call stack exhausted`; with a 256 MiB engine stack AnTT stops cleanly at about 22,700 levels.

### Why, and the mitigation (commit `2ff743980`)

A wasm call uses two stacks: the module's own stack in linear memory (16 MiB, which AnTT measures and guards) and the engine's stack (V8's or Wasmtime's), which the module cannot see. In the browser the engine's is far smaller, so it runs out first. **[CONFIRMED]** The new `ANTT_WASM_STACK` setting lowers the budget AnTT checks against; set to about the engine's stack size (4M for a 4 MB worker), every deep case above ended with AnTT's clean error. The cost is depth: a clean stop at 3,000 levels instead of a pass at 5,000. **[GUESS]** Chrome's own worker stack size is unknown to me; Ray's run of the ladder will show which setting is safe there. The page also catches the crash and reports it as "no verdict", so a crash is never shown as a pass.

A side note **[CONFIRMED]**: AnTT's stack message on wasm without the setting says "the 1024 MiB of stack the checker runs with", which is wrong for wasm (it's 16 MiB). With the setting, the message gives the real figure.

### Chrome 158 fix and real headless Chromium calibration (commits `c14379516`, `04f9b8d99`, `eb7ccb7f0`) **[CONFIRMED]**

When tested in real Chrome (`HeadlessChrome/158.0.0.0`, build `2ba7f263…`, 54,689,943 B / 17,392,913 B gzip), the earlier `2M` floor on `ANTT_WASM_STACK` was too high for Chrome's ~1 MB Web Worker engine stack: depth 1,000 crashed with `RangeError: Maximum call stack size exceeded` in `Parser::reserved_in_binder_group` → `Parser::binder` for unset, `2M`, `4M`, and `8M`.

**Fixes applied (wasm-only; native Linux unchanged):**
1. **`antt/crates/antt-terms/src/stack.rs` (`c14379516`):** Lowered `ANTT_WASM_STACK` minimum from `2 MiB` to **`64 KiB`**, with a proportional safety margin of `stack_bytes / 4` clamped to `16 KiB..=1 MiB`, exposed via `StackBudget::margin()`. Updated `antt/crates/antt-elab/src/build.rs` to subtract `stack.margin()` instead of the fixed 1 MiB `StackBudget::MARGIN` (which otherwise saturated `max_depth` to 0 for budgets ≤ 1 MiB).
2. **`antt/kernels/judge/src/{door.rs,limit.rs}` & `antt/crates/antt-values/src/limit.rs` (`04f9b8d99`):** Lowering `StackBudget` alone still rejected the built-in prelude (`Id`) below `896K` because `Door::exchange` added a hardcoded 512 KiB (`1 << 19`) entry cushion and `judge`/`values` `Meter::begin` each added 256 KiB (`1 << 18`) on top of `StackBudget`'s floor. On `wasm`, these cushions are now 32 KiB (`1 << 15`) and 16 KiB (`1 << 14`) respectively; Linux keeps 512 KiB and 256 KiB unchanged.
3. **`web/antt-test/` (`eb7ccb7f0`):** Rebuilt/stamped `antt.wasm.gz`, added a `Stack budget (ANTT_WASM_STACK)` selector defaulting to **`640K`** in `index.html`, ran the `[100, 250, 500, 1000, 2000, 5000]` ladder against the selected setting, and added `--engine-stack-mb` to `node-check.mjs`.

**Headless Google Chrome 158 calibration matrix (`suc (… zero)` ladder, `ANTT_WASM_MEMORY=1G`):**

| `ANTT_WASM_STACK` | 100 | 250 | 500 | 1,000 | 2,000 | 5,000 | `logic/sep` (15,270 decls) |
|---|---|---|---|---|---|---|---|
| `256K` | Internal (prelude out-of-stack) | Internal | clean stop | clean stop | clean stop | clean stop | — |
| `384K` | pass | clean stop | clean stop | clean stop | clean stop | clean stop | exit 3 (9,523 admitted, 5,757 not) |
| `512K` | pass | clean stop | clean stop | clean stop | clean stop | clean stop | exit 3 (15,227 admitted, 43 not) |
| **`640K` (default)** | **pass (469 ms)** | **pass (537 ms)** | **clean stop (540 ms)** | **clean stop (35 ms)** | **clean stop (15 ms)** | **clean stop (19 ms)** | **exit 0 (15,270 / 15,270, 62.3 s)** |
| `768K` | pass | pass | clean stop | clean stop | clean stop | clean stop | exit 0 (15,270 / 15,270, 60.2 s) |
| `896K` | pass | pass | clean stop | **crash** | **crash** | **crash** | — |
| `1M` | pass | pass | pass | **crash** | **crash** | **crash** | — |

- **Chosen default: `ANTT_WASM_STACK=640K`** (480 KiB usable, 160 KiB margin). It is the minimum setting that passes all 15,270 declarations of `rattle/logic/sep` (`exit 0`, 62.3 s) and all 3,651 declarations of `rattle/logic/semantics/integers` (`exit 0`, 11.6 s) while stopping the entire `suc` ladder (`500`–`5000`) cleanly in real Chrome 158 with zero crashes.
- **5 normal checks at `640K` in headless Chrome 158 (via `index.html`, compile 544 ms):** `accept` (365 ms), `hit` (1,660 ms), `nf` (695 ms), `reject` (464 ms), `steplimit` (990 ms) — **5 / 5 match native Linux byte-for-byte**.
- **Node V8 with `--stack 640K --engine-stack-mb 1`:** 5 / 5 normal checks match native; depths `100` & `250` pass; `500` stops cleanly in scope resolution; `1000`, `2000`, `5000` stop cleanly in parsing (zero crashes).
- **Audit of other deep recursive paths (Task 3) **[CONFIRMED]**:** Parsing (`parse.rs`, `antt-text/parser.rs`), fixity (`fixity.rs`), scoping (`scope.rs`), lowering (`trees/lower.rs`), AST building (`build.rs`), elaboration (`elab/{seen,shown_calls,termmap}.rs`), evaluation (`antt-values/limit.rs`), kernel checking (`antt-judge/{limit,door}.rs`), and printing/formatting (`print.rs`, `fmt.rs`, `antt-text/print.rs`) are all guarded by `StackBudget`. However, because different syntactic forms have different ratios of V8 engine frame size to Wasm shadow frame size, stress-testing 2,000-level chains in Chrome 158 showed:
  - At **`640K`**: `suc (500–5000)` and `arrow (ℕ → … 2000)` stop cleanly (`exit 3`), whereas adversarial 2,000-deep `pi`, `let`, and `lam` chains have smaller Wasm shadow frames in `trees/lower.rs` and can still hit V8's ~1 MB engine stack (`engine-stack-overflow`, caught as "no verdict", never a false pass).
  - At **`384K`–`448K`**: even 5,000-deep `pi`, `arrow`, `let`, and `lam` chains all stop cleanly (`exit 3`), at the cost of `logic/sep` needing `640K` for its `grind`/`simp` tactics.
  - Parsing itself was left untouched (upstream `parse.rs` already uses `#[inline(never)]` / `#[inline(always)]` to minimize per-level frame size; proof meaning is unchanged).
- **Native Linux test suite re-run after all edits **[CONFIRMED]**:** **927 passed, 0 failed, 1 ignored** (792 workspace lib tests excluding `antt-elab` + 115 integration tests in `antt-judge`/`antt-proved`/`antt-values` + 20 in `antt` `front_page`/`small_texts`).

### Exception handling support

The module needs WebAssembly exception handling with `exnref`: Chrome/Edge 137+, Firefox 131+, Safari 18.4+ ([MDN try_table](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Exception_handling/try_table), as cited in step 1). Node 22 needs `--experimental-wasm-exnref`.

---

## 7. What still fails, and how hard

| Item | Status | Difficulty **[GUESS]** |
|---|---|---|
| Rattle "hello" in the browser: obligations can't leave the compiler, and the compiler can't run in wasm | **[CONFIRMED] blocked** | Large. An obligations-export flag is medium; a wasm Rattle compiler is a big project. This decides whether "browser-only playground" is realistic. |
| Chrome on Windows results | **[CONFIRMED in headless Chrome 158 on Linux]**; Windows page ready | Ray's PC, a few minutes to spot-check Windows Chrome stack size |
| Safari / iPhone | Not tested | Needs a Mac or iPhone with Safari 18.4+; memory caps there are tighter **[GUESS]** |
| Adversarial 2,000-deep `pi`/`let`/`lam` chains at `640K` in Chrome | **[CONFIRMED]** caught as `engine-stack-overflow` (no verdict) at `640K`; stops cleanly at `384K`–`448K` | Medium: iterative lowering/parsing for `pi`/`let`/`lam` chains or smaller `grind`/`simp` frames would let both pass together |
| Budget too close to the memory cap aborts | **[CONFIRMED]** | Small: the page sets the budget at about half the cap |
| Paths: in browser_wasi_shim, a relative path didn't match its project file (`NoModule`), though it works in Wasmtime | **[CONFIRMED]**, worked around with absolute paths | Small |
| Size: 16.6 MiB gzip download, 544 ms compile in Chrome 158 (33 s first compile in Wasmtime) | **[CONFIRMED]** | Medium: wasm-opt, `opt-level = "s"`, brotli, and caching the compiled module in the browser |
| Wrong stack size in the deep-nesting message on wasm (`0 MiB` when `< 1 MiB`) | **[CONFIRMED]** cosmetic | Trivial |
| `antt-core` / proved kernel, `agda2antt` | Not built for wasm (unchanged from step 1) | Not needed |

## 8. GO / NO-GO

**GO for AnTT (the checker) in the browser.** Confirmed: it gives the same answers as Linux in Wasmtime, Node V8, and real headless Chrome 158, handles a 15,270-declaration Rattle library (`logic/sep`) under a 2 GiB cap at `ANTT_WASM_STACK=640K`, stops deep `suc` nesting cleanly in Chrome without crashing, reuses a pre-checked library with the full trust chain, and stays sound when it runs out of room (every failure is a stop or a caught crash, never a wrong "ok").

Conditions: set `ANTT_WASM_MEMORY` to about half of the memory cap (`1G`), and default `ANTT_WASM_STACK=640K` for Chrome.

**Open, and bigger than everything above:** checking a user's *Rattle program* needs the Rattle compiler, which can't run in a browser today. Before building the website, decide between (a) a server that compiles and the browser that checks, (b) waiting for or building an obligations-export path, or (c) a playground for AnTT proofs alone.

## Appendix A: commits on `antt-wasm-step2`

1. `7b3a3b73e` antt-elab: deterministic build id for antt.wasm, stamped after the build
2. `66c59bd17` wasm: lazily backed regions so term storage can grow to its ceiling
3. `ca5922da8` wasm-build-id: find the slot, not every copy of its mark
4. `2ff743980` antt-terms: ANTT_WASM_STACK lets a wasm host stop deep recursion cleanly
5. `e6a7fa72b` web/antt-test: browser test page for antt.wasm in a Web Worker
6. `6fbe4b52f` Add Step 2 report: AnTT in the browser
7. `c14379516` antt-terms: allow ANTT_WASM_STACK down to 64 KiB with proportional margin
8. `04f9b8d99` wasm: scale kernel and evaluator stack cushions for sub-MiB ANTT_WASM_STACK
9. `eb7ccb7f0` web/antt-test: default ANTT_WASM_STACK=640K, add --engine-stack-mb, rebuild antt.wasm.gz
10. *(this report update)*

## Appendix B: sources checked

- Node `worker_threads`, `resourceLimits.stackSizeMb` default 4: https://nodejs.org/api/worker_threads.html
- `memory.grow` (returns the old size in pages, 64 KiB pages): https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Memory/grow and https://doc.rust-lang.org/core/arch/wasm/fn.memory_grow.html. Neither page states that new pages read as zero; that, and that they are backed only when touched, I confirmed by measurement (§4), not from a document.
- `DecompressionStream` (gzip): https://developer.mozilla.org/en-US/docs/Web/API/DecompressionStream
- browser_wasi_shim 0.4.2: https://github.com/bjorn3/browser_wasi_shim (npm `@bjorn3/browser_wasi_shim`)
- Exception handling support, Rust wasm targets, Wasmtime: as cited in step 1's REPORT.md §3.1.
