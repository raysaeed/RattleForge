#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
#   tools/prover-wasm/build-antt.sh WORK
#
# Makes WORK/antt.wasm, AnTT for a 64-bit memory with the functions of WORK/antt.shims, and WORK/glue.wasm.
# The toolchain is that of tools/wasm64/build.sh, with the same patch to Rust's standard library and the same stack.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
WORK=$(realpath "${1:?usage: build-antt.sh WORK}")
CACHE=$(realpath -m "${CACHE:-$HOME/.cache/rattle-wasm64}")
NIGHTLY=nightly-2026-08-15

rustup toolchain install "$NIGHTLY" --profile minimal --component rust-src >&2
FROM=$(rustc +"$NIGHTLY" --print sysroot)
KEY=$(sha256sum "$ROOT/tools/wasm64/std.patch" | cut -c1-12)
TC=$CACHE/toolchain-$KEY
if [ ! -e "$TC/.patched" ]; then
  mkdir -p "$TC"
  cp -a "$FROM/." "$TC/"
  patch -s -p1 -d "$TC/lib/rustlib/src/rust/library/std/src" < "$ROOT/tools/wasm64/std.patch"
  touch "$TC/.patched"
fi
rustup toolchain link rattle-wasm64 "$TC"

cp "$WORK/antt.shims" "$HERE/antt/src/antt.shims"
export RUSTUP_TOOLCHAIN=rattle-wasm64
export RUSTFLAGS="-Cpanic=unwind -Ctarget-feature=+exception-handling -Cllvm-args=-wasm-use-legacy-eh=false -Clink-arg=-zstack-size=1073741824 -Clink-arg=--max-memory=17179869184 -Clink-arg=--export-table"
cd "$HERE/antt"
cargo build --release ${LOCKED---locked} --target wasm64-unknown-unknown -Zbuild-std=std,panic_unwind --target-dir "$CACHE/prover-$KEY"
cp "$CACHE/prover-$KEY/wasm64-unknown-unknown/release/prover_antt.wasm" "$WORK/antt.wasm"
python3 -I "$ROOT/antt/tools/wasm-build-id/stamp.py" "$WORK/antt.wasm"
node "$HERE/glue.mjs" "$WORK/antt.shims" "$WORK/glue.wasm"
