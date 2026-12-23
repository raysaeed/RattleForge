# What RattleForge changed in Rattle's files

This repository is a copy of [anthropics/rattle](https://github.com/anthropics/rattle) at commit `3237c1496bb7566637d2bacf51c67d8c984d4e56`, under the [Apache License 2.0](LICENSE). It is not the original. RattleForge changed the files below in December 2026, so that AnTT can run as WebAssembly in a browser. Every other file in `antt`, `rattle`, `x86-model` and `skills` is as it was.

To see each change:

```sh
git diff 3237c1496 -- antt rattle x86-model skills
```

## AnTT, `antt/`

| Files | Change |
|---|---|
| `crates/antt-appendvec/src/lib.rs`, `reserve.rs` | Memory comes from WebAssembly pages, taken as they are needed, where Linux reserves addresses |
| `crates/antt-values/src/lib.rs`, `limit.rs`, `machine.rs`, `raw.rs` | The same for the evaluator, with table sizes that follow the memory budget. Room for small stacks |
| `kernels/judge/src/check.rs`, `door.rs`, `lib.rs`, `limit.rs`, `raw.rs` | The same for the checking kernel. A check that nests deep can go on with a fresh call stack |
| `crates/antt-refiner/src/rules.rs` | A check that nests deep can go on with a fresh call stack |
| `crates/antt-terms/src/lib.rs`, `stack.rs` | The size of the stack can be set from outside, since a page can't ask for more |
| `crates/antt-meter/src/lib.rs` | No reading of Linux's memory files, and no threads, on WebAssembly |
| `crates/antt-process-sys/src/lib.rs` | No signals or process groups on WebAssembly |
| `crates/antt-cli/src/lib.rs`, `crates/antt-elab/src/atomic_write.rs` | No process id on WebAssembly |
| `crates/antt-elab/src/artifact.rs` | A build id for WebAssembly, so results of another build are still refused. No process id |
| `crates/antt-elab/src/build.rs` | Follows the smaller stacks |
| `crates/antt-elab/src/ast.rs`, `interface.rs`, `lib.rs`, `message.rs`, `project.rs`, `project/file.rs`, `session/below.rs`, `session/checks.rs` | Files and sizes of types on WebAssembly |
| `crates/antt/Cargo.toml`, `crates/antt/src/main.rs`, and the same two files of `crates/antt-core`, `crates/antt-export` and `tools/agda2antt` | Rust's default allocator in place of mimalloc on WebAssembly |

Added: `crates/antt-appendvec/src/wasm_pages.rs`, `crates/antt-appendvec/src/wasm_stack.rs`, `tools/wasm-build-id/stamp.py`.

## Rattle, `rattle/`

| Files | Change |
|---|---|
| `compiler/antt-facade/src/axioms.rs`, `check.rs`, `imports.rs`, `lib.rs`, `library.rs`, `module.rs`, `packed.rs`, `packer.rs`, `project.rs`, and `compiler/antt-facade/BUILD.bazel` | With `RATTLE_EMIT_ANTT` set, the compiler records each proof task, so that it can be checked again elsewhere |
| `compiler/antt-facade/src/interface.rs`, `stacks.rs`, `threads.rs` | Builds for systems other than Unix |

Added: `compiler/antt-facade/src/emit.rs`, `compiler/antt-facade/tests/emit.rs`.

## The top folder

Rattle's `README.md` is now `RATTLE.md`, unchanged. `README.md` and this file are ours. `NOTICE` begins with our own notice, and Rattle's follows it, unchanged.

[`tools/rattle-wasm/RATTLEFORGE-CHANGES.md`](tools/rattle-wasm/RATTLEFORGE-CHANGES.md) lists our changes to rattle-wasm.
