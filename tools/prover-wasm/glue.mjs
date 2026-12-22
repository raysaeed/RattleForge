#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// glue.mjs ANTT.shims OUT.wasm
//
// Writes the module between the compiler (a 32-bit memory) and AnTT (a 64-bit one). `rattle shims` gives a C function
// for each one of AnTT's that the compiler calls, and the native compiler calls those with its own pointers. Here each
// gets a wrapper that copies what the function reads into AnTT's memory first, and what it returns back.
//
// A value of an opaque type is the address of a box in AnTT's memory, a plain number for the compiler. Where a shim
// wants the address of such a number, it gets that of a copy. AnTT keeps no address that it is given (each is a
// borrow that ends with the call), and no text that it returns changes while the compiler may read it, since that
// borrows from a value that the compiler holds. So the copies are the same as the originals.

import { readFileSync, writeFileSync } from "node:fs";

const I32 = 0x7f, I64 = 0x7e;
const uleb = (n) => { const out = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; out.push(b); } while (v); return out; };
const sleb = (n) => { const out = []; let v = BigInt(n); for (;;) { const b = Number(v & 127n); v >>= 7n; if ((v === 0n && !(b & 64)) || (v === -1n && b & 64)) { out.push(b); return out; } out.push(b | 128); } };
const text = (s) => { const b = [...new TextEncoder().encode(s)]; return [...uleb(b.length), ...b]; };
const list = (all) => [...uleb(all.length), ...all.flat()];
const section = (id, body) => [id, ...uleb(body.length), ...body];

const RATTLE = 0, ANTT = 1; // the two memories
const get = (i) => [0x20, ...uleb(i)], set = (i) => [0x21, ...uleb(i)], tee = (i) => [0x22, ...uleb(i)];
const gget = (i) => [0x23, ...uleb(i)], gset = (i) => [0x24, ...uleb(i)];
const i32 = (n) => [0x41, ...sleb(n)], i64 = (n) => [0x42, ...sleb(n)];
const call = (i) => [0x10, ...uleb(i)];
const ADD = [0x7c], AND = [0x83], WRAP = [0xa7], EQZ = [0x50], GT_U = [0x56], OR = [0x84], GT_U_OR = [0x72];
const IF = [0x04, 0x40], END = [0x0b], RETURN = [0x0f], UNREACHABLE = [0x00];
const load = (memory, offset = 0) => [0x29, 0x43, memory, ...uleb(offset)], store = (memory, offset = 0) => [0x37, 0x43, memory, ...uleb(offset)];
const copy = (to, from) => [0xfc, 0x0a, to, from];

/** The parameters and the result of each shim, by its C signature. */
export function signatures(shims) {
  const all = [...shims.matchAll(/unsafe extern "C" fn (rattle_shim_\w+)\((.*?)\) -> (.*?) \{\n/g)];
  const count = shims.split('extern "C" fn rattle_shim_').length - 1;
  if (!all.length || all.length !== count) throw new Error(`read ${all.length} of ${count} shims`);
  return all.map(([, name, parameters, returned]) => {
    const kinds = [];
    for (const it of parameters === "" ? [] : parameters.split(", ")) {
      const [, own, type] = it.match(/^(\w+): (.*)$/);
      if (own.endsWith("_len") && type === "usize") { if (kinds.pop() !== "bytes") throw new Error(it); kinds.push("slice"); }
      else if (type === "*mut u8") kinds.push("bytes");
      else if (/^\*(const|mut) Box<::[\w:]+>$/.test(type)) kinds.push("borrowed");
      else if (/^Box<::[\w:]+>$/.test(type) || type === "u64" || type === "usize") kinds.push("i64");
      else if (type === "u32" || type === "bool") kinds.push("i32");
      else throw new Error(`${name}: no code for a parameter ${type}`);
    }
    if (kinds.includes("bytes")) throw new Error(`${name}: an address with no length`);
    const result = returned === "()" ? "none" : returned === "Slice<u8>" ? "slice"
      : /^Box<::[\w:]+>$/.test(returned) || returned === "u64" || returned === "usize" ? "i64"
      : returned === "u32" || returned === "bool" ? "i32" : null;
    if (!result) throw new Error(`${name}: no code for a result ${returned}`);
    return { name, kinds, result };
  });
}

const SLOTS = 1024, KEPT = 1 << 16, LARGE = 1 << 24, CHUNK = 1 << 21;

export function glue(shims) {
  const types = [], typeOf = (from, to) => {
    const it = JSON.stringify([from, to]);
    if (!types.includes(it)) types.push(it);
    return types.indexOf(it);
  };
  const functions = signatures(shims);
  const imports = [], bodies = [], exports = [];
  const imported = (name, from, to) => { imports.push([...text("antt"), ...text(name), 0, ...uleb(typeOf(from, to))]); return imports.length - 1; };
  const take = imported("prover_take", [I64], [I64]), give = imported("prover_give", [I64, I64], []);
  const shimAt = functions.map(({ name, kinds, result }) => imported(name,
    [...(result === "slice" ? [I64] : []), ...kinds.flatMap((it) => (it === "slice" ? [I64, I64] : it === "i32" ? [I32] : [I64]))],
    result === "none" || result === "slice" ? [] : [result === "i32" ? I32 : I64]));
  const define = (name, from, to, locals, code) => {
    const index = imports.length + bodies.length;
    const body = [...uleb(locals ? 1 : 0), ...(locals ? [...uleb(locals), I64] : []), ...code.flat(), ...END];
    bodies.push({ type: typeOf(from, to), body: [...uleb(body.length), ...body] });
    if (name) exports.push([...text(name), 0, ...uleb(index)]);
    return index;
  };

  // The globals: the slots and the buffer in AnTT's memory, and the rest of a chunk in the compiler's.
  const [slots, buffer, size, at, end] = [0, 1, 2, 3, 4];
  const map = typeOf([I64], [I64]);

  define("start", [], [], 0, [i64(SLOTS), call(take), gset(slots), i64(KEPT), tee1(size), call(take), gset(buffer)]);
  function tee1(global) { return [...gset(global), ...gget(global)]; }

  /** An address in AnTT's memory with room for as many bytes, until the next call. */
  const room = define(null, [I64], [I64], 0, [
    get(0), gget(size), GT_U, IF, gget(buffer), gget(size), call(give), get(0), tee1(size), call(take), gset(buffer), END, gget(buffer)]);
  const trim = define(null, [], [], 0, [
    gget(size), i64(LARGE), GT_U, IF, gget(buffer), gget(size), call(give), i64(KEPT), tee1(size), call(take), gset(buffer), END]);

  /** Copies bytes from AnTT's memory to the compiler's, and gives their address there. They are never freed. */
  const back = define(null, [I64, I64], [I64], 2, [
    get(1), EQZ, IF, i64(16), RETURN, END,
    get(1), i64(15), ADD, i64(-16), AND, set(2),
    gget(at), get(2), ADD, gget(end), GT_U, IF,
    get(2), i64(CHUNK - 1), ADD, i64(-CHUNK), AND, set(3),
    get(3), i32(0), [0x11, ...uleb(map), 0], tee1(at), EQZ, IF, UNREACHABLE, END,
    gget(at), get(3), ADD, gset(end), END,
    gget(at), WRAP, get(0), get(1), WRAP, copy(RATTLE, ANTT),
    gget(at), gget(at), get(2), ADD, gset(at)]);

  functions.forEach(({ name, kinds, result }, index) => {
    const from = kinds.flatMap((it) => (it === "slice" ? [I64, I64] : it === "i32" ? [I32] : [I64]));
    const to = result === "none" ? [] : result === "slice" ? [I64, I64] : [result === "i32" ? I32 : I64];
    const code = [], args = [], cursor = from.length;
    const slices = kinds.filter((it) => it === "slice").length;
    let parameter = 0, slot = 0;
    if (slices) {
      let place = 0;
      kinds.forEach((it) => { if (it === "slice") { code.push(get(place + 1)); if (slot++) code.push(ADD); } place += it === "slice" ? 2 : 1; });
      code.push(call(room), set(cursor));
      slot = 0;
    }
    if (result === "slice") args.push(gget(slots), i64(SLOTS - 16), ADD);
    let done = 0;
    for (const kind of kinds) {
      if (kind === "slice") {
        const own = cursor + 1 + done++;
        code.push(get(cursor), get(parameter), WRAP, get(parameter + 1), WRAP, copy(ANTT, RATTLE));
        code.push(get(cursor), set(own), get(cursor), get(parameter + 1), ADD, set(cursor));
        args.push(get(own), get(parameter + 1));
        parameter += 2;
      } else if (kind === "borrowed") {
        code.push(gget(slots), get(parameter), WRAP, load(RATTLE), store(ANTT, 8 * slot));
        args.push(gget(slots), i64(8 * slot++), ADD);
        parameter += 1;
      } else args.push(get(parameter++));
    }
    code.push(...args, call(shimAt[index]));
    if (slices) code.push(call(trim));
    if (result === "slice") {
      const [address, length] = [load(ANTT, SLOTS - 16), load(ANTT, SLOTS - 8)];
      code.push(gget(slots), address, gget(slots), length, call(back), gget(slots), length);
    }
    define(name, from, to, slices ? 1 + slices : 0, code);
  });

  exports.push([...text("map"), 1, 0]);
  const memories = [[...text("rattle"), ...text("memory"), 2, 3, 0, ...uleb(65536)], [...text("antt"), ...text("memory"), 2, 4, 0]];
  return Uint8Array.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, list(types.map((it) => { const [a, b] = JSON.parse(it); return [0x60, ...uleb(a.length), ...a, ...uleb(b.length), ...b]; }))),
    ...section(2, list([...imports, ...memories])),
    ...section(3, list(bodies.map((it) => uleb(it.type)))),
    ...section(4, [1, 0x70, 0, 1]), // the compiler's `rattle_map`
    ...section(6, list([0, 1, 2, 3, 4].map(() => [I64, 1, ...i64(0), ...END]))),
    ...section(7, list(exports)),
    ...section(10, list(bodies.map((it) => it.body))),
  ]);
}

if (process.argv[1] === import.meta.filename) {
  const [shims, out] = process.argv.slice(2);
  const bytes = glue(readFileSync(shims, "utf8"));
  writeFileSync(out, bytes);
  console.log(`${out}: ${bytes.length} bytes, ${signatures(readFileSync(shims, "utf8")).length} functions`);
}
