#!/usr/bin/env python3
# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
"""Makes the cases that the front end is compared on, and runs each with the native compiler.

  prepare.py RATTLE TREE WORK

RATTLE is the native compiler, TREE is rattle/, and WORK is a new folder. It writes WORK/cases.json,
WORK/inputs/ and, for each case, WORK/native/CASE/{exit,stdout,stderr,output}. The last is missing if
the compiler wrote no output. A case's paths are relative, so every engine sees the same names.
"""

import ast
import concurrent.futures
import glob as globs
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types

HERE = os.path.dirname(os.path.realpath(__file__))
RATTLE, TREE, WORK = (os.path.realpath(path) for path in sys.argv[1:4])
LIBRARY = "core,os,access,heap,global,alloc,std"
JOBS = os.cpu_count() or 1
HEAVY_BYTES = 1 << 30
DEPS = os.path.join(WORK, "inputs", "deps")


# 1. The crates and the tests that upstream's BUILD.bazel files declare. Those files are Python too,
# so they are run with functions that only take notes.

class Package:
    def __init__(self, folder):
        self.folder, self.crates, self.errors = folder, {}, []

    def label(self, text):
        text = str(text)
        folder, _, name = text.removeprefix("//").partition(":") if text.startswith("//") else (self.folder, "", text.removeprefix(":"))
        return folder, name or folder.rsplit("/", 1)[-1]


def read_package(folder):
    package = Package(folder)
    base = os.path.join(TREE, folder)

    def glob(include, exclude=(), **_):
        def found(patterns):
            return {os.path.relpath(path, base) for it in patterns for path in globs.glob(os.path.join(base, it), recursive=True) if os.path.isfile(path)}
        return sorted(found(include) - found(exclude))

    def crate(stem):
        def declare(name, deps=(), uses_core=True, root=None, **options):
            package.crates[name] = {"deps": (["//library/core"] if uses_core else []) + list(deps), "root": root, "stem": stem, "options": options}
        return declare

    def errors_test(name, src, expected, deps=(), const_eval=True, **_):
        package.errors.append({"name": name, "src": src, "expected": expected, "deps": list(deps), "const_eval": const_eval})

    path = os.path.join(base, "BUILD.bazel")
    tree = ast.parse(open(path).read(), path)
    known = {"glob": glob, "errors_test": errors_test, "rattle_library": crate("src/lib"), "rattle_binary": crate("src/main"), "program_test": crate("src/main"), "Label": str}
    names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)} - set(dir(__builtins__))
    scope = {name: (lambda *_, **__: None) for name in names} | {"native": type("native", (), {"glob": staticmethod(glob), "filegroup": staticmethod(lambda **_: None)})} | known
    exec(compile(tree, path, "exec"), scope)
    return package


packages = {}


def package_at(folder):
    if folder not in packages:
        packages[folder] = read_package(folder)
    return packages[folder]


def native(arguments, folder, record=None, limit=600):
    """Runs the native compiler, and says how it ended, what it printed, and its peak memory in bytes."""
    with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
        process = subprocess.Popen([RATTLE, *arguments], cwd=folder, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr)
        timer = threading.Timer(limit, process.kill)
        timer.start()
        _, status, usage = os.wait4(process.pid, 0)
        timer.cancel()
        process.returncode = os.waitstatus_to_exitcode(status)
        texts = {}
        for name, file in [("stdout", stdout), ("stderr", stderr)]:
            file.seek(0)
            texts[name] = file.read()
    if record:
        os.makedirs(record, exist_ok=True)
        for name, data in [("exit", str(process.returncode).encode()), *texts.items()]:
            with open(os.path.join(record, name), "wb") as file:
                file.write(data)
    return types.SimpleNamespace(returncode=process.returncode, peak=usage.ru_maxrss * 1024, **texts)


# 2. The interfaces of the crates below a test.

built = {}


def dependency(folder, name):
    """Writes the interfaces of a crate and of all those below it, and returns its name in deps/."""
    if (folder, name) in built:
        return built[folder, name]
    crate = package_at(folder).crates[name]
    below = [dependency(*packages[folder].label(it)) for it in crate["deps"]]
    base = os.path.join(TREE, folder)
    root = crate["root"] or next(it for it in (crate["stem"] + ".rs", crate["stem"] + ".rt") if os.path.exists(os.path.join(base, it)))
    file = (folder + "/" + name).replace("/", "-")
    for option in ("crate_features", "debug_assertions", "crate_edition", "crate_env", "cc_deps", "rust_deps"):
        if crate["options"].get(option):
            print(f"note: {folder}:{name} has {option}", file=sys.stderr)
    plain = name.partition(".")[0]
    words = ["--crate-name", plain] + (["--library-crates", plain] if folder == "library/" + plain else [])
    done = native(["interface", *words, "--output", f"{DEPS}/{file}.rti", "--codegen-output", f"{DEPS}/{file}.rtc", *interfaces(below, DEPS), root], base)
    if done.returncode:
        raise SystemExit(f"{folder}:{name} does not compile: {done.stderr.decode()}")
    built[folder, name] = file
    return file


def interfaces(files, folder, layouts=True):
    return [word for it in files for word in ("--interface", f"{folder}/{it}.rti")] + [word for it in files if layouts for word in ("--codegen-interface", f"{folder}/{it}.rtc")]


# 3. Cases. Each runs in its own folder, natively a real one, and elsewhere the root of the files that it is given.

cases = []


def sources(folder):
    """Every file below a folder of the tree, except those that only the proofs or Bazel read."""
    found = {}
    for parent, folders, files in os.walk(folder):
        folders[:] = sorted(it for it in folders if it not in ("proofs", "specs", "lemmas"))
        for it in sorted(files):
            if not it.endswith((".antt", ".bazel", ".md", ".stderr", ".stdout", ".sh")):
                path = os.path.join(parent, it)
                found[os.path.relpath(path, folder)] = path
    return found


def case(name, group, step, source, files, deps, expected=None, layouts=True, words=(), limit=600):
    given = {f"deps/{it}.{end}": f"{DEPS}/{it}.{end}" for it in deps for end in ("rti", "rtc")}
    crate = ["--crate-name", "app"] if "--crate-name" not in words else []
    arguments = [*step.split(), *crate, *words, "--output", "output.bin", *interfaces(deps, "deps", layouts), source]
    cases.append({"name": name, "group": group, "args": arguments, "files": files | given, "expected": expected, "limit": limit})


def run_natively(it):
    folder = os.path.join(WORK, "native", it["name"])
    sandbox = os.path.join(folder, "folder")
    for name, path in it["files"].items():
        target = os.path.join(sandbox, name)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        os.link(path, target) if path.startswith(WORK) else shutil.copyfile(path, target)
    os.makedirs(sandbox, exist_ok=True)
    start = time.monotonic()
    done = native(it["args"], sandbox, folder, it["limit"])
    it["native_seconds"] = round(time.monotonic() - start, 2)
    if os.path.exists(f"{sandbox}/output.bin"):
        os.rename(f"{sandbox}/output.bin", f"{folder}/output")
    shutil.rmtree(sandbox)
    return done


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as file:
        file.write(data if isinstance(data, bytes) else data.encode())
    return path


def trial_cases():
    """The commands of tools/frontend-wasm-trial.sh."""
    for name, folder, step in [
        ("hello-interface", "tests/programs/hello", "interface"),
        ("hello-mir", "tests/programs/hello", "mir"),
        ("base-interface", "compiler/base", "interface"),
        ("core-interface", "library/core", "interface"),
        ("std-interface", "library/std", "interface"),
        ("types-interface", "compiler/types", "interface"),
        ("core-mir", "library/core", "mir"),
    ]:
        crate = folder.rsplit("/", 1)[-1]
        package = package_at(folder)
        deps = [dependency(*package.label(it)) for it in package.crates[crate]["deps"]]
        root = next(it for it in ("src/lib.rt", "src/main.rt") if os.path.exists(f"{TREE}/{folder}/{it}"))
        case(name, "trial", step, root, sources(f"{TREE}/{folder}"), deps, words=["--library-crates", LIBRARY, "--crate-name", crate])


def upstream_cases():
    """Every `errors_test` of upstream, run as tests/defs.bzl runs it, but writing a real file and not /dev/null."""
    for path in sorted(globs.glob(f"{TREE}/**/BUILD.bazel", recursive=True)):
        if "errors_test(" not in open(path).read():
            continue
        folder = os.path.relpath(os.path.dirname(path), TREE)
        package = package_at(folder)
        for test in package.errors:
            deps = [dependency(*package.label(it)) for it in test["deps"]]
            inside, source = os.path.split(test["src"])
            step = "object --baseline" if test["const_eval"] else "interface"
            name = f"{folder}/{test['src']}".replace("/", "-")
            words = [] if deps else ["--library-crates", "app"]
            case(name, "upstream", step, source, sources(f"{TREE}/{folder}/{inside}".rstrip("/")), deps, f"{TREE}/{folder}/{test['expected']}", test["const_eval"], words)


def standard():
    return [dependency("library/core", "core"), dependency("library/std", "std")]


def mistake_cases():
    """Our own small programs, with the mistakes that somebody who tries the playground would make."""
    deps = standard()
    for path in sorted(globs.glob(f"{HERE}/mistakes/*")):
        file = os.path.basename(path)
        for step in ("interface", "mir", "object --baseline"):
            case(f"mistake-{file}-{step.split()[0]}", "mistakes", step, file, {file: path}, deps)

    # Mistakes in how the front end is called, or in what it is given.
    fine = f"{HERE}/mistakes/fine.rt"
    made = f"{WORK}/inputs/made"
    core = open(f"{DEPS}/{deps[0]}.rti", "rb").read()
    case("call-missing-file", "calls", "mir", "nowhere.rt", {}, deps)
    case("call-missing-interface", "calls", "mir", "fine.rt", {"fine.rt": fine}, [])
    case("call-unknown-option", "calls", "mir", "fine.rt", {"fine.rt": fine}, deps, words=["--no-such-option"])
    case("call-unknown-step", "calls", "nothing", "fine.rt", {"fine.rt": fine}, deps)
    case("call-not-utf8", "calls", "mir", "bytes.rt", {"bytes.rt": write(f"{made}/bytes.rt", b"fn main() { let a = \"\xff\xfe\"; }\n")}, deps)
    case("call-nul-byte", "calls", "mir", "nul.rt", {"nul.rt": write(f"{made}/nul.rt", b"fn main() { \0 }\n")}, deps)
    case("call-empty-file", "calls", "mir", "empty.rt", {"empty.rt": write(f"{made}/empty.rt", b"")}, deps)
    case("call-windows-lines", "calls", "mir", "lines.rt", {"lines.rt": write(f"{made}/lines.rt", open(fine).read().replace("\n", "\r\n"))}, deps)
    wrong = open(f"{HERE}/mistakes/wrong_type.rt").read().replace("\n", "\r\n")
    case("call-windows-lines-mistake", "calls", "mir", "lines.rt", {"lines.rt": write(f"{made}/wrong_lines.rt", wrong)}, deps)
    case("call-byte-order-mark", "calls", "mir", "mark.rt", {"mark.rt": write(f"{made}/mark.rt", b"\xef\xbb\xbf" + open(fine, "rb").read())}, deps)
    for name, data in [("cut", core[: len(core) // 2]), ("empty", b""), ("flipped", core[:5000] + bytes([core[5000] ^ 1]) + core[5001:])]:
        case(f"call-{name}-interface", "calls", "mir", "fine.rt", {"fine.rt": fine}, deps)
        cases[-1]["files"][f"deps/{deps[0]}.rti"] = write(f"{made}/{name}.rti", data)


TOKEN = re.compile(r"\s+|//[^\n]*|\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])'|[A-Za-z_][A-Za-z0-9_]*|[0-9][A-Za-z0-9_.]*|::|->|=>|&&|\|\||[=!<>]=|\.\.=?|.", re.S)
OTHERS = ["(", ")", "{", "}", ";", ",", "&", "&mut", "mut", "u8", "i64", "String", "0", "300", "-1", "\"text\"", "true", "missing", "self", "return", "loop", "=>", "::", "?", "#", "'a", "move", "async", "."]


def mutation_cases(count, seed=20261222):
    """Upstream's own small programs, each with one to three random changes. The seed is fixed, so every run has the same."""
    chosen = random.Random(seed)
    deps = standard()
    programs = []
    for path in sorted(globs.glob(f"{TREE}/tests/**/*.rt", recursive=True)):
        text = open(path).read()
        if "/errors/" not in path and "fn main" in text and 200 < len(text) < 6000 and not re.search(r"^\s*(pub )?mod \w+;", text, re.M):
            programs.append((os.path.relpath(path, TREE), text))
    for index in range(count):
        name, text = programs[chosen.randrange(len(programs))]
        parts = TOKEN.findall(text)
        for _ in range(chosen.choice((1, 1, 1, 2, 3))):
            places = [at for at, it in enumerate(parts) if it.strip() and not it.startswith("//")]
            at, other = chosen.choice(places), chosen.choice(places)
            change = chosen.randrange(5)
            if change == 0:
                parts[at] = ""
            elif change == 1:
                parts[at] += " " + parts[at]
            elif change == 2:
                parts[at] = parts[other]
            elif change == 3:
                parts[at], parts[other] = parts[other], parts[at]
            else:
                parts[at] = " " + chosen.choice(OTHERS) + " "
        file = write(f"{WORK}/inputs/mutations/{index:04}.rt", "".join(parts))
        case(f"mutation-{index:04}", "mutations", "object --baseline", "app.rt", {"app.rt": file}, deps)
        cases[-1]["from"] = name


def expand(shape, depth):
    out = []
    for part in shape.replace("$N", str(depth)).split("»"):
        once, _, repeated = part.partition("«")
        out.append(once)
        out += [repeated.replace("$I", str(at)).replace("$J", str(at + 1)) for at in range(depth)] if repeated else []
    return "".join(out)


def shapes():
    """The shapes of tests/deep/src/shapes.rt, as a function of the depth."""
    text = open(f"{TREE}/tests/deep/src/shapes.rt").read()

    def constant(name):
        body = re.search(rf'pub const {name}: &str = "(.*?)(?<!\\)";\n', text, re.S).group(1)
        return body.replace("\\\n", "").replace("\\n", "\n").replace('\\"', '"')

    support, around = constant("SUPPORT"), constant("IN_FUNCTION")
    for kind, names in [("accepted", "BODIES"), ("accepted", "CRATES"), ("refused", "REFUSED")]:
        for line in constant(names).splitlines():
            marked, shape = line.split(": ", 1)
            inside = around if names == "BODIES" else "$SHAPE"
            yield f"{kind}_{marked.rstrip('*')}", lambda depth, shape=shape, inside=inside: support + inside.replace("$SHAPE", expand(shape, depth)) + "\n"


# Ways to nest that upstream's list leaves out, in the same notation. They use `std`. The native compiler
# needs quadratic memory for two of them, over 5 GiB at a depth of 20,000, so they stop at 5,000, and even
# there they are in the group `heavy`.
QUADRATIC = {"own_references", "own_functions"}
OWN_SHAPES = {
    "own_closures": "fn main() { let _f = «|| »1u8«»; }",
    "own_called_closures": "fn main() { let _x = «(|| »1u8«)()»; }",
    "own_comments": "«/* »text« */» fn main() {}",
    "own_contract_brackets": "fn f() ensures { «(»x«)» } {} fn main() { f(); }",
    "own_contract_braces": "fn f() ensures { «{»x«}» } {} fn main() { f(); }",
    "own_functions": "fn main() { «fn f() { »« }» }",
    "own_references": "fn f(_x: «&»u8) {} fn main() {}",
    "own_array_types": "fn f(_x: &«[»u8«; 1]») {} fn main() {}",
    "own_boxes": "fn main() { let _x = «Box::new(»1u8«)»; }",
    "own_vectors": "fn main() { let _x = «vec![»1u8«]»; }",
    "own_formats": "fn main() { let _x = «format!(\"{}\", »1u8«)»; }",
    "own_tuple_patterns": "fn main() { let «(»_x«,)» = «(»1u8«,)»; }",
    "own_unsafe_blocks": "fn main() { let _x = «unsafe { »1u8« }»; }",
    "own_open_brackets": "fn main() { «[» }",
    "own_closed_brackets": "fn main() { «)» }",
    "own_open_generics": "fn f(x: «Vec<») {} fn main() {}",
    "own_unknown_names": "fn main() { «missing(»1«)»; }",
    "own_wrong_types": "fn f(x: u8) -> bool { true } fn main() { «f(»1u8«)»; }",
    "own_long_line": "fn main() { let _x = 1u64« + 1»; }",
    "own_statements": "fn main() { «let _x = missing; »}",
}


def deep_cases(depths):
    core = [dependency("library/core", "core")]
    own = [(name, lambda depth, shape=shape: expand(shape, depth) + "\n") for name, shape in OWN_SHAPES.items()]
    for name, program in [*shapes(), *own]:
        for depth in [it for it in depths if it <= 5000 or name not in QUADRATIC]:
            file = write(f"{WORK}/inputs/deep/{name}-{depth}.rt", program(depth))
            case(f"deep-{name}-{depth}", "deep", "object --baseline", "app.rt", {"app.rt": file}, standard() if name.startswith("own_") else core, words=["--max-type-depth", "30000"])
            cases[-1] |= {"shape": name, "depth": depth}


def main():
    os.makedirs(DEPS)
    trial_cases()
    upstream_cases()
    mistake_cases()
    mutation_cases(int(os.environ.get("MUTATIONS", "400")))
    deep_cases([int(it) for it in os.environ.get("DEPTHS", "100 1000 5000 20000").split()])
    assert len({it["name"] for it in cases}) == len(cases), "two cases have one name"

    with concurrent.futures.ThreadPoolExecutor(JOBS) as pool:
        for it, done in zip(cases, pool.map(run_natively, cases)):
            it["native_exit"] = done.returncode
            it["native_peak_bytes"] = done.peak
            # Programs that need this much memory natively may not fit in 32 bits, so they get a group of their own.
            if done.peak > HEAVY_BYTES:
                it["group"] = "heavy"
            if it["expected"]:
                it["as_upstream_expects"] = done.returncode == 1 and done.stderr == open(it["expected"], "rb").read()
    with open(f"{WORK}/cases.json", "w") as file:
        json.dump(cases, file, indent=1)

    groups = {}
    for it in cases:
        count = groups.setdefault(it["group"], {})
        count[it["native_exit"]] = count.get(it["native_exit"], 0) + 1
    for group, count in groups.items():
        print(f"{group}: {sum(count.values())} cases; native exit codes {count}")
    differ = [it["name"] for it in cases if it.get("as_upstream_expects") is False]
    print(f"native output that differs from upstream's own .stderr file: {len(differ)} {differ[:20]}")


main()
