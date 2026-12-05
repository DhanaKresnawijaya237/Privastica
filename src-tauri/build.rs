use serde_json::{Value, json};
use std::{env, path::Path};

fn main() {
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    println!("cargo:rerun-if-changed=binaries");

    // The Windows sidecars end in -x86_64-pc-windows-msvc.exe. They arrive after Phase 0.
    // Debug builds copy any present binaries. Release builds require both as configured.
    if env::var("PROFILE").as_deref() == Ok("debug") {
        let mut overrides: Value = env::var("TAURI_CONFIG")
            .map(|config| serde_json::from_str(&config).expect("valid TAURI_CONFIG JSON"))
            .unwrap_or_else(|_| json!({}));
        let base: Value =
            serde_json::from_str(include_str!("tauri.conf.json")).expect("valid tauri.conf.json");
        let binaries = overrides["bundle"]["externalBin"]
            .as_array()
            .or_else(|| base["bundle"]["externalBin"].as_array())
            .expect("sidecar list in tauri.conf.json");
        let target = env::var("TARGET").expect("Cargo build target");
        let extension = if target.contains("windows") {
            ".exe"
        } else {
            ""
        };
        let available: Vec<_> = binaries
            .iter()
            .filter(|entry| {
                let path = entry.as_str().expect("sidecar path");
                Path::new(&format!("{path}-{target}{extension}")).is_file()
            })
            .cloned()
            .collect();
        overrides["bundle"]["externalBin"] = json!(available);
        // This build script is single-threaded and the override is local to its process.
        unsafe { env::set_var("TAURI_CONFIG", overrides.to_string()) };
    }

    tauri_build::build()
}
