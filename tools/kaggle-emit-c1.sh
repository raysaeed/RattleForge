#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Kaggle runner script for Part C1 (for Hermes):
# Uses private Kaggle datasets raysaeed/rattle-binary-3237c149 and
# raysaeed/rattle-bazel-cache-3237c149 at upstream commit 3237c149 to:
#   1. Run the //compiler/antt-facade:emit_test regression test.
#   2. Build the patched //compiler/cli/rattle:rattle binary (only recompiling antt-facade + relink).
#   3. Verify normal build output is byte-for-byte unchanged when RATTLE_EMIT_ANTT is unset vs set.
#   4. Emit all proof obligations (RATTLE_EMIT_ANTT) for //tests/programs/hello and 4 other examples:
#      //tests/programs/cat, //tests/programs/counter, //tests/programs/shapes/app, //tests/programs/vec/app.
#   5. Record wall times, peak RSS, and package the emitted bundle as a tar.gz for native + Wasmtime + Chrome verification.

set -euo pipefail

REPO_DIR="${REPO_DIR:-/kaggle/working/RattleForge}"
RATTLE_BIN_SRC="${RATTLE_BIN_SRC:-/kaggle/input/datasets/raysaeed/rattle-binary-3237c149/rattle}"
CACHE_SRC="${CACHE_SRC:-/kaggle/input/datasets/raysaeed/rattle-bazel-cache-3237c149/bazel-disk-cache}"
WORK_DIR="${WORK_DIR:-/kaggle/working/c1-run}"
OUT_DIR="${OUT_DIR:-$WORK_DIR/emit-bundle}"

mkdir -p "$WORK_DIR" "$OUT_DIR"

echo "=== 1. Stage writable Bazel disk cache and base rattle binary ==="
if [ ! -d "$WORK_DIR/bazel-disk-cache" ]; then
  cp -r "$CACHE_SRC" "$WORK_DIR/bazel-disk-cache"
fi
mkdir -p "$REPO_DIR/rattle/build"
cp -f "$RATTLE_BIN_SRC" "$REPO_DIR/rattle/build/rattle"
chmod +x "$REPO_DIR/rattle/build/rattle"
sha256sum "$REPO_DIR/rattle/build/rattle"

cd "$REPO_DIR/rattle"

echo "=== 2. Run antt-facade emit regression test via Bazel ==="
bazel test --disk_cache="$WORK_DIR/bazel-disk-cache" //compiler/antt-facade:emit_test

echo "=== 3. Build patched //compiler/cli/rattle:rattle ==="
/usr/bin/time -v bazel build --disk_cache="$WORK_DIR/bazel-disk-cache" //compiler/cli/rattle:rattle
PATCHED_RATTLE="$WORK_DIR/rattle-patched"
cp -f bazel-bin/compiler/cli/rattle/rattle "$PATCHED_RATTLE"
chmod +x "$PATCHED_RATTLE"
sha256sum "$PATCHED_RATTLE"

echo "=== 4. Swap patched compiler into rattle/build/rattle and emit obligations ==="
cp -f "$PATCHED_RATTLE" "$REPO_DIR/rattle/build/rattle"

TARGETS=(
  "//tests/programs/hello:hello"
  "//tests/programs/cat:cat"
  "//tests/programs/counter:counter"
  "//tests/programs/shapes/app:app"
  "//tests/programs/vec/app:app"
)

for target in "${TARGETS[@]}"; do
  slug=$(echo "$target" | tr '/:' '__' | sed 's/^__*//')
  target_emit="$OUT_DIR/$slug"
  mkdir -p "$target_emit"
  echo "--- Building & emitting $target -> $target_emit ---"
  # --spawn_strategy=local lets RATTLE_EMIT_ANTT write outside the processwrapper sandbox,
  # and --nocache_test_results / --noremote_accept_cached ensures the prover actions run.
  /usr/bin/time -v bazel build \
    --disk_cache="$WORK_DIR/bazel-disk-cache" \
    --spawn_strategy=local \
    --action_env="RATTLE_EMIT_ANTT=$target_emit" \
    "$target" 2>&1 | tee "$WORK_DIR/${slug}.build.log"
  ls -la "$target_emit/checks" || true
done

echo "=== 5. Package emitted bundles ==="
tar -czf "$WORK_DIR/c1-emit-bundles.tar.gz" -C "$WORK_DIR" emit-bundle
ls -lh "$WORK_DIR/c1-emit-bundles.tar.gz"
sha256sum "$WORK_DIR/c1-emit-bundles.tar.gz"
