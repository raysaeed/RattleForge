#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# tools/wasm64/build.sh OUT.wasm [WORK]
#
# Builds antt-facade-replay as 64-bit WebAssembly (wasm64-unknown-unknown), whose memory can pass 4 GiB.
#
# Rust has no system interface for that target, so the build uses a copy of the nightly toolchain whose standard
# library has std.patch applied: files, arguments, the clock and output go to a `host` import module, which
# host64.mjs provides. The installed toolchain stays as it is. The patch touches no part of AnTT or the checks.
#
# Needs rustup, about 3 GB in WORK, and some 6 minutes on 4 cores.
set -euo pipefail
OUT=$(realpath -m "${1:?usage: build.sh OUT.wasm [WORK]}")
WORK=$(realpath -m "${2:-$HOME/.cache/rattle-wasm64}")
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
NIGHTLY=nightly-2026-08-15

rustup toolchain install "$NIGHTLY" --profile minimal --component rust-src >&2
FROM=$(rustc +"$NIGHTLY" --print sysroot)
KEY=$(sha256sum "$HERE/std.patch" | cut -c1-12)
TC=$WORK/toolchain-$KEY
if [ ! -e "$TC/.patched" ]; then
  mkdir -p "$TC"
  cp -a "$FROM/." "$TC/"
  patch -s -p1 -d "$TC/lib/rustlib/src/rust/library/std/src" < "$HERE/std.patch"
  touch "$TC/.patched"
fi
rustup toolchain link rattle-wasm64 "$TC"

export RUSTUP_TOOLCHAIN=rattle-wasm64
# The checker recurses as deep as its terms nest, and gets a stack of 1 GiB on Linux. It gets the same here, since the
# library's own proofs need more than 64 MiB. A run uses at most ANTT_WASM_STACK of it, and only what it uses takes real
# memory. (--export-table: the host calls back the function that is to go on with a fresh stack.) The stack lies at the very start of the memory, so running past its end traps, as a guard page would.
export RUSTFLAGS="-Cpanic=unwind -Ctarget-feature=+exception-handling -Cllvm-args=-wasm-use-legacy-eh=false -Clink-arg=-zstack-size=1073741824 -Clink-arg=--max-memory=17179869184 -Clink-arg=--export-table"
cd "$ROOT/tools/antt-facade-replay"
# (cargo does not see a change to the standard library's source, so each patch gets a target folder of its own)
cargo build --release --locked --target wasm64-unknown-unknown -Zbuild-std=std,panic_unwind --target-dir "$WORK/target-$KEY"
cp "$WORK/target-$KEY/wasm64-unknown-unknown/release/antt-facade-replay.wasm" "$OUT"
python3 -I "$ROOT/antt/tools/wasm-build-id/stamp.py" "$OUT"
