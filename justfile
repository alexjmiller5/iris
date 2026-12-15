set shell := ["bash", "-euc"]

dev:
    bun run dev

test:
    uv run --with httpx python -m unittest scripts/test_cf_access.py
    bun run test
    cargo test --locked --manifest-path apps/desktop/Cargo.toml

check:
    bun run check
    bun run --cwd apps/web lint
    cargo fmt --check --manifest-path apps/desktop/Cargo.toml

build:
    bun run build
    cargo build --locked --manifest-path apps/desktop/Cargo.toml

fmt:
    bun run --cwd apps/web fmt
    cargo fmt --manifest-path apps/desktop/Cargo.toml
