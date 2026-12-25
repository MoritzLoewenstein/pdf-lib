#!/bin/sh
set -eu
cd "$(dirname "$0")"

if [ "$(wasm-bindgen --version 2>/dev/null || true)" != 'wasm-bindgen 0.2.130' ]; then
    echo 'Install the pinned generator: cargo install --locked wasm-bindgen-cli --version 0.2.130' >&2
    exit 1
fi

# Keep host paths out of panic strings in the distributed artifact.
separator=$(printf '\037')
# Only the native worker needs an rlib. Building it alongside the WASM
# cdylib prevents whole-program optimization of the compiler.
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$(pwd -P)=/pdf-lib/typst/wasm${separator}--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
build() {
    name=$1
    shift
    cargo rustc --lib --crate-type cdylib --locked --release --target wasm32-unknown-unknown --target-dir target "$@"
    wasm-bindgen target/wasm32-unknown-unknown/release/pdf_lib_typst.wasm \
        --target web --out-dir pkg --out-name "$name" --no-typescript --omit-default-module-path \
        --remove-name-section
}
cargo fetch --locked --target wasm32-unknown-unknown
direct_paths=$(node direct-library.mjs)
build direct --config direct.toml --config "$direct_paths"
cp "$(rustc --print sysroot)/share/doc/rust/COPYRIGHT-library.html" RUST_LIBRARY_COPYRIGHT.html
