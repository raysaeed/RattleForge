#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
#   RATTLE=path/to/rattle tools/prover-wasm/build-compiler.sh WORK
#
# Makes WORK/compiler.wasm, the compiler's front end and prover for a 32-bit memory, and WORK/antt.shims, the C
# functions of AnTT that it calls. Part of build.sh, which first makes the generated crates.
set -euo pipefail
PROVER=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export WORK=$(realpath "${1:?usage: build-compiler.sh WORK}") RATTLE=$(realpath "$RATTLE")
export TREE=$(realpath "$PROVER/../../rattle") STAGE=$WORK/stage MIR=$WORK/mir
source "$PROVER/../rattle-wasm/scripts/common.sh"
mkdir -p "$STAGE" "$MIR" "$WORK/prover"

# 1. The crate: the modules of compiler/cli/rattle that prove, but for the two functions that write an executable. verdict.rt has another
cp -R "$TREE"/compiler/cli/rattle/src/{assembly,axioms,ids,inputs,sources,testing}.rt "$TREE/compiler/cli/rattle/src/proofs" "$WORK/prover/"
cp "$PROVER/main.rt" "$WORK/prover/"
python3 - "$TREE/compiler/cli/rattle/src/proofs.rt" "$PROVER/verdict.rt" "$WORK/prover/proofs.rt" <<'PY'
import re, sys
text, ours = (open(it).read() for it in sys.argv[1:3])
ours = ours[ours.index("///"):]
for name, new in [("verdict", ours), ("conditional_verdict", "")]:
    text, count = re.subn(r"\n(///[^\n]*\n)*#\[unconfined\]\npub fn " + name + r"\(.*?\n}\n", lambda _: "\n" + new, text, count=1, flags=re.S)
    assert count == 1, name
open(sys.argv[3], "w").write(text)
PY

tool_crates=(library/std compiler/base compiler/limits compiler/encoding compiler/mir compiler/backend/abi/layout compiler/cli/header:file_header)
direct=(library/std compiler/antt compiler/base compiler/cli compiler/driver compiler/elaborate compiler/encoding compiler/limits
  compiler/mir compiler/pool compiler/proving/goals compiler/proving/known-logic:known_logic compiler/proving/prover compiler/proving/statements
  compiler/resolve compiler/types compiler/backend/codegen compiler/backend/runtime compiler/backend/link/versions:link_versions)
crates=($(crate_closure "${direct[@]}"))
all=($(crate_closure "${tool_crates[@]}" "${direct[@]}"))
echo "${#crates[@]} crates below the prover"

# 2. Their interfaces, rattle-wasm, and their MIR
one() { # one STEP CRATE OUTPUT [OPTION]...
  local step=$1 crate=$2 output=$3 d options=()
  for d in $(crate_dependencies "$crate"); do
    d=$STAGE/$(crate_name "$d")
    options+=(--interface "$d.interface" --codegen-interface "$d.codegen-interface")
  done
  "$RATTLE" "$step" --library-crates "$LIBRARY" --crate-name "$(crate_name "$crate")" --output "$output" "${@:4}" "${options[@]}" "$(crate_root "$crate")"
}
export -f one crate_name crate_root crate_dependencies
export LIBRARY
for crate in "${all[@]}"; do
  name=$(crate_name "$crate")
  [ ! -s "$STAGE/$name.codegen-interface" ] || continue
  one interface "$crate" "$STAGE/$name.interface" & first=$!
  one codegen-interface "$crate" "$STAGE/$name.codegen-interface"
  wait $first
done
one shims compiler/antt "$WORK/antt.shims"
crate_closure "${tool_crates[@]}" | xargs -P "$(nproc)" -I {} bash -euo pipefail -c 'n=$(crate_name {}); [ -s "$STAGE/$n.object" ] || one object {} "$STAGE/$n.object" --baseline'
bash "$PROVER/../rattle-wasm/scripts/build-with-rattle.sh" "$WORK/tool" > /dev/null
printf '%s\n' "${crates[@]}" | xargs -P "$(nproc)" -I {} bash -euo pipefail -c 'n=$(crate_name {}); one mir {} "$MIR/$n.rtm"'
options=(--interface "$STAGE/core.interface" --codegen-interface "$STAGE/core.codegen-interface")
for crate in "${direct[@]}"; do
  name=$(crate_name "$crate")
  options+=(--interface "$STAGE/$name.interface" --codegen-interface "$STAGE/$name.codegen-interface")
done
"$RATTLE" mir --library-crates "$LIBRARY" --crate-name prover_page --output "$MIR/prover_page.rtm" "${options[@]}" "$WORK/prover/main.rt"

# 3. One module
units=(); for crate in "${crates[@]}"; do units+=("$MIR/$(crate_name "$crate").rtm"); done
"$WORK/tool/rattle-wasm" --crate-name prover_page --output "$WORK/compiler.wasm" "${units[@]}" "$MIR/prover_page.rtm" 2> "$WORK/compiler.report"
sed -n '/statements compiled to traps/,$p' "$WORK/compiler.report"
