# Iris

Iris is a local-first workspace for catalogued Soma databases. The Svelte web
app runs in a browser and in the Tauri desktop launcher for macOS.

## Synced workspace preferences

For a Soma hub that does not yet have the Iris preference table, run these
commands from an enrolled Soma CLI, then sync. The workspace uses this table
for view order, column order and visibility, appearance, and layout preferences.
Iris keeps those settings available offline through the local Soma replica.

```sh
soma table create iris_preferences 'key:text!' 'scope:text!' 'value:json!' \
  --description 'key=Stable Iris preference key.' \
  --description 'scope=Workspace or table scope for the preference.' \
  --description 'value=JSON preference value.'
soma table set iris_preferences --kind table --display key \
  --description 'Workspace and saved view preferences for Iris.'
soma sql "CREATE UNIQUE INDEX iris_preferences_key ON iris_preferences(key)"
soma sync
```

## Develop

Run `nix develop` for the pinned Bun toolchain. Install workspace dependencies,
start Vite, and open the printed URL at `/workspace`.

```sh
bun install --frozen-lockfile
bun run dev
```

Open the sync icon in the workspace toolbar and choose **Connect to a hub**.
Enter your Soma hub URL, then choose **Approve this browser**. On the hosted site, approval is remembered for 30 days in the same
browser. Iris keeps the encrypted device credential in its own session store
and loads it into memory when you reopen the page. Use **Sign out of Soma**
in the connection dialog to end the remembered sign-in. Iris keeps local
records and queued edits in SQLite and resumes sync when connected.
The sync icon reflects the current state. Open it for details about queued
changes, offline edits, or a sync issue, and for connection settings.

Right-click a view tab and choose **Make default view** to open the table on that
view. Without one, a table opens on its first tab.

Right-click a view tab or a column and choose **Property visibility** to show or
hide that view's properties. Drag a six-dot
handle to rearrange the list, or focus it and use Up or Down. Escape cancels
a drag. The table updates on drop and keeps the order of hidden properties.

Use the pencil beside **New** to change new page defaults for every view of a
writable table. Search includes hidden properties. Choose a value or type and
press Enter. **Empty** clears an optional field for new pages. **Use Soma default**
restores inheritance. Both New and the inline New page row use these settings.
Overrides sync through Soma's Iris preferences and leave existing rows and
other clients' creation rules unchanged.

The workspace browser smoke test uses an isolated Soma Worker fixture. Run the
dev server on port 19614 before invoking it with a Soma checkout.

```sh
bun run --cwd apps/web dev --port 19614 --strictPort
IRIS_CHROME=/path/to/chrome bun scripts/test-cutout-workspace.ts /path/to/soma
IRIS_TEST_PAGE_DEFAULTS=1 IRIS_CHROME=/path/to/chrome bun scripts/test-cutout-workspace.ts /path/to/soma
```

```sh
bun run check
bun run test
bun run build
```

To test remembered sign-in against the local Durable Object, build first, then
start Wrangler from `apps/web` and run the fixture from the repo root.

```sh
cd apps/web && bunx wrangler dev --local --local-protocol https --port 19621
```

```sh
IRIS_CHROME=/path/to/chrome bun scripts/test-persistent-session.ts /path/to/soma
IRIS_CHROME=/path/to/chrome bun scripts/test-offline-access.ts
```

The `just` recipes also run desktop checks on macOS. Building and testing the
desktop crate directly requires the macOS SDK and a current stable Rust toolchain.

```sh
cargo test --locked --manifest-path apps/desktop/Cargo.toml
nix flake check
```

## Reference properties

A column that points at rows in another table shows each target as a box with
its title. Click a box to open that page over the current table, in the
table's own page layout. The button at the top of the opened page goes to the
table it belongs to. Click elsewhere in the cell to change the reference.
**Unavailable** marks a target that is missing or in the trash.

```sh
bun run --cwd apps/web dev --port 19640 --strictPort
IRIS_CHROME=/path/to/chrome bun scripts/test-reference-columns.ts /path/to/soma
```

## Document and file properties

**Note Files** links independently editable Markdown documents. **Files** links
retained binary uploads. Each cell can reference several items, and an item can
be linked from more than one record. Removing a link leaves the underlying item
available for other records.

An operator can enable the properties on a Soma workspace through its catalog.
Register live tables with these columns and use `title` as the display column:

| Table | Catalog properties |
| --- | --- |
| `documents` | `title:text!`, `body:markdown`, `draft_key:text` |
| `files` | `title:text!`, `file_key:text!`, `size:int!` |

Sync the schema, then use **Add property** on any writable parent table. Iris
creates a typed `multi_ref` property targeting the matching table. Adding a
property requires catalog write access. Creating or linking items requires
write access to the corresponding records.

For binary uploads and downloads, the enrolled Soma connection also needs the
prefix grants `files:read:iris-files/` and `files:write:iris-files/`.
The file service holds the bytes. The synced file row holds the name, key and
size. Files have a 25 MB limit and downloads use an attachment.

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
