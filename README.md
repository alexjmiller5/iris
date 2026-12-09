# Iris

Iris is a local-first workspace for catalogued Soma databases. The Svelte web
app runs in a browser and in the Tauri desktop launcher for macOS.

## Develop

Run `nix develop` for the pinned Bun toolchain. Install workspace dependencies,
start Vite, and open the printed URL at `/workspace`.

```sh
bun install --frozen-lockfile
bun run dev
```

Choose **Connect to a hub**, enter your Soma hub URL, and choose **Approve this
browser**. Iris keeps the connection credential in memory and stores records in
origin-scoped SQLite. Saved Soma views determine the record query. The workspace
keeps unsynced edits in SQLite and resumes sync when the connection returns.

The workspace browser smoke test uses an isolated Soma Worker fixture. Run the
dev server on port 19614 before invoking it with a Soma checkout.

```sh
bun run --cwd apps/web dev --port 19614 --strictPort
IRIS_CHROME=/path/to/chrome bun scripts/test-cutout-workspace.ts /path/to/soma
```

```sh
bun run check
bun run test
bun run build
```

The `just` recipes also run desktop checks on macOS. Building and testing the
desktop crate directly requires the macOS SDK and a current stable Rust toolchain.

```sh
cargo test --locked --manifest-path apps/desktop/Cargo.toml
nix flake check
```

## Desktop

Use `darwinModules.default` as the nix-darwin installation module and set
`programs.iris-desktop.workspaceUrl` to your hosted workspace's HTTPS address.
List the exact Cloudflare Access and sign-in origins in
`programs.iris-desktop.accessOrigins` when applicable. See
[Nix installation](docs/nix.md).

Iris opens the hosted workspace in a macOS window. Its local storage is separate
from your system browser. If the workspace uses Cloudflare Access, complete the
email code sign-in inside the Iris window. Soma enrollment approval opens in the
system browser. Compare its code with the one displayed in Iris before approving.
A replacement device enrolls through the same flow.

## Shared core

Soma owns the TypeScript implementation for validation, queries, writes, and
sync. Iris consumes the generated web artifacts in `packages/core`. To refresh
them from the matching Soma checkout, run the following commands.

```sh
bun run bundle:core /path/to/soma/soma-core/src/validate.ts
bun run check:contract
```

Regenerate the wa-sqlite JavaScript and WASM together through
`scripts/build-wa-sqlite.ts` when updating the pinned build. The browser uses
the paired files for persistent SQLite and FTS5.

## Deploy

`.env.tpl` is the CI bootstrap manifest for the Iris Worker credentials.
GitHub Actions runs the application tests and publishes `apps/web` to Cloudflare
on pushes to `main`. The desktop package builds from the Tauri crate through Nix.
