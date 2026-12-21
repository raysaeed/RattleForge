# RattleForge Option C — Part C1: Proof Obligation Export & Multi-Runtime Replay Report

**Branch:** `rattle-c` (branched from `antt-wasm-step2` @ `d9a5d578a`)  
**Upstream Rattle commit:** `anthropics/rattle` @ `3237c1496bb7566637d2bacf51c67d8c984d4e56`  
**Date:** 2026-12-21  
**Mode chosen:** Option **C1-B** (lossless `.rproj` recording + standalone `.antt` author-file dumps via `RATTLE_EMIT_ANTT=<dir>`, replayed through both native `antt-facade-replay` and `antt-facade-replay.wasm` — building the exact shared proof engine for **both Desktop Wasm and Browser**).

Every claim below is marked **[CONFIRMED]** or **[PENDING KAGGLE RUN]**.

---

## 1. Compiler AnTT FFI Call-Site Inventory (C1 #1) [CONFIRMED]

All proof checking in the Rattle compiler crosses into Rust `rattle/compiler/antt-facade` through one FFI declaration file (`rattle/compiler/antt/src/facade.rt`, 16 opaque types + 125 `pub safe fn` functions = 141 FFI symbols), wrapped by `rattle/compiler/antt/src/{project.rt,send.rt,product.rt,positions.rt,parsed.rt,import.rt,module.rt}`.

Every compiler proof stage funnels through `Prover` in `rattle/compiler/proving/prover/src/prover.rt`:

| Stage / CLI subcommand | Compiler Entrypoint | What It Builds & Passes to `antt-facade` | Final `antt-facade` Call |
|---|---|---|---|
| **1. Logic** (`rattle logic`) | `rattle/compiler/cli/rattle/src/proofs.rt:53` → `Prover::check_logic` (`prover.rt:89-103`) | Calls `add_folder` + `hold_folder` for every logic folder (`std`, `native`, `seplogic`, `reals`, `RattleDescriptions`, `RattleCore`, etc.), `accept_axiom`, `number_greater_level_by`, and `check_whole` on non-builtin logic folders | `facade::check(project, cache, threads)` (`project.rt:728`) |
| **2. Typing / Layouts** (`rattle typing`) | `Prover::check_typing` (`prover/src/layouts.rt:122-180`) | Attaches checked logic cache (`add_cache`), upstream `.typing` interfaces (`add_stored_interface`), generates layout/type-description `Module`s via `Packer` (`send.rt`), marks `export` | `facade::check(project, cache, threads)` |
| **3. Contracts** (`rattle contracts`) | `Prover::check_contracts` (`prover/src/contracts.rt:107`) | Attaches logic cache + upstream interfaces, adds author-written `specs/*.antt` (`add_files`), generates contract description & coverage `Module`s (`add_module`, `type_by`, `redirect`), marks `export` / `report_alone` / `mark_indirect` | `facade::check(project, cache, threads)` |
| **4. Theorem** (`rattle theorem`) | `Prover::check_theorem` (`prover/src/theorem.rt:171`) → `theorem/checking.rt:47` | Attaches logic cache + contracts/typing interfaces, adds author-written `proofs/*.antt` (`add_files`), builds MIR statement & proof-obligation `Module`s in parallel (`Parts` + `Packer` via `send.rt:116-176`), marks `export` | `facade::check(project, cache, threads)` |
| **4b. Inline-Asm Bytes** (inside `theorem`) | `theorem/assembly.rt:213-235` → `Prover::bytes_of` (`prover.rt:155`) | Attaches checked theorem interface (`add_interface`), requests evaluation of generated machine-code byte terms via `Project::compute` | `facade::check` → `Report::computed_at` (`project.rt:652`) |
| **5. Verdict (x86-64)** (`rattle verdict`) | `verdict.rt:64`, `verdict/assuming.rt:110`, `verdict/staged.rt:56` → `Prover::check_generated` (`prover.rt:164`) | Attaches proved crate interfaces (`add_stored_interface`, `verdict.rt:208`) + typing interfaces (`verdict.rt:284`), builds final whole-program x86-64 refinement obligations (no author files) | `facade::check` + `facade::describe_axioms` (`prover.rt:106`, `cli/rattle/src/proofs.rt:531,593`) |

Stateless syntax/interface helper calls (used during `contracts`/`theorem` term construction in `rattle/compiler/proving/descriptions/src/{positions.rt,clauses.rt,data.rt}` and `known-logic/src/lib.rt`):
- `facade::{public_functions, public_modules, given_fields, named_paths}` (`project.rt:62-94`)
- `facade::{product, factor_*, binds_elsewhere}` (`product.rt:34-89`)
- `facade::{binders, arguments}` (`positions.rt:16-42`)
- `facade::{names_in_import, whole_paths}` (`import.rt`)
- `facade::{parsed, part_*}` (`parsed.rt`)
- `facade::{has_hash, records_length}` (`known-logic/src/lib.rt:219`, `project.rt:136`)

---

## 2. What Was Added (C1 #2 & Cross-Platform Wasm Readiness) [CONFIRMED]

### A. Lossless Obligation Recorder & Replay (`rattle/compiler/antt-facade`)
- **`rattle/compiler/antt-facade/src/emit.rs`** (zero external crates, 100% safe Rust — verified against `BUILD.bazel`'s strict `-Funsafe-code -Zallow-features=` flags):
  - Activated **only** when environment variable `RATTLE_EMIT_ANTT=<dir>` is set and non-empty. When unset, `Project.recorder` is `None`, adding zero heap allocations and leaving normal builds byte-for-byte unchanged.
  - Records all 16 `Project` operations in exact call order (`add_folder`, `hold_folder`, `check_whole`, `accept_axiom`, `add_cache`, `add_interface`, `add_stored_interface`, `add_files`, `redirect`, `number_greater_level_by`, `type_by`, `add_module` preserving `Packed` node deduplication, `export`, `report_alone`, `mark_indirect`, `compute`).
  - Atomically writes to `<dir>` (safe under parallel Bazel actions):
    - `folders/<lib>/...` — deduplicated `.antt` logic folders referenced by `add_folder`.
    - `interfaces/<sha256>.iantt` — deduplicated raw interface slices referenced by `add_interface` / `add_stored_interface`.
    - `checks/<pid>_<seq>_<label>.rproj` — compact lossless binary snapshot (`RPRJ\x00\x01`).
    - `checks/<pid>_<seq>_<label>.files/<lib>/.../*.antt` — human-readable copies of all author-written `.antt` files from `add_files`.
    - `checks/<pid>_<seq>_<label>.manifest.json` — metadata + `native_result` (`accepted`, `error_count`, `interface_bytes`, `interface_sha256`, `interface_body_sha256`, `computed_count`, `elapsed_ms`), written *after* `check()` completes without altering `Report`.
  - Exports `antt_facade::{ReplayOptions, replay_rproj, sha256_hex}` so any host binary (native Linux, Desktop Wasmtime, or Browser Chrome) can replay `.rproj` chains in topological order while remapping upstream interfaces to the replaying binary's own `build_stamp()` / `ANTT_WASM_BUILD_ID` — **preserving 100% of AnTT's build-ID soundness check with zero weakening**.

### B. `wasm32-wasip1` (and Non-Unix Desktop) Portability
- **`antt/crates/antt-terms/src/lib.rs`**: `try_with_large_stack` runs inline with `StackBudget::at_thread_entry(STACK_BYTES)` on single-threaded wasm (`cfg(all(target_family = "wasm", not(target_feature = "atomics")))`), respecting `ANTT_WASM_STACK`; Linux unchanged.
- **`antt/crates/antt-terms/src/stack.rs`**: removed `static OnceLock` inside `wasm_stack_bytes` so upstream's `the_kernel_has_no_static` test passes cleanly on native Linux.
- **`rattle/compiler/antt-facade/src/interface.rs`**: `Stored` uses `Mutex<File>` + `Seek` on `cfg(not(unix))` (works on WASI and Windows with zero `unsafe` and zero unstable features; Linux `FileExt::read_exact_at` unchanged); `look_for_damage` runs inline on single-threaded wasm.
- **`rattle/compiler/antt-facade/src/{stacks.rs,threads.rs,check.rs}`**: inline fallbacks for `on_large_stack`, `threads::for_each`, `FreedAside::drop`, and `threads.min(1)` on single-threaded wasm; Linux unchanged.

### C. Standalone Multi-Runtime Replay Harness (`tools/antt-facade-replay/`)
- **`tools/antt-facade-replay/{Cargo.toml,src/main.rs}`**: builds both native Linux `antt-facade-replay` and stamped `wasm32-wasip1` `antt-facade-replay.wasm` (using standardized Wasm EH `panic=unwind`, `-Zbuild-std=std,panic_unwind`, and `antt/tools/wasm-build-id/stamp.py`).
- **`tools/antt-facade-replay/replay-bundle.mjs`**: topologically orders `checks/*.manifest.json`, remaps upstream interfaces & checked-logic caches automatically, and verifies bundles across `--mode native`, `--mode wasmtime` (Desktop Wasm), `--mode node`, and `--mode chrome` (real headless Chrome Web Worker via Playwright + `browser_wasi_shim`).
- **`tools/kaggle-emit-c1.sh`**: reproducible Kaggle runner script for Hermes using `raysaeed/rattle-binary-3237c149` and `raysaeed/rattle-bazel-cache-3237c149`.

---

## 3. Regression & Unit Test Results (C1 #5) [CONFIRMED]

1. **Strict Bazel-flag check (`-Funsafe-code -Zallow-features=`):**
   `cargo +nightly-2026-08-15 rustc --manifest-path tools/antt-facade-replay/Cargo.toml --lib -- -Funsafe-code -Zallow-features=` → **PASSED (0 errors, 0 warnings)**.
2. **Normal-build invariance regression test (`rattle/compiler/antt-facade/tests/emit.rs`, registered in `BUILD.bazel`):**
   Spawns clean child processes with `RATTLE_EMIT_ANTT` unset vs set over a 3-step chain (logic folder + author `.antt` files + generated `Module`s + stored interface + inline interface + valid & rejected proofs). Asserts **byte-for-byte identical** check summaries and exported interface bytes, then replays all 3 emitted `.rproj` files with remapped interfaces and asserts identical verdicts and error locations → **PASSED**.
3. **Full `antt-facade` native test suite (all 14 test binaries, `--release`):**
   **174 / 174 tests PASSED** (`axioms`, `cache`, `check`, `checked_folders`, `definitions`, `emit`, `faults`, `imports`, `libraries`, `linking`, `parsed`, `parts`, `pieces`, `terms`).
4. **Upstream `antt-terms` native test suite:**
   **112 / 112 tests PASSED** (including `the_kernel_has_no_static::no_source_declares_a_static` and `no_room_for_the_large_stack`).

---

## 4. Local End-to-End Verification: Native Linux vs Node Wasm vs Headless Chrome [CONFIRMED]

### Binary Sizes
| Artifact | Raw Size | Gzipped (`-9`) | Build Stamp (`ANTT_WASM_BUILD_ID`) |
|---|---:|---:|---|
| `antt-facade-replay` (native Linux x86-64, `--release`, `lto=false`) | 73 MiB | — | ELF `NT_GNU_BUILD_ID` |
| `antt-facade-replay.wasm` (`wasm32-wasip1`, `--release`, `lto=false`, Wasm EH) | 68 MiB | **18 MiB** | `96161c0c…676d52bb` |

### 3-Step Demo Obligation Bundle Replay (Google Chrome `158.0.8127.36`, `ANTT_WASM_STACK=640K`, `ANTT_WASM_MEMORY=1G`)

| Emitted `.rproj` Step | Native Linux | Node WASI (`antt-facade-replay.wasm`) | Real Headless Chrome 158 (Web Worker) | Matches Native? |
|---|---:|---:|---:|---|
| `Host.claims` (folder + author `.antt` + generated `Module` + export) | accepted, 0 err, 2,284 B iface, **199 ms** | accepted, 0 err, 2,313 B iface, 1,571 ms (1,178 MiB mem) | accepted, 0 err, 2,313 B iface, **2,118 ms** (1,178.5 MiB mem) | **YES** |
| `Good.theorems` (valid proof loading step 1 via `add_stored_interface`!) | accepted, 0 err, 5,106 B iface, **198 ms** | accepted, 0 err, 5,164 B iface, 489 ms (1,178 MiB mem) | accepted, 0 err, 5,164 B iface, **632 ms** (1,178.5 MiB mem) | **YES** |
| `Bad.theorems` (deliberately wrong proof loading step 1 via `add_interface`) | rejected, 1 err, **203 ms** | rejected, 1 err, 694 ms (1,279 MiB mem) | rejected, 1 err, **961 ms** (1,278.9 MiB mem) | **YES** |

*(Note: The 29–58 B difference in exported interface size between native Linux and Wasm is expected — it is the length difference between the ELF build-ID string and the 64-hex-char `ANTT_WASM_BUILD_ID` embedded in the interface's link-record JSON line.)*

---

## 5. Remaining Step: Kaggle Run on `hello` + 4 Real Rattle Programs (C1 #3–#4) [PENDING KAGGLE RUN]

Because the prebuilt Linux `rattle` binary (`raysaeed/rattle-binary-3237c149`) and warm Bazel disk cache (`raysaeed/rattle-bazel-cache-3237c149`) live on Kaggle under Hermes's control, the final step of Part C1 is for **Hermes** to run `tools/kaggle-emit-c1.sh` on Kaggle from branch `rattle-c`:

1. Runs `bazel test //compiler/antt-facade:emit_test`.
2. Builds patched `//compiler/cli/rattle:rattle` (only recompiles `antt-facade` Rust + relinks `rattle`).
3. Runs the patched compiler with `RATTLE_EMIT_ANTT` on 5 real Rattle programs:
   - `//tests/programs/hello:hello`
   - `//tests/programs/cat:cat`
   - `//tests/programs/counter:counter`
   - `//tests/programs/shapes/app:app`
   - `//tests/programs/vec/app:app`
4. Packages `c1-emit-bundles.tar.gz` so we can run `node tools/antt-facade-replay/replay-bundle.mjs` across **Native Linux, Desktop Wasm (Wasmtime), and Headless Chrome**, populate the real-program sizes/timings/peak-RAM table here, and confirm 100% agreement on real compiler obligations!
