# RattleForge

Write, run and prove [Rattle](https://github.com/anthropics/rattle) programs in your browser. It is free, needs no account, and no server does the work.

**RattleForge is an independent project. It is not made, endorsed or supported by Anthropic.** Rattle and AnTT are Anthropic's work. This repository began as a copy of theirs, and [RATTLE.md](RATTLE.md) is their own readme, unchanged.

> [!WARNING]
> RattleForge is a beta, and Rattle is a research preview with known holes. Use both for learning and playing, not for code that has to be right.

The site isn't online yet. Until then, you can [build it yourself](#build-it-yourself).

## What it does

Rattle is a language much like Rust, in which a function can promise something about its result. A proof checker, AnTT, then shows that the promise holds for every input, not only for those that somebody tested.

```rattle
#[never_panics]
fn halfway(low: u32, high: u32) -> u32
    requires { low ≤ high }
    ensures { (low ≤ result) × (result ≤ high) }
{
    (low + high) / 2
}
```

This is the heart of the first program that you see in RattleForge. It runs and gives the right answers, but **Prove** refuses it: the sum of two large numbers doesn't fit. Write `low + (high - low) / 2` and it is accepted.

- **Run** compiles the program and runs it, in the page.
- **Prove** checks that your code keeps its promises for every input. The first time, it downloads the prover, about 141 MB, which takes 1.3 GB of space.
- **Check the library code too** is a button that comes after a proof. Prove trusts the library code that comes with Rattle, and this checks that as well. It needs another 149 MB, once, which takes 1.8 GB of space.
- **Lessons** go from a first promise to an exact one, in five short steps.
- **Share** puts the whole program into a link. Anyone with the link can see the code.
- **Offline** it still works, once it is set up.

Your programs stay in your browser. They leave your device only if you share them.

## What "proved" means here, and what it doesn't

**Your code is proved** means that AnTT accepted every contract and proof of exactly the text in the editor. It takes the standard library's contracts as true.

**The library code is proved too** means that nothing of the library is taken as true any more: AnTT linked your program with the library's own proofs, and accepted Rattle's statement about the whole program, with no axiom. It says that the program does nothing undefined, for every input.

Neither of the two covers these:

- The page trusts the library results that it downloads. They were checked ahead of time.
- The program that **Run** starts is made by `rattle-wasm`, which has no proof. On x86-64 Linux, Rattle also proves the machine code. That part isn't here.
- We changed AnTT, its checking kernel included, to run in a browser. [RATTLEFORGE-CHANGES.md](RATTLEFORGE-CHANGES.md) lists every changed file.
- AnTT and Rattle have holes of their own. See [Rattle's threat model](rattle/docs/THREAT_MODEL.md).

## Browsers

Running needs a recent browser. Proving needs Chrome or Edge 137, Firefox 134 or Safari 27.3 (iOS 27.3 on an iPhone), or later, on a computer or a phone with about 2 GB of free memory and 1.3 GB of free disk space. The library check takes up to 2.4 GB of memory and 1.8 GB more disk space.

| Where | What was tried |
|---|---|
| Chromium 158 on Linux | The page's automated tests: running, proving, the library check, sharing, lessons and offline use |
| Edge 159 on Windows 11 | A test page with two recorded proofs: it accepted the right one and refused the wrong one. An earlier version of the editor page, without Prove, also opened on Windows |
| An Android phone, in Chrome and in Firefox | Proving, on the preview site. In Chrome that was the Halfway example, with the bug and without it |
| Prove with typed code on Windows; macOS, iPhones, Safari, and Firefox on a computer | Not tried |

## How it works

```
your code -> Rattle's front end -> rattle-wasm -> your program runs        (Run)
your code -> Rattle's front end and prover -> AnTT -> accepted or refused  (Prove)
```

Rattle officially runs on x86-64 Linux only. Its compiler is written in Rattle, so we compiled the parts that a page needs to WebAssembly with [rattle-wasm](https://github.com/mikamika06/rattle-wasm). AnTT is written in Rust, and we ported it to 64-bit WebAssembly. Checking the standard library takes more memory than a page can have, so that was done ahead of time.

| Folder | What it is |
|---|---|
| [`web/app`](web/app/README.md) | The page: editor, Run, Prove, lessons, sharing |
| [`tools/browser-run`](tools/browser-run/README.md) | Compiles and runs a program in a page |
| [`tools/prover-wasm`](tools/prover-wasm/README.md) | Proves a program in a page |
| [`tools/wasm64`](tools/wasm64/README.md) | AnTT as 64-bit WebAssembly |
| [`tools/rattle-wasm`](tools/rattle-wasm/README.md) | Our changed copy of rattle-wasm |
| [`web/proof-test`](web/proof-test/README.md) | A page that checks two recorded proofs |
| [`rattle`](rattle/README.md), [`antt`](antt/README.md), [`x86-model`](x86-model/README.md), [`skills`](skills) | Rattle's own repository at commit `3237c1496`, with [our changes](RATTLEFORGE-CHANGES.md) |

`PLAN.md` and the `REPORT` files are work notes, with what was measured and when. Some of them are out of date.

## Build it yourself

The page is built from three parts: the compiler, the prover, and the page itself. Everything is built on x86-64 Linux with AVX2 and 16 GB of memory. You need Node 24, Python 3, [rustup](https://rustup.rs), GNU `time`, and `wasm-opt` from [Binaryen](https://github.com/WebAssembly/binaryen). Allow several hours, most of them for the prover's library.

**1. Get the Rattle compiler.** Build it from Anthropic's repository at commit `3237c1496`, as [Rattle's readme](rattle/README.md#building-from-source) says (four to six hours on 12 cores with 32 GB). The scripts accept only the build that they were tested with, whose SHA-256 starts with `f33002fb`.

```sh
export RATTLE=/path/to/rattle
```

**2. Build the compiler for the page.** The first command also builds AnTT, which takes about 20 minutes or more.

```sh
tools/frontend-wasm-trial.sh work/frontend
FRONTEND=work/frontend/rattle-frontend.wasm.gz tools/browser-run/build.sh work/run
node tools/browser-run/test.mjs work/run
```

The last command compares 67 programs with what they should do, and ends with "67 of 67 as they should be".

**3. Build the prover.** [Its readme](tools/prover-wasm/README.md) has the commands: `build.sh` makes the modules, `prove.mjs` checks the library, and `pack.mjs` packs both into `dist`.

**4. Build the page.**

```sh
export ENGINE=$PWD/work/run/dist PROVER=/path/to/prover/dist
cd web/app
npm ci --ignore-scripts
npm run build
npx vite preview
```

Then open the address that it prints. To put `dist/` on a server of your own, the server has to send the two headers in [`web/app/public/_headers`](web/app/public/_headers), or no program runs.

## Bugs and questions

Please open an issue here, not at Anthropic's repository. A share link to the program helps most. If the page says "proved" of something false, we want to know about that first.

## Credits

- **[Rattle and AnTT](https://github.com/anthropics/rattle)** by Anthropic: the language, compiler, standard library, prover and most of the example programs.
- **[rattle-wasm](https://github.com/mikamika06/rattle-wasm)** by mikamika06 and its contributors: compiled Rattle to WebAssembly. The reuse of freed memory is by [midagedev](https://github.com/midagedev).
- **[CodeMirror](https://codemirror.net)**: the editor. **[browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim)** by bjorn3: used by the test pages.
- **Fonts:** Bricolage Grotesque, Inter and JetBrains Mono, under the SIL Open Font License.

RattleForge is by [raysaeed](https://github.com/raysaeed), built with AI agents, Claude among them.

## License

[Apache License 2.0](LICENSE), except where a folder's own license or notice says otherwise. [NOTICE](NOTICE) lists the notices for the work of others, and [RATTLEFORGE-CHANGES.md](RATTLEFORGE-CHANGES.md) what we changed in Rattle's files. The page has all of the license texts under **Licenses**.

"Rattle", "AnTT", "Claude" and "Anthropic" are used here only to say what this project works with. The license gives no right to their names or marks.
