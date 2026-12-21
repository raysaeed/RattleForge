#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Phase 2 Go/No-Go Trial script (for Hermes on Kaggle):
# Compiles the pure-Rattle 69-crate frontend (via compiler/cli/bootstrap's 76-crate
# zero-FFI closure, and also the minimal 69-crate frontend closure) through `rattle mir`
# and feeds the resulting `.rtm` MIR files into `mikamika06/rattle-wasm` (Apache-2.0).
#
# Reports:
#   1. Does it finish?
#   2. Full list of trap constructs and imported syscalls (from `rattle-wasm --census`)
#   3. Missing syscalls when running the resulting `.wasm` on //tests/programs/hello under Node
#   4. Raw and gzipped `.wasm` size
#   5. Peak memory (RSS) and wall time of `rattle mir` and `rattle-wasm` via `/usr/bin/time -v`

set -euo pipefail

REPO_DIR="${REPO_DIR:-/kaggle/working/RattleForge}"
RATTLE_BIN_SRC="${RATTLE_BIN_SRC:-/kaggle/input/datasets/raysaeed/rattle-binary-3237c149/rattle}"
WORK_DIR="${WORK_DIR:-/kaggle/working/phase2-trial}"
RATTLE_WASM_REPO="https://github.com/mikamika06/rattle-wasm.git"
RATTLE_WASM_COMMIT="eddf482896cb6552ec5566c951a60f856d181f8c"

mkdir -p "$WORK_DIR"
RATTLE="$WORK_DIR/rattle"
cp -f "$RATTLE_BIN_SRC" "$RATTLE"
chmod +x "$RATTLE"
sha256sum "$RATTLE"

echo "=== 1. Clone mikamika06/rattle-wasm @ $RATTLE_WASM_COMMIT ==="
if [ ! -d "$WORK_DIR/rattle-wasm" ]; then
  git clone "$RATTLE_WASM_REPO" "$WORK_DIR/rattle-wasm"
fi
git -C "$WORK_DIR/rattle-wasm" checkout --force "$RATTLE_WASM_COMMIT"

TREE="$REPO_DIR/rattle"
STAGE="$WORK_DIR/stage"
MIR_DIR="$WORK_DIR/mir"
OUT_DIR="$WORK_DIR/out"
mkdir -p "$STAGE" "$MIR_DIR" "$OUT_DIR"

LIBRARY="core,os,access,heap,global,alloc,std"

crate_name() { echo "${1##*[/:]}"; }
crate_root() {
  { ls "$TREE/${1%:*}"/src/{lib,main}.rt "$TREE/build/${1%:*}/src/lib.rt" 2>/dev/null || true; } | head -n 1
}
crate_dependencies() {
  [ "$1" = library/core ] || echo library/core
  sed -En 's|^ *(deps = \[)?"//([^"]*).*|\2|p' "$TREE/${1%:*}/BUILD.bazel"
}
crate_closure() (
  declare -A seen
  visit() {
    local dep
    seen[$1]=yes
    for dep in $(crate_dependencies "$1"); do
      [ "${seen[$dep]:-}" ] || visit "$dep"
    done
    echo "$1"
  }
  for c; do
    [ "${seen[$c]:-}" ] || visit "$c"
  done
)

echo "=== 2. Build stage artifacts for rattle-wasm + frontend closure ==="
# First build the 76-crate pure-Rattle compiler/cli/bootstrap closure (contains the 69-crate frontend + zero-FFI CLI)
BOOTSTRAP_CRATES=($(crate_closure compiler/cli/bootstrap))
echo "Bootstrap closure crate count: ${#BOOTSTRAP_CRATES[@]}"

RATTLE_WASM_DEPS=(
  compiler/base compiler/limits compiler/encoding compiler/mir
  compiler/backend/abi/layout compiler/cli/header:file_header
)
ALL_STAGE_CRATES=($(crate_closure "${RATTLE_WASM_DEPS[@]}" compiler/cli/bootstrap))

for crate in "${ALL_STAGE_CRATES[@]}"; do
  name=$(crate_name "$crate")
  [ -f "$STAGE/$name.interface" ] && [ -f "$STAGE/$name.codegen-interface" ] && continue
  opts=()
  for dep in $(crate_dependencies "$crate"); do
    dname=$(crate_name "$dep")
    opts+=(--interface "$STAGE/$dname.interface" --codegen-interface "$STAGE/$dname.codegen-interface")
  done
  root=$(crate_root "$crate")
  "$RATTLE" interface --library-crates "$LIBRARY" --crate-name "$name" --output "$STAGE/$name.interface" "${opts[@]}" "$root" &
  "$RATTLE" codegen-interface --library-crates "$LIBRARY" --crate-name "$name" --output "$STAGE/$name.codegen-interface" "${opts[@]}" "$root" &
  wait
done

for crate in $(crate_closure "${RATTLE_WASM_DEPS[@]}"); do
  name=$(crate_name "$crate")
  [ -f "$STAGE/$name.object" ] && continue
  opts=()
  for dep in $(crate_dependencies "$crate"); do
    dname=$(crate_name "$dep")
    opts+=(--interface "$STAGE/$dname.interface" --codegen-interface "$STAGE/$dname.codegen-interface")
  done
  root=$(crate_root "$crate")
  "$RATTLE" object --baseline --library-crates "$LIBRARY" --crate-name "$name" --output "$STAGE/$name.object" "${opts[@]}" "$root"
done

echo "=== 3. Build mikamika06/rattle-wasm binary with rattle ==="
TREE="$TREE" STAGE="$STAGE" RATTLE="$RATTLE" \
  bash "$WORK_DIR/rattle-wasm/scripts/build-with-rattle.sh" "$WORK_DIR/rattle-wasm-bin"
RATTLE_WASM="$WORK_DIR/rattle-wasm-bin/rattle-wasm"
ls -lh "$RATTLE_WASM"

echo "=== 4. Emit MIR (.rtm) for every crate in the pure-Rattle frontend/bootstrap closure ==="
MIR_FILES=()
/usr/bin/time -v bash -c '
  set -euo pipefail
  RATTLE="'"$RATTLE"'"
  TREE="'"$TREE"'"
  STAGE="'"$STAGE"'"
  MIR_DIR="'"$MIR_DIR"'"
  LIBRARY="'"$LIBRARY"'"
  crate_name() { echo "${1##*[/:]}"; }
  crate_root() { { ls "$TREE/${1%:*}"/src/{lib,main}.rt "$TREE/build/${1%:*}/src/lib.rt" 2>/dev/null || true; } | head -n 1; }
  crate_dependencies() { [ "$1" = library/core ] || echo library/core; sed -En '\''s|^ *(deps = \[)?"//([^"]*).*|\2|p'\'' "$TREE/${1%:*}/BUILD.bazel"; }
  for crate in "$@"; do
    name=$(crate_name "$crate")
    opts=()
    for dep in $(crate_dependencies "$crate"); do
      dname=$(crate_name "$dep")
      opts+=(--interface "$STAGE/$dname.interface" --codegen-interface "$STAGE/$dname.codegen-interface")
    done
    root=$(crate_root "$crate")
    "$RATTLE" mir --library-crates "$LIBRARY" --crate-name "$name" --output "$MIR_DIR/$name.rtm" "${opts[@]}" "$root"
  done
' -- "${BOOTSTRAP_CRATES[@]}" 2>&1 | tee "$OUT_DIR/mir-step.time.log"

for crate in "${BOOTSTRAP_CRATES[@]}"; do
  MIR_FILES+=("$MIR_DIR/$(crate_name "$crate").rtm")
done
du -sh "$MIR_DIR"

echo "=== 5. Run rattle-wasm on the frontend/bootstrap MIR closure ==="
set +e
/usr/bin/time -v "$RATTLE_WASM" \
  --crate-name bootstrap \
  --output "$OUT_DIR/rattle-bootstrap.wasm" \
  --census "$OUT_DIR/census.txt" \
  "${MIR_FILES[@]}" 2>&1 | tee "$OUT_DIR/rattle-wasm.time.log"
WASM_EXIT=$?
set -e
echo "rattle-wasm exit code: $WASM_EXIT"

if [ -f "$OUT_DIR/rattle-bootstrap.wasm" ]; then
  gzip -9 -c "$OUT_DIR/rattle-bootstrap.wasm" > "$OUT_DIR/rattle-bootstrap.wasm.gz"
  ls -lh "$OUT_DIR/rattle-bootstrap.wasm" "$OUT_DIR/rattle-bootstrap.wasm.gz"
fi

if [ -f "$OUT_DIR/census.txt" ]; then
  echo "=== CENSUS SUMMARY (traps & imports) ==="
  cat "$OUT_DIR/census.txt"
fi

echo "=== 6. Smoke-test rattle-bootstrap.wasm in Node on hello (checking missing syscalls / traps) ==="
if [ -f "$OUT_DIR/rattle-bootstrap.wasm" ] && command -v node >/dev/null 2>&1; then
  set +e
  node "$WORK_DIR/rattle-wasm/host/node.mjs" "$OUT_DIR/rattle-bootstrap.wasm" -- \
    interface --library-crates "$LIBRARY" --crate-name hello \
    --output "$OUT_DIR/hello.interface" \
    --interface "$STAGE/core.interface" --codegen-interface "$STAGE/core.codegen-interface" \
    --interface "$STAGE/std.interface" --codegen-interface "$STAGE/std.codegen-interface" \
    "$TREE/tests/programs/hello/src/main.rt" 2>&1 | tee "$OUT_DIR/node-hello-smoke.log"
  echo "node smoke exit code: $?"
  set -e
fi

tar -czf "$WORK_DIR/phase2-trial-results.tar.gz" -C "$WORK_DIR" out
ls -lh "$WORK_DIR/phase2-trial-results.tar.gz"
sha256sum "$WORK_DIR/phase2-trial-results.tar.gz"
