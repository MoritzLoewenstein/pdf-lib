#!/bin/sh
# Regenerate the Cargo and Typst asset notices after updating Cargo.lock.
set -eu
cd "$(dirname "$0")"

if [ "$(cargo about --version 2>/dev/null || true)" != 'cargo-about 0.9.3' ]; then
    echo 'Install: cargo install --locked --features cli cargo-about --version 0.9.3' >&2
    exit 1
fi

assets_manifest=$(cargo metadata --locked --format-version 1 --filter-platform wasm32-unknown-unknown |
    node -e 'const { packages } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        process.stdout.write(packages.find(pkg => pkg.name === "typst-assets").manifest_path);')

notices=$(cargo about generate --locked --fail about.hbs)
printf '%s\n' "$notices" | tr -d '\r' | sed 's/[[:blank:]]*$//'
printf '\n-------------------------------------------------------------------------------\nNotices for assets from Typst\n\n'
cat "$(dirname "$assets_manifest")/NOTICE"
