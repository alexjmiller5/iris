# Iris

Iris is a local-first Svelte workspace for catalogued Soma databases.
The project title is Iris and the slug is `iris`.

## Layout

- `apps/web` is the SvelteKit workspace served by a Cloudflare Worker.
  `/workspace` hosts the cutout workspace markup and `static/workspace-ui`
  interactions. `cutout-workspace.ts` maps them to catalogued columns and
  revisioned worker writes. Saved table action columns use the saved view
  layout and send both row and view revisions to the worker. The column type
  icons for the workspace live in `static/workspace-ui/icons.js`. Optional saved
  view icons come from Soma's `view_icons` table, keyed by `view_id` with a Tabler
  name in `icon`. Icons outside the toolbar bundle load from the pinned Tabler
  asset on demand. Table favorites use Soma's `sidebar_pins` API.
  Workspace and view preferences use the cataloged Soma `iris_preferences` table.
  The pencil beside New edits one set of Iris creation defaults per table
  in those preferences. Key overrides by source column and type. Omit inherited
  values on insert so Soma applies its own catalog defaults and date exceptions.
  Read and write them through the replica and the core write session so they
  sync and join the same undo history as record edits. Query filters belong in
  the saved view definition so the core applies them before pagination. Complete
  filter edits apply automatically through the revisioned write session.
  Deprecated filters stay in the saved definition and the editor draft so
  restoring a column restores its filters. The toolbar, editor and
  query preview omit those filters while the column is deleted.
  A multi_ref column with Soma's `ordered` flag, Note Files and Files included, reorders its chips by drag or
  Alt+arrow and writes the new id order; other lists keep a fixed order.
  The `button:copy-id` view layout entry is a Copy ID button column that uses the browser clipboard.
  Workspace tabs share one replica and keep separate navigation history in the
  current window. New tabs open through workspace search, and canceling the
  picker leaves the tab strip unchanged. The browser stores the ordered tab
  destinations per hub. Other browser key-value preferences are legacy imports.
  A dragged tab moves itself along the bar and the others slide aside (`installWorkspaceTabDrag`);
  never mark a drop with a line or a browser drag image. `scripts/test-workspace-tabs.ts` covers this.
  An open note or file is a stop in that history (`openedResource` in `resources.js`): closing it
  adds the next stop, so Back reopens it. `scripts/test-resource-columns.ts` covers this.
  Opening a table or tab never waits: `outline()` in `cutout-workspace.ts` returns its
  title, views and columns from memory, `openLocalTable` draws them with ghost rows, and
  the rows join later. The latest navigation owns the screen (`startNavigation`); check it
  after every await that can change the screen. Do not add a loading lock to tab switching.
  While Iris opens, `#workspace-startup` alone shows ghost bars and hides the workspace until
  `data-loaded` is set. `scripts/test-workspace-startup.ts` checks every frame of that.
  SQLite runs in a dedicated Worker
  through wa-sqlite and OPFSCoopSyncVFS. Keep the pinned JS/WASM pair in
  `vendor/wa-sqlite` together, including FTS5.
- Table titles come from Soma's `catalog_tables.label` (`titleOf` in `cutout-workspace.ts`); an untitled
  table shows its id in words. Never title a table from its id elsewhere.
- A SQL view cataloged with `catalog_tables.extends` (Soma's `soma table extend`)
  lends its cataloged columns to that table. The core joins them by id, so they show,
  filter and sort beside the stored columns and stay read-only. Iris has no code for it.
- Every stored table ends with read-only built-in columns: Added by, Created, Last edited and ID
  (`systemEntries` in `cutout-workspace.ts`); a SQL view has none. They need no catalog row.
  The core offers Added by (`source_ref` `added-by/v1`) only on tables that store it.
  Sort, Filter, open pages, calendars and charts always offer them (never ID as a date or axis).
  A view hides them until its definition lists one in `columns` or its saved layout shows it.
  A day filter on a `datetime` column covers that whole local day (`wholeDays`); the saved
  filter keeps the plain date.
- `#iris-workspace-main` scrolls a table both ways, so the column header and one column (the title,
  else the first) stick to it; other layouts scroll sideways inside `#database`. The pinned column
  scrolls away when it would cover over 60% of the pane. `scripts/test-pinned-headers.ts` covers this.
- A chart is a saved view layout beside table, calendar, gallery and board. Its
  presentation holds every setting: axis, date bucket, measure, series, bars, area or
  line, date range, hidden values and the percent, running total, average and hidden
  amounts toggles. A level (`closing`, `open`) is a running total already: its switch is on
  unless `runningTotal` is `false`, which draws the change per bucket. A switch that cannot
  apply stays in place, disabled, with its reason under its name. A toolbar button that cannot
  apply is `aria-disabled` with its reason as `title`, so a tap shows it; a greyed new-view
  choice names the column it needs. The view's own `timeZone` and `dayStartMinutes` decide which day a
  timed value falls on. Each change in Chart options (`static/workspace-ui/charts.js`)
  draws at once and saves to the view. The view reads all its rows in one query,
  `chart-rows.ts` aggregates them, and `chart-view.ts` draws with Chart.js using the
  `--chart-N` tokens in `static/workspace-ui/style.css`. A color belongs to a value
  of the whole view, so narrowing the range never repaints it.
  A date, a label or a number can be the axis. On a phone a chart never scrolls sideways:
  a finger drawn across it lists each bucket below, and new rows redraw the same canvas so
  the drag goes on. `scripts/test-chart-view.ts` covers charts in a browser.
- A timeline chart (`chartKind` `timeline`) draws each row from its `xColumn` to its `endColumn`,
  one column per day with midnight on top. A value column whose name ends in `minutes` reads as
  hours and minutes.
- A chart of a windowed table draws what the hub added up: `chart-totals.ts` asks
  `/v1/rows/totals` for one row per axis value and series, and `hub-views.ts` keeps the answer on
  this device for offline use. A timeline asks only for the rows of its date range.
- Chart colors and icons of known values are rows of an optional `chart_values` table (`title`,
  `color` as `#rrggbb`, `icon` as an https URL). Other values take a palette color.
- A table view can group its rows (`presentation.grouping`, up to three levels). The core's
  `groupedRows` does all the grouping and totals, so they cover every matching row on the device;
  a windowed table's totals cover its downloaded rows. `grouped-rows.ts` reads the groups and the
  rows of the open ones as one flat list of items, and `static/workspace-ui/grouping.js` draws them
  and owns the Group menu. Search joins the query instead of filtering loaded rows.
  `saveViewGrouping` runs every level first, so SQL that fails is never saved. A saved grouping that
  stops running shows the rows ungrouped with the reason. Open groups live in this device's
  localStorage. `scripts/test-grouped-table.ts` covers this in a browser.
- A form in the workspace needs its submit handled on the form or in the capture phase: the
  SvelteKit router takes any submit that reaches the page's container.
- A calendar also reads all its rows in one query, so every month it can show is complete.
  Its saved `columns` decide what an entry says: the first select gives the color and the key,
  and references add the linked title. `scripts/test-calendar-view.ts` covers this in a browser.
- A SQL view that reads a windowed or skipped table cannot be computed here. While such a view is
  open, `refreshHubView` in `cutout-workspace.ts` fetches its rows from the hub's
  `/v1/views/snapshot` (20,000 rows at most) and `hub-views.ts` keeps them on this device, where
  every query of that view reads them in place of the view, offline too.
- `viewSources` in `database.worker.ts` prepares every SQL view and `view-sources.ts` keeps the tables
  the view names itself. The interface marks views with the `table-shortcut` icon, also in
  the sidebar, and the link button beside a title opens what a table reads and what reads it.
  `scripts/test-read-only-indicators.ts` covers this in a browser.
- Chart markers are rows of an optional `chart_markers` table (`title`, `starts_on`,
  `ends_on`, `color`, `topics`), read like `view_icons` when the workspace has it. A
  chart names the topics it shows; markers are edited as ordinary rows.
- Filter groups keep the shape they were built in, up to three deep
  (`savedFilterDraft`); the core compiles the same tree.
- Tables over the download limit sync as a recent-row window (`windowRows`
  in `cutout-sync.ts`: 5,000 on phones, 20,000 on Macs). The heading shows
  "N local of M"; each table query merges matching hub rows once through
  `fetchWindowRows` (`window-merge.ts` widens the view query, never narrows it),
  and "More from hub" fetches the next page. Search adds display-column hub
  matches, deep links fetch the one row, and an unreachable hub shows a banner.
- Approving a device closes the connection window at once; the first download runs
  through the background sync loop. The worker reports each finished table as a
  change, so tables appear and open for edits as they arrive. After the first download,
  changed titles and columns also show before the other tables sync. `focus` tells the
  worker which table is on screen: rounds pull it first, then the pinned tables.
  After its first download, any table over the download limit syncs only while it,
  or a view that reads it, is open. Ghost rows stand in for rows on their way, and
  the sync indicator stays on "Up to date" while a round only asks for changes.
- A record shows the rows of each link table (catalog `kind` `link`, ends
  in `catalog_tables.ends`) that point at it, below its columns: the far
  end as a chip and the link's own fields. The pencil opens the link row as a
  linked page, where those fields are edited.
- Homescreen install: `apps/web/static` holds the manifest and PNG icons
  rendered from `assets/icon.svg` with `sips`. iOS fetches them cookie-less,
  so the `iris - public assets` Access app bypasses them
  (`scripts/cf-access.py --pwa`).
- `apps/desktop` is the Tauri launcher for that hosted workspace. Keep the
  workspace and Access identity origins configurable. External links open in
  the system browser. The hosted document has no Tauri commands or remote
  capabilities. Its WebKit storage is scoped independently of the browser.
- `packages/core` contains generated TypeScript declarations, contract, and JS
  artifacts. Soma owns the implementation. Regenerate with
  `bun run bundle:core /path/to/soma/soma-core/src/validate.ts`, then use
  `bun run check:contract` to verify the generated TypeScript and client hash.
- `vendor/soma` contains a pinned upstream read-only table pull helper.
- `nix/desktop.nix` packages Tauri as `Iris.app`.
  `darwinModules.default` installs it with `programs.iris-desktop`.

## Data integrity

Note Files create Markdown documents on the current row. Use row references
to connect records. Keep existing document references readable and editable.
Files use typed references to cataloged `files` records. Binary bytes go through
the enrolled Soma file service under `iris-files/`. Keep them outside SQLite and
require a matching upload receipt before recording a file link. Unlinking
preserves the referenced item.

Route reads and writes through the shared core. The SQL adapter read path
accepts exactly one read-only statement. Keep trusted schema replay separate.
Send the opened record's revision for edits, keep drafts separate from storage,
and preserve newer typing when reconciling receipts. Derive access and table
authority from the enrolled workspace and catalog. Persisted views and pins use
the canonical synced rows. Only app-owned sample setup can install packaged
schema locally. Enrolled replicas receive logged schema through sync.

Keep active hub credentials in memory and scoped to the authorized endpoint
and workspace. The Iris-owned `IrisSession` Durable Object stores an encrypted
device credential for 30 days. Only the Secure, HttpOnly browser cookie can
decrypt it. The same-origin session route never calls the hub. The browser
checks the replica binding and validates the restored hub session before syncing.
Reconnecting validates the new connection before replacing a known one. Profiles, sync journals, caches and retained files retain their identity
bindings across reopen and migration. Preserve raw Markdown, opaque IDs,
unknown fields and existing local edits. Keep HTML inert and require explicit
actions for external navigation and file downloads.

The web build caches its public workspace shell and matching assets with a
versioned service worker. It never caches session API responses or replica
data. An enrolled browser can reopen and edit downloaded rows offline after
that cache finishes installing. The SQLite worker serializes local operations.
One sync lock owns a replica round across tabs, and the database dispatch lock
yields only while awaiting a complete hub response between transactions.
Record editors display local field-specific sync issues from the replica.

Keep OPFS locks, workspace replacement, cache leases and durable journal
ownership intact across tabs. A read-only cache has its own database and
commits rows, tombstones, and cursor in one transaction after validating the
binding and projection. Do not use personal workspace rows in source or tests.
UI fixtures must use explicitly owned disposable origins.

## Verification and deployment

Run `bun run check`, `bun run test`, and `bun run build` for web changes.
`scripts/test-instant-tabs.ts` and `scripts/test-workspace-tabs.ts` cover navigation.
Check the desktop with `cargo test --locked --manifest-path apps/desktop/Cargo.toml`
and `nix flake check` on macOS. The navigation scripts, `scripts/test-background-download.ts` and
`scripts/test-persistent-session.ts` take a Soma checkout and drive a built app served by
`wrangler dev --local-protocol https --port 19621` (`IRIS_CHROME` names the browser). The Nix check validates module configuration and
a built app bundle. CI verifies web and desktop separately and deploys the web
Worker on pushes to main. Always build with `bun run build`: it removes the SvelteKit
adapter's `.wrangler/deploy/config.json`, which would make wrangler deploy the
adapter's bare Worker without `worker.js` and its Durable Object. Keep the adapter
on 9, since 10 replaces `wrangler.jsonc` with `cloudflare.config.ts`. `.env.tpl` holds bootstrap references for the Iris CI
Cloudflare credentials.

## Cloudflare provisioning

`scripts/provision.py` mints the `iris-deploy` account token with Individual Workers Editor on `iris`.
