#!/usr/bin/env bash
# Makes dist/, the files that a page downloads to compile and run Rattle programs by itself:
# the front end and rattle-wasm as WebAssembly, and the standard library, compiled ahead of time.
# Needs x86-64 Linux with AVX2, Node 20 or later, and wasm-opt from binaryen, which halves the two modules
# and makes them faster; OPTIMIZE=no leaves it out. About 75 seconds, or 15 without it.
#
#   RATTLE=path/to/rattle FRONTEND=path/to/rattle-frontend.wasm[.gz] tools/browser-run/build.sh [WORK_DIR]
#
# RATTLE is the compiler built from upstream 3237c149; tools/frontend-wasm-trial.sh makes FRONTEND with it.
# TREE may name another checkout of rattle/. WORK_DIR must not exist; test.mjs reads it.
set -euo pipefail
PAGE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$PAGE/../.." && pwd)
: "${RATTLE:?set RATTLE to the native rattle binary}"
export RATTLE=$(realpath "$RATTLE")
export TREE=$(realpath "${TREE:-$REPO/rattle}")
: "${FRONTEND:?set FRONTEND to rattle-frontend.wasm or its .gz}"
FRONTEND=$(realpath "$FRONTEND")
WORK=${1:-$REPO/build/browser-run}
[ ! -e "$WORK" ] || { echo "$WORK exists already; name a new folder or remove it" >&2; exit 2; }
mkdir -p "$WORK/stage" "$WORK/mir" "$WORK/check"
WORK=$(realpath "$WORK")
export STAGE=$WORK/stage
source "$REPO/tools/rattle-wasm/scripts/common.sh" # crate_name and the rest; stops at any error
RW=$REPO/tools/rattle-wasm
[ "${OPTIMIZE:-yes}" != yes ] || command -v wasm-opt > /dev/null || { echo "install binaryen for wasm-opt, or set OPTIMIZE=no" >&2; exit 2; }
DIST=$WORK/dist
mkdir "$DIST"

echo "$(sha256sum < "$RATTLE" | cut -c1-64)  the native compiler"
sha256sum < "$RATTLE" | grep -q '^f33002fb' || { echo "not the compiler that this was tested with" >&2; exit 1; }

# 1. The library and rattle-wasm's own crates, natively
tool_crates=(library/std compiler/base compiler/limits compiler/encoding compiler/mir compiler/backend/abi/layout compiler/cli/header:file_header)
crates=($(crate_closure "${tool_crates[@]}"))
one() { # one STEP CRATE OUTPUT [OPTION]...
  local step=$1 crate=$2 output=$3 d options=()
  for d in $(crate_dependencies "$crate"); do
    d=$STAGE/$(crate_name "$d")
    options+=(--interface "$d.interface" --codegen-interface "$d.codegen-interface")
  done
  "$RATTLE" "$step" --library-crates "$LIBRARY" --crate-name "$(crate_name "$crate")" --output "$output" "${@:4}" "${options[@]}" "$(crate_root "$crate")"
}
for crate in "${crates[@]}"; do
  name=$(crate_name "$crate")
  one interface "$crate" "$STAGE/$name.interface" & first=$!
  one codegen-interface "$crate" "$STAGE/$name.codegen-interface"
  wait $first
done
export WORK LIBRARY; export -f one crate_name crate_root crate_dependencies
printf '%s\n' "${crates[@]}" | xargs -P "$(nproc)" -I {} bash -euo pipefail -c 'n=$(crate_name {})
  one object {} "$STAGE/$n.object" --baseline; one mir {} "$WORK/mir/$n.rtm"'

# 2. rattle-wasm natively, then as WebAssembly made by itself
bash "$RW/scripts/build-with-rattle.sh" "$WORK/tool" > /dev/null
options=(--interface "$STAGE/core.interface" --codegen-interface "$STAGE/core.codegen-interface")
for crate in "${tool_crates[@]}"; do
  name=$(crate_name "$crate")
  options+=(--interface "$STAGE/$name.interface" --codegen-interface "$STAGE/$name.codegen-interface")
done
"$RATTLE" mir --library-crates "$LIBRARY" --crate-name rattle_wasm --output "$WORK/mir/rattle_wasm.rtm" "${options[@]}" "$RW/src/main.rs"
units=(); given=(); inside=()
for crate in "${crates[@]}" rattle_wasm; do
  name=$(crate_name "$crate")
  units+=("$WORK/mir/$name.rtm"); given+=(--file "mir/$name.rtm=$WORK/mir/$name.rtm"); inside+=("mir/$name.rtm")
done
"$WORK/tool/rattle-wasm" --crate-name rattle_wasm --output "$WORK/rattle-wasm.wasm" "${units[@]}" 2> "$WORK/rattle-wasm.report"
grep -qx 'statements compiled to traps: 0' "$WORK/rattle-wasm.report" || { echo "part of rattle-wasm can't run as WebAssembly:"; cat "$WORK/rattle-wasm.report"; exit 1; } >&2

# 3. The module compiles rattle-wasm again, and has to write itself
node "$RW/host/node.mjs" "${given[@]}" --dir out --files "$WORK/check/files" "$WORK/rattle-wasm.wasm" \
  --crate-name rattle_wasm --output out/again.wasm "${inside[@]}" 2> "$WORK/check/report"
native=$(sha256sum < "$WORK/rattle-wasm.wasm" | cut -c1-64)
again=$(awk -F '\t' '$1 == "out/again.wasm" { print $3 }' "$WORK/check/files")
[ -n "$again" ] && [ "$native" = "$again" ] || { echo "rattle-wasm as WebAssembly wrote ${again:-nothing}, natively $native" >&2; exit 1; }
echo "$native  rattle-wasm, the same from native code and from itself"

# 4. dist/. What wasm-opt changes is only how the modules are written: test.mjs and sweep.mjs compare their results.
case $FRONTEND in *.gz) gunzip -c "$FRONTEND" ;; *) cat "$FRONTEND" ;; esac > "$WORK/rattle-frontend.wasm"
mkdir "$WORK/modules"
for module in rattle-frontend rattle-wasm; do
  if [ "${OPTIMIZE:-yes}" = yes ]; then
    bash "$RW/scripts/optimize.sh" "$WORK/$module.wasm" "$WORK/modules/$module.wasm" -O2 &
  else
    cp "$WORK/$module.wasm" "$WORK/modules/$module.wasm"
  fi
done
wait
for module in rattle-frontend rattle-wasm; do [ -s "$WORK/modules/$module.wasm" ] || { echo "no $module.wasm" >&2; exit 1; }; done
node "$PAGE/pack.mjs" "$WORK" "$DIST"
