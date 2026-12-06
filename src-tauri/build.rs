use serde_json::{Value, json};
use std::{env, path::Path};

fn main() {
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    println!("cargo:rerun-if-changed=binaries");

    // Debug builds can use the installed VC++ runtime and run with missing sidecars.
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
        if let Some(resources) = overrides["bundle"]["resources"]
            .as_object()
            .or_else(|| base["bundle"]["resources"].as_object())
        {
            overrides["bundle"]["resources"] = Value::Object(
                resources
                    .iter()
                    .map(|(path, output)| {
                        let entry = if Path::new(path).is_file() {
                            output.clone()
                        } else {
                            Value::Null
                        };
                        (path.clone(), entry)
                    })
                    .collect(),
            );
        }
        // This build script is single-threaded and the override is local to its process.
        unsafe { env::set_var("TAURI_CONFIG", overrides.to_string()) };
    }

    tauri_build::build()
}
