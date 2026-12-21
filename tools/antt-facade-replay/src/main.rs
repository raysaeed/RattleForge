// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

//! Standalone native + `wasm32-wasip1` CLI for replaying `.rproj` proof obligation bundles
//! emitted by `RATTLE_EMIT_ANTT`.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Instant;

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

fn usage() -> ! {
    eprintln!(
        "usage:\n  \
         antt-facade-replay --bundle <dir> --rproj <file> --cache <dir> \
         [--below-cache <dir>] [--map-interface <sha>=<path>]... [--out-interface <path>] \
         [--threads <N>]\n  \
         antt-facade-replay --emit-demo <dir>  (writes a 3-step demo bundle when RATTLE_EMIT_ANTT=<dir>)"
    );
    std::process::exit(2);
}

fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn emit_demo(work_dir: &std::path::Path) -> Result<(), String> {
    fs::create_dir_all(work_dir).map_err(|e| e.to_string())?;
    let folder = work_dir.join("logic_folder");
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    fs::write(
        folder.join("Lib.antt"),
        "pub from Prim.Native.Nat use ℕ, ◌+◌, ◌≤◌\npub le_succ : (n : ℕ) → n ≤ n + 1\nle_succ = omega\n",
    )
    .map_err(|e| e.to_string())?;

    let path = |names: &[&str]| {
        let mut p = Path::default();
        for name in names {
            p.push(name);
        }
        p
    };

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
    let claim = Term::pi("n", domain, Term::snippet("n ≤ n + 1", 8, 10, ""));
    module.define("claim", ty, claim, false, NO_LOCATION);

    let mut p1 = Project::default();
    p1.add_folder("SampleLogic", &folder.to_string_lossy());
    p1.add_files(&names, files);
    p1.add_module(&claims, module);
    p1.export(&claims);
    let r1 = antt_facade::check(p1, &work_dir.join("c1").to_string_lossy(), 1);
    if !r1.is_accepted() {
        return Err("demo step 1 rejected".to_string());
    }
    let iface1 = r1.interface().to_vec();
    let iface1_path = work_dir.join("claims.iantt");
    fs::write(&iface1_path, &iface1).map_err(|e| e.to_string())?;
    let rec_len = records_length(&iface1);
    let body = &iface1[rec_len..];

    // Step 2: valid proof via stored interface
    let (proofs, theorems) = (path(&["Good", "proofs"]), path(&["Good", "theorems"]));
    let mut f2 = Files::default();
    f2.add(
        "Lib.antt",
        "from Host.claims use claim\nfrom SampleLogic use le_succ\npub proof : claim\nproof = le_succ\n",
        20,
    );
    let mut m2 = Module::default();
    m2.define(
        "theorem",
        Term::global(claims.clone(), "claim"),
        Term::global(proofs.clone(), "proof"),
        true,
        30,
    );
    let mut p2 = Project::default();
    p2.add_folder("SampleLogic", &folder.to_string_lossy());
    p2.add_stored_interface(
        &iface1[..rec_len],
        &iface1_path.to_string_lossy(),
        rec_len as u64,
        body.len() as u64,
        &body[..16],
        false,
        false,
    );
    p2.add_files(&proofs, f2);
    p2.add_module(&theorems, m2);
    p2.export(&theorems);
    let r2 = antt_facade::check(p2, &work_dir.join("c2").to_string_lossy(), 1);
    if !r2.is_accepted() {
        return Err("demo step 2 rejected".to_string());
    }

    // Step 3: rejected proof via inline interface
    let (bad_proofs, bad_theorems) = (path(&["Bad", "proofs"]), path(&["Bad", "theorems"]));
    let mut f3 = Files::default();
    f3.add(
        "Lib.antt",
        "from Host.claims use claim\npub proof : claim\nproof n = 0\n",
        20,
    );
    let mut m3 = Module::default();
    m3.define(
        "theorem",
        Term::global(claims, "claim"),
        Term::global(bad_proofs.clone(), "proof"),
        true,
        30,
    );
    let mut p3 = Project::default();
    p3.add_folder("SampleLogic", &folder.to_string_lossy());
    p3.add_interface(&iface1);
    p3.add_files(&bad_proofs, f3);
    p3.add_module(&bad_theorems, m3);
    let r3 = antt_facade::check(p3, &work_dir.join("c3").to_string_lossy(), 1);
    if r3.is_accepted() {
        return Err("demo step 3 unexpectedly accepted".to_string());
    }
    Ok(())
}

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let mut bundle_dir: Option<PathBuf> = None;
    let mut rproj_path: Option<PathBuf> = None;
    let mut cache_dir: Option<PathBuf> = None;
    let mut below_cache: Option<PathBuf> = None;
    let mut out_interface: Option<PathBuf> = None;
    let mut interface_map: BTreeMap<String, PathBuf> = BTreeMap::new();
    let mut threads: usize = 1;
    let mut demo_work: Option<PathBuf> = None;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--bundle" => bundle_dir = Some(PathBuf::from(args.next().unwrap_or_else(|| usage()))),
            "--rproj" => rproj_path = Some(PathBuf::from(args.next().unwrap_or_else(|| usage()))),
            "--cache" => cache_dir = Some(PathBuf::from(args.next().unwrap_or_else(|| usage()))),
            "--below-cache" => {
                below_cache = Some(PathBuf::from(args.next().unwrap_or_else(|| usage())))
            }
            "--out-interface" => {
                out_interface = Some(PathBuf::from(args.next().unwrap_or_else(|| usage())))
            }
            "--map-interface" => {
                let spec = args.next().unwrap_or_else(|| usage());
                let Some((sha, path)) = spec.split_once('=') else {
                    eprintln!("invalid --map-interface (expected <sha>=<path>): {spec}");
                    return ExitCode::from(2);
                };
                interface_map.insert(sha.to_string(), PathBuf::from(path));
            }
            "--threads" => {
                let raw = args.next().unwrap_or_else(|| usage());
                threads = raw.parse().unwrap_or_else(|_| usage());
            }
            "--emit-demo" => {
                demo_work = Some(PathBuf::from(args.next().unwrap_or_else(|| usage())))
            }
            "-h" | "--help" => usage(),
            other => {
                eprintln!("unknown argument: {other}");
                usage();
            }
        }
    }

    if let Some(work) = demo_work {
        if let Err(err) = emit_demo(&work) {
            eprintln!("emit-demo failed: {err}");
            return ExitCode::from(2);
        }
        return ExitCode::SUCCESS;
    }

    let (Some(bundle_dir), Some(rproj_path), Some(cache_dir)) = (bundle_dir, rproj_path, cache_dir)
    else {
        usage();
    };

    let bytes = match fs::read(&rproj_path) {
        Ok(b) => b,
        Err(err) => {
            eprintln!("failed to read {}: {err}", rproj_path.display());
            return ExitCode::from(2);
        }
    };

    let opts = ReplayOptions {
        bundle_dir,
        cache_dir,
        below_cache,
        interface_map,
        threads,
    };

    let start = Instant::now();
    let report = match replay_rproj(&bytes, &opts) {
        Ok(r) => r,
        Err(err) => {
            eprintln!("replay error: {err}");
            return ExitCode::from(2);
        }
    };
    let elapsed_ms = start.elapsed().as_millis();

    let iface = report.interface();
    let rec_len = records_length(iface);
    let iface_body = iface.get(rec_len..).unwrap_or_default();
    let iface_sha = if iface.is_empty() {
        String::new()
    } else {
        sha256_hex(iface)
    };
    let iface_body_sha = if iface_body.is_empty() {
        String::new()
    } else {
        sha256_hex(iface_body)
    };

    if let Some(out_path) = out_interface {
        if let Some(parent) = out_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Err(err) = fs::write(&out_path, iface) {
            eprintln!("failed to write interface {}: {err}", out_path.display());
            return ExitCode::from(2);
        }
    }

    let mut errors_json = String::from("[");
    for i in 0..report.error_count() {
        if i > 0 {
            errors_json.push(',');
        }
        let err = report.error(i);
        errors_json.push_str(&format!(
            "{{\"location_id\":{},\"message\":{}}}",
            err.location_id(),
            json_str(err.message())
        ));
    }
    errors_json.push(']');

    println!(
        "{{\"accepted\":{},\"error_count\":{},\"errors\":{},\"interface_bytes\":{},\"interface_records_bytes\":{},\"interface_sha256\":{},\"interface_body_sha256\":{},\"computed_count\":{},\"elapsed_ms\":{}}}",
        report.is_accepted(),
        report.error_count(),
        errors_json,
        iface.len(),
        rec_len,
        json_str(&iface_sha),
        json_str(&iface_body_sha),
        report.computed_count(),
        elapsed_ms
    );

    if report.is_accepted() {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}
