# The RattleForge page

An editor that compiles, runs and proves Rattle programs in the browser, with no server.

**What "Your code is proved" means:** the prover accepted every contract and proof of exactly the text that is in the editor, and the types of its compiled code. It isn't a proof of the whole program, since the standard library's contracts are taken as true. The page says so in one line under every such result, and the rest under "Learn more". It never says "proved" of a program that promises nothing, was edited since, timed out, broke off, or has an `extern` block, whose contracts the prover would take as axioms without a word.

**What "The library code is proved too" means:** upstream's final verdict, `IsVerified`, holds of the whole program and rests on no axiom. It links the program's proofs with the library's own, and checks the types of all that. The library's proofs were checked ahead of time by the same `antt.wasm`, which refuses any other's. It is about the program's MIR for x86-64 Linux. The WebAssembly that Run uses comes from `rattle-wasm`, which has no proof, and the page says that too. If this check fails or doesn't finish, the first result stands, and the page never says that the library code is proved.

Prove does the first. Pressed again with nothing changed, it does the second, which goes on from the proof just made and asks before its download. "Check the library code too" does the same. After that, Prove says that there is nothing left to do. A setting, off by default, does both each time.

| Path | What it is |
|---|---|
| `src/main.ts` | The page: running, results, programs, menus |
| `src/editor.ts` | CodeMirror 6, with each mistake shown on its line |
| `src/rattle-language.ts` | Colors for Rattle. AnTT inside contracts gets a look of its own, yellow until it is proved |
| `src/proof.ts` | The Prove button and what it shows |
| `src/proof-report.ts` | The shape of what Prove found, for other parts of the page |
| `src/prover.ts` | The one place that knows the prover, `../../tools/prover-wasm`. Nothing of it loads before the first proof |
| `src/contracts.ts` | Reads what a program promises, for the list of what was proved. What it isn't sure of, it leaves out |
| `src/picture.ts` | The picture of a proved function, for a post. Made only from a report that says proved, on this device |
| `src/refusal.ts` | Turns the prover's words into plain ones with a line. Its own words are always there too |
| `src/link.ts` | A program inside a link: how it is written, and how a link that anyone may have written is read |
| `src/file.ts` | A program in a file: Save to a file, Open a file, and how a file that anyone may have written is read |
| `src/report.ts` | What "Report a bug" in About writes into a new issue: the version, the build, the browser and the system, and never the reader's code. Only the real site has that link |
| `src/needs.ts` | What to do when a browser can't prove: which version is needed, and how to update |
| `src/progress.ts` | The glowing bar of a wait: a download with its megabytes counting up, or work with no known end |
| `src/share.ts` | The Share button, its message, and what the page says of a link that doesn't open |
| `src/lessons.ts` | What the five lessons say, their programs, and what ends each step |
| `src/lesson-panel.ts`, `src/lessons.css` | Shows them above the code, and keeps the reader's place |
| `src/welcome.ts`, `src/welcome.css` | What a newcomer reads first, in a popup |
| `src/guard.js`, `scripts/guard.mjs` | What runs if the app doesn't: a file that it starts with is missing. One reload by itself, then a message. It is inside the page |
| `src/engine.ts` | The one place that knows the compiler, `../../tools/browser-run` |
| `src/offline.ts`, `sw.js` | What works with no internet, newer versions, and installing |
| `src/touch.ts` | Whether this is a phone or a tablet, where keyboard shortcuts are of no use |
| `src/store.ts` | The reader's programs, in the browser's own storage |
| `src/examples.ts`, `src/example-proofs.ts` | The examples: two in `src/examples`, and test programs from `../../rattle`, whose proofs get the crate name `program` |
| `scripts/engine.mjs` | Copies the compiler and the prover into `public/engine`, and checks its hashes and that no file is over 25 MiB |
| `public/privacy.html`, `public/pages.css` | The privacy page, which has to stay true: no cookies, and nothing of the reader's is sent. The style is also that of `licenses.html` |
| `scripts/licenses.mjs` | Makes `licenses.html` from the license files themselves |
| `scripts/offline.mjs` | Lists what the build made, for `sw.js`. Always the last step |
| `scripts/icons.mjs` | Draws `public/icons` from `icon.svg`, when that changes |
| `scripts/windows.mjs`, `windows/` | Pack the page for a Windows PC |
| `scripts/preview.mjs`, `scripts/launch.mjs`, `scripts/site-folder.mjs` | Make the folder that Cloudflare puts online: a preview, or the real site |
| `scripts/link-preview.mjs`, `launch/` | The picture that a post shows beside a link to the site, and how it's taken |

## Building

Node 22.18 or later. `tools/browser-run/build.sh` makes the compiler's files, and `tools/prover-wasm/pack.mjs` the prover's. Neither are in the repository.

```
cd web/app
npm ci --ignore-scripts
export ENGINE=path/to/browser-run/dist PROVER=path/to/prover-wasm/dist
npm run build                                   # to dist/
npm test                                        # colors, and every example against Rattle's own answers
CHROME=path/to/chrome npm run test:chrome       # the built page in a real browser, with times
CHROME=path/to/chrome npm run test:proof        # proofs there, right and wrong ones, and what can go wrong
CHROME=path/to/chrome npm run test:line         # Prove's download on a bad line: failing files, a cut, silence, very slow
CHROME=path/to/chrome npm run test:share        # links to programs, also long, damaged and nasty ones
CHROME=path/to/chrome npm run test:picture     # the picture of a proof: when it may be had, what it says, its size
CHROME=path/to/chrome npm run test:lessons      # every step of every lesson, with the page's own Run and Prove
CHROME=path/to/chrome npm run test:welcome      # the first visit, at every size, and that nobody else sees its welcome
CHROME=path/to/chrome npm run test:offline      # with the site gone, and from one version to the next
CHROME=path/to/chrome npm run test:start        # with a file missing that the page starts with, and never more than one reload by itself
npm run windows                                 # to release/RattleForge-windows.zip
npm run preview -- FOLDER                       # what the branch rattleforge-preview holds
npm run launch -- FOLDER [--github]             # the real site's folder; --github links the code and a new issue, once anyone can open them
npm run launch -- --readme                      # writes the site's address into ../../README.md, once it's up
CHROME=path/to/chrome npm run test:launch       # both folders: their tags, headers and links, and that the page works
npm run dev                                     # while working on it
```

`dist/` is plain files with relative addresses, so it works in any folder. Its server has to send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, or no program runs. `public/_headers` does that on Cloudflare, `windows/serve.ps1` on Windows.

## Links to programs

Share makes a link with the whole program in it: its name, code, proof files and input. All of that is after the `#`, which browsers don't send to the website, so there is no server to keep it. `src/link.ts` has the format. A test program of 60 to 100 lines makes a link of about 1,400 characters. The page makes none over 32,000, as Chrome shows no address longer than that.

A program from a link is on screen and nowhere else until the reader changes it or presses Save. Then it becomes a new program of theirs, so a link never changes a saved one. It doesn't run and isn't proved until they press the button. Finding mistakes compiles it, as with any program.

A link leads to the address that the page was opened at. For a copy that people run on their own PC, build with `VITE_SITE=https://the.site/`, and its links lead there.

## Programs in files

New program, "Open a file" and "Save to a file" stand under the program's name. "Save to a file" downloads the program that is open, with its name, code, specs, invariants, proofs and input, as JSON that a person can read. What was proved isn't in it. "Open a file" makes it one of the reader's programs, under a name that is still free, so it changes no other. It neither runs nor is proved until they press the button. Files can be up to 10 MB, and a plain `.rt` file opens too. Nothing of this leaves the device.

## The first visit, and the lessons

Who has never used the page sees the first of `src/examples.ts`, Halfway, and a welcome in a popup over it. It says what the page is, and offers to run the example or to start the lessons. Neither downloads the prover: only Prove, the library check and their buttons in Settings do that. The welcome is gone for good once it's closed, in whatever way, and never shows on a later visit: a first visit is one without `rattleforge.open`. Who comes by a share link sees the shared program, and the welcome offers to run that one. Everyone else gets the program that was open last. A lesson's program has an id that starts with `lesson-`. Its changed copy is kept beside the reader's programs, and never shows among them. `rattleforge.lessons` holds the step of each lesson, which are done, and the program to go back to.

A step ends only when Run or Prove gave the wanted answer for the text in the editor, with the promise that the lesson is about still in it. Where Prove can't work, a reader can press "Read the answer" for what it says elsewhere. `tests/lessons.mjs` compares those words with what Prove really says.

## Offline

- **The page, the editor and the compiler** (11 MB) are kept by the service worker at the first visit. `scripts/offline.mjs` gives it every file of `dist/` with its hash, whoever put it there, but for `*.zst` and `_headers`. A file with another hash is refused, and a version is used only once it's whole, so versions never mix. The build fails if this part passes 20 MB.
- **The prover** keeps its own files, below. A visitor gets them with the first proof, or with "Make Prove work offline" in the menu, which proves nothing. The library's proofs are a choice of their own there, once Prove is ready. What is large and only for the prover has to be a `.zst` with its hash in its name.
- **A newer version** is fetched beside the one in use and offered. It takes over when the reader presses Update, when all of the page's tabs were closed, or as the page opens again, unless it needs another prover than the one on the disk. About also has a button that looks for one now, which asks the page's own site and nothing else. It shows the commit and the day of the build, as the version in `package.json` is the same for many builds. Programs are in `localStorage` and aren't touched.
- **What is lost** (a browser may clear all of a site when the disk is full) is fetched again online. Offline, the menu says that it's gone.
- **A start with files missing** ends in `src/guard.js`. If the worker gave the page, what it keeps is dropped before the reload, so a kept copy that lost its code can't stay stuck. Without a connection, nothing is dropped and nothing reloads.
- `npm run dev` has none of this.

## The prover in the page

Prove checks the program's own code. The check of the library code comes after that, if the reader asks for it, and uses the proof that was just made. `src/proof-report.ts` says what the page may claim after each.

| | Download, once | On the page's own disk space (OPFS) | Memory, all of Chromium |
|---|---|---|---|
| The program's own code | 141 MB in 38 pieces | 1.28 GB | 1.5 to 1.7 GB |
| The library code, on top of that | 149 MB in 55 pieces | 3.10 GB in all | up to 2.4 GB |

Each step has a worker of its own, which ends with it, so its memory is free again. An edit during the library check ends it, as its answer would be about a text that is gone. That check needs JavaScript Promise Integration (Chrome and Edge from version 137, Firefox from 153 and Safari from 27, by MDN's data). Without it, the page still proves the program's own code and doesn't offer the button.

A piece comes in files of at most 512 KB, which `scripts/engine.mjs` cuts, as Cloudflare's static files answer a request for a part with the whole file. Each file is written down as it arrives, so a line that breaks loses only the files under way. The download then tries again by itself, for about half a minute, and the bar stays where it is. After that the reader sees "Connection lost" with what is saved and a Retry button, and it also goes on once the browser says that it's online again. A line that is silent for 25 seconds counts as cut, and one that is slow may take as long as it needs: the limit of 8 minutes begins with the proof. The compiler and the prover's own code are tried again in the same way (`src/patient.ts`).

Before a download, the page asks the browser whether it has room for the part that is needed now, and says so if not. `navigator.storage.estimate` alone won't do: Chromium 158 says 10 GB there, also in a private window that has far less. So the page also asks for an empty file of that size, and drops it. Browsers set their limits [by the size of the disk](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria) and not by what is free on it, so none of this is exact. The reader can try anyway, and a disk that is full all the same ends the download with words of its own.

A program's crate is always called `program`. Its other files are `specs/Lib.antt`, `proofs/Invariants.antt` and `proofs/Lib.antt`. Without the last one, the prover tries the library's tactic on each goal. The page shows them as Specs, Invariants and Proofs. A new program has none, + Proofs adds one, and the x on its tab removes it. That asks first, unless the file still has its starting text, and can be undone.
