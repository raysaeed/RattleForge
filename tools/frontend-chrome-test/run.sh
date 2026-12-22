#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Runs every group of README.md in Node and in Chrome. It ends with 0 only if every case matches.
#
#   RATTLE=path/to/rattle WASM=path/to/rattle-frontend.wasm tools/frontend-chrome-test/run.sh [WORK_DIR]
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
RATTLE=$(realpath "${RATTLE:?set RATTLE to the native rattle binary}")
WASM=$(realpath "${WASM:?set WASM to rattle-frontend.wasm}")
TREE=$(realpath "${TREE:-$here/../../rattle}")
WORK=${1:-$here/../../build/frontend-chrome-test-$(date -u +%Y%m%d-%H%M%S)}
[ ! -e "$WORK" ] || { echo "$WORK exists already; name a new folder" >&2; exit 2; }
mkdir -p "$(dirname "$WORK")"
result=0

sha256sum "$RATTLE" "$WASM"
node --test "$here/compare.test.mjs" > /dev/null || { echo "compare.test.mjs fails" >&2; exit 2; }
python3 "$here/prepare.py" "$RATTLE" "$TREE" "$WORK" || exit 2

errors=(--group upstream --group mistakes --group calls --group mutations)
half=$((($(nproc) + 1) / 2))
# Only what is not timed runs beside something else.
node "$here/run.mjs" chrome "$WASM" "$WORK" --out chrome-trial --group trial --fresh --jobs 1 || result=1
node "$here/run.mjs" node "$WASM" "$WORK" --out node-errors --group trial "${errors[@]}" --jobs $half & beside=$!
node "$here/run.mjs" chrome "$WASM" "$WORK" --out chrome-errors "${errors[@]}" --jobs $half || result=1
node "$here/run.mjs" chrome "$WASM" "$WORK" --out chrome-deep --group deep --fresh --jobs $half || result=1
wait $beside || result=1
echo "heavy programs, which do not count for the result:"
node "$here/run.mjs" chrome "$WASM" "$WORK" --out chrome-heavy --group heavy --fresh --jobs 1
[ $result = 0 ] && echo "every case matches" || echo "some cases differ; see above and $WORK/*.json"
exit $result
