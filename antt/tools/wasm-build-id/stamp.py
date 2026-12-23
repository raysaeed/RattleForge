#!/usr/bin/env python3
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Written for RattleForge's WebAssembly build of antt.

"""Stamps an antt .wasm module with its build id, or checks the stamp.

antt's artifact cache trusts only files written by the very same build
(crates/antt-elab/src/artifact.rs, `build_stamp`). On Linux that build is told
by the linker's ELF build id. A WebAssembly module has none and cannot read its
own bytes, so antt.wasm carries a slot: the mark `antt-wasm-build-id:v1:` and
then 64 ASCII zeros. This tool takes the SHA-256 of the whole file with the
slot holding zeros, and writes it into the slot as 64 lower-case hex digits.

So the id is a hash of the module that runs: copies share it, and any change
to the module's code or data gives another. Run it as the LAST step of a build
(after wasm-opt or any other rewrite); a later rewrite makes `--check` fail.

    stamp.py FILE.wasm          stamp in place, print the id
    stamp.py --check FILE.wasm  exit 0 if the stamp is the hash of the file
"""

import hashlib
import sys

MARK = b"antt-wasm-build-id:v1:"
ZEROS = b"0" * 64


def slot_of(data: bytes) -> int:
    # (the mark also stands alone among the module's constants, where antt compares against it;
    # the slot is the one place where 64 hex digits follow it)
    hexdigits = set(b"0123456789abcdef")
    slots = []
    at = data.find(MARK)
    while at >= 0:
        digits = data[at + len(MARK) : at + len(MARK) + 64]
        if len(digits) == 64 and set(digits) <= hexdigits:
            slots.append(at + len(MARK))
        at = data.find(MARK, at + 1)
    if len(slots) != 1:
        sys.exit(f"stamp.py: the mark {MARK!r} followed by 64 hex digits must occur exactly once "
                 f"in the module (found {len(slots)})")
    return slots[0]


def id_of(data: bytes, at: int) -> str:
    unstamped = data[:at] + ZEROS + data[at + 64 :]
    return hashlib.sha256(unstamped).hexdigest()


def main(argv: list[str]) -> int:
    check = argv[1:2] == ["--check"]
    paths = argv[2:] if check else argv[1:]
    if len(paths) != 1:
        sys.exit(__doc__)
    path = paths[0]
    with open(path, "rb") as f:
        data = f.read()
    at = slot_of(data)
    want = id_of(data, at)
    have = data[at : at + 64]
    if check:
        ok = have == want.encode()
        print(f"{'ok' if ok else 'MISMATCH'} {want} {path}")
        return 0 if ok else 1
    if have != ZEROS and have != want.encode():
        sys.exit(f"stamp.py: {path} holds another stamp ({have.decode(errors='replace')}); "
                 "it was changed after stamping. Rebuild it, or zero the slot first.")
    with open(path, "r+b") as f:
        f.seek(at)
        f.write(want.encode())
    print(want)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
