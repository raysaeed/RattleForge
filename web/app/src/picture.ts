// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// A picture of one proved function, to post somewhere: its code, what it promises, and what was proved. It's drawn on
// this device and goes nowhere by itself.
//
// It's made only from a report (proof-report.ts) that says "proved", from the text of that report, and is gone once the
// editor has another text. What it leaves out, it says, and it never leaves out a part of the function's contract.

import { highlightTree, tagHighlighter } from '@lezer/highlight';
import { promisesNothing, type Contracts, type FunctionContract } from './contracts.ts';
import type { ProofReport } from './proof-report.ts';
import { rattle, rattleTags } from './rattle-language.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// X shows a single picture in full if it's between 2:1 and 3:4 (help.x.com/en/using-x/posting-gifs-and-pictures), and
// takes up to 5 MB (docs.x.com/x-api/media/quickstart/best-practices). A phone shows it about 350 points wide, so 30
// here are 9 there.
const WIDTH = 1200;
const SHORTEST = 675;
const TALLEST = 1600;
const LARGEST_FILE = 5_000_000;

const MARGIN = 56;
const PADDING = 38;
const LINE = 1.5;

const COLORS = ['ground', 'ink', 'soft', 'well', 'line', 'pink', 'violet', 'cyan', 'lime', 'orange', 'comment', 'lime-tint'] as const;
type Color = (typeof COLORS)[number];
const OF_TAG: Record<string, Color> = {
  keyword: 'pink', type: 'cyan', lifetime: 'cyan', function: 'violet', macro: 'violet', string: 'lime', escape: 'orange', number: 'orange',
  comment: 'comment', docComment: 'comment', attribute: 'comment', clause: 'lime', contract: 'lime', operator: 'ink',
};

const tags = tagHighlighter(Object.entries(rattleTags).map(([name, tag]) => ({ tag, class: name })));
const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** What can't be seen, or turns the letters around it: it's shown as a dot, as code could hide something with it. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

interface Letter { text: string; kind: string }
type Line = Letter[];

/** The lines of a function, without the indentation that they share, and how many of them come before its body. */
export function readCode(source: string, { from, body, to }: FunctionContract): { lines: Line[]; head: number } {
  const kinds: string[] = new Array(to - from).fill('');
  const text = source.slice(from, to);
  highlightTree(rattle.parser.parse(text), tags, (start, end, kind) => kinds.fill(kind, start, end));
  const indent = /[^\S\n]*$/.exec(source.slice(source.lastIndexOf('\n', from - 1) + 1, from))![0];
  const lines: Line[] = [];
  let at = 0;
  for (const raw of text.split('\n')) {
    let skip = 0;
    if (lines.length) while (skip < indent.length && raw[skip] === indent[skip]) skip++;
    const line: Line = [];
    for (const { segment, index } of letters.segment(raw.slice(skip).trimEnd())) {
      const kind = kinds[at + skip + index];
      if (segment === '\t') for (let n = 4 - (line.length % 4); n; n--) line.push({ text: ' ', kind });
      else line.push({ text: segment.replace(UNSEEN, '•'), kind });
    }
    lines.push(line);
    at += raw.length + 1;
  }
  return { lines, head: source.slice(from, body).split('\n').length };
}

/** What was proved of one function, in one sentence. The words are those of the list in proof.ts. */
export function sayPromise({ needs, keeps, ends, neverPanics }: FunctionContract): string {
  if (!keeps.length && !neverPanics) return 'Every call in this program gives what `requires` asks for.';
  const start = needs.length ? 'For every input that `requires` allows' : 'For every input';
  if (ends) return keeps.length ? `${start}, it ends, never panics, and does what \`ensures\` says.` : `${start}, it ends and never panics.`;
  if (neverPanics) return keeps.length ? `${start}, it never panics, and what \`ensures\` says holds when it returns.` : `${start}, it never panics.`;
  return `${start}, what \`ensures\` says holds when it returns.`;
}

/** What this doesn't cover, and what the picture doesn't show. */
export function sayLimits(it: FunctionContract, { functions, facts, invariants }: Contracts, files: Record<string, string>, whole: boolean): string {
  const others = functions.length - 1 + facts.length + invariants.length;
  const other = functions.find((one) => one !== it);
  const clauses = [...it.needs, ...it.keeps].join(' ');
  return [
    whole ? 'The program also passed the final check: its code and all of the standard library that it uses are proved together, as the compiler reads them.'
      : 'This is about the contracts in the code, not the whole program. It takes the standard library’s own contracts as true.',
    !it.ends && (it.neverPanics ? 'The function may still run forever.' : 'The function may still panic or run forever.'),
    Object.keys(files).some((file) => file.startsWith('specs/')) && /\bspecs\./.test(clauses) && 'What `specs` says isn’t shown.',
    others === 1 && other ? `Also proved, but not shown: \`${other.name}\`.` : others > 0 && `Also proved, but not shown: ${others} more ${others === 1 ? 'promise' : 'promises'} in this program.`,
  ].filter((part) => part).join(' ');
}

/** Those with code to show. */
export const functionsToShow = ({ functions }: Contracts) => functions.filter(({ body, to }) => to > body);

interface Subject { it: FunctionContract; contracts: Contracts; source: string; files: Record<string, string>; whole: boolean }

const CODE = '"JetBrains Mono Variable", ui-monospace, "Cascadia Mono", Consolas, "Cambria Math", "Segoe UI Symbol", monospace';
const TEXT = '"Inter Variable", system-ui, "Segoe UI", sans-serif';
const TITLE = '"Bricolage Grotesque Variable", "Segoe UI", system-ui, sans-serif';

/** The colors of the page as it looks now. */
function readColors() {
  const probe = document.body.appendChild(document.createElement('i'));
  const read = (value: string) => {
    probe.style.color = value;
    return getComputedStyle(probe).color;
  };
  const colors = Object.fromEntries(COLORS.map((name) => [name, read(`var(--${name})`)])) as Record<Color, string>;
  const glow = [
    [0.02, 0, 0.75, 0.8, 'light-dark(rgb(139 92 246 / .24), rgb(98 66 196 / .72))'],
    [1.02, 0.3, 0.6, 0.8, 'light-dark(rgb(255 79 163 / .22), rgb(190 50 130 / .62))'],
    [0.5, 1.08, 0.7, 0.45, 'light-dark(rgb(255 157 63 / .2), rgb(178 104 50 / .5))'],
  ].map(([x, y, w, h, color]) => ({ x, y, w, h, color: read(color as string) })) as { x: number; y: number; w: number; h: number; color: string }[];
  probe.remove();
  return { ...colors, glow };
}

/** Text in rows, with what stands between backticks in the letters of code. */
function setText(pen: CanvasRenderingContext2D, text: string, size: number, width: number) {
  const fonts = [`450 ${size}px ${TEXT}`, `600 ${size * 0.92}px ${CODE}`];
  const rows: { text: string; font: string; x: number }[][] = [[]];
  let x = 0;
  let inCode = 0;
  // A word may be part text and part code, as with a comma after a name, and stays in one row.
  for (const word of text.split(' ')) {
    const parts = word.split('`').map((part, index) => ({ text: part, font: fonts[(inCode + index) % 2] })).filter((part) => part.text);
    inCode += word.split('`').length - 1;
    const measured = parts.map((part) => { pen.font = part.font; return pen.measureText(part.text).width; });
    pen.font = fonts[0];
    const space = pen.measureText(' ').width;
    const wide = measured.reduce((sum, one) => sum + one, 0);
    if (x && x + space + wide > width) {
      rows.push([]);
      x = 0;
    }
    if (x) x += space;
    parts.forEach((part, index) => {
      rows.at(-1)!.push({ ...part, x });
      x += measured[index];
    });
  }
  const height = size * 1.4;
  return {
    height: rows.length * height,
    draw(left: number, top: number, color: string) {
      pen.fillStyle = color;
      rows.forEach((row, index) => row.forEach((part) => {
        pen.font = part.font;
        pen.fillText(part.text, left + part.x, top + height * (index + 0.5) + size * 0.35);
      }));
    },
  };
}

/** The code in rows of one size. Each letter keeps its own width, as signs like ≤ may come from another font. */
function setCode(pen: CanvasRenderingContext2D, lines: Line[], size: number, width: number) {
  const known = new Map<string, number>();
  const font = (kind: string) => `${kind === 'clause' ? 650 : 480} ${size}px ${CODE}`;
  const widthOf = ({ text, kind }: Letter) => {
    const key = `${kind === 'clause'}${text}`;
    let it = known.get(key);
    if (it === undefined) {
      pen.font = font(kind);
      known.set(key, (it = pen.measureText(text).width));
    }
    return it;
  };
  const rows: { letters: Line; left: number; source: number; first: boolean }[] = [];
  lines.forEach((line, source) => {
    const start = Math.max(line.findIndex(({ text }) => text !== ' '), 0);
    // What doesn't fit goes on in the next row, further in, and breaks after a space or a sign where it can.
    const deeper = Math.min(widthOf({ text: ' ', kind: '' }) * (start + 4), width / 3);
    let rest = line;
    let left = 0;
    for (let first = true; first || rest.length; first = false) {
      let x = left;
      let count = 0;
      while (count < rest.length && x + widthOf(rest[count]) <= width) x += widthOf(rest[count++]);
      if (count < rest.length) {
        const least = first ? start + 1 : 1;
        let cut = count;
        while (cut > least && !(rest[cut - 1].text === ' ' || rest[cut].text === ' ')) cut--;
        if (cut <= least) for (cut = count; cut > least && !/[,;(.:\]})]/.test(rest[cut - 1].text);) cut--;
        count = cut > least ? cut : Math.max(count, 1);
      }
      rows.push({ letters: rest.slice(0, count), left, source, first });
      rest = rest.slice(count);
      while (rest[0]?.text === ' ') rest = rest.slice(1);
      left = deeper;
    }
  });
  return {
    rows,
    drawRow(row: (typeof rows)[number], x: number, baseline: number, colors: Record<Color, string>) {
      let at = x + row.left;
      // One by one, as together `->` and `==` would melt into signs that nobody typed.
      for (const letter of row.letters) {
        pen.font = font(letter.kind);
        pen.fillStyle = colors[OF_TAG[letter.kind] ?? 'ink'];
        pen.fillText(letter.text, at, baseline);
        at += widthOf(letter);
      }
    },
  };
}

/** Draws it, or gives false if the contract is so long that nobody could read it. */
export async function draw(canvas: HTMLCanvasElement, { it, contracts, source, files, whole }: Subject, scale: number): Promise<boolean> {
  const { lines, head } = readCode(source, it);
  const promise = sayPromise(it);
  const limits = sayLimits(it, contracts, files, whole);
  const title = 'Contracts proved';
  const code = source.slice(it.from, it.to);
  await Promise.all([[`480 30px ${CODE}`, code], [`650 30px ${CODE}`, code + promise], [`450 30px ${TEXT}`, promise + limits + it.within], [`800 30px ${TITLE}`, `${title}RattleForge`]]
    .map(([font, text]) => document.fonts.load(font, text)));

  const pen = canvas.getContext('2d')!;
  // Measured here at its real size. A later change of the canvas's size clears it.
  pen.setTransform(1, 0, 0, 1, 0, 0);
  pen.fontKerning = 'normal';
  const inside = WIDTH - 2 * MARGIN;
  const codeWidth = inside - 2 * PADDING;
  const saidPromise = setText(pen, promise, 34, inside);
  const saidLimits = setText(pen, limits, 27, inside);
  const where = it.within && setText(pen, `In \`${it.within.length > 60 ? `${it.within.slice(0, 59)}…` : it.within}\``, 27, codeWidth);
  const above = 48 + 84 + 34;
  const below = 32 + saidPromise.height + 12 + saidLimits.height + 44;
  const extra = 2 * 30 + (where ? where.height + 10 : 0);
  const room = TALLEST - above - below - extra;

  const fit = (size: number, wrap: boolean) => {
    const set = setCode(pen, lines, size, codeWidth);
    return set.rows.length * size * LINE <= room && (wrap || set.rows.every(({ first }) => first)) ? { size, set } : null;
  };
  let chosen: { size: number; set: ReturnType<typeof setCode> } | null = null;
  for (let size = 46; size >= 30 && !chosen; size -= 2) chosen = fit(size, false);
  for (let size = 36; size >= 30 && !chosen; size -= 2) chosen = fit(size, true);
  let { rows } = chosen?.set ?? { rows: [] };
  let hidden = 0;
  for (let size = 32; size >= 26 && !chosen; size -= 2) {
    // Too long for a picture: the whole contract stays, then as much of the body as there is room for, and its end.
    const set = setCode(pen, lines, size, codeWidth);
    const last = set.rows.filter((row) => row.source === lines.length - 1);
    const many = Math.floor(room / (size * LINE)) - 1 - last.length;
    let shown = lines.length - 1;
    const upTo = (line: number) => set.rows.filter((row) => row.source < line);
    while (shown > head && upTo(shown).length > many) shown--;
    if (upTo(shown).length > many) continue;
    while (shown > head && !lines[shown - 1].length) shown--;
    hidden = lines.length - 1 - shown;
    rows = [...upTo(shown), ...last];
    chosen = { size, set };
  }
  if (!chosen) return false;

  const { size, set } = chosen;
  const rowHeight = size * LINE;
  const codeHeight = (rows.length + (hidden ? 1 : 0)) * rowHeight;
  const height = Math.round(Math.max(SHORTEST, above + extra + codeHeight + below));
  const card = height - above - below;
  canvas.width = WIDTH * scale;
  canvas.height = height * scale;
  pen.setTransform(scale, 0, 0, scale, 0, 0);
  pen.fontKerning = 'normal';
  pen.direction = 'ltr';
  const colors = readColors();

  pen.fillStyle = colors.ground;
  pen.fillRect(0, 0, WIDTH, height);
  for (const { x, y, w, h, color } of colors.glow) {
    pen.save();
    pen.translate(x * WIDTH, y * height);
    pen.scale(w * WIDTH, h * height);
    const light = pen.createRadialGradient(0, 0, 0, 0, 0, 1);
    light.addColorStop(0, color);
    light.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
    pen.fillStyle = light;
    pen.fillRect(-1, -1, 2, 2);
    pen.restore();
  }

  // The head: what was found, and the page that found it.
  const middle = 48 + 42;
  tile(pen, MARGIN, 48, 84, ['#7fb800', '#2fbf8f']);
  pen.strokeStyle = '#fff';
  pen.lineWidth = 9;
  pen.lineCap = pen.lineJoin = 'round';
  pen.stroke(new Path2D(`M${MARGIN + 23} ${middle + 2}l13 14 26-31`));
  pen.font = `800 62px ${TITLE}`;
  pen.letterSpacing = '-1.6px';
  pen.fillStyle = colors.ink;
  pen.fillText(title, MARGIN + 108, middle + 21);
  pen.font = `800 32px ${TITLE}`;
  pen.letterSpacing = '-.6px';
  const name = pen.measureText('RattleForge').width;
  pen.fillText('RattleForge', WIDTH - MARGIN - name, middle + 11);
  pen.letterSpacing = '0px';
  tile(pen, WIDTH - MARGIN - name - 66, middle - 26, 52, ['#ff4fa3', '#8b5cf6', '#3ddcff']);
  rattleOn(pen, WIDTH - MARGIN - name - 66 + 15.5, middle - 15.5);

  // The code, with the contract on a ground of its own.
  pen.beginPath();
  pen.roundRect(MARGIN, above, inside, card, 32);
  pen.fillStyle = colors.well;
  pen.fill();
  pen.strokeStyle = colors.line;
  pen.lineWidth = 2;
  pen.stroke();
  let top = above + (card - codeHeight - (where ? where.height + 10 : 0)) / 2;
  if (where) {
    where.draw(MARGIN + PADDING, top, colors.soft);
    top += where.height + 10;
  }
  const promised = rows.map(({ letters }) => letters.some(({ kind }) => kind === 'clause' || kind === 'contract'));
  rows.forEach((row, index) => {
    if (hidden && index === rows.length - rows.filter(({ source }) => source === lines.length - 1).length) {
      setText(pen, `${hidden} more ${hidden === 1 ? 'line' : 'lines'} of code, not shown here`, size * 0.86, codeWidth).draw(MARGIN + PADDING + size * 2.4, top + rowHeight * 0.1, colors.soft);
      top += rowHeight;
    }
    if (promised[index] && !promised[index - 1]) {
      const next = promised.indexOf(false, index);
      pen.fillStyle = colors['lime-tint'];
      pen.fillRect(MARGIN + 1, top, inside - 2, ((next < 0 ? rows.length : next) - index) * rowHeight);
    }
    set.drawRow(row, MARGIN + PADDING, top + rowHeight / 2 + size * 0.35, colors);
    top += rowHeight;
  });

  saidPromise.draw(MARGIN, above + card + 32, colors.ink);
  saidLimits.draw(MARGIN, above + card + 32 + saidPromise.height + 12, colors.soft);
  return true;
}

function tile(pen: CanvasRenderingContext2D, x: number, y: number, size: number, colors: string[]) {
  const fill = pen.createLinearGradient(x, y, x + size, y + size);
  colors.forEach((color, index) => fill.addColorStop(index / (colors.length - 1), color));
  pen.beginPath();
  pen.roundRect(x, y, size, size, size * 0.3);
  pen.fillStyle = fill;
  pen.fill();
}

/** The rattle of the page's own mark, from the symbol in index.html. */
function rattleOn(pen: CanvasRenderingContext2D, x: number, y: number) {
  pen.save();
  pen.translate(x, y);
  pen.scale(1.05, 1.05);
  pen.fillStyle = '#fff';
  for (const path of document.querySelectorAll('#rattle path')) pen.fill(new Path2D(path.getAttribute('d')!));
  pen.restore();
}

const toBlob = (canvas: HTMLCanvasElement) => new Promise<Blob>((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error('no picture'))), 'image/png'));

/** The part of the Proof tab that offers it. `report` gives what is true at this moment. */
export function createPicture(report: () => ProofReport) {
  /** A small one to look at, and the one that is saved. */
  const canvas = $<HTMLCanvasElement>('picture-canvas');
  let large = canvas;
  const choice = $<HTMLSelectElement>('picture-function');
  let subject: Omit<Subject, 'it'> | null = null;
  let shown: FunctionContract[] = [];
  let turn = 0;
  let painting: Promise<void> = Promise.resolve();
  const repaint = () => { painting = paint(); };

  const stands = () => {
    const { about, stale, own, whole } = report();
    return !!subject && !!about && !stale && own.state === 'proved' && about.text === subject.source && (!subject.whole || whole.state === 'passed');
  };

  async function paint() {
    if (!subject) return;
    const mine = ++turn;
    const it = shown[Number(choice.value)];
    // Drawn apart, so that a slower one never lands on a newer one.
    const fresh = document.createElement('canvas');
    let fits = false;
    const small = document.createElement('canvas');
    const now = { ...subject, it };
    try { fits = await draw(fresh, now, 2) && await draw(small, now, 0.25 * Math.max(2, Math.ceil(devicePixelRatio))); } catch (error) { console.error(error); }
    if (mine !== turn) return;
    canvas.hidden = !fits;
    $<HTMLButtonElement>('save-picture').disabled = $<HTMLButtonElement>('copy-picture').disabled = !fits;
    $('picture-said').textContent = fits ? '' : 'The contract of this function is too long for a picture.';
    if (!fits) return;
    large = fresh;
    canvas.width = small.width;
    canvas.height = small.height;
    canvas.getContext('2d')!.drawImage(small, 0, 0);
    canvas.setAttribute('aria-label', `The picture: contracts proved, for the function ${it.name}. ${sayPromise(it)} ${sayLimits(it, subject.contracts, subject.files, subject.whole)}`.replaceAll('`', ''));
  }

  /** The file, small enough for X. */
  async function file(): Promise<Blob> {
    await painting;
    const now = { ...subject!, it: shown[Number(choice.value)] };
    let blob = await toBlob(large);
    for (let scale = 1.5; blob.size > LARGEST_FILE && scale >= 1; scale -= 0.5) {
      const smaller = document.createElement('canvas');
      await draw(smaller, now, scale);
      blob = await toBlob(smaller);
    }
    return blob;
  }

  const say = (text: string) => { $('picture-said').textContent = text; };

  $('save-picture').onclick = async () => {
    if (!stands()) return;
    const { name } = shown[Number(choice.value)];
    try {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await file());
      link.download = `rattleforge-${name}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
      say(`Saved as ${link.download}.`);
    } catch (error) {
      console.error(error);
      say('It couldn’t be saved. Try again, or copy it.');
    }
  };
  const canCopy = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write && (ClipboardItem.supports?.('image/png') ?? true);
  $('copy-picture').hidden = !canCopy;
  $('copy-picture').onclick = async () => {
    if (!stands()) return;
    try {
      // (Safari wants the item at once, and the picture may come later)
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': file() })]);
      say('Copied. You can paste it into a post.');
    } catch (error) {
      console.error(error);
      say('The browser didn’t let it be copied. Save it instead.');
    }
  };
  choice.onchange = repaint;
  // The picture has the look of the page.
  new MutationObserver(repaint).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', repaint);

  /** Called whenever the report changes, which is each second while something runs. */
  return function update({ about, stale, own, whole }: ProofReport) {
    const { contracts } = own;
    const now = about && !stale && own.state === 'proved' && contracts && !promisesNothing(contracts) && functionsToShow(contracts).length ? { source: about.text, files: about.files, contracts, whole: whole.state === 'passed' } : null;
    $('picture').hidden = !now;
    if (!now) {
      subject = null;
      turn++;
      return;
    }
    if (subject && subject.contracts === contracts && subject.whole === now.whole) return;
    const before = subject?.contracts === contracts ? choice.value : null;
    subject = now;
    shown = functionsToShow(contracts!);
    choice.replaceChildren(...shown.map(({ name, within }, index) => new Option(within ? `${name}, in ${within}` : name, String(index))));
    choice.value = before ?? String(Math.max(shown.findIndex(({ keeps }) => keeps.length), 0));
    $('picture-choice').hidden = shown.length < 2;
    say('');
    repaint();
  };
}
