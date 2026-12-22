#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Rebuilds the Rattle compiler around this branch's AnTT, in well under an hour on 4 cores and 16 GB.
#
#   tools/c1-build-compiler.sh SEED OUT
#
# SEED is a compiler built from the same .rt sources (raysaeed/RattleForge release compiler-3237c149,
# sha256 f33002fb...). OUT is the file to write. Needs rustup with the toolchain of antt/rust-toolchain.toml
# and its x86_64-unknown-linux-musl target.
#
# This runs stages 0, 2 and 4 of rattle/bootstrap.sh with SEED as the builder. The result is UNPROVED:
# no theorem covers it, which is also true of SEED and of everything bootstrap.sh builds. That is enough for
# recording proofs, because AnTT checks every replayed proof again. Bazel's //compiler/cli/rattle:rattle is
# the PROVED compiler, which also proves the compiler's own crates and takes hours.
#
# LOGS (default: OUT.logs) gets one log per stage, build-times.log, and resources.log: every 5 s the time,
# free memory, largest rattle and rustc processes (MB), and free disk (MB).
set -euo pipefail

seed=$(realpath "$1") out=$(realpath -m "$2")
logs=$(realpath -m "${LOGS:-$2.logs}")
mkdir -p "$logs"
cd "$(dirname "$0")/../rattle"

# The seed can only stand in for the later stages if it was built from the same Rattle sources.
base=${BASE_COMMIT:-3237c1496bb7566637d2bacf51c67d8c984d4e56}
if changed=$(git diff --name-only "$base" -- .. | grep -E '\.(rt|antt|bzl)$|^rattle/(bootstrap|reference)/'); then
  echo "error: these differ from $base, so the seed isn't this compiler. Use ./bootstrap.sh $seed instead:" >&2
  echo "$changed" >&2
  exit 1
fi

while sleep 5; do
  echo "$(date -u +%T) available=$(awk '/MemAvailable/ { print int($2 / 1024) }' /proc/meminfo)" \
    "$(ps -eo rss=,comm= | awk '$2 ~ /^rattle/ && $1 > a { a = $1 } $2 ~ /^rustc/ && $1 > b { b = $1 }
      END { print "rattle=" int(a / 1024), "rustc=" int(b / 1024) }') disk=$(df -m --output=avail . | tail -1 | tr -d ' ')"
done > "$logs/resources.log" 2> /dev/null &
sampler=$!
trap 'kill $sampler 2> /dev/null || true' EXIT

start=$SECONDS
mark() { echo "$(date -u +%T) +$((SECONDS - start))s $*" | tee -a "$logs/build-times.log"; }

rm -rf build/stage{1,2,3}
mkdir -p build/stage{1,2,3}
source bootstrap/steps.sh
export ANTT_CACHE_DIR=$PWD/build/stage1/antt-cache

mark "stage 0: antt, by Cargo"
build_antt --config profile.release.lto=false --config profile.release.codegen-units=16 > "$logs/stage0.log" 2>&1
generate_sources > "$logs/sources.log" 2>&1
mark "stage 2: the foreign calls"
compile_with_prover "$seed" build/stage2 > "$logs/stage2.log" 2>&1
mark "the image of the patched antt, and the compiler at O3"
build_image > "$logs/image.log" 2>&1 &
image_job=$!
optimize "$seed" build/stage3 -O3 --profile compiler/cli/rattle/profile.txt > "$logs/o3.log" 2>&1
mark "O3 done, waiting for the image"
wait $image_job
link "$seed" build/stage3 rattle --image $image > "$logs/link.log" 2>&1
install -D build/stage3/rattle "$out"
mark "done: $(sha256sum "$out"), UNPROVED"
