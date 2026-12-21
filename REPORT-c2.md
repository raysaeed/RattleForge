# RattleForge Option C — Part C2: Full In-Browser Rattle Compiler Feasibility Study

**Branch:** `rattle-c` (branched from `antt-wasm-step2` @ `d9a5d578a`)  
**Upstream Rattle commit:** `anthropics/rattle` @ `3237c1496bb7566637d2bacf51c67d8c984d4e56`  
**Date:** 2026-12-21  
**Constraints:** Free-only (no paid hosting, no Cloudflare Workers Paid, no containers, no Hoody), browser-only execution, target user machine is Chrome on Windows with 16 GB RAM.

Every claim below is tagged as **[CONFIRMED]** (verified directly from repository code, tool output, or official docs) or **[ESTIMATE / GUESS]** (engineering judgment or extrapolation to be verified by later experiments).

---

## Executive Summary

**Verdict: Conditional GO for a full in-browser Rattle compiler + prover in Chrome, built in two WebAssembly modules (two Web Workers).**

1. **C2.a (`rattle mir` + MIR→Wasm):** **[CONFIRMED]** `rattle mir` already compiles the Rattle compiler itself into MIR (`rattle/compiler/cli/verified/tests/compiles_itself.sh`). Between the two unofficial MIR→Wasm backends, [`mikamika06/rattle-wasm`](https://github.com/mikamika06/rattle-wasm) (Apache-2.0) is dramatically more mature (passes 705/754 Rattle tests, runs a 6,200-line multi-crate 3D game in Chrome, ships ~50 in-memory Linux syscalls in JS). [`RattleNative/rattle-wasm`](https://github.com/RattleNative/rattle-wasm) (Apache-2.0) targets tiny 64 KiB Cloudflare Workers and lacks allocator/indirect-call support, so it is **not suitable**.
2. **C2.b (~141 AnTT FFI calls):** **[CONFIRMED]** `rattle/compiler/antt/src/facade.rt` declares **16** opaque `pub type` handles + **125** `pub safe fn` functions = **141 FFI symbols**. In our empirical `wasm32-wasip1` compile check of all 40 `.rs` files in `rattle/compiler/antt-facade` against our `antt-wasm-step2` `antt/` workspace, **the entire crate failed on only ONE line** (`rattle/compiler/antt-facade/src/interface.rs:23`, `std::os::unix::fs::FileExt` → `std::os::wasi::fs::FileExt`), plus 3 small single-threaded runtime adaptations. Do **not** statically link 141 fine-grained FFI calls across one module or a 141-import bridge; instead use **two Wasm modules in two Web Workers** separated by a coarse byte-buffer RPC (~10–12 stateless query calls + `check(project_bytes) -> report_bytes`).
3. **C2.c (Memory & pre-checked stdlib):** **[CONFIRMED]** With warm stdlib cache on native Linux, `//tests/programs/hello` peaks at **651 MB** for `theorem` (4.3 s) and **1,171 MB** for `verdict` (8.6 s); cold stdlib peaks at **8,724 MB** (`theorem`, single job) up to ~15.5 GB (parallel Bazel). Because a browser playground does **not** run the x86-64 backend (`verdict`), it only needs frontend + `contracts` + `theorem` plus a **pre-checked stdlib cache** built offline with the exact same `antt-facade.wasm` binary. With the 2-Worker split (giving each module its own 4 GiB `wasm32` address space), **`wasm32` is very likely sufficient** once `mikamika06/rattle-wasm`'s allocator frees non-LIFO pages. `Memory64` is already supported in Chrome 133+ and Firefox 134+ (Safari experimental), so it exists as a fallback if needed.
4. **C2.d (AVX2 / BMI2):** **[CONFIRMED]** AVX2 and BMI2 appear **only** in Rattle's x86-64 native code generator, its x86 refinement proofs, CLI `--processor` validation, and one comment in `antt-native`. They are completely irrelevant to a WebAssembly build.
5. **C2.e (Estimates, risks, Milestone 1):** **[ESTIMATE]** Expect ~20–35 MiB compressed for the two Wasm binaries combined (`antt-facade.wasm` ~16.6 MiB gz today; `rattle-frontend.wasm` ~3–12 MiB gz), plus an as-yet-unmeasured pre-checked stdlib bundle cached in browser IndexedDB/OPFS. **Smallest first milestone (1–2 weeks):** compile the 69-crate Rattle frontend (no prover, no x86 backend, zero foreign calls) via `mikamika06/rattle-wasm` so Chrome parses, resolves, and type-checks `hello`.
6. **Impact on Part C1:** Because `antt-facade` is 1 line away from `wasm32-wasip1`, Part C1 has two clean options (**C1-B:** serialize `antt_facade::Project` under `RATTLE_EMIT_ANTT=<dir>` and replay through `antt-facade.wasm`, which directly builds Milestone 2's bridge; vs. **C1-A:** pretty-print human-readable `.antt` text for unmodified `antt.wasm`). **We stop here and wait for Ray's choice before starting Part C1.**

---

## C2.a — Compiling Rattle's Own Source via `rattle mir` and a MIR→Wasm Backend

### 1. Does the compiler's own source already go through `rattle mir`?

**[CONFIRMED] Yes — upstream already tests this.**
- `rattle/compiler/cli/verified/tests/compiles_itself.sh:13` runs:
  ```bash
  "$1" mir --threads 8 --library-crates "$library" "${crates[@]}" < "$out/sources" > "$out/mir"
  ```
  where `$1` is the verified CLI compiler compiling its own full crate closure into a single MIR stream (`$out/mir`).
- `rattle/compiler/cli/verified/src/front.rt:119` explicitly forbids foreign functions inside the verified self-hosting compiler build, meaning the entire pure-Rattle frontend + MIR + x86 backend compiles to MIR with **zero foreign (`extern "Rust"`) calls**.
- `rattle/compiler/pool/src/lib.rt:72` already supports single-threaded execution cleanly:
  > *"The caller of `map` is one of the `threads`, so `Pool::new(1)` uses no other."*
  So passing `--threads 1` avoids spawning worker threads inside the Rattle compiler.

### 2. How big is the compiler if we drop the x86-64 backend?

**[CONFIRMED]** Measured directly from Bazel dependency closures in `rattle/` at commit `3237c149`:

| Target / Subset | Rattle Crates | `.rt` Files | Lines of Code | Foreign FFI? |
|---|---:|---:|---:|---|
| Frontend only (`compiler/driver` + `driver/files` + `library/std`) | 69 | 2,151 | 497,429 | No |
| `compiler/cli/bootstrap` (no prover, no O3, no `antt-facade`) | 76 | 2,172 | 502,332 | No |
| Frontend + MIR + prover (**no x86-64 backend**) | 83 | 2,837 | 685,561 | Yes (`antt-facade`) |
| `compiler/cli/verified` (no prover/FFI, includes x86-64 backend) | 190 | 3,516 | 834,413 | No |
| `compiler/cli/rattle` (full compiler) | 209 | 4,248 | 1,032,348 | Yes (`antt-facade`) |

Dropping the x86-64 backend cuts **~347,000 LOC** (~34% of the compiler and 126 crates) that a browser playground never needs!

### 3. Evaluation of Unofficial MIR→Wasm Backends

Both repositories were inspected directly via the GitHub API on 2026-12-21.

#### A. [`mikamika06/rattle-wasm`](https://github.com/mikamika06/rattle-wasm) — **Viable candidate**

- **[CONFIRMED] License:** `Apache-2.0` (compatible with Rattle's Apache-2.0 license and free-only RattleForge).
- **[CONFIRMED] Status (pushed 2026-12-20):** Written in Rattle (16-crate closure, builds with Rattle in ~0.39 s). Emits standalone `wasm32` `.wasm` binaries from `rattle mir` output.
- **[CONFIRMED] Proven scale:** Passes **705 / 754** upstream Rattle test programs (643 matching the Rattle interpreter + 62 matching `BUILD.bazel` expectations) and compiles `lanternwold` (a 6,200-line multi-crate 3D game) to a 276 KiB `.wasm` running in Chrome.
- **[CONFIRMED] Browser host runtime (`host/host.mjs`, `host/files.mjs`, `host/browser.mjs`):** Already implements **~50 Linux syscalls** against an in-memory virtual filesystem (`open`/`openat`, `read`/`write`, `pread64`/`pwrite64`, `fstat`/`newfstatat`/`statx`, `getdents64`, `mkdir`/`rename`/`unlink`, `lseek`, `ftruncate`, `pipe`, `poll`, `clock_gettime`, `getrandom`, `exit_group`, etc.). That matches what Rattle's `library/std` expects on Linux!
- **[CONFIRMED] What `mikamika06/rattle-wasm` misses / limitations (from its README & `docs/DESIGN.md`):**
  1. **Foreign functions (`extern "Rust"`, `IndirectC`, `CFunctionPointer`) compile to `unreachable` (trap):** Blocks direct calls into `antt-facade` in the full prover build, unless replaced by a small host import bridge (see C2.b). Does **not** block Milestone 1 (frontend-only, zero foreign calls).
  2. **Memory reclamation (`munmap`):** Only reuses a mapped region if it is the *most recently mapped* block (strict LIFO). Any non-LIFO free leaks `wasm32` linear memory permanently. Under a 500k–685k LOC compiler workload, this will exhaust 4 GiB unless replaced with a real free-list allocator (analogous to the `wasm_pages.rs` free-list we already implemented for `antt.wasm`).
  3. **Trapped / untested MIR instructions:**
     - `BitDeposit`, `BitExtract`, `CarrylessMul` (x86 BMI2 / PCLMULQDQ intrinsics) → trap.
     - 128-bit saturating add/mul, checked signed 128-bit mul, float ↔ signed-128 conversions → trap.
     - SIMD SHA-256 (`Sha256*`) → trap.
     - `ReadConstant` through a forwarded constant/parameter → trap.
     - `Offset` / `Distance` pointer ops → implemented but untested on large real programs.
     - **[CONFIRMED via grep of `rattle/compiler/`]:** `BitDeposit`, `BitExtract`, `CarrylessMul`, and SIMD SHA-256 do **not** appear in the Rattle frontend or prover crates (only in `compiler/interpreter` and x86 backend tests). Basic `u128`/`i128` arithmetic and `usize::saturating_add`/`saturating_mul` appear in compiler crates, so 128-bit saturating/checked ops are unlikely blockers, though `ReadConstant` forwarding must be tested empirically on the compiler's own MIR in Milestone 1.
  4. **64-bit pointer model inside `wasm32`:** `mikamika06/rattle-wasm` preserves Rattle's 64-bit `usize`/pointer representation in MIR (`i64` values truncated to `i32` on memory access), with an 8 MiB shadow stack in linear memory.
  5. **Browser engine call-stack limit:** `docs/DESIGN.md` §4 explicitly flags that Chrome's Web Worker engine stack (~1 MB) can overflow on deeply recursive compiled Rattle functions before the 8 MiB shadow stack runs out — the exact same phenomenon we hit and solved in `antt.wasm` on `antt-wasm-step2`.
  6. **Unverified codegen:** Unlike Rattle's native x86-64 backend (which emits `verdict` refinement proofs), `rattle-wasm` is an unverified MIR→Wasm compiler. Note: this does **not** weaken AnTT proof checking of user programs (`contracts` + `theorem` are checked by AnTT over MIR/source, independent of how the compiler binary itself was lowered to Wasm).

#### B. [`RattleNative/rattle-wasm`](https://github.com/RattleNative/rattle-wasm) — **Not suitable**

- **[CONFIRMED] License:** `Apache-2.0`.
- **[CONFIRMED] Scope (pushed 2026-12-21):** Targets tiny (<64 KiB) Cloudflare Workers utilities (router lookup, JSON validation, event aggregation). Its own README explicitly notes:
  > *"Full applications still need additional support such as allocation, more core and std operations, and indirect calls."*
- **Conclusion:** Cannot compile a 500k LOC compiler. **`mikamika06/rattle-wasm` is the clear choice** to build on (or fork/vendor with Apache-2.0 attribution).

---

## C2.b — Pointing the ~141 AnTT FFI Calls at `antt.wasm`

### 1. Exact inventory of the FFI surface

**[CONFIRMED]** From `rattle/compiler/antt/src/facade.rt` (768 lines):
- **16** opaque `pub type` handles (each with an `unsafe impl Drop`, i.e. 16 drop shims): `Path`, `Term`, `Level`, `Levels`, `Signature`, `Packer`, `Module`, `Parts`, `Files`, `Project`, `Fingerprint`, `Names`, `Product`, `Parsed`, `Report`, `Error`.
- **125** `pub safe fn` functions inside `#[rust_path = "antt_facade"] unsafe extern "Rust"`.
- **Total = 141 FFI symbols** (125 functions + 16 drop shims). On native Linux, `rattle shims` (`rattle/bootstrap/steps.sh:186`) generates Rust `#[no_mangle]` glue and links `rattle/bootstrap/image` (which bundles `antt-facade` + `antt-elab` + `antt-terms` + `antt-text` + `antt-meter` + `antt-native` + `antt-process-sys`).

Crucially, those 125 functions are **not** 125 independent calls into AnTT's proof checker. They fall into three very uneven groups:
1. **Pure in-memory AST/project builders (~93 functions):** Constructing `Path`, `Term`, `Level`, `Levels`, `Signature`, `Packer`, `Module`, `Parts`, `Files`, `Project` (plus `Fingerprint::word`). None of these run the proof checker; they just populate Rust structs.
2. **One proof-checking entrypoint + result readers (1 + 13 functions):** `check(project: Project, cache: &str, threads: usize) -> Report` (`rattle/compiler/antt-facade/src/check.rs:101`), plus 7 `Report::*` and 6 `Error::*` accessors.
3. **Stateless syntax/interface query helpers (~18 functions):**
   - AnTT text parsing/inspection on a single `&str`: `public_functions`, `given_fields`, `public_modules`, `named_paths`, `Product::new` (+ 5 getters), `binds_elsewhere`, `binders`, `arguments`, `names_in_import`, `whole_paths`, `Parsed::new` (+ 5 getters), `Names::count`/`Names::get`.
   - Interface byte-slice checks on `&[u8]`: `has_hash(bytes, hash) -> bool`, `records_length(interface) -> usize`.

### 2. Empirical Experiment: Does `rattle/compiler/antt-facade` Compile to `wasm32-wasip1`?

**[CONFIRMED]** We created an isolated Cargo check against our `antt-wasm-step2` `antt/` workspace (`nightly-2026-08-15`, `RUSTFLAGS='-Cpanic=unwind -Ctarget-feature=+exception-handling -Cllvm-args=-wasm-use-legacy-eh=false'`, `-Zbuild-std=std,panic_unwind`) covering all **40 `.rs` files** of `rattle/compiler/antt-facade/src/`.

**Result:** Every dependency (`antt-elab`, `antt-terms`, `antt-values`, `antt-judge`, `antt-text`, `antt-tactics`, `antt-meter`, `antt-native`, `antt-process-sys`, etc.) compiled cleanly, and `antt-facade` itself produced **only 2 errors — both from a single line**:

```text
error[E0433]: cannot find `unix` in `os`
  --> rattle/compiler/antt-facade/src/interface.rs:23:14
   |
23 | use std::os::unix::fs::FileExt;
   |              ^^^^ could not find `unix` in `os`

error[E0599]: no method named `read_exact_at` found for struct `std::fs::File` in the current scope
  --> rattle/compiler/antt-facade/src/interface.rs:188:19
   = help: trait `FileExt` which provides `read_exact_at` is implemented but not in scope;
           use std::os::wasi::fs::FileExt;
```

In addition to that 1-line `#[cfg]` import (`std::os::wasi::fs::FileExt` + `#![cfg_attr(target_os = "wasi", feature(wasi_ext))]`), inspecting thread-spawning call sites shows **3 small single-threaded wasm runtime adaptations** are needed so `antt-facade` does not try to spawn OS threads under `wasm32-wasip1`:
1. `antt/crates/antt-terms/src/lib.rs:125` (`try_with_large_stack`, called by `antt-facade/src/check.rs:119`): unconditionally spawns a thread → add inline fallback on `all(target_family = "wasm", not(target_feature = "atomics"))`.
2. `rattle/compiler/antt-facade/src/interface.rs:309`: spawns a background thread to hash an interface → run inline on single-threaded wasm.
3. `rattle/compiler/antt-facade/src/stacks.rs:94`: spawns parser threads with `STACK_BYTES` → run inline on single-threaded wasm.
(Meanwhile `antt-facade/src/threads.rs:41` and `check.rs:389` already degrade cleanly when `threads == 1` or thread spawn returns `Err`.)

**Takeaway:** Compiling `antt-facade` + `antt` into an **`antt-facade.wasm`** binary is almost trivial (~30 lines of `#[cfg]` changes, reusing 100% of our existing `antt-wasm-step2` stack guard and Wasm EH setup).

### 3. Architecture Options: One Wasm Module vs. Two Modules

| Architecture | How it works | Verdict |
|---|---|---|
| **Option 1: Single Wasm module (static link)** | Link Rattle compiler `.o` + Rust `antt-facade` `.rlib` via `wasm-ld` into one `.wasm` | **NOT RECOMMENDED.** `mikamika06/rattle-wasm` emits finished `.wasm` modules, not relocatable Wasm `.o` files. Worse, `rattle-wasm` uses 64-bit `usize` while Rust `wasm32-wasip1` uses 32-bit `usize`, so every `&str`, `&[u8]`, and struct layout disagrees at the ABI level. Plus both compiler and prover would cram into a single 4 GiB linear memory. |
| **Option 2: Two Wasm modules via 141 fine-grained imports** | Keep all 141 `extern "Rust"` calls as Wasm host imports backed by a handle table (`u32` IDs) proxying into `antt-facade.wasm` | **NOT RECOMMENDED.** Works conceptually, but crosses the JS/Wasm boundary and copies `&str` slices on *every single `Term` node* built by the prover (millions of crossings), while still requiring 141 custom shims translating 64-bit Rattle slices to 32-bit Rust pointers. |
| **Option 3 (RECOMMENDED): Two Wasm modules / Web Workers via a coarse byte-buffer RPC** | Replace the ~93 builder FFI functions on the browser build with pure-Rattle in-memory structs that serialize `Project` to bytes, then call **1** host import `antt_check(project_bytes) -> report_bytes` + **~10** stateless query imports (`parsed`, `product`, `binders`, `arguments`, `binds_elsewhere`, `names_in_import`, `whole_paths`, `public_*`, `has_hash`, `records_length`) routed to an `antt-facade.wasm` Worker | **RECOMMENDED.** (1) Reduces 141 ABI-fragile FFI calls to ~12 simple `(ptr, len) -> (ptr, len)` byte-buffer calls; (2) completely eliminates the 64-bit Rattle vs 32-bit Rust ABI mismatch; (3) gives the compiler and AnTT **two separate 4 GiB `wasm32` linear memories (8 GiB combined)** without needing `Memory64`; (4) reuses `antt-facade.wasm` directly with zero re-implementation of AnTT replay/checking logic! |

---

## C2.c — Memory Budget, Pre-Checked Stdlib Cache, and `wasm32` vs. `Memory64`

### 1. Confirmed Native Linux Memory Numbers

**[CONFIRMED]** From Hermes Kaggle run 2 (`Files/rattle-kaggle-run2-v1.txt`, upstream `3237c149`) and Ray's baseline test:

| Workload | Peak RSS (Native Linux) | Wall Time | Needed in Browser? |
|---|---:|---:|---|
| Cold stdlib warm-up (parallel Bazel, Ray's measurement) | ~15.5 GB | — | **No** (pre-checked offline) |
| Cold stdlib `theorem` (single action, Kaggle run 2) | 8,724 MB | — | **No** (pre-checked offline) |
| Cold stdlib `contracts` (single action, Kaggle run 2) | 2,949 MB | — | **No** (pre-checked offline) |
| Cold stdlib `typing` (single action, Kaggle run 2) | 2,800 MB | — | **No** (pre-checked offline) |
| Incremental `hello` `verdict` (x86 refinement, warm stdlib) | 1,171 MB | 8.6 s | **No** (no x86 backend in browser!) |
| Incremental `hello` `theorem` (warm stdlib) | **651 MB** | 4.3 s | **Yes** (runs in `antt-facade.wasm` Worker) |
| Incremental `hello` comment-only edit (warm stdlib) | 653 MB | 3.8 s | **Yes** |

Also **[CONFIRMED]** from `antt-wasm-step2`: `rattle/logic/sep` (15,270 declarations) and `rattle/logic/integers` (3,651 declarations) already pass in real headless Chrome inside `antt.wasm` under `ANTT_WASM_MEMORY=1G` (well under `wasm32`'s 4 GiB ceiling).

### 2. Plan for Shipping a Pre-Checked Stdlib Cache (Free Hosting Only)

A browser user must never cold-check `rattle/logic/*` or `library/std`. Instead:
1. **What goes into the bundle:**
   - Rattle frontend artifacts for `library/{core,os,access,heap,global,alloc,std}`: `.interface` and `.codegen-interface` files (and `.rt` headers if needed for diagnostics).
   - Pre-checked AnTT artifacts for `rattle/logic/*` and stdlib contracts/theorems: `.iantt` interfaces and checked cache records — **produced offline in CI/Kaggle using the exact same stamped `antt-facade.wasm` build** so the AnTT cache build ID matches and the soundness chain stays unbroken (nothing skipped or faked).
   - **What is excluded:** All x86-64 `.object` files, `verdict` proofs, compiler-internal crates, and test binaries (which make up the bulk of Hermes's 1.76 GB tar.gz / 6.83 GiB unpacked Bazel cache).
2. **Estimated bundle size [ESTIMATE / GUESS]:** Likely **~30–150 MiB compressed** (must be measured accurately during Part C1 when we inspect what files `hello` actually reads from the stdlib cache!).
3. **Free hosting & browser caching plan:**
   - Host chunked compressed assets (≤20 MiB per chunk to stay comfortably under Cloudflare Pages' 25 MiB per-file limit, or on GitHub Releases / GitHub Pages static chunks).
   - On first visit, stream chunks into browser **OPFS (Origin Private File System)** or **IndexedDB**, then mount them read-only into both Workers' virtual filesystems. Repeat visits load locally in <1 s with zero network traffic.

### 3. Is `wasm32` (4 GiB Cap) Enough, or Is `Memory64` Needed?

**[CONFIRMED] Official `Memory64` support** (checked against [`https://webassembly.org/features/`](https://webassembly.org/features/) on 2026-12-21):

| Runtime / Browser | `Memory64` Status | Notes |
|---|---|---|
| **Chrome / Edge** | **Supported** (since Chrome 133) | Full support on Ray's target (Windows Chrome); JS API allows up to 16 GiB; ~10% runtime overhead vs `wasm32`. |
| **Firefox** | **Supported** (since Firefox 134) | Full support. |
| **Safari / WebKit** | **Experimental** (on `webassembly.org/features/`; Safari 27.3 reported adding support in late 2026) | Least mature across browsers. |
| **Wasmtime / Node.js** | **Supported** (Wasmtime v30+, Node 24+) | Good for CI testing. |
| **Rust toolchain (`wasm64-wasip1`)** | **Tier 3** (requires `-Zbuild-std`, less tested than Tier 2 `wasm32-wasip1`) | `mikamika06/rattle-wasm` also emits `wasm32` (`i32` addresses), not `wasm64`. |

**Recommendation [ESTIMATE backed by native numbers]:**
- **Target `wasm32` with the 2-Worker split first.** With warm stdlib and no x86 `verdict`, `hello`'s `theorem` peaks at **651 MB** on native 64-bit Linux (32-bit pointers in `antt-facade.wasm` can even save pointer memory compared to x86-64!). Giving the Rattle frontend Worker and the `antt-facade.wasm` Worker separate 2–4 GiB `wasm32` memories provides up to ~6–8 GiB total headroom on Ray's 16 GB machine without `Memory64`'s toolchain/browser friction.
- **Keep `Memory64` as a documented fallback** only for `antt-facade.wasm` (if a larger user program pushes AnTT alone above ~3 GiB in Chrome), since Rust can build `wasm64` without changing `mikamika06/rattle-wasm`.
- **Critical prerequisite:** Fix `mikamika06/rattle-wasm`'s non-LIFO `munmap` memory leak so the Rattle frontend stays comfortably inside 2 GiB on `wasm32`.

---

## C2.d — AVX2 / BMI2 Audit

**[CONFIRMED]** An exhaustive search across both `rattle/` and `antt/` for `avx`, `avx2`, `bmi`, `bmi2`, `target-cpu`, `target_feature`, `x86-64-v3`, and `x86-64-v4` found occurrences **only** in:

1. **Rattle's x86-64 native code generator & x86 refinement proofs:**
   - `rattle/compiler/backend/x86/...` (instruction encoding, lowering, and semantics)
   - `rattle/compiler/backend/codegen/...` and `rattle/compiler/backend/refinement/...`
2. **CLI processor flag parsing & inline-asm header validation:**
   - `rattle/compiler/cli/src/arguments.rt` (`--processor x86-64-v3` / `x86-64-v4+vbmi2+vnni+vpopcntdq`)
   - `rattle/compiler/resolve/src/headers/asm_function.rt`
3. **One comment in AnTT:**
   - `antt/crates/antt-native/src/nat.rs:623` (AnTT already compiles with portable Rust fallbacks on `wasm32-wasip1` and passes all checks in Chrome 158 on `antt-wasm-step2`).
4. **Rust build flags:** `rattle/bazel/rust.bzl` sets **no** `-Ctarget-cpu` or AVX2/BMI2 flags (only `-Cllvm-args=-opt-disable=ipsccp,argpromotion`).

**Conclusion [CONFIRMED]:** AVX2 and BMI2 come **exclusively** from Rattle's native x86-64 code generator and **do not matter at all** for a WebAssembly build. Any browser on any CPU (including non-AVX2 x86 laptops, ARM laptops, Apple Silicon) can run the Wasm build.

---

## C2.e — Honest Estimates, Biggest Risks, and Smallest First Milestone

### 1. Size & Runtime Estimates

| Artifact | Raw `.wasm` / Unpacked | Compressed (gzip / Brotli) | Confidence |
|---|---:|---:|---|
| `antt-facade.wasm` (Wasm EH + `antt-elab` + facade) | ~52–56 MiB | **~16.6–18 MiB gz** (~11–14 MiB with `opt-level="s"` + Brotli) | **[CONFIRMED baseline]** (`antt.wasm` today is 54.7 MiB raw / 17.4 MiB gz) |
| `rattle-frontend.wasm` (69 crates, 497k LOC via `rattle-wasm`) | ~10–25 MiB | ~3–8 MiB gz | **[ESTIMATE / GUESS]** (extrapolated from 6.2k-line `lanternwold` → 276 KiB raw, accounting for heavy monomorphization) |
| `rattle-frontend+prover.wasm` (83 crates, 685k LOC, no x86 backend) | ~15–35 MiB | ~5–12 MiB gz | **[ESTIMATE / GUESS]** |
| Pre-checked stdlib interfaces + AnTT cache | ~100–400 MiB | ~30–150 MiB | **[GUESS — measure in Part C1]** |
| Warm `hello` type-check + proof check in Chrome | — | ~8–25 s | **[ESTIMATE]** (native `theorem` is 4.3 s; Wasm is typically 2–4× slower than native x86-64) |

### 2. Engineering Time Estimates **[ESTIMATE]**

| Phase | Scope | Rough Effort |
|---|---|---|
| **Part C1** (next, pending Ray's pick) | Emit obligations from native `rattle` on Kaggle + verify native vs Chrome | ~3–5 days (mostly Kaggle build/run turnaround) |
| **Milestone 1** (Frontend in Chrome) | Compile 69-crate frontend via `mikamika06/rattle-wasm`, fix allocator free-list & any MIR/stack traps, parse + resolve + type-check `hello` in Chrome (no proofs yet) | ~1–2 weeks |
| **Milestone 2** (Prover in Chrome) | Build `antt-facade.wasm` Worker, implement coarse RPC bridge (~12 calls) in `rattle/compiler/antt/src/facade.rt`, ship pre-checked stdlib cache in OPFS, run `contracts` + `theorem` on `hello` in Chrome | ~3–5 weeks |
| **Milestone 3** (Playground UI + Run User Code) | Browser editor + diagnostics + compile & execute user Rattle programs in-browser via `mikamika06/rattle-wasm` | ~2–3 weeks |

### 3. Top 5 Risks

1. **Chrome ~1 MB Web Worker engine stack inside Rattle's own compiler (HIGH):** We already proved Chrome's worker stack is ~1 MB and overflows on deeply recursive Wasm functions before Wasm linear-memory shadow stacks run out. Rattle's parser/resolver/type-checker does not yet have an `ANTT_WASM_STACK`-style guard. Mitigation: test stack depth early in Milestone 1 on `hello` and stdlib; if needed, convert worst recursive loops or use a trampoline/smaller frames.
2. **`mikamika06/rattle-wasm` non-LIFO `munmap` leak (HIGH, but straightforward fix):** Must be fixed with a proper free-list allocator before a 500k LOC compiler can stay inside 4 GiB `wasm32`.
3. **Pre-checked stdlib download size & free hosting limits (MEDIUM-HIGH):** If the minimal stdlib cache exceeds ~150 MiB compressed, first-load UX suffers and free static hosts require careful chunking. We must measure exact minimal stdlib cache bytes in Part C1 before committing to a hosting layout.
4. **Hidden MIR features in the 497k–685k LOC compiler closure (MEDIUM):** `mikamika06/rattle-wasm` passes 705/754 tests, but hasn't compiled the compiler itself yet — e.g. `ReadConstant` forwarding or edge-case 128-bit ops could trap until patched in `rattle-wasm`.
5. **Memory headroom on 16 GB Windows Chrome with two Workers + cached stdlib (MEDIUM):** Holding two Wasm Workers plus browser overhead is safe on 16 GB RAM *if* each Worker stays ≤2 GiB and caches live in OPFS rather than duplicated in JS heap buffers.

### 4. Smallest First Milestone (Milestone 1)

**Goal:** Parse, name-resolve, and type-check `//tests/programs/hello` entirely inside Chrome — **no proofs yet, no `antt-facade` yet, no x86 backend**.

**Concrete steps:**
1. Create a tiny pure-Rattle CLI wrapper (similar to `rattle/compiler/cli/bootstrap/src/main.rt`, or use `bootstrap` with `--threads 1`) over the 69-crate frontend closure (`compiler/driver` + `driver/files` + `library/std`) — **zero `extern "Rust"` calls**.
2. On Kaggle (using Hermes's cached Rattle binary), run `rattle mir` on that 69-crate closure to produce `frontend.mir`.
3. Compile `frontend.mir` → `rattle-frontend.wasm` using `mikamika06/rattle-wasm` (fixing any trapped MIR op and adding a page free-list to its allocator).
4. Load `rattle-frontend.wasm` + `mikamika06/rattle-wasm`'s `host/browser.mjs` in headless Chrome with `hello/src/main.rt` and prebuilt stdlib `.interface` files mounted in the in-memory VFS.
5. **Pass condition:** Chrome reports a clean type-check on valid `hello` and reports the exact native type error when a deliberate type bug is introduced, with zero traps or stack overflows.

---

## Decision Needed from Ray Before Starting Part C1

Because our C2.b experiment proved **`rattle/compiler/antt-facade` is only 1 line away from compiling to `wasm32-wasip1`**, there are two ways to implement Part C1 (`RATTLE_EMIT_ANTT=<dir>` inside `rattle/compiler/antt-facade`, keeping normal builds byte-for-byte unchanged and avoiding a multi-hour full `.rt` compiler bootstrap on Kaggle):

| Option | What `RATTLE_EMIT_ANTT=<dir>` emits | Pros | Cons |
|---|---|---|---|
| **C1-B (Recommended)** | Serialized `antt_facade::Project` snapshots (JSON/binary) + referenced interface files, checked by both native `antt-facade` replay CLI and our new **`antt-facade.wasm`** in Chrome | **100% lossless** (all 30+ `Term` variants, `Preorder`, `Snippet`, `Signature`, `Levels`, `Path` replayed verbatim by `antt-facade`'s own code); **directly builds and proves the exact `antt-facade.wasm` + serialization bridge needed for C2 Milestone 2!** | Emitted files are structured data (plus readable `.antt` snippets inside), not standalone hand-editable `.antt` files |
| **C1-A** | Human-readable standalone `.antt` files pretty-printed from `antt_facade::Project` + `.iantt` interfaces, checked by unmodified `antt` / `antt.wasm` | Outputs are plain `.antt` text readable by humans and runnable directly in our existing `web/antt-test` page | Must write and validate a new pretty-printer for all ~30 `Term` variants + universe-level/signature syntax; risk of subtle syntax/precedence mismatches that aren't needed for C2 Milestone 2 |

**Per C2 instructions, we stop here and wait for Ray to review `REPORT-c2.md` and confirm C1-B vs C1-A before starting Part C1.**
