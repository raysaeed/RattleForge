#!/usr/bin/env python3
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
"""native.py RATTLE LAYOUT EMIT [STEP...]

Runs LAYOUT/steps.json with the native compiler, in LAYOUT, and records each check in EMIT/STEP if RATTLE has the
recorder (tools/c1-build-compiler.sh). Steps whose output is there already are left out.
"""

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

rattle, layout, emit, chosen = Path(sys.argv[1]).resolve(), Path(sys.argv[2]), Path(sys.argv[3]).resolve(), sys.argv[4:]
for step in json.loads((layout / "steps.json").read_text()):
    output = step["args"][step["args"].index("--output") + 1]
    if (chosen and step["name"] not in chosen) or (not chosen and (layout / output).exists()):
        continue
    shutil.rmtree(emit / step["name"], ignore_errors=True)  # an earlier run's recording would count as more checks
    (emit / step["name"]).mkdir(parents=True)
    start = time.time()
    done = subprocess.run([rattle, *step["args"]], cwd=layout, env={**os.environ, "RATTLE_EMIT_ANTT": str(emit / step["name"])})
    print(f"[native] {step['name']}: status {done.returncode} {time.time() - start:.1f} s", flush=True)
    if done.returncode and not chosen:
        sys.exit(1)
