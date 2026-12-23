// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

//! Regression tests for `RATTLE_EMIT_ANTT`:
//! 1. Enabling `RATTLE_EMIT_ANTT` must keep the normal `check()` output byte-for-byte identical.
//! 2. Replaying every emitted `.rproj` (both directly and with remapped interfaces) must match
//!    the original check's verdict, errors, and exported interface.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

use antt_facade::Files;
use antt_facade::Module;
use antt_facade::NO_LOCATION;
use antt_facade::Path;
use antt_facade::Project;
use antt_facade::ReplayOptions;
use antt_facade::Term;
use antt_facade::records_length;
use antt_facade::replay_rproj;
use antt_facade::sha256_hex;

const CLAIM_LOC: u32 = 10;
const PROOF_LOC: u32 = 20;
const THM_LOC: u32 = 30;

fn path(names: &[&str]) -> Path {
    let mut p = Path::default();
    for name in names {
        p.push(name);
    }
    p
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("antt-facade-emit-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Runs a 3-step scenario (exporting claims -> proving via stored interface -> rejecting bad proof)
/// and writes a summary file to `out_dir/summary.txt`.
fn run_scenario(out_dir: &std::path::Path) {
    let cache1 = out_dir.join("cache1");
    let cache2 = out_dir.join("cache2");
    let cache3 = out_dir.join("cache3");
    let folder = out_dir.join("logic_folder");
    fs::create_dir_all(&folder).unwrap();
    fs::write(
        folder.join("Lib.antt"),
        "pub from Prim.Native.Nat use ℕ, ◌+◌, ◌≤◌\npub le_succ : (n : ℕ) → n ≤ n + 1\nle_succ = omega\n",
    )
    .unwrap();

    // Step 1: folder + author files + generated module exporting claims
    let (names, claims) = (path(&["Host", "names"]), path(&["Host", "claims"]));
    let mut files = Files::default();
    files.add(
        "Lib.antt",
        "pub from Prim.Native.Nat use ℕ, ◌+◌, ◌≤◌\npub from SampleLogic use le_succ\n",
        NO_LOCATION,
    );
    let mut module = Module::default();
    module.open(names.clone());
    let ty = Term::snippet("Type 0", 0, NO_LOCATION, "");
    let domain = Term::global(names.clone(), "ℕ");
    let claim = Term::pi("n", domain, Term::snippet("n ≤ n + 1", 8, CLAIM_LOC, ""));
    module.define("claim", ty, claim, false, NO_LOCATION);

    let mut p1 = Project::default();
    p1.add_folder("SampleLogic", folder.to_str().unwrap());
    p1.add_files(&names, files);
    p1.add_module(&claims, module);
    p1.export(&claims);
    let r1 = antt_facade::check(p1, cache1.to_str().unwrap(), 1);
    assert!(
        r1.is_accepted(),
        "step 1 should accept: {}",
        if r1.error_count() > 0 {
            r1.error(0).message().to_string()
        } else {
            String::new()
        }
    );
    let iface1 = r1.interface().to_vec();
    assert!(!iface1.is_empty(), "step 1 should export an interface");

    // Persist iface1 to disk so step 2 exercises add_stored_interface.
    let iface1_path = out_dir.join("claims.iantt");
    fs::write(&iface1_path, &iface1).unwrap();
    let rec_len = records_length(&iface1);
    let body = &iface1[rec_len..];
    let checksum = &body[..16];

    // Step 2: valid proof using stored interface
    let (proofs, theorems) = (path(&["Good", "proofs"]), path(&["Good", "theorems"]));
    let mut f2 = Files::default();
    f2.add(
        "Lib.antt",
        "from Host.claims use claim\nfrom SampleLogic use le_succ\npub proof : claim\nproof = le_succ\n",
        PROOF_LOC,
    );
    let mut m2 = Module::default();
    m2.define(
        "theorem",
        Term::global(claims.clone(), "claim"),
        Term::global(proofs.clone(), "proof"),
        true,
        THM_LOC,
    );
    let mut p2 = Project::default();
    p2.add_folder("SampleLogic", folder.to_str().unwrap());
    p2.add_stored_interface(
        &iface1[..rec_len],
        iface1_path.to_str().unwrap(),
        rec_len as u64,
        body.len() as u64,
        checksum,
        false,
        false,
    );
    p2.add_files(&proofs, f2);
    p2.add_module(&theorems, m2);
    p2.export(&theorems);
    let r2 = antt_facade::check(p2, cache2.to_str().unwrap(), 1);
    assert!(r2.is_accepted(), "step 2 should accept");
    let iface2 = r2.interface().to_vec();

    // Step 3: deliberately wrong proof (must reject with matching error)
    let (bad_proofs, bad_theorems) = (path(&["Bad", "proofs"]), path(&["Bad", "theorems"]));
    let mut f3 = Files::default();
    f3.add(
        "Lib.antt",
        "from Host.claims use claim\npub proof : claim\nproof n = 0\n",
        PROOF_LOC,
    );
    let mut m3 = Module::default();
    m3.define(
        "theorem",
        Term::global(claims, "claim"),
        Term::global(bad_proofs.clone(), "proof"),
        true,
        THM_LOC,
    );
    let mut p3 = Project::default();
    p3.add_folder("SampleLogic", folder.to_str().unwrap());
    p3.add_interface(&iface1);
    p3.add_files(&bad_proofs, f3);
    p3.add_module(&bad_theorems, m3);
    let r3 = antt_facade::check(p3, cache3.to_str().unwrap(), 1);
    assert!(!r3.is_accepted(), "step 3 must reject");
    assert!(r3.error_count() > 0);
    let err3 = r3.error(0);

    let summary = format!(
        "s1_accepted={} s1_iface_len={} s1_iface_sha={}\ns2_accepted={} s2_iface_len={} s2_iface_sha={}\ns3_accepted={} s3_err_count={} s3_err_loc={} s3_err_msg={}\n",
        r1.is_accepted(),
        iface1.len(),
        sha256_hex(&iface1),
        r2.is_accepted(),
        iface2.len(),
        sha256_hex(&iface2),
        r3.is_accepted(),
        r3.error_count(),
        err3.location_id(),
        err3.message(),
    );
    fs::write(out_dir.join("summary.txt"), summary).unwrap();
    fs::write(out_dir.join("iface1.bin"), &iface1).unwrap();
    fs::write(out_dir.join("iface2.bin"), &iface2).unwrap();
}

#[test]
fn emit_does_not_change_normal_build_and_replays_identically() {
    // Subprocess entry point so we never call unsafe env::set_var (forbidden by -Funsafe-code).
    if let Ok(out) = std::env::var("ANTT_FACADE_EMIT_TEST_CHILD_OUT") {
        run_scenario(std::path::Path::new(&out));
        return;
    }

    let exe = std::env::current_exe().unwrap();
    let root = temp_dir("regression");
    let normal_out = root.join("normal");
    let emit_out = root.join("emitted_run");
    let emit_dir = root.join("bundle");
    fs::create_dir_all(&normal_out).unwrap();
    fs::create_dir_all(&emit_out).unwrap();

    // Run 1: RATTLE_EMIT_ANTT unset (normal build path).
    let status1 = Command::new(&exe)
        .args(["--exact", "emit_does_not_change_normal_build_and_replays_identically"])
        .env("ANTT_FACADE_EMIT_TEST_CHILD_OUT", &normal_out)
        .env_remove("RATTLE_EMIT_ANTT")
        .status()
        .unwrap();
    assert!(status1.success(), "normal child run failed");

    // Run 2: RATTLE_EMIT_ANTT set.
    let status2 = Command::new(&exe)
        .args(["--exact", "emit_does_not_change_normal_build_and_replays_identically"])
        .env("ANTT_FACADE_EMIT_TEST_CHILD_OUT", &emit_out)
        .env("RATTLE_EMIT_ANTT", &emit_dir)
        .status()
        .unwrap();
    assert!(status2.success(), "emitting child run failed");

    // Normal build output MUST be byte-for-byte identical whether emitting is on or off.
    let normal_summary = fs::read_to_string(normal_out.join("summary.txt")).unwrap();
    let emit_summary = fs::read_to_string(emit_out.join("summary.txt")).unwrap();
    assert_eq!(
        normal_summary, emit_summary,
        "emitting changed check summary!"
    );
    assert_eq!(
        fs::read(normal_out.join("iface1.bin")).unwrap(),
        fs::read(emit_out.join("iface1.bin")).unwrap(),
        "emitting changed step 1 interface bytes!"
    );
    assert_eq!(
        fs::read(normal_out.join("iface2.bin")).unwrap(),
        fs::read(emit_out.join("iface2.bin")).unwrap(),
        "emitting changed step 2 interface bytes!"
    );

    // Collect emitted .rproj files in sequence order.
    let checks_dir = emit_dir.join("checks");
    let mut rprojs: Vec<PathBuf> = fs::read_dir(&checks_dir)
        .unwrap()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|ext| ext == "rproj"))
        .collect();
    rprojs.sort();
    assert_eq!(rprojs.len(), 3, "expected 3 emitted .rproj checks");

    // Replay all 3 in order, remapping step 1's exported interface into steps 2 and 3.
    let replay_root = root.join("replay");
    fs::create_dir_all(&replay_root).unwrap();

    let mut iface_map = BTreeMap::new();
    let orig_iface1 = fs::read(normal_out.join("iface1.bin")).unwrap();
    let orig_rec_len = records_length(&orig_iface1);
    let orig_iface1_full_sha = sha256_hex(&orig_iface1);
    let orig_iface1_body_sha = sha256_hex(&orig_iface1[orig_rec_len..]);

    // Step 1 replay
    let r1 = replay_rproj(
        &fs::read(&rprojs[0]).unwrap(),
        &ReplayOptions {
            bundle_dir: emit_dir.clone(),
            cache_dir: replay_root.join("c1"),
            below_cache: None,
            interface_map: iface_map.clone(),
            threads: 1,
        },
    )
    .expect("step 1 replay");
    assert!(r1.is_accepted(), "replayed step 1 must accept");
    let replayed_iface1 = replay_root.join("replayed_iface1.iantt");
    fs::write(&replayed_iface1, r1.interface()).unwrap();
    iface_map.insert(orig_iface1_full_sha, replayed_iface1.clone());
    iface_map.insert(orig_iface1_body_sha, replayed_iface1);

    // Step 2 replay (exercises stored interface remapping)
    let r2 = replay_rproj(
        &fs::read(&rprojs[1]).unwrap(),
        &ReplayOptions {
            bundle_dir: emit_dir.clone(),
            cache_dir: replay_root.join("c2"),
            below_cache: None,
            interface_map: iface_map.clone(),
            threads: 1,
        },
    )
    .expect("step 2 replay");
    assert!(r2.is_accepted(), "replayed step 2 must accept");
    assert!(!r2.interface().is_empty());

    // Step 3 replay (exercises inline interface remapping + rejection matching)
    let r3 = replay_rproj(
        &fs::read(&rprojs[2]).unwrap(),
        &ReplayOptions {
            bundle_dir: emit_dir.clone(),
            cache_dir: replay_root.join("c3"),
            below_cache: None,
            interface_map: iface_map.clone(),
            threads: 1,
        },
    )
    .expect("step 3 replay");
    assert!(!r3.is_accepted(), "replayed step 3 must reject");
    assert!(r3.error_count() > 0);
    assert_eq!(r3.error(0).location_id(), PROOF_LOC);

    // Soundness check (a): missing re-checked interface MUST be a hard error (no fallback to Linux bundle).
    let missing_stored = replay_rproj(
        &fs::read(&rprojs[1]).unwrap(),
        &ReplayOptions {
            bundle_dir: emit_dir.clone(),
            cache_dir: replay_root.join("c_missing_stored"),
            below_cache: None,
            interface_map: BTreeMap::new(),
            threads: 1,
        },
    );
    let err_stored = missing_stored
        .err()
        .expect("missing stored interface must hard-error");
    assert!(
        err_stored.contains("requires a re-checked interface"),
        "unexpected error for missing stored interface: {err_stored}"
    );

    let missing_inline = replay_rproj(
        &fs::read(&rprojs[2]).unwrap(),
        &ReplayOptions {
            bundle_dir: emit_dir.clone(),
            cache_dir: replay_root.join("c_missing_inline"),
            below_cache: None,
            interface_map: BTreeMap::new(),
            threads: 1,
        },
    );
    let err_inline = missing_inline
        .err()
        .expect("missing inline interface must hard-error");
    assert!(
        err_inline.contains("requires a re-checked interface"),
        "unexpected error for missing inline interface: {err_inline}"
    );

    // Soundness check (c): tampered interface (1 flipped byte) MUST be rejected cleanly.
    let mut tampered_bytes = fs::read(replay_root.join("replayed_iface1.iantt")).unwrap();
    let flip_at = tampered_bytes.len() - 40;
    tampered_bytes[flip_at] ^= 0xff;
    let tampered_path = replay_root.join("tampered_iface1.iantt");
    fs::write(&tampered_path, &tampered_bytes).unwrap();
    let mut tampered_map = BTreeMap::new();
    for k in iface_map.keys() {
        tampered_map.insert(k.clone(), tampered_path.clone());
    }
    let tampered_stored = replay_rproj(
        &fs::read(&rprojs[1]).unwrap(),
        &ReplayOptions {
            bundle_dir: emit_dir.clone(),
            cache_dir: replay_root.join("c_tampered_stored"),
            below_cache: None,
            interface_map: tampered_map.clone(),
            threads: 1,
        },
    )
    .expect("tampered stored replay returns rejected report");
    assert!(
        !tampered_stored.is_accepted(),
        "tampered stored interface must be rejected"
    );
    assert!(
        tampered_stored.error_count() > 0
            && tampered_stored.error(0).message().contains("damaged"),
        "expected damaged-interface error, got: {}",
        if tampered_stored.error_count() > 0 {
            tampered_stored.error(0).message().to_string()
        } else {
            String::new()
        }
    );

    let tampered_inline = replay_rproj(
        &fs::read(&rprojs[2]).unwrap(),
        &ReplayOptions {
            bundle_dir: emit_dir.clone(),
            cache_dir: replay_root.join("c_tampered_inline"),
            below_cache: None,
            interface_map: tampered_map,
            threads: 1,
        },
    )
    .expect("tampered inline replay returns rejected report");
    assert!(
        !tampered_inline.is_accepted(),
        "tampered inline interface must be rejected"
    );
    assert!(
        tampered_inline.error_count() > 0
            && tampered_inline.error(0).message().contains("damaged"),
        "expected damaged-interface error, got: {}",
        if tampered_inline.error_count() > 0 {
            tampered_inline.error(0).message().to_string()
        } else {
            String::new()
        }
    );

    let _ = fs::remove_dir_all(&root);
}
