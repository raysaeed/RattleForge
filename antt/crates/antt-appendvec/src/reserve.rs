// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified for RattleForge in December 2026: see RATTLEFORGE-CHANGES.md.

//! The reservation under an [`AppendVec`](crate::AppendVec): `cap` bytes of address space
//! mapped `PROT_NONE` — committed nowhere, charged against no overcommit limit in any Linux
//! mode or on macOS — and made readable-writable in chunks, by the writer, as the written
//! prefix approaches the writable frontier. A too-small
//! address-space limit (`ulimit -v`) shows HERE, at reservation, as an error the caller reports
//! and exits on; nothing faults later on that account.

use std::ptr::NonNull;
#[cfg(not(target_family = "wasm"))]
use std::sync::atomic::{AtomicUsize, Ordering};

/// How much of the reservation is made writable at a time: large enough that the system call
/// is rare (one per 64 MiB written), small enough that commit charge tracks use.
#[cfg(not(target_family = "wasm"))]
const CHUNK: usize = 64 << 20;

/// True only under Miri (`cargo miri` alone sets `cfg(miri)`), which checks the crate's `unsafe`
/// against Rust's aliasing and memory models (docs/parallelism.md, "Tested how"). Miri models an
/// anonymous mapping only as readable and writable, and has no `mprotect`; so under it a
/// reservation is mapped accessible at once and [`Region::ensure_writable`] only moves the
/// frontier. `false` in every other build, where its two uses fold away — and harmless were it
/// ever true of one.
#[cfg(not(target_family = "wasm"))]
const MIRI: bool = cfg!(miri);

#[cfg(target_family = "wasm")]
fn wasm_enomem() -> i32 {
    #[cfg(target_os = "wasi")]
    {
        libc::ENOMEM
    }
    #[cfg(not(target_os = "wasi"))]
    {
        12
    }
}

/// Why a reservation failed.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ReserveError {
    /// `mmap` refused: usually the process's address-space limit (`RLIMIT_AS`, `ulimit -v`) is
    /// below what was asked; `errno` says.
    Refused { bytes: usize, errno: i32 },
    /// `mprotect` refused to make an interner index's reservation writable (the index is
    /// committed whole when made): usually the system's commit limit under strict overcommit
    /// accounting, or a memory limit on the process; `errno` says.
    CommitRefused { bytes: usize, errno: i32 },
    /// the sizes asked for overflow the address computations
    TooLarge,
    /// the owner could not put in what it puts into every new reservation: a table was sized too
    /// small, the operating system would not commit the memory, or the owner met another limit of
    /// its own on the way. No function of this crate returns it: the owner does.
    NoRoom,
}

impl std::fmt::Display for ReserveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match *self {
            ReserveError::Refused { bytes, errno } => {
                if bytes >= 1 << 30 {
                    write!(
                        f,
                        "cannot reserve {:.1} GiB",
                        bytes as f64 / (1u64 << 30) as f64
                    )?;
                } else {
                    write!(f, "cannot reserve {} MiB", bytes.div_ceil(1 << 20))?;
                }
                #[cfg(not(target_family = "wasm"))]
                let is_enomem = errno == libc::ENOMEM;
                #[cfg(target_family = "wasm")]
                let is_enomem = errno == wasm_enomem();
                write!(
                    f,
                    " of address space: {}{}",
                    std::io::Error::from_raw_os_error(errno),
                    if is_enomem {
                        " — an address-space limit such as ulimit -v is the usual cause"
                    } else {
                        ""
                    }
                )
            }
            ReserveError::CommitRefused { bytes, errno } => write!(
                f,
                "cannot commit {} MiB for an interner index: {} — the system's commit limit under \
                 strict overcommit accounting, or a memory limit on the process, is the usual cause",
                bytes.div_ceil(1 << 20),
                std::io::Error::from_raw_os_error(errno)
            ),
            ReserveError::TooLarge => write!(
                f,
                "a table size does not fit: more than 2147483647 entries (term ids and offsets \
                 are 32-bit), or a byte size that overflows"
            ),
            ReserveError::NoRoom => write!(
                f,
                "there is no room for the kernel's built-in definitions: a table is sized too small, \
                 the operating system would not commit its memory, or the thread's stack budget is \
                 all but spent"
            ),
        }
    }
}

impl std::error::Error for ReserveError {}

/// The process's address-space limit (`RLIMIT_AS`, what `ulimit -v` sets), in bytes, if it
/// has a finite one: what every reservation here counts against. For a caller sizing its
/// reservations to fit (antt's default arena under a limit).
#[cfg(not(target_family = "wasm"))]
pub fn address_space_limit() -> Option<usize> {
    let mut rl = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: getrlimit only writes the rlimit struct passed to it; RLIMIT_AS exists on every
    // unix this builds for.
    let rc = unsafe { libc::getrlimit(libc::RLIMIT_AS, &mut rl) };
    if rc != 0 || rl.rlim_cur == libc::RLIM_INFINITY {
        return None;
    }
    usize::try_from(rl.rlim_cur).ok()
}

/// On WebAssembly there is no `getrlimit(RLIMIT_AS)`. On `wasm32` (4 GiB hard ceiling) report the
/// linear-memory budget (`ANTT_WASM_MEMORY`, 512 MiB by default: `wasm_pages::budget`) so
/// `ArenaCapacity::for_this_process` sizes the term arena from it rather than attempting
/// `ArenaCapacity::LARGE` (~27 GiB).
#[cfg(target_family = "wasm")]
pub fn address_space_limit() -> Option<usize> {
    #[cfg(target_family = "wasm")]
    {
        Some(wasm_pages::budget())
    }
    #[cfg(not(target_family = "wasm"))]
    {
        None
    }
}

/// One anonymous private mapping: `len` bytes (whole pages) from `start`, of which the first
/// `writable` (a multiple of `CHUNK`, or `len`) are `PROT_READ | PROT_WRITE` and the rest
/// `PROT_NONE` (under Miri all of it is accessible: see `MIRI`). Unmapped on drop.
#[cfg(not(target_family = "wasm"))]
pub(crate) struct Region {
    start: NonNull<u8>,
    len: usize,
    /// bytes from `start` that are readable and writable; only grows; advanced by the one
    /// writer (ensure_writable takes &self because the Region sits in the shared AppendVec, but
    /// only the Writer calls it — a relaxed atomic is enough for its own later reads, and
    /// readers never consult it: they stay below the published length, which is below it)
    writable: AtomicUsize,
}

#[cfg(not(target_family = "wasm"))]
impl Region {
    /// Reserve `bytes` (rounded up to whole pages) aligned to at least `align`.
    pub(crate) fn reserve(bytes: usize, align: usize) -> Result<Region, ReserveError> {
        let page = page_size();
        assert!(
            align <= page,
            "alignment {align} above the page size {page}: mmap cannot guarantee it"
        );
        // ensure_writable advances the frontier by whole CHUNKs and mprotect wants page-aligned
        // addresses (it returns EINVAL otherwise — every later push would be refused, no UB)
        assert_eq!(CHUNK % page, 0, "CHUNK is not a whole number of pages");
        // at least one page, a whole number of pages
        let len = bytes
            .max(1)
            .checked_add(page - 1)
            .ok_or(ReserveError::TooLarge)?
            / page
            * page;
        // offsets into one allocation must fit an isize (`ptr::add`, `slice::from_raw_parts`); a
        // 64-bit mmap refuses such a size anyway, a 32-bit one might not
        if len > isize::MAX as usize {
            return Err(ReserveError::TooLarge);
        }
        let access = if MIRI {
            libc::PROT_READ | libc::PROT_WRITE
        } else {
            libc::PROT_NONE
        };
        // SAFETY: an anonymous private mapping at an address of the kernel's choosing, with no
        // access rights, so touching it before ensure_writable faults (which is the point) —
        // except under Miri, where it is accessible at once (see MIRI). It aliases nothing. The
        // arguments are valid for mmap(2).
        let p = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                len,
                access,
                libc::MAP_PRIVATE | libc::MAP_ANONYMOUS,
                -1,
                0,
            )
        };
        if p == libc::MAP_FAILED {
            return Err(ReserveError::Refused {
                bytes: len,
                errno: errno(),
            });
        }
        let start = NonNull::new(p.cast::<u8>()).expect("mmap returned null without MAP_FAILED");
        Ok(Region {
            start,
            len,
            writable: AtomicUsize::new(0),
        })
    }

    pub(crate) fn start(&self) -> NonNull<u8> {
        self.start
    }

    /// Make at least the first `upto` bytes writable (no-op if they already are). Called by the
    /// one writer before it writes below `upto`. `Err(errno)` if the system will not commit
    /// more (strict overcommit accounting, or a resident-memory limit).
    #[inline]
    pub(crate) fn ensure_writable(&self, upto: usize) -> Result<(), i32> {
        let have = self.writable.load(Ordering::Relaxed);
        if upto <= have {
            return Ok(());
        }
        // (checked only past the early return, which most calls take; that return needs no check, since
        // `have` never exceeds `len`)
        assert!(
            upto <= self.len,
            "asked to make bytes writable past the reservation's end"
        );
        // advance by whole chunks, never past the reservation
        let want = upto.div_ceil(CHUNK).saturating_mul(CHUNK).min(self.len);
        if !MIRI {
            // SAFETY: [start + have, start + want) lies inside this mapping (want <= len), is
            // page-aligned at both ends (have and want are multiples of CHUNK or equal len, all
            // multiples of the page size), and making our own anonymous pages accessible affects
            // no other memory.
            let r = unsafe {
                libc::mprotect(
                    self.start.as_ptr().add(have).cast(),
                    want - have,
                    libc::PROT_READ | libc::PROT_WRITE,
                )
            };
            if r != 0 {
                return Err(errno());
            }
        }
        self.writable.store(want, Ordering::Relaxed);
        Ok(())
    }
}

#[cfg(not(target_family = "wasm"))]
impl Drop for Region {
    fn drop(&mut self) {
        // SAFETY: start/len are exactly the mapping reserve made; it is unmapped once, here,
        // when the last owner (the AppendVec, dropped after every Reader and the Writer, which
        // hold Arcs to it) goes.
        let r = unsafe { libc::munmap(self.start.as_ptr().cast(), self.len) };
        debug_assert_eq!(r, 0, "munmap failed: errno {}", errno());
    }
}

#[cfg(not(target_family = "wasm"))]
fn page_size() -> usize {
    // SAFETY: sysconf has no preconditions.
    let p = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    usize::try_from(p).ok().filter(|&p| p > 0).unwrap_or(4096)
}

#[cfg(not(target_family = "wasm"))]
fn errno() -> i32 {
    std::io::Error::last_os_error().raw_os_error().unwrap_or(0)
}

#[cfg(target_family = "wasm")]
#[path = "wasm_pages.rs"]
mod wasm_pages;

/// Heap-backed fixed-address zeroed region on WebAssembly, where `mmap`/`mprotect` do not exist.
#[cfg(target_family = "wasm")]
pub(crate) struct Region {
    start: NonNull<u8>,
    len: usize,
    align: usize,
}

#[cfg(target_family = "wasm")]
impl Region {
    /// Allocate `bytes` zeroed on the heap, aligned to at least `align`.
    pub(crate) fn reserve(bytes: usize, align: usize) -> Result<Region, ReserveError> {
        let align = align.max(8);
        assert!(
            align.is_power_of_two(),
            "alignment {align} is not a power of two"
        );
        let len = bytes.max(1);
        let layout =
            std::alloc::Layout::from_size_align(len, align).map_err(|_| ReserveError::TooLarge)?;
        // (large regions straight from `memory.grow`, whose pages are backed only when touched)
        #[cfg(target_family = "wasm")]
        let p = if len >= wasm_pages::BIG && align <= 1 << 16 {
            wasm_pages::take(len).unwrap_or(std::ptr::null_mut())
        } else {
            // SAFETY: `layout` has non-zero size (`len >= 1`) and valid power-of-two alignment.
            unsafe { std::alloc::alloc_zeroed(layout) }
        };
        #[cfg(not(target_family = "wasm"))]
        // SAFETY: `layout` has non-zero size (`len >= 1`) and valid power-of-two alignment.
        let p = unsafe { std::alloc::alloc_zeroed(layout) };
        let Some(start) = NonNull::new(p) else {
            return Err(ReserveError::Refused {
                bytes: len,
                errno: wasm_enomem(),
            });
        };
        Ok(Region { start, len, align })
    }

    pub(crate) fn start(&self) -> NonNull<u8> {
        self.start
    }

    #[inline]
    pub(crate) fn ensure_writable(&self, upto: usize) -> Result<(), i32> {
        assert!(
            upto <= self.len,
            "asked to make bytes writable past the reservation's end"
        );
        Ok(())
    }
}

#[cfg(target_family = "wasm")]
impl Drop for Region {
    fn drop(&mut self) {
        #[cfg(target_family = "wasm")]
        if self.len >= wasm_pages::BIG && self.align <= 1 << 16 {
            // SAFETY: `reserve` took it from there, for these bytes, and this is its last owner.
            unsafe { wasm_pages::give(self.start.as_ptr(), self.len) };
            return;
        }
        // SAFETY: `self.start` was allocated by `alloc_zeroed` with `(self.len, self.align)`,
        // and is freed once here when the last owner drops.
        unsafe {
            let layout = std::alloc::Layout::from_size_align_unchecked(self.len, self.align);
            std::alloc::dealloc(self.start.as_ptr(), layout);
        }
    }
}
