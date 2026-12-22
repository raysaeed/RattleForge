#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
#   RATTLE=path/to/rattle tools/prover-wasm/build.sh WORK
#
# Makes the three modules that prove a program in a page: WORK/compiler.wasm, WORK/glue.wasm and WORK/antt.wasm.
# RATTLE is the native compiler built from upstream 3237c149, which only compiles here. Needs x86-64 Linux with AVX2,
# 16 GB, rustup, Node 24 and wasm-opt, which more than halves the first module. Some 35 minutes on 4 cores, most of
# them for building AnTT twice: natively, for one generated crate of the compiler, and as WebAssembly.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
: "${RATTLE:?set RATTLE to the native rattle binary}"
RATTLE=$(realpath "$RATTLE")
export RATTLE
mkdir -p "${1:?usage: build.sh WORK}"
WORK=$(realpath "$1")

(
  cd "$HERE/../../rattle"
  [ ! -s build/compiler/backend/abi/tables/listings/src/lib.rt ] || exit 0
  source bootstrap/steps.sh
  rustup target add x86_64-unknown-linux-musl --toolchain nightly-2026-08-15
  build_antt --config profile.release.lto=false --config profile.release.codegen-units=16
  generate_sources
)
"$HERE/build-compiler.sh" "$WORK"
"$HERE/build-antt.sh" "$WORK"
bash "$HERE/../rattle-wasm/scripts/optimize.sh" "$WORK/compiler.wasm" "$WORK/compiler.small.wasm" -O2
mv "$WORK/compiler.small.wasm" "$WORK/compiler.wasm"
