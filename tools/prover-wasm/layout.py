#!/usr/bin/env python3
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
"""layout.py RATTLE_TREE OUT [PACKAGE...]

Lays out in OUT all that the proving steps read, under short names: the logic, the standard library, and packages of the
tree such as tests/programs/hello, or folders elsewhere, by their whole path, with a program's src/, specs/ and proofs/. OUT/steps.json then lists the steps, each with a name, its arguments for `rattle`
and the step names that it needs. They are those that bazel/proofs.bzl runs, with the same options, so prove.mjs and
the native compiler can run the same list, from OUT, and their files can be compared.

Needs a tree in which bootstrap/steps.sh has run generate_sources, for build/call-table.
"""

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

tree, out, packages = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), sys.argv[3:]
if out.exists():
    sys.exit(f"{out} exists already")
(out / "logic").mkdir(parents=True)
(out / "made").mkdir()

# The logic, in the order of bazel/BUILD.bazel
rules = (tree / "bazel/BUILD.bazel").read_text()
libraries, hashes, before_linux = [], [], 0
for rule in ["compiler_logic", "stated_logic", "logic", "linux_logic"]:
    body = re.search(rf'\nlogic\(\n    name = "{rule}",(.*?)\n\)', rules, re.S).group(1)
    libraries += re.findall(r'"//([^"]*)": "(\w+)"', body)
    before_linux = before_linux if rule == "linux_logic" else len(libraries)
own = {"antt:std": "antt/lib", "antt:native": "antt/lib/native", "antt:text": "antt/lib/native-text", "antt:reals": "antt/lib/reals",
       "logic/linux/table": "build/call-table"}
for label, name in libraries:
    folder = tree / (own.get(label) or label.replace("antt:", "antt/port/")) / "src"
    files = sorted((str(it.relative_to(folder)) for it in folder.rglob("*.antt")), key=lambda it: it.encode())
    for file in files:
        to = out / "logic" / name / file
        to.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(folder / file, to)
    hashes.append(subprocess.run(["bash", tree / "bazel/hash_library.sh", name, out / "logic" / name, *files],
                                 check=True, capture_output=True, text=True).stdout)
# A verdict also needs the proofs about Linux, the last library. One checked logic has them all, so that a page needs
# no second one: the other steps read it too, and their own list has the libraries that they use.
(out / "logic.hashes").write_text("".join(hashes[:before_linux]))
(out / "linux.hashes").write_text("".join(hashes))


def logic_words(file, some):
    return ["--logic-hashes", file] + [word for _, name in some for word in ["--logic", f"{name}=logic/{name}"]]


logic, linux = logic_words("logic.hashes", libraries[:before_linux]), logic_words("linux.hashes", libraries)
steps = [{"name": "checked", "args": ["logic", "--crate-name", "checked_logic", "--output", "made/checked", "--threads", "8", *linux], "needs": []}]
LIBRARY = ["core", "os", "access", "heap", "global", "alloc", "std"]
crates = {}


def add(package):
    """Adds a crate, after those below it, and returns the name of its files. Two crates may both be called `app`."""
    name = package.rsplit("/", 1)[-1]
    file = "-".join(package.split("/")[-2:]) if name == "app" else name
    if file in crates:
        if crates[file]["package"] != str(tree / package):
            sys.exit(f"{package} has the name of {crates[file]['package']}")
        return file
    rules = tree / package / "BUILD.bazel"
    # A program of ours has no build file, since it needs only what every program gets.
    build = rules.read_text() if rules.exists() else f'\nrattle_binary(\n    name = "{name}",\n    deps = ["//library/std"],\n)'
    build = re.sub(r"#.*", "", build)
    block = re.search(rf'\n(\w+)\(\n    name = "{name}",(.*?)\n\)', build, re.S)
    is_program, body = block.group(1) != "rattle_library", block.group(2)
    direct = [] if "uses_core = False" in body else [add("library/core")]
    found = re.search(r"\n    deps = \[(.*?)\]", body, re.S)
    for dep in re.findall(r'"([^"]*)"', found.group(1)) if found else []:
        if not dep.startswith("//"):
            sys.exit(f"{package}: a dependency {dep} in the same package")
        direct.append(add(dep[2:]))
    known = {"deps", "large", "needs_type_depth", "sliced", "unproved", "uses_core", "const_eval", "optimize_too", "status", "output",
             "arguments", "threads", "input"}
    for attribute in re.findall(r"\n    (\w+) = ", body):
        if attribute not in known:
            sys.exit(f"{package}: layout.py doesn't know the attribute {attribute}")
    below = []
    for dep in direct:
        below += [it for it in crates[dep]["below"] + [dep] if it not in below]

    at, package = f"src/{file}", str(tree / package)
    for folder in ["src", "specs", "proofs", "lemmas"]:
        if (tree / package / folder).exists():
            shutil.copytree(tree / package / folder, out / at / folder)
    root = next(it for it in [f"{at}/src/lib.rt", f"{at}/src/main.rt"] if (out / it).exists())
    is_library = package == str(tree / "library" / name)
    depth = re.search(r"needs_type_depth = (\d+)", body)
    depth = ["--max-type-depth", depth.group(1)] if depth else []

    given = [word for dep in direct for word in ["--interface", f"made/{dep}.interface"]]
    layouts = [word for dep in direct for word in ["--codegen-interface", f"made/{dep}.codegen-interface"]]
    if not is_program:
        for step in ["interface", "codegen-interface"]:
            steps.append({"name": f"{file}.{step}", "needs": [f"{dep}.{it}" for dep in direct for it in ["interface", "codegen-interface"]],
                          "args": [step, "--library-crates", ",".join(LIBRARY), "--crate-name", name, "--output", f"made/{file}.{step}", *given, *layouts, root]})

    def files(option, folder, only=lambda it: True):
        words = []
        for start in ["lemmas", folder] if folder == "specs" else [folder]:
            for it in sorted((out / at / start).rglob("*.antt")):
                path = str(it.relative_to(out / at / start))
                if only(path):
                    shown = f"Lemmas/{path}" if start == "lemmas" else path
                    words += [option, f"{shown}={it.relative_to(out)}"]
        return words

    # The contracts of the direct dependencies and of all of the standard library that is below
    read = [it for it in LIBRARY if it in below] + [it for it in direct if it not in LIBRARY]
    common = [*logic, "--checked-logic", "made/checked", *depth, *given, *(layouts if "const_eval = True" in body else [])]
    needs = ["checked"] + [f"{dep}.{it}" for dep in direct for it in ["interface", "codegen-interface"]] + [f"{it}.contracts" for it in read]
    contracts = [word for it in read for word in ["--contracts", f"made/{it}.contracts"]]
    library = [it for it in LIBRARY if it in below] + ([name] if is_library else [])
    unproved = re.search(r"\n    unproved = \[(.*?)\]", body, re.S)
    unproved = [word for it in re.findall(r'"([^"]*)"', unproved.group(1)) for word in ["--unproved-module", it]] if unproved else []
    if not is_program:
        impls = files("--antt", "proofs", lambda it: it == "Impls.antt" or it.startswith("Impls/"))
        impls = [f"../proofs/{it}" if index % 2 else it for index, it in enumerate(impls)]
        steps.append({"name": f"{file}.contracts", "needs": needs, "args": [
            "contracts", "--crate-name", name, *(["--library-crates", ",".join(library)] if library else []), "--output", f"made/{file}.contracts", "--threads", "12",
            *common, *contracts, *files("--antt", "specs"), *impls, "--untracked", root]})
    own_contracts = [] if is_program else ["--contracts", f"made/{file}.contracts"]
    sliced = ["--sliced"] if "sliced = True" in body else []
    itself = ["--library-crates", name] if is_library else []
    steps.append({"name": f"{file}.theorem", "needs": needs + ([] if is_program else [f"{file}.contracts"]), "args": [
        "theorem", "--crate-name", name, *itself, "--output", f"made/{file}.theorem", "--threads", "12", *common, *contracts, *own_contracts, *unproved,
        *files("--antt", "proofs"), *(files("--spec", "specs") if is_program else []), *sliced, "--untracked", root]})
    # Bazel leaves this step of a program to its verdict. A page can run it for a crate's own code, before that.
    every = [it for it in LIBRARY if it in below] + [it for it in below if it not in LIBRARY]
    steps.append({"name": f"{file}.typing", "needs": ["checked", f"{file}.theorem"] + [f"{it}.contracts" for it in every], "args": [
        "typing", "--crate-name", name, *itself, "--output", f"made/{file}.typing", "--threads", "12", *logic, "--checked-logic", "made/checked",
        *[word for it in every for word in ["--contracts", f"made/{it}.contracts"]], *sliced, f"made/{file}.theorem"]})
    if is_program:
        theorems = [f"{it}.{'theorem' if crates[it]['sliced'] else 'typing'}" for it in below] + [f"{file}.theorem"]
        steps.append({"name": f"{file}.verdict", "needs": ["checked", *theorems], "args": [
            "verdict", "--crate-name", name, "--output", f"made/{file}.verdict", "--threads", "12", *linux, "--checked-logic", "made/checked",
            *[f"made/{it}" for it in theorems]]})
    crates[file] = {"below": below, "package": package, "sliced": bool(sliced)}
    return file


for package in ["library/std", *packages]:
    add(package)
(out / "steps.json").write_text(json.dumps(steps, indent=1))
print(f"{len(libraries)} libraries of logic, {len(crates)} crates, {len(steps)} steps")
