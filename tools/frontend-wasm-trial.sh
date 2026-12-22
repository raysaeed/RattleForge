#!/usr/bin/env bash
# Compiles Rattle's pure front end (compiler/cli/bootstrap and all below it) with `rattle mir`, turns it
# into one .wasm with tools/rattle-wasm, then runs the same commands natively and in Node and compares
# the outputs byte for byte. Needs x86-64 Linux with AVX2, Node 20 or later, and for the two generated
# crates either Rust (rustup) or an antt that is already in $TREE/build/cargo/release.
#
#   RATTLE=path/to/rattle tools/frontend-wasm-trial.sh [WORK_DIR]
#
# RATTLE is the compiler built from upstream 3237c149. TREE may name another checkout of rattle/.
set -uo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
RATTLE=$(realpath "${RATTLE:?set RATTLE to the native rattle binary}")
RATTLE_SHA_PREFIX=${RATTLE_SHA_PREFIX:-f33002fb}
TREE=$(realpath "${TREE:-$REPO/rattle}")
RW=$REPO/tools/rattle-wasm
# What an earlier run left could be of another version, so every run gets a new folder.
WORK=${1:-$REPO/build/frontend-wasm-trial-$(date -u +%Y%m%d-%H%M%S)}
[ ! -e "$WORK" ] || { echo "$WORK exists already; name a new folder" >&2; exit 2; }
mkdir -p "$WORK" && WORK=$(realpath "$WORK") || exit 2
OUT=$WORK/out; STAGE=$WORK/stage; MIR_DIR=$WORK/mir
LIBRARY=core,os,access,heap,global,alloc,std
JOBS=${JOBS:-$(nproc)}
mkdir -p "$OUT" "$STAGE" "$MIR_DIR"
STATUS=$OUT/status.txt
: > "$STATUS"
export TREE STAGE RATTLE LIBRARY

note() { echo "$(date -u +%H:%M:%S) $*" | tee -a "$STATUS"; }
finish() { grep -q '^VERDICT:' "$STATUS" || echo "VERDICT: INCOMPLETE (stopped before the end; not a no-go)" | tee -a "$STATUS"; }
trap finish EXIT
# die: a setup problem, which says nothing about the idea itself. nogo: the thing under test failed.
die() { note "STOP: $*"; echo "VERDICT: INCOMPLETE (setup stopped: $*)" | tee -a "$STATUS"; exit 1; }
nogo() { note "STOP: $*"; echo "VERDICT: NO-GO ($*)" | tee -a "$STATUS"; exit 1; }

# step NAME LIMIT COMMAND...: with a time limit, a log, and the time and peak memory of the largest process.
step() {
  local name=$1 limit=$2 code; shift 2
  /usr/bin/time -f '%e %M' -o "$OUT/$name.time" timeout "$limit" "$@" > "$OUT/$name.log" 2>&1
  code=$?
  note "$name exit=$code seconds=$(tail -n 1 "$OUT/$name.time" | cut -d ' ' -f 1) peak_kb=$(tail -n 1 "$OUT/$name.time" | cut -d ' ' -f 2)"
  return $code
}

# 0. Tools and inputs
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || die "node 20 or later is needed"
[ -x /usr/bin/time ] || die "/usr/bin/time is missing"
grep -q avx2 /proc/cpuinfo || die "no AVX2 on this CPU"
sha256sum "$RATTLE" | tee -a "$STATUS" | grep -q "^$RATTLE_SHA_PREFIX" || die "rattle's sha256 does not start with $RATTLE_SHA_PREFIX"

# 1. The two generated crates, made as rattle/bootstrap.sh makes them
listings=$TREE/build/compiler/backend/abi/tables/listings/src/lib.rt
hashes=$TREE/build/compiler/cli/source-hash/src/lib.rt
if [ ! -s "$listings" ] || [ ! -s "$hashes" ]; then
  step generated 2h bash -c 'set -euo pipefail; cd "$TREE"; source bootstrap/steps.sh
    [ -x build/cargo/release/antt ] || build_antt --config profile.release.lto=false --config profile.release.codegen-units=16
    generate_sources' || die "could not make the generated crates (see out/generated.log)"
fi
sha256sum "$listings" "$hashes" | tee -a "$STATUS"

# 2. Crates, named as in rattle/bootstrap/steps.sh
crate_name() { echo "${1##*[/:]}"; }
crate_root() { ls "$TREE/${1%:*}"/src/{lib,main}.rt "$TREE/build/${1%:*}/src/lib.rt" 2> /dev/null | head -n 1; }
crate_dependencies() { [ "$1" = library/core ] || echo library/core; sed -En 's|^ *(deps = \[)?"//([^"]*).*|\2|p' "$TREE/${1%:*}/BUILD.bazel"; }
crate_closure() (
  declare -A seen
  visit() { local d; seen[$1]=yes; for d in $(crate_dependencies "$1"); do [ "${seen[$d]:-}" ] || visit "$d"; done; echo "$1"; }
  for c; do [ "${seen[$c]:-}" ] || visit "$c"; done
)
dep_opts() { local d; for d in $(crate_dependencies "$1"); do echo --interface "$STAGE/$(crate_name "$d").interface" --codegen-interface "$STAGE/$(crate_name "$d").codegen-interface"; done; }
compile() { "$RATTLE" "$2" --library-crates "$LIBRARY" --crate-name "$(crate_name "$1")" --output "$3" "${@:4}" $(dep_opts "$1") "$(crate_root "$1")" || { echo "FAIL $2 $1"; return 1; }; }
stage_one() { compile "$1" interface "$STAGE/$(crate_name "$1").interface" & compile "$1" codegen-interface "$STAGE/$(crate_name "$1").codegen-interface"; local code=$?; wait $! && return $code; }
object_one() { compile "$1" object "$STAGE/$(crate_name "$1").object" --baseline; }
mir_one() { compile "$1" mir "$MIR_DIR/$(crate_name "$1").rtm"; }
stage_all() { local c; for c; do stage_one "$c" || return 1; done; }
export MIR_DIR
export -f crate_name crate_root crate_dependencies dep_opts compile stage_one object_one mir_one stage_all

TOOL_DEPS=(library/std compiler/base compiler/limits compiler/encoding compiler/mir compiler/backend/abi/layout compiler/cli/header:file_header)
FRONT=($(crate_closure compiler/cli/bootstrap))
ALL=($(crate_closure "${TOOL_DEPS[@]}" compiler/cli/bootstrap))
note "front end: ${#FRONT[@]} crates; with the tool's: ${#ALL[@]}"
for c in "${ALL[@]}"; do [ -n "$(crate_root "$c")" ] || die "no source root for $c"; done

# 3. Interfaces of every crate, the wasm tool, and the front end's MIR
step stage 1h bash -c 'stage_all "$@"' _ "${ALL[@]}" || die "stage failed (see out/stage.log)"
step objects 1h xargs -P "$JOBS" -I {} bash -c 'object_one {}' < <(crate_closure "${TOOL_DEPS[@]}") || die "objects failed (see out/objects.log)"
step tool 1h bash "$RW/scripts/build-with-rattle.sh" "$WORK/tool" || die "building rattle-wasm failed"
step mir 1h xargs -P "$JOBS" -I {} bash -c 'mir_one {}' < <(printf '%s\n' "${FRONT[@]}") || nogo "rattle mir failed (see out/mir.log)"

# 4. One .wasm. The tool lists on stderr every statement that it compiled to a trap.
MIR_FILES=(); for c in "${FRONT[@]}"; do MIR_FILES+=("$MIR_DIR/$(crate_name "$c").rtm"); done
WASM=$WORK/rattle-frontend.wasm
step rattle-wasm 3h "$WORK/tool/rattle-wasm" --crate-name bootstrap --output "$WASM" --census "$OUT/census.txt" "${MIR_FILES[@]}" || nogo "rattle-wasm failed (see out/rattle-wasm.log)"
[ -s "$WASM" ] || nogo "rattle-wasm made no .wasm"
gzip -9 -k -f "$WASM"
note "wasm bytes=$(stat -c %s "$WASM") gzipped=$(stat -c %s "$WASM.gz") sha256=$(sha256sum "$WASM" | cut -c1-64)"
sed -n '/statements compiled to traps/,$p' "$OUT/rattle-wasm.log" | tee -a "$STATUS"

# 5. The same command natively and in Node
compare() {
  local name=$1 crate=$2 sub=$3 n root dir opts files=() f native wasm nbytes wbytes nexit wexit result=FAIL
  n=$(crate_name "$crate"); root=$(crate_root "$crate"); dir=$WORK/compare/$name
  mkdir -p "$dir/native" "$dir/wasm"
  opts=($(dep_opts "$crate"))
  step "$name.native" 45m "$RATTLE" "$sub" --library-crates "$LIBRARY" --crate-name "$n" --output "$dir/native/$n.$sub" "${opts[@]}" "$root"
  nexit=$?
  while IFS= read -r f; do files+=(--file "$f=$f"); done < <(find "$(dirname "$root")" -name '*.rt'; for f in "${opts[@]}"; do case $f in /*) echo "$f";; esac; done)
  step "$name.wasm" 45m node "$RW/host/node.mjs" "${files[@]}" --dir "$dir/wasm" --files "$OUT/$name.files.txt" \
    "$WASM" "$sub" --library-crates "$LIBRARY" --crate-name "$n" --output "$dir/wasm/$n.$sub" "${opts[@]}" "$root"
  wexit=$?
  native=$(sha256sum "$dir/native/$n.$sub" 2> /dev/null | cut -c1-64)
  wasm=$(awk -F '\t' -v want="${dir#/}/wasm/$n.$sub" '$1 == want { print $3 }' "$OUT/$name.files.txt" 2> /dev/null)
  nbytes=$(stat -c %s "$dir/native/$n.$sub" 2> /dev/null)
  wbytes=$(awk -F '\t' -v want="${dir#/}/wasm/$n.$sub" '$1 == want { print $2 }' "$OUT/$name.files.txt" 2> /dev/null)
  # Two outputs that are empty or missing are no match.
  [ "$nexit" = 0 ] && [ "$wexit" = 0 ] && [ "${nbytes:-0}" -gt 0 ] && [ "$nbytes" = "$wbytes" ] &&
    [ -n "$native" ] && [ "$native" = "$wasm" ] && result=MATCH
  note "COMPARE $name native_exit=$nexit wasm_exit=$wexit bytes=${nbytes:-none} wasm_bytes=${wbytes:-none} native_sha=${native:-none} wasm_sha=${wasm:-none} => $result"
  [ "$result" = MATCH ]
}
COMPARISONS=(
  "hello-interface tests/programs/hello interface"
  "hello-mir tests/programs/hello mir"
  "base-interface compiler/base interface"
  "core-interface library/core interface"
  "std-interface library/std interface"
  "types-interface compiler/types interface"
  "core-mir library/core mir"
)
pass=0
for t in "${COMPARISONS[@]}"; do compare $t && pass=$((pass + 1)); done

# 6. Verdict, by fixed rules: one difference from native is enough to stop
total=${#COMPARISONS[@]}
if [ "$pass" = "$total" ]; then
  echo "VERDICT: GO (all $total outputs match native byte for byte)" | tee -a "$STATUS"
elif [ "$pass" -gt 0 ]; then
  echo "VERDICT: PARTIAL ($pass/$total outputs match; stop until each difference is explained)" | tee -a "$STATUS"
  exit 1
else
  echo "VERDICT: NO-GO (no output matches native)" | tee -a "$STATUS"
  exit 1
fi
