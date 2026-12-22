fn step(state: u64) -> u64 {
    let mut next = state;
    next ^= next << 13;
    next ^= next >> 7;
    next ^= next << 17;
    next
}

fn edge(index: u32) -> u128 {
    match index {
        0 => 0,
        1 => 1,
        2 => u64::MAX as u128,
        3 => 1 << 64,
        4 => (1 << 64) + 1,
        5 => (7 << 64) + 5,
        6 => (7 << 64) + 6,
        7 => (8 << 64) + 5,
        8 => (1 << 127) - 1,
        9 => 1 << 127,
        10 => (1 << 127) + 1,
        11 => u128::MAX - 5,
        12 => u128::MAX - 1,
        _ => u128::MAX,
    }
}

fn floats(a: u128) {
    let signed = a as i128;
    println!(
        "{:x}: {:x} {:x} {:x} {:x}",
        a,
        (a as f32).to_bits(),
        (a as f64).to_bits(),
        (signed as f32).to_bits(),
        (signed as f64).to_bits(),
    );
}

fn around(top: u32, digits: u32) {
    let half = 1u128 << (top - digits - 1);
    let even = 1u128 << (top - 1);
    let odd = even + (half << 1);
    floats(even + half - 1);
    floats(even + half);
    floats(even + half + 1);
    floats(odd + half - 1);
    floats(odd + half);
    floats(odd + half + 1);
    floats((even + half).wrapping_neg());
    floats((odd + half).wrapping_neg());
    floats((odd + half + 1).wrapping_neg());
}

fn main() {
    let mut i = 0;
    while i < 14 {
        floats(edge(i));
        i += 1;
    }

    let mut top = 26;
    while top <= 128 {
        around(top, 24);
        if top > 54 {
            around(top, 53);
        }
        top += 1;
    }
    floats(u128::MAX - (1 << 103));
    floats(u128::MAX - (1 << 103) + 1);
    floats(u128::MAX - (1 << 104) + 1);

    let mut state = 0x9e37_79b9_7f4a_7c15;
    let mut round = 0u32;
    while round < 500 {
        state = step(state);
        let high = state;
        state = step(state);
        floats(((high as u128) << 64 | state as u128) >> (round % 128));
        round += 1;
    }
}
