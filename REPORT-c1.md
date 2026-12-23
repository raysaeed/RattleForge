# RattleForge Option C — Part C1: Proof Obligation Export & Multi-Runtime Replay Report

**Branch:** `rattle-c` (branched from `antt-wasm-step2` @ `d9a5d578a`)  
**Upstream Rattle commit:** `anthropics/rattle` @ `3237c1496bb7566637d2bacf51c67d8c984d4e56`  
**Date:** 2026-12-21  
**Mode chosen:** Option **C1-B** (lossless `.rproj` recording + standalone `.antt` author-file dumps via `RATTLE_EMIT_ANTT=<dir>`, replayed through both native `antt-facade-replay` and `antt-facade-replay.wasm` — building the exact shared proof engine for **both Desktop Wasm and Browser**).

Every claim in sections 1 to 4 is marked **[CONFIRMED]**. Section 5 has the results on real programs.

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
- **`tools/kaggle-emit-c1.sh`**: superseded by `tools/c1-build-compiler.sh` and `tools/c1-record.sh` (section 5).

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

## 5. Real programs: recorded and replayed (2026-12-22, 4 cores, 15 GB, no Kaggle)

Measured on a cloud container (4 cores, 15 GB, no swap) at a2469639e plus the scripts of this commit.
The compiler used here is **unproved**: no theorem covers it. That is also true of the compiler it was built with.

| Step | Result |
|---|---|
| Build the patched compiler (`tools/c1-build-compiler.sh` route) | **passed**, 39 min 33 s, largest process 5.9 GB (rustc), sha256 `c9345229…8954303` |
| Control: the same route around upstream's AnTT | **identical** to Ray's bootstrapped compiler, sha256 `f33002fb…5747e0`, so the short route loses nothing |
| Record hello and the standard library | **passed**, 12 min 23 s, largest process 8.4 GB, 25 checks |
| Record cat, counter, shapes/app, vec/app | **passed**, 32 s more, 39 checks in all, 4.5 GB on disk |
| hello.theorem and hello.verdict with recording off and on | **identical** files |
| Native replay of all 39 checks (4 threads) | **39 of 39 match**, all accepted; every interface was made again by the replay itself |
| `test-soundness.mjs` (missing, other build's, tampered) | **3 of 3 passed** |
| Wasm in Node, engine stack raised, `ANTT_WASM_STACK=12M`: the logic | **both checks match**, 152 s and 122 s, 3.1 GiB |
| Wasm in Node with that stack: `Rattle.core.contracts` | **failed**: out of memory at the 4 GiB limit with budgets of 3900M and 2300M |
| Wasm in Chromium 158, default stack (640K): the logic | **failed**: refused `RattleCallTable.Abi.Sysno` at a run limit, after 107 s and 2.9 GiB (it passes at 64 bits, section 6) |
| Wasm: hello's own checks and the verdicts | **not run**: they need the interface of `Rattle.core.contracts` from the same wasm |
| Wasmtime | **not run** |

Both wasm failures are good proofs that were refused, or ended in an out-of-memory crash. Nothing false was accepted.

### Why the first Kaggle run failed, and what was wrong with the script

1. `//compiler/cli/rattle:rattle` is the proved compiler. It proves the compiler's own crates, which C1 doesn't need.
2. `--action_env=RATTLE_EMIT_ANTT` reached 0 of the 171 Rattle actions of hello (`bazel aquery`). The rules set `env` and
   leave `use_default_shell_env` off. The run would have recorded nothing. `tools/c1-record.sh` uses a wrapper instead.
3. Each program had its own bundle folder. A program's checks need the standard library's, so they share one now.

### A fault in the replay tool, fixed

Past 2 GiB of memory, wasm pointers reach JavaScript as negative numbers, and the WASI shim then read the wrong bytes
("Invalid argument"). `replay-bundle.mjs` now makes them unsigned. `web/antt-test/run-antt.mjs` has the same fault and is
not fixed: its default budget is 1 GiB.

### What this means for the browser

- **Fits today:** AnTT on small, self-contained proofs (section 4, and the step 2 page).
- **Doesn't fit today:** the logic with Chromium's default stack; the core library's contracts in 32-bit wasm at all.
- The library's results are large: contracts 509 MB (core) and 417 MB (std), theorems 870 MB and 853 MB.
- Checked logic is 157 MB, or 67 MB gzipped.
- So a page can't check the library itself. It has to take results that were checked ahead of time, and AnTT takes them
  only from the same build. The reader then trusts whoever ran that check, not only AnTT.

---

## 6. 64-bit WebAssembly, and less memory (2026-12-22, 4 cores, 15 GB)

`tools/wasm64` builds the same replay tool for a 64-bit memory, which may have 16 GiB in Chrome and Edge 133 and later.
This build needs 137 or later, for its exception handling and for `WebAssembly.promising`.
Tested in Node 24.24 and in Chromium 158 on Linux, and since then in Edge on Windows. Section 7 has that, and the final
verdict, which this section could not run yet.

### The library, checked on our side (Node, deep stack, one thread)

| Check | Native (4 threads) | 64-bit wasm | Result |
|---|---:|---:|---|
| The logic, both checks | 22 s, 7 s | 149 s, 156 s | **match** |
| `Rattle.core.contracts` (32-bit wasm ran out of memory) | 43 s | 296 s, 4.6 GB real | **match** |
| `Rattle.std.contracts` | 51 s | 234 s | **match** |
| `alloc`, `heap`, `os`, `access`, `global` contracts | 18 s | 156 s | **match** |
| `Rattle.core.crate.items` | 241 s | **not finished**: at a table limit with a 6G budget (19 min), out of the 16 GiB address space with 11G, and stopped by the machine for lack of memory with 8100M, at 9.1 GB real after 22 min |
| `Rattle.std.crate.items` | 214 s | **not finished**: stopped for lack of memory at 8.2 GB real after 21 min, beside the run above |

The logic also passes **in Chromium**: 195 s and 162 s, with 3.1 GB for all of Chromium. `Rattle.core.contracts` was
**not finished** there: it was stopped for lack of memory at 9.8 GB, beside other runs, and not tried again alone.

### A user's own checks, in Chromium, on top of that library

| Check | Native | Chromium | Memory of all of Chromium | Result |
|---|---:|---:|---:|---|
| `Rattle.hello.contracts` | 2.1 s | 11.2 s | 1.4 GB | **match** |
| `Rattle.cat.contracts` | 1.9 s | 12.3 s | 1.5 GB | **match** |
| `Rattle.counter.contracts` | 4.8 s | 21.9 s | 2.2 GB, before the last saving below | **match** |
| vec: `contracts` twice, `crate.typing` | 0.9 s, 2.6 s, 0.6 s | 6.9 s, 10.7 s, 2.0 s | 2.0 GB, together with shape | **match** |
| shape: `contracts`, `crate.typing` | 1.0 s, 0.8 s | 3.3 s, 2.7 s | (the same run) | **match** |
| `Rattle.heap.contracts` | 2.5 s | 20.3 s | not measured this way | **match** |
| app of shape and app of vec: `contracts` | 2.3 s, 2.2 s | 8.1 s, 6.0 s | 1.7 GB | **match** |
| The final verdict (`Program`), all five programs | 3 to 6 s | | | not run here: see section 7 |

What lowered it, measured on `Rattle.cat.contracts`:

| Change | All of Chromium |
|---|---:|
| Library files held in memory | 4.4 GB |
| Library files on the page's own disk space (OPFS) | 2.9 GB |
| ... and read straight into the checker's memory | 1.7 GB |
| ... and the replay tool no longer reads each library file whole first | 1.5 GB |

Before those, the checker's tables took 3 GB on a tiny proof, since a 64-bit process gets sizes for a large machine.
They follow the budget now: 0.3 GB. A budget of 800M was enough for hello and cat.

Natively, with the library checked, hello's verdict takes 280 MB and 1.0 s with one thread, and 1163 MB as built
(12 threads); its theorem takes 560 MB and 2.4 s with one thread.

### Limits that remain

- **Stack.** A page gets about 1 MB (`WebAssembly.promising`). The logic, hello, cat and counter fit in it.
  `Rattle.std.contracts` and `Rattle.core.crate.items` don't, so the library is checked in Node. (Section 5's refusal of
  the logic in Chromium came from AnTT's own setting: with `ANTT_WASM_STACK=12M` it passes. A real overflow ends the
  check with an error, and is never an accepted proof.)
- **Download.** A program's contracts and proofs need the checked logic and the library's contracts: 1.28 GB, or 117 MB
  with zstd (level 14, long window). The final verdict on a whole program needs the library's proofs too: 3.1 GB, or
  249 MB, which is at stop rule 4's limit. The checker is 73 MB, or 18.5 MB gzipped. Each check also reads the whole of every library file it uses once, to look for damage.
- **Soundness.** `test-soundness64.mjs`: a wrong proof, a missing result, another build's result and a changed result
  (5 places) are all refused.
- **The final verdict.** It ties a program's proof to the library's proofs. Section 7 has both.
- **Recorded proofs.** These checks were recorded by the compiler on Linux. A page can't make them from source yet.
  That is Phase 3 of PLAN.md, for the browser and for a desktop app alike.

### The other builds, after these changes

| Check | Result |
|---|---|
| Linux build: replay of all 39 recorded checks | **39 of 39 match** |
| `test-soundness.mjs`, Linux and 32-bit wasm | **3 of 3 passed** |
| Tests of `antt-appendvec`, `antt-values`, `antt-judge` on Linux | **148 passed**, 0 failed |
| `tools/wasm64/build.sh`, start to finish | **passed**, 7 to 8 min on 4 cores (section 7) |
| Tests of `antt-elab` itself | **not run**: compiling them ran out of memory here |

### Stop rule 5 stays as it is

The library is checked by the very module that the page runs, only in Node. So the build id is the same, and nothing is
bypassed. What a user gives up: AnTT in their browser checks their own program, but not the library again. For the
library they trust our run, unless they repeat it with these scripts.

---

## 7. The final verdict in the browser, and a Windows PC (2026-12-23, 4 cores, 15 GB)

The final whole-program verdict (`Program`) of all five programs passes **in Chromium** 158 on Linux, and equals the
native result. It needs the library's own proofs checked ahead of time, by the same module. That now works too, on a
machine with 16 GB.

### Once, on our side: the library (Node, deep stack, one thread each)

| Check | Time | Address space | Result |
|---|---:|---:|---|
| `Rattle.core.crate.items` | 1766 s | 14,692 MiB of 16,384 | **match** |
| `Rattle.std.crate.items` | 1544 s | 15,295 MiB of 16,384 | **match** |
| `alloc`, `heap`, `os`, `access`, `global`: `crate.items` | 11 to 226 s | 4.6 to 7.8 GiB | **match** |
| The logic, and all contracts | 20 to 368 s | 6.0 to 9.7 GiB | **match** |

- The two largest took 8.7 to 9.8 GB of real memory each (measured on a first complete run, with the module as it was
  before the stack change below). Here they ran at the same time, with 12 GB of swap.
- They pass with `--memory 8100M --stack 1024M`. With a budget of 6G a table is too small, and with 11G the 16 GiB
  address space is.
- They need a deep stack inside the module: 1 GiB is set aside, as on Linux, instead of 64 MiB. It lies at the start of
  the memory, so running past its end still traps.
- No larger machine and no Kaggle run is needed. Each new build of the module needs the library checked again.

### In the user's browser: the final verdict

Chromium, one worker, budget 1500M. Memory is that of all of Chromium's processes. One row was run at a time.

| Program | Time | Memory | Fresh stacks | Result |
|---|---:|---:|---:|---|
| hello | 22.1 s | 2.4 GB | 625 | **match** |
| counter | 13.8 s | 2.2 GB, with the next | 112 | **match** |
| cat | 10.9 s | 2.2 GB | 100 | **match** |
| app of shape | 15.1 s | 2.2 GB, with the next | 115 | **match** |
| app of vec | 12.0 s | 2.2 GB | 35 | **match** |

- **Smaller budgets** change little: hello takes 2.4 GB with 1000M and with 700M.
- **An 8 GB PC** should have room for it, since the test page below took 1.9 GB on one. The final verdict itself is
  **not run** on Windows.
- **Download:** the library with its own proofs, 249 MB packed (measured on the first run's files).
- **Refusals:** with one bit of the library's core proofs flipped, hello's verdict is refused ("an interface is
  damaged"). With another crate's proofs in their place, it is refused too.
- **What it says, and what not.** The check ties the program's proofs to the library's own proofs, and to the code as
  the compiler reads it, for x86-64. It assumes no axiom here. It doesn't cover the step after that: the machine code
  comes from a compiler build that is itself unproved here, and the WebAssembly that a page runs comes from
  `rattle-wasm`, which has no proof. These tasks were also recorded on Linux: `tools/prover-wasm` can't make a verdict
  from source yet.

### What was in the way: the call stack, not the memory

A page's engine gives a call about 1 MB of stack, and a page can't ask for more. Hello's verdict needs about twice that
(in Node: it fails with 1600 KB and passes with 2200 KB), so in Chromium it stopped with an error, never an acceptance.

Now a check that nests deep goes on with a fresh stack when it has used up its share of one: `wasm_stack.rs`, called in
`check` of the judge and of the refiner. The host makes the stack with JavaScript Promise Integration, and waits.

- **What it changes:** where the frames lie. The same function runs once, with the same arguments, and its result or its
  panic comes back. No rule, limit or comparison of AnTT is touched. If a fresh stack fails, the whole run ends there.
- **When it is on:** only with `ANTT_WASM_SEGMENT`, such as 600K, and only in the 64-bit build. Other builds call
  straight through.
- **How it was tried:** `test-soundness64.mjs` passes as before, and with a share of 8K, where the demo's checks go
  through 37,656 fresh stacks. `Rattle.os.contracts` passes in Chromium with 32K, through 7,387.
- **Its limit:** the share is an estimate, since a module can't see how full a stack is. 300K and 600K work for hello.
  Only `check` moves on. A program that nests deep in another part of AnTT can still run out, which ends in an error.

### The proof test page on Windows

Ray ran `web/proof-test` in Edge 159 on Windows 11, in a sandbox with 8.6 GB of memory. The PC itself has 16 GB, and Ray
notes that the sandbox may be slower.

| Program | Answer | Time | Memory |
|---|---|---:|---:|
| the right one | **accepted** | 28.1 s | 1.9 GB, with 4.2 GB left |
| one number changed | **refused** | 30.7 s | 1.9 GB, with 4.1 GB left |

### The other builds, after the stack change

| Check | Result |
|---|---|
| `tools/wasm64/build.sh`, start to finish | **passed**, twice |
| `test-soundness64.mjs`, without and with fresh stacks | **4 of 4** both times |
| Linux build: replay of all 39 recorded checks | **39 of 39 match** |
| `test-soundness.mjs`, Linux and 32-bit wasm | **3 of 3 passed**, with the 32-bit module from before the change |
| Tests of `antt-appendvec`, `antt-values`, `antt-judge`, `antt-refiner` on Linux | **168 passed**, 0 failed |
| `tools/prover-wasm` with the change: `programs/half` from its source, in Chromium | **accepted**, `theorem` 11.0 s, `typing` 2.8 s, and the same with a share of 32K |
| The same tool on `programs/half_wrong_code` | **refused** |
| The `antt.wasm` that `web/app` ships now, with the changed host files: `programs/half` | **accepted** |
| `tools/prover-wasm` with the change on other programs, or on the rest of the library | **not run** |
| The changed code for 32-bit wasm | it compiles; its checks are **not run** |
| Tests of `antt-elab` itself | **not run** |

### Stop rules 4 and 5

- **Rule 4** (about 250 MB): the final verdict's 249 MB is at the limit. A program's own proofs need 117 MB.
- **Rule 5** stands as it is. Nothing is bypassed: the library is checked by the very module that the page runs, and
  AnTT refuses any other's results. A user still trusts our run for the library, as section 6 says.
