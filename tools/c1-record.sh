#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Builds Rattle programs with a compiler that has the recorder, and records every proof check on the way.
#
#   tools/c1-record.sh PATCHED_RATTLE BUNDLE //tests/programs/hello:hello ...
#
# BUNDLE is one folder for all the programs. A program's checks read the interfaces that the standard
# library's checks export, so those have to be in the same bundle, or replay refuses it.
#
# Bazel's --action_env can't switch the recorder on: it reaches only actions with use_default_shell_env,
# and the Rattle rules (bazel/rules.bzl, bazel/proofs.bzl) fix their environment. So build/rattle becomes a
# wrapper that sets RATTLE_EMIT_ANTT. A new BUNDLE path or compiler changes the wrapper, so Bazel runs
# every check again: about 20 minutes on 4 cores for the standard library.
#
# DISK_CACHE names Bazel's disk cache, and BAZEL_FLAGS adds options to the build.
set -euo pipefail

patched=$(realpath "$1") bundle=$(realpath -m "$2")
shift 2
mkdir -p "$bundle"
cd "$(dirname "$0")/../rattle"
if [ -f build/rattle ] && [ "$(head -c 2 build/rattle)" != '#!' ]; then mv build/rattle build/rattle.saved; fi
mkdir -p build
printf '#!/bin/bash\n# %s\nexport RATTLE_EMIT_ANTT=%q\nexec %q "$@"\n' \
  "$(sha256sum "$patched" | cut -d ' ' -f 1)" "$bundle" "$patched" > build/rattle.new
chmod +x build/rattle.new
mv -f build/rattle.new build/rattle

# The recorder writes outside Bazel's sandbox. A cached check records nothing, so the cache has to be this
# wrapper's own, which its hash sees to.
bazel build ${DISK_CACHE:+--disk_cache="$DISK_CACHE"} --spawn_strategy=local --nokeep_going ${BAZEL_FLAGS:-} "$@"

recorded=$(find "$bundle/checks" -name '*.manifest.json' 2> /dev/null | wc -l)
echo "recorded checks: $recorded"
[ "$recorded" -gt 0 ] || { echo "error: nothing was recorded" >&2; exit 1; }
if grep -L '"accepted": *true' "$bundle"/checks/*.manifest.json | grep .; then
  echo "note: the compiler did not accept the checks above"
fi
