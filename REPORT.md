# RattleForge Step 1 Report (`T-05`): Compiling and Running AnTT as WebAssembly

- **Repository / Branch:** `raysaeed/RattleForge` — branch `antt-wasm`
- **Upstream Base Commit:** `anthropics/rattle` @ `3237c1496bb7566637d2bacf51c67d8c984d4e56` (all upstream `LICENSE` and `NOTICE` files preserved untouched; `rattle/` untouched)
- **Toolchain (pinned by `antt/rust-toolchain.toml`):** `nightly-2026-08-15` (`rustc 1.99.0-nightly (d453bdd8f 2026-08-14)`, LLVM 23.1.0)
- **WASI Runtime Tested:** Wasmtime `v51.0.2` (`64d947f7a 2026-12-17`) on Linux x86-64 (4 cores, 15 GiB RAM + 8 GiB swap)
- **Date:** 2026-12-20 / 2026-12-21 UTC

> **Fact vs. Guess Convention:** Throughout this report, empirically observed outputs, file paths, compiler errors, test results, and official documentation quotes are tagged **[CONFIRMED]**. Estimates, effort ratings, and forward-looking browser/Rattle projections not yet measured directly are tagged **[ESTIMATE / GUESS]**.

---

## Executive Summary

- **[CONFIRMED]** The main AnTT CLI binary (`antt`, backed by the fast `antt-judge` kernel and `antt-elab` elaborator) and `antt-export` both **compile, link, and build cleanly** to `wasm32-wasip1` using `panic = "unwind"` via standardized WebAssembly exception handling (`try_table`/`exnref`) and `-Zbuild-std=std,panic_unwind`.
- **[CONFIRMED]** All **24 AnTT library and binary crates** (every workspace crate except the host-only `tools/agda2antt` driver) pass `cargo check` with 0 errors on **both** `wasm32-wasip1` and `wasm32-wasip1-threads`.
- **[CONFIRMED]** Running `antt.wasm` under Wasmtime `v51.0.2` against 5 real fixtures (cubical core accept, surface HIT accept, surface normal form, core `TypeMismatch` reject, and `--step-limit 10` resource-limit recovery) matched native Linux `target/debug/antt` **byte-for-byte** on exit code, stdout, and stderr — including runtime unwinding across both `antt-judge` and `antt-values`.
- **[CONFIRMED]** Native Linux behavior is unchanged: **927 / 927** native unit and integration tests run before and after the changes passed identically (0 failures).
- **[CONFIRMED]** Two workspace binaries remain non-Wasm: `antt-core` (because its `antt-proved-store` backend is hard-wired to 64-bit pointer packing and raw `mmap`/`munmap`/`madvise`) and `tools/agda2antt` (host CLI tool with 64-bit `usize` shifts `1 << 40`/`1 << 41`).
- **Verdict:** **Conditional GO** for AnTT (`antt-judge` + `antt-elab`) in the browser — feasible technically today without weakening proof checking, provided Step 2 solves (a) deterministic `.iantt` artifact stamps for pre-checked stdlib loading, (b) wasm32 memory budgeting under the 4 GiB / 2 GiB browser limits (given Ray's 1.2 GB Linux RSS baseline for `//tests/programs/hello`), and (c) release binary size optimization.

---

## 1. Before / After Error List per Crate

### 1.1 Baseline `wasm32-wasip1` (upstream commit `3237c1496`, before changes)

Command: `cargo check --keep-going --target wasm32-wasip1`

| Crate | Before (Upstream `3237c1496`) | After (`antt-wasm` + Wasm EH `-Zbuild-std`) | Notes |
|---|---|---|---|
| `antt-appendvec` | **15 errors** (`libc::{rlimit, getrlimit, RLIMIT_AS, RLIM_INFINITY, PROT_READ, PROT_WRITE, PROT_NONE, mmap, MAP_PRIVATE, MAP_ANONYMOUS, MAP_FAILED, mprotect, munmap}`) | **0 errors** (`cargo check` & `cargo build`) | Heap-backed `Region` + `512 MiB` virtual-budget stub on wasm (`ac26b8b9b`). |
| `libmimalloc-sys v0.1.49` | **1 build-script error** (`clang --target=wasm32-wasip1` failed to find `bits/libc-header-start.h` via host `/usr/include/wchar.h`) | **Not built on wasm** | Gated `mimalloc` dependency behind `[target.'cfg(not(target_family = "wasm"))'.dependencies]` in `antt`, `antt-core`, `antt-export`, `agda2antt` (`43c3e9596`, `563058614`). |
| `antt-values` | **20 errors** (1 `compile_error!` requiring `panic = "unwind"`; 19 `libc` errors: `RLIMIT_AS`, `RLIMIT_DATA`, `rlimit`, `getrlimit`, `mmap`, `MAP_PRIVATE`, `MAP_ANON`, `MAP_NORESERVE`, `PROT_READ`, `PROT_WRITE`, `MAP_FAILED`, `munmap`, `madvise`, `MADV_FREE`) | **0 errors** (`cargo check` & `cargo build`) | Unwind satisfied by Wasm EH; heap-backed `Raw`/`Words` + `512 MiB` `address_space()` stub (`25941eb55`). |
| `antt-judge` | **20 errors** (1 `compile_error!` requiring `panic = "unwind"`; 19 identical `libc` `getrlimit`/`mmap`/`munmap`/`madvise` errors) | **0 errors** (`cargo check` & `cargo build`) | Same heap-backed `Raw`/`Words` + `512 MiB` `address_space()` stub (`db8a9fe51`). |
| `antt-meter` | **1 error** (`E0433`: `std::os::unix` missing for `FileExt::read_at`) | **0 errors** (`cargo check` & `cargo build`) | Stubbed `/proc` + cgroup reads on wasm; inline run on single-threaded wasm (`8ea3284e4`). |
| `antt-process-sys` | **13 errors** (`libc::{sighandler_t, signal, SIG_ERR, SIGABRT, SIG_DFL, raise, tcgetpgrp, getpgrp, kill}`) | **0 errors** (`cargo check` & `cargo build`) | Stubbed signal/pgrp/kill functions on wasm (`c947d3ace`, `998081977`). |
| `antt-proved` | **1 error** (`compile_error!` requiring `panic = "unwind"`) | **0 errors** on `cargo check` (blocked at `cargo build` by `antt-proved-store`, see below) | Unwind check satisfied by Wasm EH. |

### 1.2 Hidden Downstream Crates (Uncovered After Wave 1 Fixes)

These crates were skipped by Cargo in the baseline run because their dependencies failed.

| Crate | Errors Uncovered After Wave 1 | After (`antt-wasm`) | Notes |
|---|---|---|---|
| `antt-elab` | **14 compile errors** (12 `std::os::unix::fs::{FileExt, MetadataExt}` missing in `interface.rs` & `session/below.rs`; 2 32-bit `const` size assertions: `size_of::<Part>() <= 4 * size_of::<usize>()` in `message.rs:146` and `size_of::<Head>() == 24` in `ast.rs:1306`) + **2 WASI runtime failures** (`std::process::id()` panic in `artifact.rs`, `atomic_write.rs`, `below.rs`; `std::fs::canonicalize()` returning `Unsupported` in `project.rs`, `project/file.rs`, `session/checks.rs`) | **0 errors** (`cargo check` & `cargo build` on `wasm32-wasip1`; `cargo check` on `wasm32-wasip1-threads`) | Switched to `std::os::wasi::fs::{FileExt, MetadataExt}` (`#![cfg_attr(target_os = "wasi", feature(wasi_ext))]`), adjusted 32-bit size assertions (`<= 32` / `<= 24`), guarded `process::id()` and `canonicalize()` (`21b869952`, `998081977`, `eeab8065a`). |
| `antt-cli` | **0 compile errors**; **2 WASI runtime panics** (`std::process::id()` in `lib.rs:622,1959`) | **0 errors** (`cargo check` & `cargo build`) | Guarded `process::id()` on wasm (`998081977`). |
| `antt` (main binary) | **0 errors** after `mimalloc` & `antt-elab` fixes | **0 errors** — **builds & links `antt.wasm` (106.88 MiB dev)** | Verified live in Wasmtime `v51.0.2`. |
| `antt-export` (binary) | **0 errors** after `mimalloc` & `antt-elab` fixes | **0 errors** — **builds & links `antt-export.wasm`** | Verified with `cargo build -p antt-export --target wasm32-wasip1`. |
| `antt-terms`, `antt-text`, `antt-refiner`, `antt-tactics`, `antt-bytes`, `antt-ide`, `antt-matches`, `antt-tree`, `antt-native`, `antt-formats`, `antt-lsp`, `antt-proved-wide`, `antt-proved-kernel` | **0 errors** | **0 errors** on both `wasm32-wasip1` and `wasm32-wasip1-threads` | Required zero source changes. |
| `antt-proved-store` (blocks `antt-core` binary) | **0 errors** on `cargo check`, **6 `arithmetic_overflow` errors** on `cargo build` (`1 << 45` in `hint.rs:236`; `>> 48`, `>> 32`, `<< 32` in `raw.rs:71,316,340,402,408`) plus unresolved `extern "C" { mmap, munmap, madvise }` | **Still fails `cargo build`** (intentionally not forced) | `antt-core/src/lib.rs:243` explicitly notes `"the proved kernel runs on Linux alone; use --kernel new"`. |
| `tools/agda2antt` | **2 errors** (`E0080` in `uncurry.rs:1409,1413`: `const RIGID: usize = 1 << 40; const FORCED: usize = 1 << 41;`) | **Still fails `cargo check`** (intentionally not forced) | Host-only Agda CLI conversion tool; not part of AnTT proof checking. |

### 1.3 `wasm32-wasip1-threads` Workspace Check

- **[CONFIRMED]** `cargo check --workspace --exclude agda2antt --target wasm32-wasip1-threads -Zbuild-std=std,panic_unwind` (with `-Cpanic=unwind -Ctarget-feature=+exception-handling -Cllvm-args=-wasm-use-legacy-eh=false`) finished with **0 errors** across all 24 AnTT crates (only the expected rustc warning about unstable `-Ctarget-feature=+exception-handling`).

---

## 2. Every Stub / Wasm Adaptation and What It Gives Up

All changes are strictly gated behind `#[cfg(target_family = "wasm")]`, `#[cfg(target_os = "wasi")]`, or `#[cfg(target_pointer_width = "32")]`, leaving Linux x86-64 code paths identical.

| Commit | File(s) | What Changed on Wasm | What It Gives Up |
|---|---|---|---|
| `ac26b8b9b` | `antt/crates/antt-appendvec/src/reserve.rs` | `Region` uses `std::alloc::alloc_zeroed`/`dealloc` instead of `mmap(PROT_NONE)` + `mprotect(PROT_READ\|PROT_WRITE)` + `munmap`. `commit()` only bumps the logical committed watermark without OS page protection changes. `address_space_limit()` returns `Some(512 << 20)` (512 MiB) instead of `getrlimit(RLIMIT_AS)`. | **1. No lazy virtual-memory overcommit:** the entire reserved capacity is backed immediately in Wasm linear memory rather than demand-paged on touch. **2. No `PROT_NONE` guard pages:** out-of-bounds bugs past the committed watermark would hit zeroed memory instead of trapping `SIGSEGV`. **3. Capped arena sizing:** `ArenaCapacity::for_this_process()` sizes to a 512 MiB budget (~128 MiB node arena) instead of `ArenaCapacity::LARGE` (~27 GiB), which is necessary on 32-bit Wasm (max 4 GiB total / 2 GiB per allocation) but caps maximum single-process term count. |
| `25941eb55` | `antt/crates/antt-values/src/raw.rs` | `Raw` and `Words` use `alloc_zeroed`/`dealloc` instead of `mmap(MAP_NORESERVE)`/`munmap`. `release_tail()` zeroes the tail slice in place instead of `madvise(MADV_FREE)`. `address_space()` returns `512 << 20` instead of `min(RLIMIT_AS, RLIMIT_DATA)`. | **1. No OS page reclamation on reset:** `madvise(MADV_FREE)` is replaced with in-place zeroing, so physical/linear memory stays committed inside the Wasm heap until process exit. **2. Eager allocation:** `Words` (~32 MiB) is allocated up front rather than lazily faulted. **3. Fixed 512 MiB budget** (no `ulimit` introspection). |
| `db8a9fe51` | `antt/kernels/judge/src/raw.rs` | Same heap-backed `Raw`/`Words` + in-place zeroing in `release_tail()` + `512 << 20` `address_space()` as `antt-values`. | Same trade-offs as `antt-values` (~64 MiB upfront `Words` arena; no OS page reclamation via `MADV_FREE`; fixed 512 MiB ceiling). **Proof checking logic inside `antt-judge` is completely untouched.** |
| `c947d3ace`, `998081977` | `antt/crates/antt-process-sys/src/lib.rs` | `install_signal` returns `Ok(())` (no-op); `abort_loudly` calls `std::process::abort()`; `is_foreground` returns `false`; `pid_alive` returns `false` (no PIDs on WASI). | **1. No `SIGINT`/`SIGTERM` graceful signal handler** (host runtime / Web Worker termination cancels the run instead). **2. `abort_loudly` emits a Wasm `unreachable` trap** rather than POSIX `SIGABRT`. **3. `is_foreground` always `false`:** interactive TTY progress bar is disabled (clean for browser/WASI). **4. `pid_alive` always `false`:** stale lock/temp-file PID checks assume no foreign process owns a PID. |
| `8ea3284e4` | `antt/crates/antt-meter/src/lib.rs` | `procfs` (`/proc/self/status`, `/proc/self/cgroup`) and cgroup memory limit readers return `None`/zeros; `budget()` returns `None` ("unknown"); `Meter::run()` executes inline on single-threaded wasm (`not(target_feature = "atomics")`) instead of spawning a background sampler thread. | **1. No OS RSS or cgroup memory ceiling enforcement:** AnTT cannot proactively refuse work based on cgroup limits; memory exhaustion is governed by Wasm linear memory growth failure / host limits. **2. No background RSS sampling** on single-threaded wasm (`antt --rss` / memory metering reports unknown/0). |
| `43c3e9596`, `563058614` | `antt/crates/{antt,antt-core,antt-export}/Cargo.toml`, `src/main.rs`; `antt/tools/agda2antt/...` | `mimalloc` dependency and `#[global_allocator]` are excluded on `target_family = "wasm"`; Wasm uses Rust's default allocator (`dlmalloc` in `std`). | Gives up `mimalloc`'s multi-threaded allocation speedups on Wasm (single-threaded Wasm doesn't suffer cross-thread lock contention anyway; if multi-threaded Wasm is adopted later, allocator contention should be benchmarked). |
| `21b869952` | `antt/crates/antt-elab/src/{lib.rs,interface.rs,session/below.rs,message.rs,ast.rs}` | Uses `std::os::wasi::fs::{FileExt, MetadataExt}` (enabled by `#![cfg_attr(target_os = "wasi", feature(wasi_ext))]`) instead of `std::os::unix::fs`. Relaxes two 64-bit `size_of` static assertions on 32-bit targets (`Part <= 32` bytes instead of `<= 4 * usize` = 16 bytes; `Head <= 24` instead of `== 24`). | Uses nightly `wasi_ext` feature (already on pinned nightly `2026-08-15`). On 32-bit targets, `Part` is slightly larger relative to pointer width (24–32 B vs 16 B) because it holds 64-bit fields/indices; no functional loss. |
| `998081977` | `antt/crates/antt-elab/src/{artifact.rs,atomic_write.rs,session/below.rs}`, `antt/crates/antt-cli/src/lib.rs` | Substitutes `0u32` for `std::process::id()` on `target_family = "wasm"` (since Rust `std` unconditionally panics with `"no pids on this platform"` on WASI). | Temporary filenames (`.tmp.0.<hex>`, `unidentified-0-<nanos>`) do not carry an OS PID. Collision avoidance still relies on timestamp/counter + `O_EXCL` (`create_new(true)`), which is safe within a single-instance browser/WASI sandbox. |
| `eeab8065a` | `antt/crates/antt-elab/src/{project.rs,project/file.rs,session/checks.rs}` | On `target_os = "wasi"`, `has_a_real_path()` returns `Ok(())`, and `project/file.rs` + `session/checks.rs` fall back to `resolved()`/`to_path_buf()` instead of failing when `std::fs::canonicalize()` returns `ErrorKind::Unsupported`. | Gives up symlink deduplication across mounted project folders on WASI. In a virtual browser filesystem without symlinks, lexical path normalization (`resolved()`) is sufficient; if symlinks exist in a WASI preopened host directory, two symlinked paths to the same folder will not be unified. |

---

## 3. Unwinding and Threads (Official Docs & Empirical Results)

### 3.1 Official Documentation Cited

1. **Rust `wasm32-wasip1` target:** <https://doc.rust-lang.org/rustc/platform-support/wasm32-wasip1.html> — Tier 2 target; default `panic = "abort"`; no threads (`std::thread::spawn` returns `Unsupported`).
2. **Rust `wasm32-wasip1-threads` target:** <https://doc.rust-lang.org/rustc/platform-support/wasm32-wasip1-threads.html> — Tier 2 target; enables `+atomics`, `+bulk-memory`, `+mutable-globals`, shared linear memory, and `wasi-threads` (`wasi:thread-spawn`).
3. **Rust `wasm32-unknown-unknown` target:** <https://doc.rust-lang.org/rustc/platform-support/wasm32-unknown-unknown.html> — documents `panic = "abort"` default and Wasm unwinding status (note: contains an outdated sentence claiming WASI doesn't support unwinding, disproved empirically below on `nightly-2026-08-15`).
4. **WebAssembly Feature Status / Roadmap:** <https://webassembly.org/features/> — tracks browser/runtime support for standardized Exception Handling (`exnref`), Threads (`SharedArrayBuffer`), and Memory64.
5. **MDN `try_table` (Standardized Wasm Exception Handling):** <https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Exception_handling/try_table> — Baseline support: **Chrome/Edge 137+**, **Firefox 131+**, **Safari 18.4+**.
6. **MDN `WebAssembly.Exception`:** <https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Exception> — JS/Wasm exception interop.
7. **MDN `SharedArrayBuffer`:** <https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer> — **Chrome 68+**, **Firefox 79+**, **Safari 15.2+**, strictly gated on `self.crossOriginIsolated === true`.
8. **MDN COOP & COEP Headers:**
   - <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Opener-Policy> (`Cross-Origin-Opener-Policy: same-origin`)
   - <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy> (`Cross-Origin-Embedder-Policy: require-corp` or `credentialless`)
9. **Wasmtime Proposals Support:** <https://docs.wasmtime.dev/stability-wasm-proposals.html> — standardized Wasm Exception Handling (`exnref`) supported by default in Wasmtime 47+ (tested on `v51.0.2`).
10. **Rust Compiler Team Issue #1039 (Wasmtime dropping `wasi-threads`):** <https://github.com/rust-lang/compiler-team/issues/1039> — documents Wasmtime removing `wasi-threads` support (`-Sthreads`) as WASI moves toward WASIp3 async/components.

### 3.2 How Unwinding Was Handled (`panic = "unwind"`)

- **[CONFIRMED]** AnTT requires `panic = "unwind"` in `antt-values`, `antt-judge`, and `antt-proved` to recover cleanly from resource limits (`ResourceLimit`, `OutOfStack`, step/byte budgets) without aborting the session. We did **not** switch AnTT to `panic = "abort"` or remove any error recovery.
- **[CONFIRMED]** Pinned toolchain `nightly-2026-08-15` ships `self-contained/libunwind.a` in the rustup sysroot for both `wasm32-wasip1` and `wasm32-wasip1-threads`, and `library/unwind/src/lib.rs` explicitly enables `libunwind` for `all(target_os = "wasi", panic = "unwind")`.
- **[CONFIRMED]** Building with:
  ```bash
  RUSTFLAGS="-Cpanic=unwind -Ctarget-feature=+exception-handling -Cllvm-args=-wasm-use-legacy-eh=false -Clink-arg=-zstack-size=16777216" \
    cargo build -p antt --target wasm32-wasip1 -Zbuild-std=std,panic_unwind
  ```
  emits standardized Wasm Exception Handling (`try_table` + `exnref` + Wasm `tag` section, **not** the deprecated legacy `try`/`catch` proposal).
- **[CONFIRMED]** **Shadow stack sizing (`-Clink-arg=-zstack-size=16777216`) is essential:** `antt-terms::STACK_BYTES` is 1 GiB, and `StackBudget::at_thread_entry(STACK_BYTES)` computes a stack floor of `here.saturating_sub(1 << 30).saturating_add(1 << 20)` (= 1 MiB). With LLVM's default 1 MiB Wasm shadow stack, AnTT would immediately hit `OutOfStack`. Setting a 16 MiB shadow stack (and passing `-W max-wasm-stack=16777216` to Wasmtime) gives ~15 MiB of usable stack before `StackBudget` fires cleanly.
- **[CONFIRMED]** Runtime unwinding was verified in two ways under Wasmtime `v51.0.2`:
  1. Minimal probe crate: `std::panic::catch_unwind(|| std::panic::resume_unwind(Box::new(42u32)))` → `CAUGHT_UNWIND_OK=42`.
  2. Real AnTT proof check with `--step-limit 10` on `AccumulatorBeneathPendingCube.antt`: **both** `antt-judge` (kernel door unwind on `ℕ`) and `antt-values` (elaborator unwind on `S¹`) unwound cleanly, were caught without aborting, produced byte-for-byte identical `ResourceLimit` + `DependsOnUnadmitted` diagnostics as native Linux, and exited with code `3`.

### 3.3 How Threads Were Handled (`wasm32-wasip1` vs. `wasm32-wasip1-threads`)

- **[CONFIRMED]** On `wasm32-wasip1` (single-threaded): `std::thread::spawn` returns `Err(Unsupported)` (os error 58). AnTT's parallel paths in `antt-elab` (`walks.rs`, `below.rs`, `tree.rs`, `by_need.rs`), `antt-text` (`pool.rs`), and `antt-cli` (`progress.rs`) already gracefully fall back to inline execution when `-j 1` is passed or spawning fails. Only `antt-meter::run()` required an explicit inline fallback on `all(target_family = "wasm", not(target_feature = "atomics"))`.
- **[CONFIRMED]** On `wasm32-wasip1-threads`: the entire 24-crate AnTT workspace (`--exclude agda2antt`) passes `cargo check` with 0 errors (using `-Zbuild-std=std,panic_unwind` and Wasm EH). A minimal `wasm32-wasip1-threads` binary with unwinding also builds and links cleanly.
- **[CONFIRMED]** However, **Wasmtime `v51.0.2` cannot execute `wasm32-wasip1-threads` binaries** (`Error: the -Sthreads flag is no longer supported`, matching `rust-lang/compiler-team#1039`).
- **[CONFIRMED] Browser threading implications:** Running `wasm32-wasip1-threads` (or `wasm32-unknown-unknown` with `+atomics` + Web Workers) in browsers requires `SharedArrayBuffer`, which requires serving the playground with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`) headers. That is straightforward on static hosts (Cloudflare Pages/Workers, Netlify, Vercel) as long as third-party embeds don't break COEP.
- **[ESTIMATE / GUESS]** For a browser playground checking a user's single program against a **pre-checked** standard library, running **single-threaded `antt` inside a dedicated Web Worker** (so the UI thread never freezes) is simpler, avoids COOP/COEP constraints, avoids `SharedArrayBuffer` memory overhead, and works today without needing `wasi-threads`. Multi-threaded elaboration can be revisited later only if user-program check latency demands it.

---

## 4. What Still Fails (and Difficulty Assessment)

| Item | Status | Exact Cause | Difficulty **[ESTIMATE / GUESS]** |
|---|---|---|---|
| **1. `antt-proved-store` & `antt-core` binary** | **[CONFIRMED] Fails `cargo build`** (6 `arithmetic_overflow` errors + raw `mmap`/`munmap`/`madvise` FFI) | `kernels/proved/store/src/{hint.rs,raw.rs}` packs 48-bit pointers and 32-bit lengths into `usize` (`1 << 45`, `>> 48`, `>> 32`, `<< 32`) and maps 128 GiB virtual arenas (`1 << 37`). `antt-core/src/lib.rs:243` explicitly states the proved kernel is Linux-only. | **Hard / Unnecessary for RattleForge:** `antt` itself uses `antt-judge`, not `antt-proved`. Porting `antt-proved-store` would require rewriting its pointer tagging and 128 GiB arena layout (or targeting `wasm64`). Skip it unless the slow reference kernel is ever needed in-browser. |
| **2. `tools/agda2antt`** | **[CONFIRMED] Fails `cargo check`** (2 `E0080` errors in `uncurry.rs:1409,1413`) | `const RIGID: usize = 1 << 40; const FORCED: usize = 1 << 41;` overflow 32-bit `usize`. | **Trivial (`u64`) / Unnecessary:** Host-only Agda converter CLI; not needed in the browser. |
| **3. Pre-checked `.iantt` stdlib loading (`artifact.rs` + `antt-elab/build.rs`)** | **[CONFIRMED] Runtime cache disabled on WASI** | Two coupled mechanisms: (a) `artifact.rs:455-462` reads `/proc/self/exe` for an ELF `NT_GNU_BUILD_ID`, which fails on WASI and falls back to a per-run timestamp `unidentified-0-<nanos>`, setting `build_is_identified() == false` and rejecting `.iantt` files from other runs; (b) `antt-elab/build.rs:8-10` hashes Cargo's `TARGET`, flags, and cfgs into `SOURCE_STAMP`, so Linux `antt` (`src-f6b2a044...`) and `antt.wasm` (`src-e569b62c...`) have **different** `SOURCE_STAMP` values. | **Small–Medium (1–2 days):** Add a deterministic wasm build ID (e.g., build-time stamp or embedded Wasm custom section) so `build_is_identified() == true` on wasm, and pre-check the Rattle stdlib in CI using the **exact same `antt.wasm` under Wasmtime** (preserves 100% soundness with zero trust relaxation). |
| **4. `wasm32-wasip1-threads` execution in Wasmtime 51** | **[CONFIRMED] Builds/checks cleanly; Wasmtime 51 refuses `-Sthreads`** | Wasmtime removed `wasi-threads` support (`compiler-team#1039`). | **Medium (if browser multi-threading is ever wanted):** Use `wasm-bindgen-rayon` / Web Worker thread shims on `wasm32-unknown-unknown` or a WASI-threads browser polyfill; not needed if running single-threaded in a Web Worker. |
| **5. `antt-terms::try_with_large_stack` (used by `antt-export`)** | **[CONFIRMED] Spawns a thread unconditionally** (`crates/antt-terms/src/lib.rs`) | Not called by `antt` (which runs on the main thread's 16 MiB Wasm stack), but `antt-export` calls it and would fail on single-threaded WASI. | **Trivial (5 lines):** Run inline on `all(target_family = "wasm", not(target_feature = "atomics"))` if `antt-export` is ever run in Wasm. |
| **6. Memory ceiling under real Rattle workloads (32-bit Wasm)** | **[CONFIRMED] 698–982 MiB Wasmtime peak RSS on tiny fixtures; Ray measured 1.2 GB Linux RSS on `//tests/programs/hello`** | Without `PROT_NONE` demand-paging, `antt-appendvec` + `antt-values` + `antt-judge` eagerly allocate ~250 MiB of linear memory (under our 512 MiB wasm budget), and Wasm32 is capped at 4 GiB total linear memory (typically ~2–4 GiB practical cap per browser tab, with `isize::MAX = 2 GiB` max single allocation). | **Medium–Hard (highest risk for Step 2):** Needs empirical profiling on an actual Rattle-generated `.antt` program + pre-checked stdlib. May require growable/chunked arenas instead of one contiguous upfront `alloc_zeroed` slab, or tuning arena capacities per workload. |
| **7. Binary size (`106.88 MiB` dev `.wasm`)** | **[CONFIRMED] Unstripped dev build (`opt-level = 1`)** | 77.53 MiB `code` + 25.29 MiB `name` custom section + 3.89 MiB `data`. | **Small–Medium:** Release build (`opt-level = "s"`/`"z"`, `lto = "thin"`, `strip = true`, `wasm-opt -Oz`, Brotli compression) should shrink wire download substantially **[ESTIMATE / GUESS: ~10–25 MiB Brotli, must be measured]**. |
| **8. `devloop.sh` Miri checksum gate** | **[CONFIRMED] Untested** | `devloop.sh` verifies a SHA-256 stamp (`miri-checked`) covering `antt-appendvec`, `kernels/judge`, and `kernels/proved`. Our wasm edits touched `antt-appendvec/src/reserve.rs` and `kernels/judge/src/raw.rs`. | **Trivial (if upstreaming):** Re-run Miri on the modified crates to refresh `miri-checked`. |

---

## 5. Test Results

### 5.1 Native Linux Tests (Before vs. After Changes)

**[CONFIRMED]** Ran the exact same native test suite on Linux x86-64 before edits (base commit `3237c1496`) and after all 10 commits (`eeab8065a`):

| Suite / Command | Before (`3237c1496`) | After (`eeab8065a`) |
|---|---|---|
| `cargo test -j 2 --workspace --lib --exclude antt-elab` | **792 passed, 0 failed, 1 ignored** | **792 passed, 0 failed, 1 ignored** |
| — `antt-appendvec` (lib) | 17 passed | 17 passed |
| — `antt-bytes` (lib) | 12 passed | 12 passed |
| — `antt-cli` (lib) | 10 passed | 10 passed |
| — `antt-judge` (lib) | 22 passed | 22 passed |
| — `antt-lsp` (lib) | 27 passed | 27 passed |
| — `antt-matches` (lib) | 377 passed, 1 ignored | 377 passed, 1 ignored |
| — `antt-meter` (lib) | 10 passed | 10 passed |
| — `antt-native` (lib) | 20 passed | 20 passed |
| — `antt-proved-store` (lib) | 12 passed | 12 passed |
| — `antt-refiner` (lib) | 9 passed | 9 passed |
| — `antt-tactics` (lib) | 12 passed | 12 passed |
| — `antt-terms` (lib) | 92 passed | 92 passed |
| — `antt-text` (lib) | 162 passed | 162 passed |
| — `antt-values` (lib) | 10 passed | 10 passed |
| `cargo test -j 2 -p antt-judge -p antt-proved -p antt-values --tests` | **115 integration passed, 0 failed** (`judge`: 2+29+2+32+1=66; `proved`: 8+6+5+2=21; `values`: 26+2=28) | **115 integration passed, 0 failed** (identical counts) |
| `cargo test -j 2 -p antt --test front_page --test small_texts` | **20 passed, 0 failed** (`front_page`: 2; `small_texts`: 18) | **20 passed, 0 failed** (`front_page`: 2; `small_texts`: 18) |
| **Total Verified Native Tests** | **927 passed, 0 failed, 1 ignored** | **927 passed, 0 failed, 1 ignored** |

**Explicitly NOT run (not claimed as passed):**
- `antt-elab` internal `--lib` unit tests (compilation of the 21k-line unit test modules at `opt-level = 1` exceeded the 10-minute command timeout on this 4-core VM).
- Remaining `crates/antt/tests/*` integration tests beyond `front_page` and `small_texts`.
- Full parallel `devloop.sh` (documented peak ~38 GB RAM, exceeds this VM's 15 GiB RAM) and Miri.

### 5.2 Wasmtime `v51.0.2` vs. Native Linux Proof-Check Comparison

**[CONFIRMED]** Native binary: `./target/debug/antt` (91 MiB). Wasm binary: `/tmp/antt-wasm-build/wasm32-wasip1/debug/antt.wasm` (106.88 MiB total; 81.59 MiB excluding `name` custom section).
Wasmtime invocation: `wasmtime run --dir=. -W max-wasm-stack=16777216 antt.wasm <args>`.
First cold invocation (`--version`) took `51.71s` while Wasmtime's Cranelift JIT compiled and cached the 107 MiB module; all timings below are warm-cache invocations measured side-by-side via `os.wait4`:

| Test Case | Native Exit / Wall / Peak RSS | Wasmtime Exit / Wall / Peak RSS | Exit + Stdout + Stderr Match? | Key Output |
|---|---|---|---|---|
| `--version` | `0` / `0.01s` / `8.5 MiB` | `0` / `2.04s` / `698.2 MiB` | Expected stamp diff (`bid-...` vs `unidentified-0-...`) | Confirms `build_is_identified() == false` on WASI |
| `check -j 1 --no-cache fixtures/accept/cubical/AbsurdFaces.core.antt` | `0` / `0.016s` / `16.5 MiB` | `0` / `2.267s` / `697.6 MiB` | **YES (byte-for-byte)** | `ok, 7 definition(s), 1 data declaration(s), 0 record declaration(s)` |
| `check -j 1 --no-cache fixtures/surface/accept/hits/AccumulatorBeneathPendingCube.antt` | `0` / `0.108s` / `49.8 MiB` | `0` / `2.706s` / `781.8 MiB` | **YES (byte-for-byte)** | `5 declaration(s) admitted, 0 rejected, 0 with holes` |
| `nf -j 1 --no-cache fixtures/surface/accept/hits/AccumulatorBeneathPendingCube.antt probe` | `0` / `0.103s` / `51.7 MiB` | `0` / `2.873s` / `949.4 MiB` | **YES (byte-for-byte)** | `λ (i : 𝕀). suc (suc zero)` |
| `check -j 1 --no-cache fixtures/reject/core/AClosedCallIsNoStuckTerm.core.antt` | `1` / `0.020s` / `24.8 MiB` | `1` / `2.447s` / `716.3 MiB` | **YES (byte-for-byte)** | `rejected [TypeMismatch]` |
| `check -j 1 --no-cache --step-limit 10 fixtures/surface/accept/hits/AccumulatorBeneathPendingCube.antt` | `3` / `0.096s` / `53.8 MiB` | `3` / `2.905s` / `981.9 MiB` | **YES (byte-for-byte)** | Dual-layer unwind caught in `antt-judge` (`ℕ`) and `antt-values` (`S¹`), exit `3` (`verdict step-limit`) |

**Memory observation [CONFIRMED]:** Wasmtime's `--version` baseline alone is `698.2 MiB` RSS (loading the unstripped 107 MiB debug `.wasm` + Cranelift cache). Above that baseline, AnTT's incremental memory usage was `+83.6 MiB` (surface accept), `+251.2 MiB` (`nf`), and `+283.7 MiB` (`--step-limit 10`), matching the eager ~250 MiB heap arenas allocated without `PROT_NONE` lazy overcommit.

---

## 6. GO / NO-GO View on AnTT in the Browser

### Verdict: **Conditional GO**

#### Why GO (Confirmed Strengths)
1. **[CONFIRMED] Full soundness & error recovery preserved:** Standardized WebAssembly Exception Handling (`try_table`/`exnref`) works end-to-end on AnTT's pinned toolchain (`nightly-2026-08-15`) and is already shipped across all modern browsers (Chrome/Edge 137+, Firefox 131+, Safari 18.4+). Neither proof checking nor `panic = "unwind"` resource-limit recovery had to be weakened.
2. **[CONFIRMED] Small, clean, low-risk diff:** Only 24 files (+470 / -79 lines) across the entire AnTT workspace were needed to compile `antt` and `antt-export` cleanly and pass real cubical + HIT proof checks identically to native Linux.
3. **[CONFIRMED] Single-threaded execution works naturally:** Running AnTT inside a browser Web Worker with `-j 1` avoids COOP/COEP/`SharedArrayBuffer` headaches while keeping the UI responsive.

#### Conditions Required Before Shipping (Key Risks for Step 2+)
1. **[CONFIRMED BLOCKER FOR PRE-CHECKED STDLIB] Deterministic Wasm artifact stamp:** Fix `artifact.rs` so `antt.wasm` has a deterministic build ID (instead of `unidentified-0-<nanos>`) and pre-check the Rattle stdlib in CI using the exact same `antt.wasm` binary under Wasmtime so `.iantt` files load cleanly in-browser with full soundness checks intact.
2. **[ESTIMATE / HIGHEST RISK] Real Rattle program memory footprint on wasm32:** Ray measured ~1.2 GB peak RSS on native Linux for `//tests/programs/hello` with a pre-checked stdlib. On wasm32 (4 GiB hard ceiling, ~2 GiB practical per-tab limit on mobile/Safari, and no `PROT_NONE` demand-paging), AnTT's eager upfront arena reservations + Rattle's live working set could hit OOM unless `antt-appendvec` / `antt-values` / `antt-judge` arenas are made lazily growable (chunked or sized dynamically) and profiled on an actual Rattle `hello` proof check under Wasmtime + Chromium.
3. **[ESTIMATE / MEDIUM RISK] Download & cold-start size:** A `106.88 MiB` unstripped dev `.wasm` is too large for a browser tab. Step 2 needs a `--release` build (`opt-level = "s"`/`"z"`, `strip = true`, `wasm-opt`, Brotli) measured for both wire size and browser `WebAssembly.compileStreaming` time/memory.
4. **[ESTIMATE / MEDIUM RISK] Rattle compiler itself (not evaluated in Step 1):** Making `rattle/` itself compile to Wasm (Step 2) is separate work and may surface its own native dependencies or memory spikes.

### Recommended Immediate Next Step (Before Building Any UI)
Compile `antt.wasm` in `--release` mode, add a deterministic Wasm build stamp in `artifact.rs`, and benchmark **one real Rattle-emitted `hello` proof check + pre-checked stdlib** under Wasmtime with `--max-memory` caps (e.g., 1 GiB / 2 GiB). If that fits comfortably under 2 GiB and runs in a few seconds, the browser-only playground architecture is a solid **GO**.

---

## Appendix: Commit Log on Branch `antt-wasm`

Base: `3237c1496` (`anthropics/rattle` Initial release)

1. `ac26b8b9b` — `antt-appendvec: heap-backed Region and address_space_limit on wasm`
2. `c947d3ace` — `antt-process-sys: stub POSIX signals, process groups, and kill on wasm`
3. `8ea3284e4` — `antt-meter: stub procfs/cgroup reads on wasm and run inline without threads`
4. `43c3e9596` — `allocator: use default allocator instead of mimalloc on wasm`
5. `25941eb55` — `antt-values: heap-backed allocation and address_space stub on wasm`
6. `db8a9fe51` — `antt-judge: heap-backed allocation and address_space stub on wasm`
7. `563058614` — `agda2antt: use default allocator instead of mimalloc on wasm`
8. `21b869952` — `antt-elab: use WASI FileExt/MetadataExt and 32-bit size assertions on wasm`
9. `998081977` — `wasm: avoid std::process::id() panic on WASI`
10. `eeab8065a` — `antt-elab: fall back when std::fs::canonicalize is unsupported on WASI`
11. *(this commit)* — `Add Step 1 (T-05) WebAssembly build & verification report`
