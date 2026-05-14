FROM rust:1-bookworm

RUN cargo install wasm-pack

WORKDIR /app
COPY wasm /app/wasm

CMD ["wasm-pack", "build", "/app/wasm", "--target", "web", "--out-dir", "/app/frontend/lib/wasm-pkg"]
