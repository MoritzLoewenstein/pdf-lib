use std::{env, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=highlight.mjs");
    println!("cargo:rerun-if-changed=src/highlight.js");
    println!("cargo:rerun-if-changed=../pnpm-lock.yaml");
    let status = Command::new("node")
        .args(["highlight.mjs", &env::var("OUT_DIR").unwrap()])
        .status()
        .expect("install Node.js to build the dashboard highlighter");
    assert!(
        status.success(),
        "run pnpm install before building the server"
    );
}
