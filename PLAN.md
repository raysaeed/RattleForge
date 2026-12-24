# RattleForge Plan — Unified Core for Desktop App + Browser App

**Branch:** `rattle-c` (branched from `antt-wasm-step2` @ `d9a5d578a`; `main` untouched)  
**Upstream Rattle commit:** `anthropics/rattle` @ `3237c1496bb7566637d2bacf51c67d8c984d4e56`  
**Date:** 2026-12-21  
**Constraints:** Free-only (no paid hosting, no containers, no Hoody, no paid code-signing certificates), zero skipped/weakened/faked proof checks, Linux native behavior unchanged, target user machines: Windows Chrome (16 GB RAM) + direct desktop installs (Windows first, macOS later; no WSL2, no AVX2).

**Status tags used throughout:** `[BUILT]`, `[TESTED]`, `[PLANNED]`, `[NOT RUN]`.

---

## 1. Architecture: One Shared Core, Two Apps

Both the **Browser App** and the **Desktop App** share the same compiler frontend, proof engine, pre-checked stdlib cache, and web editor UI:

| Component | Role | Browser App (Chrome) | Desktop App (Tauri) | Status |
|---|---|---|---|---|
| **AnTT Proof Engine** (`antt` + `antt-facade`) | Type-checks & proves obligations (`contracts`, `theorem`) | `antt-facade.wasm` in Web Worker #2 (`ANTT_WASM_STACK=640K`) | Stage 1: `antt-facade.wasm` in Wasmtime; Stage 2 (later): native multithreaded Rust | `[BUILT]` `[TESTED]` (Stage 1 Wasm); `[PLANNED]` (Stage 2 Windows native) |
| **Obligation Boundary** (`.rproj` + ~12 RPC calls) | Replaces 141 fine-grained FFI shims; avoids 64-bit Rattle / 32-bit Rust ABI mismatch | Byte-buffer RPC between Web Worker #1 and #2 | Byte-buffer RPC between frontend and Wasmtime/Rust backend | `.rproj` recorder & replay `[BUILT]` `[TESTED]`. The 12 calls turned out not to be needed: `tools/prover-wasm` joins the two halves with a small generated module, so all of the shims are called from WebAssembly `[BUILT]` `[TESTED]` in Chromium 158 on Linux (section 7) |
| **Rattle Frontend** (69 crates / 497k LOC, zero FFI; 83 crates / 686k LOC with prover) | Parses, resolves, type-checks, emits MIR / obligations (no x86-64 backend, no AVX2) | `rattle-frontend.wasm` via `mikamika06/rattle-wasm` in Web Worker #1 | Option (a) Wasmtime Rust host OR Option (b) Tauri WebView JS host (decided after Phase 2 trial) | `rattle-frontend.wasm` `[BUILT]` `[TESTED]` in Node and in Chrome on Linux (section 3); Chrome on Windows `[NOT RUN]` |
| **Pre-Checked Stdlib Cache** | `rattle/logic/*` + `library/{core,os,access,heap,global,alloc,std}` interfaces & checked logic | Downloaded in ≤20 MiB static chunks, cached in OPFS/IndexedDB | Read directly from local disk | In the browser `[BUILT]` `[TESTED]` in Chromium 158 on Linux (`tools/prover-wasm/pack.mjs`: 38 pieces, 141 MB to download once, 1.28 GB in OPFS. With what the final verdict needs: 93 pieces, 290 MB, 3.10 GB). Desktop `[PLANNED]`. Sizes `[TESTED]` (REPORT-c1.md section 5): checked logic 157 MB, 67 MB gzipped; contracts 509 MB (core) and 417 MB (std); theorems 870 MB and 853 MB. Packed with zstd: logic and contracts 117 MB, all of it 249 MB (section 6) |
| **Editor UI & Installers** | Code editor, diagnostics, run user Rattle code via `rattle-wasm` | Static web app (free GitHub Pages / Cloudflare Pages) | Tauri desktop app: unsigned Windows `.exe`/`.zip` first, unsigned macOS `.dmg` later | Editor page `[BUILT]` `[TESTED]` in Chromium 158 on Linux (`web/app/`), with a Prove button that checks the contracts of the program's own code; on Windows the third version opened on one PC, and the new look and the Prove button are `[NOT RUN]`. Installers `[PLANNED]` |

---

## 2. Soundness Invariant & Closed Interface Fallback (`[BUILT]` `[TESTED]`)

**Rule:** An interface may only carry the replaying binary's build stamp if that same binary checked it. Never rewrite or relabel a stamp, and never silently fall back to an interface produced by a native Linux run.

### What was fixed
- **`rattle/compiler/antt-facade/src/emit.rs` (`replay_rproj`):** `[BUILT]` `[TESTED]` Removed the silent fallback to `bundle_dir/interfaces/<hash>.iantt` in both `OP_ADD_INTERFACE` and `OP_ADD_STORED_INTERFACE`. Any missing `interface_map` entry now returns a hard error (`soundness error: op N ... requires a re-checked interface for hash ..., but none was provided via --map-interface`).
- **`tools/antt-facade-replay/replay-bundle.mjs`:** `[BUILT]` `[TESTED]` Removed mounting `bundle/interfaces` into the Node/Chrome Wasm VFS completely, and added an upfront assertion before every step failing hard if any required upstream `input_interfaces` hash was not produced by the current replaying binary.

### Soundness test matrix (`rattle/compiler/antt-facade/tests/emit.rs` & `tools/antt-facade-replay/test-soundness.mjs`)

| Test Case | What It Tests | Native Linux | `antt-facade-replay.wasm` | Result |
|---|---|---|---|---|
| **(a) Missing re-checked interface** | Replay step 2 (`add_stored_interface`) & step 3 (`add_interface`) with empty `interface_map`, plus `replay-bundle.mjs` with step 1 manifest removed | Hard error (exit 2) | Hard error (exit 2) | `[TESTED]` — **PASS** |
| **(b) Interface from a different build** | Feed genuine native Linux `claims.iantt` into `antt-facade-replay.wasm`, AND genuine Wasm `claims.iantt` into native Linux `antt-facade-replay` | **AnTT itself refuses** (exit 1) | **AnTT itself refuses** (exit 1) | `[TESTED]` — **PASS** |
| **(c) Tampered interface** | Flip 1 byte in a validly re-checked interface (stored & inline) | Rejected: `"an interface is damaged"` | Rejected: `"an interface is damaged"` | `[TESTED]` — **PASS** |

**Confirmed answer on (b) — Does AnTT itself refuse a cross-build interface?**  
**YES `[TESTED]`.** Both native Linux and `antt-facade-replay.wasm` reject interfaces written by the other build inside AnTT's own loader with the exact error:
> `module \`Host.claims\`: it is not at hand, and the part of it from a lower step of the build cannot be used: another build of antt wrote it. Run that step again with this build of antt`

---

## 3. Phase 2 Go/No-Go Trial: Frontend MIR → `mikamika06/rattle-wasm`

**Trial status:** **GO, 7 of 7 outputs match native byte for byte** `[TESTED]` (2026-12-22, Node 22.24.0, 4 cores, 16 GB). The first run, on Kaggle, was PARTIAL (2 of 3): `rattle-wasm` had no code for `u128` min and for casts from 128 bits to floats. Both are added in our copy, `tools/rattle-wasm` (see its `RATTLEFORGE-CHANGES.md`), and no statement of the front end is a trap any more.  
**Trial script:** `tools/frontend-wasm-trial.sh` `[TESTED]`. It replaces `tools/kaggle-phase2-trial.sh`, which had bugs, and needs no Bazel and no Kaggle.  
**Module:** 19,957,243 bytes, 6,147,011 gzipped, from 76 crates. Making it took 27 s and 184 MB. With the change to memory below, the seven outputs still match; the times and memory in the table are from before it.

| Same command, native and wasm | Output bytes | sha256, equal in both | Native time | wasm time | Node peak memory |
|---|---|---|---|---|---|
| `interface` of `hello` | 264 | `c922bf685993a7e39304da34b2eeaa014d435d774d306158864d55798b31f7d8` | 0.06 s | 1.3 s | 166 MiB |
| `mir` of `hello` | 1,838 | `71ba641bc334f12e5c4727ff0f2f9d31bd2a4338b20da38251b0613991bedb76` (a) | 0.05 s | 1.3 s | 169 MiB |
| `interface` of `compiler/base` | 49,142 | `c65a2d7d176b7053762ad9441ef3a690a6071ea165fa1d936aafca3fd761d5fe` | 0.05 s | 1.5 s | 176 MiB |
| `interface` of `library/core` | 1,107,264 | `92d491b809f5edd1659909b0862469c425d34cd38e239e80346180b1e60fb72f` | 0.85 s | 11.4 s | 337 MiB |
| `interface` of `library/std` | 956,214 | `dfafd1846edf5a681edb5b5b4666ed3dd6dc5cb6e3bacf9b1bbd2df2f352d246` | 0.77 s | 11.0 s | 304 MiB |
| `interface` of `compiler/types` | 467,414 | `0fb27e1eff475cb2a0f94e6713934eaae568c3d449e9df459ac5949aa143e3d0` | 0.11 s | 2.6 s | 206 MiB |
| `mir` of `library/core` | 3,246,742 | `9aa8bf9edc0085b64f2694d035e21902879081628621d0736dbd087ccd80121f` (a) | 0.52 s | 12.7 s | 319 MiB |

(a) A `mir` file holds the path of its source, so its hash depends on the folder. With Kaggle's path, `hello` gives Kaggle's hash, `1cc42c0c...`.

### In Chrome, and on programs with mistakes `[TESTED]`

**Result:** no difference from native in any of the 1,308 programs below, and no crash. Of 5 more programs that are huge natively too, 3 did not finish (see "Memory"). `tools/frontend-chrome-test/run.sh` runs them all again (its `README.md` describes each group). Chrome for Testing 160.0.8195.19 on Linux, in a Web Worker, with the hosts of `tools/rattle-wasm` unchanged. The seven commands of the table above also match in Chrome 153.0.8010.12.

| Programs | Count | Same exit code, messages and output as native, in Chrome |
|---|---|---|
| The seven commands of the table above | 7 | 7 |
| Every program that upstream's own tests expect to be refused: syntax, types, borrows, lifetimes, names, traits, macros, constants | 444 | 444, and native prints what upstream expects |
| Our own small programs with common mistakes, at three steps each | 111 | 111 |
| Missing, damaged and empty files, unknown options, Windows line ends, text that isn't UTF-8 | 13 | 13 |
| Upstream's programs with one to three random changes | 399 | 399 |
| Source that nests 100 to 20,000 deep, in 85 ways | 334 | 334 |

The errors and the seven commands match in Node 22 too. The deep programs did not all run in Node.

**What the front end can't tell.** It checks where a contract may stand and that its braces close, but not what is in the braces: `ensures { nonsense ((( 3 }` passes, natively too. Only AnTT reads that, so the playground can't show mistakes in contracts before the bridge exists.

**Time and memory**, each in a new browser on this 4-core cloud machine. Compiling the 19.9 MB module takes 0.1 s, because Chrome compiles each function when it is first called, so that work is in the times below.

| Command | Fetch and compile | Work | Peak memory of the page's process |
|---|---|---|---|
| `interface` of `hello` | 0.2 s | 1.0 s | 231 MiB |
| `mir` of `hello` | 0.2 s | 1.1 s | 236 MiB |
| `interface` of `compiler/base` | 0.2 s | 1.2 s | 247 MiB |
| `interface` of `library/core` | 0.2 s | 13.7 s | 400 MiB |
| `interface` of `library/std` | 0.2 s | 10.8 s | 391 MiB |
| `interface` of `compiler/types` | 0.2 s | 2.7 s | 283 MiB |
| `mir` of `library/core` | 0.2 s | 14.2 s | 412 MiB |

In a page that has run the front end once, the next runs are faster: `mir` of `hello` takes 0.6 s, and a type error is reported after 0.07 s (0.4 s the first time).

**Stack.** Nothing overflowed. Rattle's parser doesn't recurse (`compiler/syntax/src/parser.rt` says so), and no later pass ran out of stack either. Depth costs heap and time instead: most programs that nest 20,000 deep took 2 s, and the slowest 142 s. Chrome gives a worker 500 KB of stack, not the 1 MB that this plan assumed: [`kWorkerMaxStackSize`](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/bindings/core/v8/v8_initializer.cc) in Chromium is the same for 64-bit Linux and Windows. In Node, 82 of the programs that nest 1,000 deep also ran with a stack of 0.3 MB.

**Memory is the limit that can be reached.** A wasm module has 4 GiB at most. Five programs need over 1 GiB natively, so they are apart in the group `heavy`:

| Program | Native | Chrome |
|---|---|---|
| Two shapes of modules, 20,000 deep | 1.9 GiB, 4 s | Both match; 3.3 GiB, 4 s |
| A type of 5,000 references, `&&&...u8` | 1.1 GiB, 14 s | **Stops at 4 GiB** after 33 s with "heap overflow" and no message from the compiler |
| 5,000 functions, each inside the one before | 2.2 GiB, 12 s, a 602 MB output | **Stopped by us** after 10 minutes at 2.6 GiB |
| Upstream's test with 80,000 large functions, with a syntax error | 4.2 GiB, 144 s | **Stopped by us** after 10 minutes at 2.2 GiB |

The page survives a heap overflow: the next program in it ran as usual. But the playground has to say itself that memory ran out, and it needs a Stop button. When this was measured, `rattle-wasm` gave back only the block that was mapped last (see the audit below), which probably explains why wasm needs more than native. Our copy has a free list since, and the numbers above were not measured again. With upstream's open pull request 38, which adds one, the type of 5,000 references matches native at 1.9 GiB in 56 s, and the two shapes of modules need 2.0 GiB in place of 3.3. The seven commands, our own mistakes and the damaged files still match (131 of 131). That was a trial outside this repository: whether to take the patch is Ray's decision.

`[NOT RUN]`: Chrome on Windows and WebView2. Outputs should be the same there, since wasm defines them. Times will differ, and so may how much of 4 GiB Chrome can get. The stack limit is the same constant, but was measured only on Linux.

### From source to output with WebAssembly only (`tools/browser-run/`, 2026-12-22)

`[BUILT]` `[TESTED]` in Node 22.24.0, with workers of 1 MB of engine stack, and in headless Chromium 158.0.8127.0 on Linux (4 cores). `[NOT RUN]` on Windows, or in a Chrome with a window. **This path checks no proofs and no contracts.**

- **rattle-wasm as WebAssembly:** it compiles itself with no traps, and that module compiles rattle-wasm again to the same bytes as the native tool does (`ba33e826...`).
- **`test.mjs` in Node and `page-test.mjs` in Chromium, 67 of 67 as they should be in both.** 58 are compared with native code: 55 programs have the same module, output, messages and exit code, and 3 with mistakes have the same errors. The other 9 have an ending written down in `cases.mjs`: endless loops, too much output, Stop, memory and stack running out, no `main`, C code, the network, and one that native code finishes and we don't (50,000 nested calls).
- **`sweep.mjs`, 373 one-file programs of upstream's tests, compiled only:** 304 give the same module as the native tools and 69 the same errors. None differs.
- **Download:** 7,504,660 bytes compressed: front end 3.4 MB, rattle-wasm 0.2 MB, library 3.9 MB. `wasm-opt -O2` halves the two modules.
- **From source to output, in Chromium:** 0.55 to 0.62 s for `hello`, for a program of 296 lines and for most cases; 1.1 to 1.2 s for the first run after the page opens. Loading took 0.13 s from the same computer, so on the web it is the download that counts.
- **Running speed, Chromium against native `-O3`:** 1.1 s against 0.09 for floats in arrays, 1.3 against 0.12 for sorting 3 million numbers, 0.65 against 0.13 for a hash map of strings, 0.39 against 0.13 for a sieve, 0.29 against 0.09 for building trees. So 3 to 12 times slower. `wasm-opt` on the program itself takes off about a third in Node, for 0.6 s of work: not done here.
- **Memory:** about 360 MB for all of Chromium's processes in the timing runs. The front end ends with 128 MiB of WebAssembly memory and rattle-wasm with 69 MiB, one after the other, both given back after each compilation.
- **Memory given back is used again** (rattle-wasm's pull request 38 by midagedev, not merged upstream yet). A program that kept taking larger blocks ran out of memory at 4 GB before, and now ends as it does natively, with under 0.9 GB for the whole browser. In Chromium the patch changed no program's speed beyond the noise.
- **Known limits:** `tools/browser-run/README.md`.

### Static Audit of `mikamika06/rattle-wasm` @ `eddf482896cb6552ec5566c951a60f856d181f8c` (Apache-2.0), before our changes `[TESTED / AUDITED]`
- **Build model:** `mikamika06/rattle-wasm` is written in Rust/Rattle dual-compatible source (`src/*.rs`) and builds with `rattle` via `scripts/build-with-rattle.sh` against a 16-crate stage (`library/std`, `compiler/{base,limits,encoding,mir,backend/abi/layout,cli/header:file_header}`).
- **Built-in diagnostics:** Supports `--census FILE`, which outputs every statement compiled to a trap and every imported `sys.*` / `rattle.*` function.
- **Full static inventory of trap (`unreachable`) constructs in `rattle-wasm/src/`:**
  - **Foreign calls:** `FunctionRef::IndirectC`, `Rvalue::CFunctionPointer` (`"foreign functions are outside v0"` — not present in the 69-crate frontend or 76-crate `compiler/cli/bootstrap`).
  - **128-bit integer edge cases (`wide.rs`):** saturating 128-bit sum/product, checked signed 128-bit product, signed-128→float cast, saturating 128-bit cast, 128-bit widening product, 128-bit funnel shift (`intrinsic.rs:595`).
  - **SIMD/vector gaps (`vector.rs`):** `Sha256Rounds`, `Sha256Schedule`, 128-bit lanes, >64 lanes, 128-bit fold.
  - **Constant/generic forwarding gaps (`rvalue.rs`, `call.rs`):** `"a generic argument comes from a table"`, `"a generic function that calls itself at more types than this backend copies it for"`, `"a forwarded constant has no witness"`.
  - **Allocator limit (`src/runtime.rs`), fixed in our copy on 2026-12-22:** `rt.unmap_pages` only reclaims the *most recently mapped* region (LIFO); non-LIFO frees leak `wasm32` linear memory until a free-list is added.
- **What the trial measures:**
  1. Whether `rattle mir` → `rattle-wasm` finishes on the 76-crate zero-FFI `compiler/cli/bootstrap` closure (containing the 69-crate frontend).
  2. Full `--census` trap list and imported `sys.*` call list.
  3. Whether seven commands give the same output natively and in Node (`host/node.mjs`), byte for byte.
  4. Raw and gzipped `.wasm` size.
  5. Peak RSS and wall time of every step.

**Gate:** the trial passed on 2026-12-22. Whether the 12-call compiler bridge and the UI start now is Ray's decision.

---

## 4. Desktop Host Comparison: Wasmtime Rust Host vs. Tauri WebView JS Host

From our direct audit of `mikamika06/rattle-wasm/host/` (`eddf482896`), the JS host spans **1,080 LOC** across 3 core files implementing **60 `sys.*` imports + 6 `rattle.*` imports**:
- `host.mjs` (412 LOC): 23 `sys.*` (`write`, `report`, `read`, `readv`, `writev`, `preadv`, `pwritev`, `open`, `clock_gettime`, `poll`, `ppoll`, `getrandom`, `exit_group`, `exit`, 4× `ioctl_*`, `fcntl_getfl`, `sched_yield`, `sched_getaffinity`, `getpid`, `gettid`) + 6 `rattle.*` (`abort`, `trap`, `remainder`, `fused`, `fused_single`, `spawn`).
- `files.mjs` (415 LOC): 24 filesystem `sys.*` (`openat`, `getdents64`, `chdir`, `fchdir`, `getcwd`, `close`, `lseek`, `pread64`, `pwrite64`, `ftruncate`, `fsync`, `fdatasync`, `fstat`, `readlink`, `readlinkat`, `newfstatat`, `statx`, `mkdir`, `mkdirat`, `unlink`, `unlinkat`, `rename`, `renameat`, `renameat2`).
- `streams.mjs` (253 LOC): 13 pipe/fd/sleep `sys.*` (`fcntl_dupfd_cloexec`, `fcntl_getfd`, `fcntl_setfd`, `close_range_cloexec`, `pipe`, `pipe2`, `tee`, `splice`, `select`, `pselect6`, `gettimeofday`, `nanosleep`, `clock_nanosleep`).

(A single-threaded compiler frontend reading source/interface files and writing diagnostics/outputs only exercises ~25–30 of those `sys.*` calls plus `rattle.{abort,trap}`.)

### Option (a) vs. Option (b)

| Dimension | Option (a): Rewrite syscalls in Rust for Wasmtime (both frontend & AnTT in Wasmtime) | Option (b): Run frontend in Tauri WebView with existing JS host; only AnTT in Wasmtime |
|---|---|---|
| **WebView / Engine Call-Stack Limit** | **No ~1 MB limit.** Wasmtime lets us configure a multi-MB native stack (`Config::max_wasm_stack`), avoiding engine-stack crashes completely. | **Inherits WebView worker stack limit:** Windows WebView2 (Chromium) **500 KB** on 64-bit (corrected on 2026-12-22, section 3); macOS WKWebView (WebKit) ≈ **512 KB–1 MB** (tighter than Chrome!). Deeply recursive Rattle frontend passes could trap here just like AnTT did before our Step 2 fix. |
| **Filesystem & Stdlib I/O** | Direct sandboxed access to local stdlib files on disk (zero serialization overhead). | Must stream/copy stdlib `.interface` files and `.rproj` bytes across Tauri's WebView↔Rust IPC bridge into JS memory. |
| **Headless CLI / VS Code support** | **Yes** — same Rust+Wasmtime binary works as a standalone CLI `.exe` with zero WebView. | **No** — tied to a WebView (or Node.js) to run the frontend. |
| **Browser parity** | Needs separate JS host (already provided by `rattle-wasm`) for the web app. | Identical JS host (`host.mjs`/`files.mjs`) in both Desktop and Browser. |
| **Estimated Engineering Effort** | **~1–1.5 weeks** for the ~25–30 compiler-frontend syscalls in Rust Wasmtime (+**~1 week** later if full 60-syscall parity is wanted to run arbitrary user Rattle programs in desktop Wasmtime). | **~2–3 days** to wire `rattle-wasm`'s existing JS host inside a Tauri WebView Worker + Tauri IPC command calling Wasmtime AnTT. |

**Recommendation `[PLANNED]`:** Decide **immediately after** the Phase 2 trial!
- If the Phase 2 trial shows `rattle-frontend.wasm` stays well below a 512 KB–1 MB engine stack on real crates, **Option (b)** gets a working Tauri desktop app in ~2–3 days with zero syscall duplication.
- If the frontend approaches WebView's ~1 MB stack limit (or we want a standalone desktop CLI `.exe`), choose **Option (a)** (~1–1.5 weeks for the ~25–30 compiler syscalls in Rust Wasmtime).

---

## 5. Stage 2 Audit: Native AnTT on Windows (`[NOT RUN]` — Static Audit Only)

**Windows build & test status:** **`[NOT RUN]`** (this VM is Linux x86-64 without a Windows toolchain or `x86_64-pc-windows-*` rustup target; real validation requires a free GitHub Actions `windows-latest` runner).

Claude's caution was spot-on: our Step 1/2 `mmap`/signal changes were gated on `target_family = "wasm"`, **not** `cfg(not(unix))`, so native Windows does **not** automatically work yet.

### Crate-by-Crate Audit Across All AnTT Workspace Members
- **13 crates have ZERO Unix/libc dependencies (ready for Windows):** `antt-bytes`, `antt-cli`, `antt-formats`, `antt-ide`, `antt-lsp`, `antt-matches`, `antt-native`, `antt-refiner`, `antt-tactics`, `antt-terms`, `antt-text`, `antt-tree`, plus `rattle/compiler/antt-facade` (already ported to `cfg(not(unix))` on `rattle-c`).
- **2 Linux-only optional crates (not needed for RattleForge):** `antt-core` (explicitly checks `target_os = "linux"` for proved kernel), `kernels/proved/store` (Linux-only).
- **6 crates requiring real Windows code changes:**
  1. **`antt-appendvec` (`src/reserve.rs`):** Uses `libc::mmap`, `mprotect`, `munmap`, `sysconf`, `getrlimit` on `not(wasm)`. Needs Windows `VirtualAlloc`/`VirtualFree`/`GetSystemInfo` (or enabling the portable heap path under `cfg(not(unix))` first, then `VirtualAlloc` for virtual reservation).
  2. **`antt-values` (`src/raw.rs`):** Uses `libc::getrlimit`, `mmap`, `munmap` on `not(wasm)`. Needs Windows `VirtualAlloc`/`VirtualFree` (or portable `cfg(not(unix))` fallback).
  3. **`kernels/judge` (`src/raw.rs`):** Same `libc::getrlimit`, `mmap`, `munmap` on `not(wasm)`. Needs Windows `VirtualAlloc`/`VirtualFree` (or portable `cfg(not(unix))` fallback).
  4. **`antt-process-sys` (`src/lib.rs`):** Uses `libc::_exit`, `libc::signal`/`SIGABRT`/`raise`, `libc::write`, `libc::getpgrp`/`tcgetpgrp`. Needs `#[cfg(windows)]` stubs / Win32 equivalents.
  5. **`antt-meter` (`src/lib.rs:199`):** Uses `std::os::unix::fs::FileExt::read_at` for cgroup memory reading (needs `#[cfg(unix)]` gate; returns "unknown" on Windows).
  6. **`antt-elab`:** Library code already gates `FileExt` with `#[cfg(unix)]` (`interface.rs:20`), **but**:
     - `artifact.rs` reads ELF `NT_GNU_BUILD_ID` on non-wasm targets; Windows PE executables have no ELF notes, so Windows needs a genuine PE build-ID reader (or SHA-256 stamp embedded in PE like `ANTT_WASM_BUILD_ID`) for caching to work.
     - 5 test files call `std::os::unix::fs::symlink` (`project.rs:1394`, `tests/{below.rs,ide.rs,modules.rs,standing.rs}`) and must be gated or adapted for Windows symlinks.
- **`mimalloc` (`antt`, `antt-export`):** `mimalloc` supports Windows MSVC natively, or can fall back to the system allocator if build issues arise.

**Honest Stage 2 estimate:** **~1.5–2 weeks** (including PE build-ID stamping and passing all 927 AnTT tests on GitHub Actions `windows-latest`). Therefore **Desktop Stage 1 uses `antt-facade.wasm` in Wasmtime** (zero Windows-specific porting); Stage 2 native Windows AnTT is deferred until after Desktop Stage 1 works.

---

## 6. Free Installers Plan: Windows First, macOS Later (`[PLANNED]`)

No paid Apple Developer (\$99/yr) or Windows Authenticode (\$200+/yr) certificates will be purchased. All installers will be built via free GitHub Actions with published SHA-256 checksums and GitHub build provenance attestations.

### 1. Windows First (`windows-latest` on GitHub Actions)
- **Artifacts:** Portable `.zip` (unzip & run `RattleForge.exe`, no installer UAC) + Tauri NSIS `.exe` installer.
- **Exact UX opening an unsigned Windows app (Windows 11):**
  1. **Browser download warning:** Chrome/Edge may flag the new unsigned `.exe` as *"isn't commonly downloaded"* → user clicks menu → **Keep** → **Keep anyway**.
  2. **Microsoft Defender SmartScreen:** Double-clicking shows a blue modal: *"Windows protected your PC — Microsoft Defender SmartScreen prevented an unrecognized app from starting. Running this app might put your PC at risk."* → user clicks **"More info"** → **"Run anyway"**.
  3. After that one-time approval, launching the installed app opens normally without repeating SmartScreen until the user downloads a new version hash.

### 2. macOS Later (`macos-latest` on GitHub Actions)
- **Artifacts:** Unsigned Apple Silicon (`aarch64-apple-darwin`) `.dmg` (and Intel if needed).
- **Exact UX opening an unsigned macOS app (macOS 15 Sequoia / Tahoe):**
  1. Double-clicking shows Gatekeeper's dialog: *"Apple could not verify 'RattleForge' is free of malware that may harm your Mac or compromise your privacy"* with only **Move to Trash** and **Done** (macOS 15 Sequoia removed the older right-click → Open bypass).
  2. User must open **System Settings → Privacy & Security**, scroll to *"RattleForge was blocked to protect your Mac"*, click **"Open Anyway"**, authenticate with password / Touch ID, and click **"Open Anyway"** again.
  3. *(CLI/power-user alternative documented in README: `xattr -dr com.apple.quarantine /Applications/RattleForge.app`.)*

---

## 7. Complete Progress Tracker & Updated Effort Estimates

| Milestone / Work Item | Status | Honest Effort Estimate |
|---|---|---|
| Step 1 (`antt-wasm` @ `6a902a80a`): `antt.wasm` + Wasm EH + 5/5 Wasmtime checks | `[BUILT]` `[TESTED]` | Done |
| Step 2 (`antt-wasm-step2` @ `d9a5d578a`): Chrome stack fix (`640K`) + `logic/sep` | `[BUILT]` `[TESTED]` | Done |
| Part C2 (`rattle-c` @ `92e7ea6dc`): Feasibility study (`REPORT-c2.md`) | `[BUILT]` `[TESTED]` | Done |
| Part C1 Local (`rattle-c`): `RATTLE_EMIT_ANTT`, `antt-facade.wasm`, 174/174 native tests, 3/3 Chrome 158 replay, soundness (a)/(b)/(c) closed & verified | `[BUILT]` `[TESTED]` | Done |
| **Part C1, real programs** (`tools/c1-build-compiler.sh`, `tools/c1-record.sh`): patched `rattle` on `hello` + 4 examples, no Kaggle needed | Native replay `[TESTED]`, 39 of 39 match. 32-bit wasm: the core library runs out of 4 GiB (REPORT-c1.md section 5). 64-bit wasm in Chromium 158 on Linux `[TESTED]`: the logic and all five programs' own checks match, with 1.4 to 2.2 GB for the whole browser, once the library is checked ahead of time (section 6). The final whole-program verdict of all five passes there too, in 11 to 22 s with 2.2 to 2.4 GB (section 7). In Edge on Windows 11 `[TESTED]` by Ray with `web/proof-test`: a right program is accepted, a wrong one refused. The final verdict on Windows is `[NOT RUN]` | Done; the browser prover (Phase 3) can build on `tools/wasm64` |
| **Phase 2 Go/No-Go Trial (`tools/frontend-wasm-trial.sh`)**: 69-crate frontend / 76-crate `bootstrap` → `rattle mir` → `mikamika06/rattle-wasm` | `[BUILT]` `[TESTED]`, GO 7/7 | Done |
| **Phase 2 Full (Milestone 1)**: Fix `rattle-wasm` `munmap` free-list (done 2026-12-22, section 3) + any trapped MIR ops; type-check `hello` in Chrome (`[TESTED]` on Linux, section 3) & Desktop | `[PLANNED]` (gated on trial) | ~1.5–2.5 weeks |
| **Phase 3 (Milestone 2)**: the prover in the page, pre-checked stdlib cache made by the same `antt.wasm`, full `contracts`+`theorem` of `hello` (`tools/prover-wasm`, without the RPC bridge) | `[BUILT]` `[TESTED]` in Chromium 158 on Linux: seven programs and two libraries are proved from source, four wrong programs are refused, and all 24 recorded checks are the native ones byte for byte. The button in `web/app` is `[BUILT]` and `[TESTED]` the same way. The final whole-program verdict `[BUILT]` and `[TESTED]` there too, from source, without x86-64 code (2026-12-23). Chrome and Edge on Windows `[NOT RUN]` | Done but for those |
| **Phase 4a (Desktop App — Windows first, Tauri + Stage 1 Wasmtime)**: Option (b) WebView JS host (~2–3 days) OR Option (a) Rust Wasmtime host (~1–1.5 weeks) + shared editor UI + unsigned Windows `.zip`/`.exe` | `[PLANNED]` | ~2–3.5 weeks |
| **Phase 4b (Browser Playground)**: Free static hosting + chunked OPFS stdlib cache + shared editor UI | The cache and the editor page `[BUILT]`; online since 2026-12-24 at rattleforge.raysaeed.com, from the branch `rattleforge-live`, which `web/app/scripts/launch.mjs` packs `[BUILT]` | ~1.5–2.5 weeks |
| **Phase 5 (Optional)**: macOS unsigned `.dmg` (+3–5 days); Stage 2 Native Windows AnTT (+1.5–2 weeks on GitHub Actions `windows-latest`) | `[PLANNED]` | ~2–2.5 weeks total |

---

## 8. Explicit Stop / No-Go Criteria

We will **stop and re-evaluate with Ray & Claude** (rather than forcing a bad path) if any of the following occur:

1. **Phase 2 Trial Failure:** `rattle-wasm` fails to compile the 76-crate `bootstrap` / 69-crate frontend closure due to pervasive unsupported MIR constructs (e.g., deep table/forwarding patterns requiring a major rewrite of `rattle-wasm`) OR produces an unworkably huge binary (>80 MiB gzipped; measured on 2026-12-22: 19.9 MB, 6.1 MB gzipped. A tighter limit is Ray's to choose).
2. **Unfixable WebView/Chrome Engine Stack Overflow in Frontend:** `rattle-frontend.wasm` hits Chrome/WebView2's worker stack limit (500 KB, see section 3) on `hello` (or small examples) and cannot be made to pass without rewriting large parts of Rattle's parser/type-checker. *(If this happens: stop Browser-frontend and pivot to Desktop Wasmtime Option (a) where stack size is configurable!)*
3. **Wasm32 Memory Ceiling Breached After Free-List Fix:** Even with a proper `munmap` free-list and 2 separate Workers, compiling/proving `hello` with warm stdlib exceeds 2 GiB in a single `wasm32` Worker (and `Memory64` cannot run cleanly on Ray's Windows Chrome). **Status 2026-12-22:** reached for the library (REPORT-c1.md section 5): `library/core`'s contracts alone don't fit in 4 GiB of wasm32, so a wasm32 build can't make its own library cache. `hello`'s own checks in 32-bit wasm are not run. A 64-bit build (REPORT-c1.md section 6) checks the library's contracts and hello's own in Chromium on Linux. **Status 2026-12-23:** `Memory64` runs on Ray's Windows PC, in Edge, with 1.9 GB for a real program. The final verdict takes up to 2.4 GB in Chromium on Linux (section 7).
4. **Pre-Checked Stdlib Cache Unhostable for Free:** Minimal stdlib interfaces + Wasm-stamped checked logic exceed ~250 MiB compressed even after excluding x86 `.object` / `verdict` artifacts, making free static hosting + browser first-load impractical. **Status 2026-12-22:** 117 MB packed for a program's contracts and proofs. With what the final verdict needs it is 249 MB, which is at the limit. **Status 2026-12-23:** as the page gets it, in pieces that a browser can check one by one: 141 MB for a program's own code, and 290 MB (276 MiB) with the final verdict. That is over this line, while no piece is over 8 MB and Cloudflare's free plan takes them. Since later that day Prove gets only the first part, and the second only comes if the reader presses "Check the library code too" (Ray's choice).
5. **Any Soundness Regression:** Any step requires bypassing, weakening, or spoofing AnTT's `build_stamp()`, `ANTT_WASM_BUILD_ID`, or interface checksums/records.
6. **Any Difference From Native:** An output of `rattle-frontend.wasm` differs from what the native compiler writes for the same command, even by one byte. The phase stops until the difference is explained. A trap or a crash is a failure too. It never counts as a match, and it is never replaced by a guessed value.
