FROM node:26.14.0-bookworm-slim AS dashboard
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "pnpm@$(node -p 'require("./package.json").devEngines.packageManager.version')" \
    && pnpm install --frozen-lockfile

FROM rust:1.93-bookworm AS build
WORKDIR /src
COPY typst/wasm/Cargo.* typst/wasm/
COPY typst/wasm/src typst/wasm/src
COPY server/worker.rs server/
COPY fonts/variable*.ts fonts/
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/typst/wasm/target \
    CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=32 CARGO_PROFILE_RELEASE_OPT_LEVEL=2 \
    cargo build --locked --release -j1 --manifest-path typst/wasm/Cargo.toml --example pdf-worker \
    && cp typst/wasm/target/release/examples/pdf-worker /pdf-worker

COPY --from=dashboard /usr/local/bin/node /usr/local/bin/node
COPY pnpm-lock.yaml ./
COPY server/Cargo.* server/build.rs server/highlight.mjs server/
COPY server/src server/src
RUN --mount=from=dashboard,source=/src/node_modules,target=/src/node_modules \
    --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/server/target \
    cargo build --locked --release -j2 --manifest-path server/Cargo.toml --bin pdf-server \
    && cp server/target/release/pdf-server /pdf-server

FROM debian:bookworm-slim
WORKDIR /app
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /pdf-server /pdf-worker ./
COPY fonts/SourceSans3-OFL.txt ./
ENV BIND=0.0.0.0 PORT=8080 DATABASE=/app/data/db.sqlite WORKER_PATH=/app/pdf-worker
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["/app/pdf-server"]
