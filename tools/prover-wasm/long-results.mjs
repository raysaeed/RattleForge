// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// For the library, in Node. AnTT's result for `core.theorem` has 870 MB, and upstream's compiler would copy it twice into
// its own memory, which can't have more than 4 GiB. The compiler does nothing with those bytes but split off the
// records at their start, hand them back to AnTT, and write them to a file. So it gets a stand-in here, the records
// and the next few bytes, and the whole result takes the stand-in's place again where AnTT or the file gets it.
//
// The file is the same, byte for byte, which `--long 0` on a small step shows.

const MORE = 4096; // what follows the records in a stand-in, more than the checksum that the compiler copies

export function keepLong(limit, { antt, joint, memory, compiler }) {
  const named = (part) => {
    const found = Object.keys(joint).filter((it) => it.replace(/_[0-9a-f]{16}$/, "") === `rattle_shim_antt_3a_3afacade_3a_3a${part}`);
    if (found.length !== 1) throw new Error(`${found.length} functions named ${part}`);
    return found[0];
  };
  const [interfaceOf, recordsLength, addInterface] = ["interface", "records_5flength", "add_5finterface"].map(named);
  const theirs = (at, length) => new Uint8Array(antt.memory.buffer, Number(at), Number(length));
  const own = (at, length) => new Uint8Array(memory.buffer, Number(at), Number(length));
  const same = (a, b) => a.length === b.length && Buffer.compare(a, b) === 0;
  const slots = antt.prover_take(64n);
  const slot = (index) => new DataView(antt.memory.buffer, Number(slots) + 8 * index, 8);
  const boxAt = (at) => new DataView(memory.buffer, Number(at), 8).getBigUint64(0, true);
  const kept = [];
  const standsFor = (at, length) => kept.find((it) => it.short.length === Number(length) && same(it.short, own(at, length)));

  const functions = { ...joint };
  functions[interfaceOf] = (report) => {
    slot(0).setBigUint64(0, boxAt(report), true);
    antt[interfaceOf](slots + 16n, slots);
    const [at, length] = [slot(2).getBigUint64(0, true), slot(3).getBigUint64(0, true)];
    if (Number(length) < limit) return joint[interfaceOf](report);
    const records = Number(antt[recordsLength](at, length));
    if (records + MORE >= Number(length)) return joint[interfaceOf](report);
    const whole = theirs(at, length).slice(), short = whole.slice(0, records + MORE);
    const place = compiler().rattle_map(BigInt(Math.ceil(short.length / 2 ** 21) * 2 ** 21));
    if (!place) throw new Error("no room for a stand-in");
    own(place, short.length).set(short);
    kept.push({ whole, short, records });
    return [place, BigInt(short.length)];
  };
  functions[recordsLength] = (at, length) => {
    const it = standsFor(at, length);
    return it ? BigInt(it.records) : joint[recordsLength](at, length);
  };
  functions[addInterface] = (project, at, length) => {
    const it = standsFor(at, length);
    if (!it) return joint[addInterface](project, at, length);
    const size = BigInt(it.whole.length), room = antt.prover_take(size);
    theirs(room, size).set(it.whole);
    slot(0).setBigUint64(0, boxAt(project), true);
    antt[addInterface](slots, room, size);
    antt.prover_give(room, size);
  };

  /** The parts of the file that the step wrote, with the whole result in it. A tail ends in its length. */
  const parts = (file) => {
    const end = file.length - 8, size = Number(new DataView(file.buffer, file.byteOffset + end, 8).getBigUint64(0, true));
    const it = kept.find(({ short, records }) => size === short.length - records && same(short.subarray(records), file.subarray(end - size, end)));
    if (!it) return null;
    const count = new Uint8Array(8);
    new DataView(count.buffer).setBigUint64(0, BigInt(it.whole.length - it.records), true);
    return [file.subarray(0, end - size), it.whole.subarray(it.records), count];
  };
  return { functions, parts, any: () => kept.length > 0 };
}
