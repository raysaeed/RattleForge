#!/usr/bin/env bash
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Superseded. This script had two faults, so a run of it could not work:
#
#   1. It built Bazel's //compiler/cli/rattle:rattle, the PROVED compiler, which also proves the compiler's
#      own crates. The Kaggle run of 2026-12-21 spent 2 h 57 m on that and did not finish.
#   2. It passed RATTLE_EMIT_ANTT with --action_env, which reaches none of the Rattle rules' actions, so
#      nothing would have been recorded. `ls ... || true` would have hidden it.
#
# Use these instead, on any x86-64 Linux with AVX2, 4 cores and 16 GB. No Kaggle is needed:
#
#   tools/c1-build-compiler.sh SEED rattle-patched
#   tools/c1-record.sh rattle-patched BUNDLE //tests/programs/hello:hello
#   node tools/antt-facade-replay/replay-bundle.mjs --mode native --threads 4 --bundle BUNDLE
echo "superseded by tools/c1-build-compiler.sh and tools/c1-record.sh; see the notes in this file" >&2
exit 2
