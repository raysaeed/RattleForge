// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified for RattleForge in December 2026: see RATTLEFORGE-CHANGES.md.

//! A kernel for finished terms, which answers yes or no.
// (`memory.grow` at 64 bits, which the standard library has not stabilized)
#![cfg_attr(target_arch = "wasm64", feature(simd_wasm64))]
#![deny(unsafe_code)]

#[cfg(panic = "abort")]
compile_error!("a limit unwinds to the door: antt-judge needs panic = \"unwind\"");

#[cfg(antt_lower_at_once)]
mod audit;
mod bind;
mod check;
mod close;
mod code;
mod cof;
mod conv;
mod cube;
mod data;
mod door;
mod eval;
mod force;
mod globals;
mod hash;
mod held;
mod kan;
mod level;
mod limit;
mod load;
mod machine;
mod native;
#[allow(unsafe_code)]
mod raw;
mod reads;
mod run;
mod shape;
mod subst;
mod term;
mod text;
mod value;

pub use door::{Door, Kernel};
pub use native::operations;
