# Iris

Local-first web and native Apple clients for catalogued Soma databases.
Title: Iris; slug: iris; Apple product: Iris. No PWA or analytics.

Preferred table views are synced IDs through canonical `getViewDefault`/`setViewDefault`.
Native row refreshes adopt the current saved-view definition and action revision
together when the displayed view has no local changes or pending writes.
Refreshing only the saved-view picker retains the displayed revision.
Plain table and record links open the table through canonical `ensureDefaultView`
(the table's default saved view, created when it has none, with no Undo receipt);
explicit view links win. Unavailable preferences keep their notice without rewriting
stored views. Preference changes use displayed revisions, the ordinary writer and
Undo. Links carry only table, view and record IDs, never view settings. Local/demo
setup uses the canonical `view-defaults/v1` manifest; replicas require operator-provisioned
schema and permitted sync scope. View names and personal lifecycle filters are runtime data.

Related-record defaults select a separate saved-view ID through canonical
`getRelatedViewDefault`/`setRelatedViewDefault`. Incoming links apply its filters
and sorting before pagination, retain full live records, and show invalid-pointer
fallback. Hosts supply the selected definition's calendar policy and saved revision.
Local/demo setup uses `related-view-defaults/v1`; replicas receive its logged
schema from the operator. Ordinary table defaults are unaffected.

## Layout and contracts

- `apps/web`: Svelte 5/SvelteKit, Tailwind 4, Cloudflare Worker static assets.
  SQLite runs through wa-sqlite/OPFSCoopSyncVFS in a dedicated Worker. The pinned
  FTS5-enabled JS/WASM pair is in `vendor/wa-sqlite`; regenerate through its Nix
  package and `scripts/build-wa-sqlite.ts`, preserving the matching API/VFS pin.
- Scoped read-only browser caches use a separate OPFS database and exclusive
  per-workspace Web Lock. The Worker only accepts read-only cache operations
  on that database. A refresh validates the enrolled profile and projection,
  then applies rows, tombstones and the cursor in one SQLite transaction.
  Offline reads use the shared view compiler. Forgetting the cache holds its
  lease until the database and sidecars are removed. Credentials stay in
  memory and are never part of the cache manifest. The dependency-free Soma
  table-pull helper in `vendor/soma` is pinned to upstream revision
  `f66ab925504485ac0d9376a7762b3e17eca8f9e1`.
- `apps/desktop`: Tauri shell for the hosted Iris workspace. The Nix module
  accepts the workspace and its exact Access identity origins. Links to other origins open in
  the system browser. The hosted UI has no Tauri commands or remote capabilities.
  Its WebKit storage is separate from the user's web browser.
- `apps/ios`, `apps/macos`: XcodeGen SwiftUI targets consuming IrisKit.
- `packages/IrisKit/Sources/IrisExtensionSupport`: portable generated DTOs, shared
  calendar policy and bounded read-only SQLite extension reader. No JavaScriptCore,
  network, credentials or database writer. IrisKit reexports the portable types;
  `bundle-core.ts` generates their single canonical Swift source there.
- `packages/IrisKit/Sources/IrisWidgetSupport`: App Intents widget configuration queries
  over authorized publications, depending only on IrisExtensionSupport. Calendar
  choices require tagged calendar bindings from the canonical core plan.
  The iOS WidgetKit extension embeds table-title, Today, bounded-count and Quick Add
  widgets; accessories expose only generic labels/counts. App, widget and share
  targets use the configured `IRIS_WIDGET_APP_GROUP`; signed distribution requires
  explicit matching profiles. App Shortcuts are declared in the iOS app target
  (a package-declared provider is not discovered).
- Quick Add, the share extension and Shortcuts stage one protected `quick-add.json`
  handoff in the App Group; captured text never enters a URL. The host installs a
  recoverable editor journal before consuming it and records the UUID in bounded
  `quick-add-receipts.json`, so retried or late deliveries never open a second draft.
  The share extension (IrisExtensionSupport only) puts one URL or text into a
  Quick Add source's display column; presenting a non-empty capture creates its row.
- NativeIntegrationSettings holds per-workspace identities only: Spotlight tables,
  the Shortcuts lookup table (default none), the daily-section widget source and the
  due-time alert views. It needs only a saved workspace's private identity, never a
  widget library (the Mac has none): `prepareIntegrations` creates it on first use.
  Spotlight indexes display titles of enabled tables in a protected Core Spotlight
  index; item IDs are `iris://open/v1` links handled by the pending-link banner.
  Disabling a table or forgetting the connection deletes its domains. Look Up and
  Open Today run in the app through NativeIntentInbox. The iOS sidebar's daily
  section reads the Today widget's own publication through NativeWidgetSettings,
  so both rebind the same calendar slots at the configured day boundary.
- Widget source opt-ins are durable private host preferences, separate from
  regenerable App Group publications. NativeWidgetSettings publishes paired list
  and count plans from the opened database; the library scopes them by workspace
  and physical replica identity. Explicit access removal or database replacement
  revokes the old publication; ordinary close retains its offline copy. A failed
  refresh labels previous data stale. Unreadable preferences and link identity
  files stay intact and must not block ordinary workspace use.
- `packages/IrisKit`: serialized JavaScriptCore facade, GRDB adapter, native
  workspace, URLSession transport, Keychain storage and bundled graph island.
  `NativeWorkspace`, its JSContext, SQLite bridge, file gate and diagnostics live on
  `IrisCoreActor`: one dedicated thread with a run loop, shared by every open workspace.
  `NativeWorkspace(path:)` creates its JSContext there, so JavaScriptCore's heap timers
  (garbage collection) fire on that thread, never on the main thread waiting for the JSC
  lock a request holds. The main actor holds UI state only and awaits core requests,
  whose results are decoded off it; calling bridge code from another actor trips Swift's
  isolation check. Progress callbacks hop to the main actor and are ignored once their
  action ended. Catalog comparison short-circuits on shared storage, since navigation
  reinstalls the core's cached catalog. `MainActorStallTests` keeps a megabyte catalog
  read, a 10,000-row table open and a search index catch-up under one frame (16 ms) of
  main-actor stall.
- `packages/core`: generated TypeScript declarations and JS artifacts. Core
  implementation belongs to soma. Regenerate with
  `bun run bundle:core <path-to-soma-core/src/validate.ts>`. Never patch generated
  files. Native and browser full-core headers identify the same source SHA-256.
- `packages/core/contract`: vendored canonical schema and deterministic generator
  from soma. `bun run check:contract` verifies TS/Swift output and the client
  bundle hash without writes. Change the schema in soma and regenerate the
  bundle; never hand-edit DTOs. Swift `CoreRequests` and TS operation pairs share
  these shapes. Native and Worker boundaries reject a local contract hash mismatch.
- Sidebar table pins use core's ordinary synced `sidebar_pins` rows. NativePinsModel
  and the web SidebarPins controller retain only acknowledged display state;
  never add localStorage/UserDefaults pin authority. Pin controls use selected
  revisions and existing guarded navigation. App-owned sample/local databases
  may install the packaged manifest; enrolled replicas receive logged schema
  through sync. Web refreshes pins on visibility return, not dialog focus.
  Each pinned row has a three-bar drag handle: web IconMenu2 with pointer drag and
  Alt+ArrowUp/Down, announced in a polite live region; native `line.3.horizontal`
  with its own DragGesture, plus Move up/down accessibility actions. A dragged pin
  lands after every other row whose centre it passed (web `dropIndex`). Native List
  `.onMove` is not used: on iPhone it needs edit mode, and a SwiftUI List row's
  context menu covers the whole cell, so a long press on the handle would open the
  menu. `reorder(id, to)` chains core's one-step `moveTablePin`, each step against
  the previous acknowledged revisions. Unpin lives only in the row's context menu:
  long press, right-click, and on web the Menu key or Shift+F10. Web pin controls
  use `aria-disabled` while pins reload, so a background refresh never drops focus
  or closes the menu.
- `scripts/native-core.ts`: native adapter over the generated shared core.
  It must not become a second validator, view compiler or sync implementation.
- `apps/web/vite.graph.config.ts`: self-contained native graph HTML built from
  the same SchemaGraph component. No external assets or network access.
- `apps/web/vite.editor.config.ts`: self-contained Markdown editor island using
  the same Milkdown component as the web client. `irisEditor.setDocument` accepts
  a draft ID, source, label and read-only state; `getDocument` returns the live
  snapshot. Native hosts reject stale IDs and collect all live snapshots before record actions.
  Keep Markdown as storage, preserve untouched source, and render imported HTML
  inert. The island has no network, SQL or credential access; its only data
  requests are `core` bridge messages for read-only `catalog`, `search`,
  `listViews`, `mentionLabels` and `viewEmbed`, which hosts allowlist.
- Mentions and view embeds are plain Markdown links (`iris-link.ts`, the
  `iris_link` atom node): `[label](iris://table/<t>/row/<id>)` and
  `[name](iris://table/<t>/view/<id>)`, built and parsed only by core
  `irisHref`/`parseIrisHref`. The stored label is never rewritten; labels and
  embed rows come from core at render time, and missing targets show the stored
  text marked unavailable. The slash menu filters blocks as you type and adds
  Mention, one `/<singular table id>` per table with a display property and
  Embed view (`editor-links.ts`). Taps open through `resolveSourceLink`, which
  returns `view` for embeds. Record pages show "Linked from" (core `mentionedBy`)
  beside "Referenced by", never merged into it.
- Retained `/v1/files/<opaque-key>` image references use the enrolled host
  transport. Web uses managed blob URLs; native passes bytes over the document
  bridge and owns temporary Quick Look files. Both refuse redirects. Image
  previews accept at most 8 MiB and produce a static PNG with a maximum edge of
  1024 pixels; original attachment downloads allow 128 MiB. Reject oversized
  image metadata before decoding. Browser decoder allocation remains platform-owned.
  External images stay inert. File viewing never rewrites Markdown.
  Source links resolve through core `resolveSourceLink` and whole-record import
  provenance, then ordinary fresh-row navigation. Text fields containing explicit
  `table/id` identities offer Open record through the same guarded resolver;
  unavailable targets preserve the field and never become external navigation. Unmapped URLs retain an explicit
  original-link action. Cancel or close disposes requests and file resources.
- Offline attachment bytes live in private app/OPFS files, never database blobs.
  Stage/hash all bytes before publishing a canonical `/v1/files/attachments/<id>`
  reference into the ordinary draft. Native directory rename and web atomic manifest
  publication keep unfinished copies private. Existing enrolled file PUT is
  create-only; uncertain replies require actual authenticated GET byte verification.
  Failures retain bytes and expose retry after reconnect. Workspace replacement
  stops upload admission and stale draft callbacks. Catalog type `file` uses these
  controls and the existing retained-file readers; no implicit save or schema edit.
- `scripts`: build and fixture test operations. No credentials or data exports.

Loaded-row export shares the TypeScript serializer in `apps/web/src/lib/export`
with the offline native `record-export.js` resource (`bun run bundle:export`).
Native serialization runs in a dedicated JavaScriptCore context off MainActor.
`WorkspaceModel.captureLoadedRowsForExport(at:)` synchronously copies committed
loaded rows after successful reads for the current workspace, exact query and
catalog. Capture never flushes drafts or reads the database again. Preserve exact
supported values, IDs and raw Markdown; loaded coverage and freshness stay unknown.
Keep retryable paging-prefix validity separate from the latest successful export
request stamp; full refreshes invalidate the prefix before awaiting work. Native
workspace menus open the system destination picker, with CSV metadata saved
separately from the same capture. Exports contain no attachment bytes and provide
no restore operation.

Backup, export and restore (Settings > Backup on native, the sidebar Backup dialog on
web) call core's `exportReplica`, `previewRestore`, `restoreReplica`, `hubBackups` and
`createHubBackup` (soma `docs/backups.md`). Hosts own files only: web keeps them
in OPFS `backups/<staged|recovery|exports>/` behind the worker's `BackupFiles`
adapter; native passes file paths to `__irisDump*` bridge functions backed by
`DumpFiles.swift` (gzip inflate with CRC/length check, whole UTF-8 chunks, writes
published on close). Download replica copies the OPFS file while the worker's
connection is closed, or GRDB's backup of the native file; the sample is in memory
on native and has no file. Hub backups download through the enrolled transport
and are checked against the listed size and SHA-256. Restore needs the typed word
`replace`, no open edits and no pending local writes; core writes a recovery copy
first and the newest three are kept as Undo. A CLI-owned shared file shows its
path and `soma export` instead. Progress folds into the sync pill.
`scripts/test-backup.ts` drives the web flow against the real hub Worker; with
`--serve` it is the synthetic hub for the iOS `BackupUITests`. The Mac `BackupUITests`
run on the CI clean runner over `scripts/backup-fixtures.py` files (the Backup view
sits inside the Hub connection sheet, so wait on a panel's `OKButton`, not on sheets).

Web row checkboxes select exact IDs on the loaded page. Bulk property changes and
soft-deletes use fresh full rows and revision-checked shared writes, one row at a
time. Preserve separate succeeded/failed/unattempted receipts; cancellation stops
new work but cannot revoke a committed receipt. Do not flush active drafts or
describe this as atomic/whole-batch undo. Workspace/query/catalog changes stop
admission, while the batch's own row-refresh broadcasts retain its frozen IDs.
Selected exports reuse the loaded-row serializer and its coverage metadata.
Native Mac grid checkboxes hold exact loaded-row IDs per window, workspace generation
and table. Sorting preserves selection; filtering removes departed IDs. The pinned
checkbox column is UI state, never catalog layout. Right-clicking a selected row
preserves the selected group; another row becomes the sole context target.
The existing workspace menu's loaded-row sheet starts with the grid selection and
returns changes only while its workspace/query/catalog capture remains current.
Freeze the displayed capture before presentation; selected exports retain it.
The editor can copy a saved row ID; the selection sheet copies exact IDs in loaded
row order, deduplicated by UTF-8 bytes and separated by newlines. Empty or stale
selections cannot copy. These actions use the existing native clipboard button.
BulkRecordModel checks exact UTF-8 identities and revisions, and ordinary model
saves own reconciliation and sync scheduling. Keep cancellation separate from an
admitted write's receipt; closing the sheet stops only remaining work. Do not
invalidate its query/catalog guard on the batch's own successful row refresh.

Native record actions can explicitly open a saved row as a Page Archiver attempt.
The viewer validates canonical metadata without table-name inference, keeps the
selected historical attempt immutable, and uses the current enrolled host's file
reader. Verify declared size, MIME and SHA-256 before preview or save. PNG is the
default bounded preview; partial warnings and unsupported original URL text remain
visible. Preview refusal does not invalidate the retained capture. Save PNG/HTML
uses the system destination picker with exact original bytes, cancel and retry;
opening the viewer never flushes an editor draft. Workspace changes cancel its
requests. Archived HTML uses a separate nonpersistent WKWebView, an opaque sandboxed
child document, restrictive CSP, a content rule list and navigation denial. Native
context gestures are intercepted before WebKit's internal content view can offer
external actions. Saving HTML never automatically opens it.

The web saved-row action mounts PageCaptureViewer with an immutable explicit row
and the existing enrolled file resolver. Each action reauthorizes and verifies MIME,
bytes and SHA before use. HTML is previewed only in an empty-sandbox iframe with an
early restrictive CSP; inert template parsing removes navigation surfaces before
mounting. Never grant same-origin/scripts, rebase links or forward credentials into
the archive. Closing or replacing the host invalidates all outstanding work.

The supported service dependency is the soma hub API with independently
minted client credentials. Never bind its D1/R2 or borrow infrastructure tokens.
Iris owns its Worker, Access application, vault and deployment credentials
when provisioned. `.env.tpl` is the operator/CI bootstrap manifest; its values
never enter the browser bundle. Workers Scripts Write is account-scoped in
Cloudflare; `scripts/provision.py` mints Iris's own token during bootstrap.
Pushes to main deploy the web Worker through `.github/workflows/deploy.yml` once
bootstrap has set `OP_SERVICE_ACCOUNT_TOKEN` (until then the job skips with a
notice). The web Worker uses its existing Cloudflare Access-protected workers.dev origin. Preview URLs remain disabled. Browser devices enroll directly with the Soma hub through owner approval; the Worker holds no Soma credential. The public repository is `alexjmiller5/iris`.

Apple validation uses `macos-latest`; signing workflows use standard
`macos-26-intel` hosted runners. Legacy Mac distribution is disabled in `.github/workflows/release-macos.yml`,
and its cask is disabled. The retained release workflow stamps a stable tag version, builds both
Apple Silicon and Intel, exports with the existing Developer ID certificate and
an app-owned distribution profile, notarizes, staples, checks Gatekeeper and
publishes the archive before updating the configured Homebrew tap. Xcode resolves
the private App ID from that profile; no shared Keychain groups are requested.
Before publication, both signed architectures must match the profile and selected
certificate, and a separate signed probe using the production HubCredentialStore
must pass Data Protection Keychain create/read/update/delete with a unique
synthetic service. Never replace this gate with signature validity alone.
The tap is a separate job so its failure never requires republishing an asset.
It only advances stable versions; identical version/hash retries are no-ops,
while conflicting hashes or unsupported version/checksum formats fail closed.
The documented Apple Signing vault exception supplies shared signing/notary
material and the tap credential to the project CI service account. This grants
CI read access to that shared vault; it is not app runtime or consumer auth.
`HOMEBREW_TAP_REPOSITORY` and `MACOS_PROVISIONING_PROFILE_ID` are repository
variables, not client preferences. The latter is the stable App Store Connect
API ID of Iris's MAC_APP_DIRECT profile. Release CI only downloads it;
profile creation/renewal is an operator action using the existing signing
certificate. Never expand cloud-signing permissions or mint replacement
certificates to compensate for a missing profile.
Ordinary changes never bump a version or push a release tag.
`MARKETING_VERSION` in both `project.yml` files is the one shipped version: every
bundle plist names `$(MARKETING_VERSION)` (XcodeGen otherwise writes a literal
1.0), iOS Ad Hoc builds report it, and the Mac release overrides it with the tag.
A release commit sets it to the tag's version on both platforms.

iOS Ad Hoc distribution uses the manual `build-ios.yml` workflow with existing
Apple Signing distribution material and the project CI service account. It downloads
one explicit `IOS_APP_ADHOC` profile per target with the existing App Store Connect
key: repository variables `IOS_PROVISIONING_PROFILE_ID` (app),
`IOS_WIDGETS_PROVISIONING_PROFILE_ID` and `IOS_SHARE_PROVISIONING_PROFILE_ID`.
`scripts/sign-ios.py` maps each profile to its target by exact App ID, requires one
team, device, shared certificate and the App Group set declared by every target's
entitlements file, and checks that each declared entitlement (production APNs on the
app, `IRIS_WIDGET_APP_GROUP` everywhere) is granted and survives export. project.yml
names the profile settings `IOS_PROFILE` and `IOS_<BUNDLE SUFFIX>_PROFILE`. It also
checks the intended `IOS_DEVICE_ID` project ENV field, signs using a temporary runner
keychain, verifies app and extension versions match, and uploads only age-encrypted
output with one-day retention. The required `artifact_recipient` dispatch input is
a public age recipient; its temporary private identity stays with the operator.
App Group assignment to App IDs is a developer-portal step; profiles are minted
afterwards with the existing distribution certificate. The universal app App ID is
shared with the Mac Developer ID profile, so a capability change requires replacing
`MACOS_PROVISIONING_PROFILE_ID` as well.
An IPA embeds a profile containing enrolled device IDs, so plaintext IPA artifacts
are forbidden on this public repository. Each workflow run stamps and verifies
the exported build number as run.attempt after project generation. OTA uses the
machine's shared install page (`scripts/ota-install.py`, from the ios-app
template, `just ota <ipa>`): a newer build replaces the app's entry; manifest
and IPA URLs have no query strings and entries expire after 48 hours; the status sheet reads the installed app's version from
Bundle.main. Installation and OTA remain separate.

The web grid labels a page's reference cells with one core `mentionLabels` read per
200 targets (`reference-labels.ts`); missing and trashed targets show the stored id.
Shared core owns local FTS5 indexing and search. Web table search and Cmd+K use
literal word prefixes combined with AND; user input never becomes raw MATCH syntax.
Index queues survive external edits and reopen. Only core's bounded
`searchIndexStep` builds the index, never a search or backlink request: the web
database worker queues a step right behind open and every data-changing request (a
sync only when it moved data), then catch-up steps (50 ms) one task apart so
requests run between them; `WorkspaceModel.scheduleSearchIndex` does the same
natively after open, sync rounds that moved data, local commits and observed
shared-file changes, as passive 25 ms requests that foreground reads pass. Open indexes a workspace with at most 1,000 records left before
returning (the sample, small local files); while more are left, a step waits for 150
ms without foreground requests (at most a second), so a table open never queues
behind one. The shared-file observer ignores version changes while that loop runs.
Until a step reports `done`, the sync pill reads "Indexing search…" (below sync,
connection and error states), Quick Find and Cmd+K note how many records are left,
and Linked from shows "(indexing)"; catching up refreshes backlinks and searched
rows once. Provenance and size-rule tables stay unindexed unless this device opts
them in: core `searchTables` lists every indexable table (indexed, default exclusion,
choice, records, estimated text) and `setSearchTable` stores one choice (a switch
back to the default clears it). Web shows them in the sidebar's Search index dialog
and the worker queues a step after a change; native shows a Search section in
Widgets and Search (iOS) and Hub connection > Search index (Mac), and
`WorkspaceModel.setSearchTable` schedules the loop. Hosts never write `_core_state`.
Index-only schema changes (a query index the operator adds with `soma sql`) re-index
nothing. No client scan fallback or parallel search implementation. Cross-table results carry table/id identities; opening one must
re-read it, respect unsaved drafts and ignore a cancelled dialog. Search covers
locally replicated rows and identifies skipped-table incompleteness.
The web command palette also lists tables and saved views. Read saved views once
per opening through the core, preserve selection by kind/table/id as entries
arrive, and re-resolve destinations before navigating. Closing cancels late replies.
A table or record open that began before the palette opened leaves it open when it lands.
Selected relation actions share the guarded full-row opening path. Navigation
stays separate from editing/removal permissions, and skipped tables may still
contain navigable local rows. Preserve the source editor on unavailable targets
or canceled discard; stale lookup successes and errors must not change context.
Editable ref/multi_ref pickers offer Create "<text>" when the trimmed search has
no exact loaded name. Targets must be writable with a non-derived display property
(`reference-create.ts`, `ReferenceCreator`). Creation uses the ordinary writer:
untouched catalog defaults are omitted for core, required fields without defaults
open a target-table editor first (dialog on web, sheet on native) and Cancel writes
nothing. Only the receipt's exact id enters the source draft (multi_ref appends),
which then saves itself like any reference choice. Writes are local, sync later and
join Undo: the first Undo reverts the source's choice, the next the created record.

Recents store at most eight table/view/row identity tuples per workspace, each with
a display snapshot (label, web context line, trash mark, unavailable reason) in
format version 2 (web localStorage `iris:recents:*`, native `recents/<scope>.json`);
version 1 tuple-only history still reads, as unresolved entries. Identity is only
the tuple: the snapshot is a display cache, never used to navigate. The host writes
it when it records a visit (the title, view or table it shows at that moment), so
stored entries paint in the sidebar's first frame on launch or workspace open with
no raw id or placeholder. Labels then refresh from current local data in the background
and the list updates, and the snapshot is stored again, only when one changed
(rename, trash, unavailable). An entry never resolved on this device shows a placeholder
pill until it is. A plain table link (sidebar table, pinned table, Find's table entry,
a table recent) records a table visit (view null, labelled by the table, context
"Table") even though core's `ensureDefaultView` opens it on the default view; only a
chosen view (view switcher, view link, Find's view entry, Save as new view) records
a view visit, named by the view in "View · <table>" context. Web tracks the chosen
view (`explicitView`), keeps it out of record visits opened under the default view,
and treats a URL naming the table's default view (its own reflected URL) as a plain
table. Native records the requested destination, which `NativeResolvedDestination`
labels by table when it has no view; native record contexts never name a view.
Record only completed navigation; preserve unavailable entries with a reason and an explicit Remove action. Preference read failures must not overwrite
the unread stored history. System table grouping uses core catalog `readOnly`,
never host naming conventions. Native destination resolution reads fresh catalog,
saved-view metadata and full active or trashed rows through the same core. Keep
exact UTF-8 identities after SQL lookup, including databases with case-insensitive
ID collation. The native model records a visit only after the host commits
navigation. A failed preference read keeps new visits in memory and must never
replace unread history. The temporary sample uses memory-only recents.

Native Quick Find combines table/view metadata with the existing record search.
Discover metadata once per opening except for explicit retries, keeping paging
and metadata failures independent. Retain selection by exact destination identity
as results arrive, and keep unavailable choices visible with their reason.
Resolve every choice freshly before host activation. Closing disposes both reads;
record navigation is recorded only after the pending editor actually installs.

Shared web destination URLs carry table, stable saved-view and record identifiers
and bounded transient presentation state. Internal location reflection also keeps
one nonempty proposal identity bounded to 256 UTF-8 bytes, without control characters.
Copied destinations omit the proposal and unknown parameters. A proposal link carries
no approval authority; review still requires the current enrolled user connection.
Resolve them against the explicitly opened workspace's fresh catalog, saved view
and full row. Use SvelteKit navigation hooks for browser history so cancelling
Back restores the URL as well as the draft. Do not use shallow history entries
that bypass those hooks. Ignore superseded lookup replies and block writes while
resolving a linked record. Credentials and action authority stay out of URLs.

Native `iris://open/v1` links follow `docs/native-deep-links.md`. Receiving a URL
only fills the single pending-link banner; it never opens, enrolls or switches a
workspace. Open requires the same idle state as Find, matches the retained binding
and reuses `openDestination`; clear the request only after the destination
installs, and keep it with its error otherwise. Copy only after encoding and
identity persistence succeed. Native Duplicate reads a fresh full active row into
a new prepared editor, confirms discard only for a dirty source, and removes the
unused copy's journal when the user keeps editing.
Mac grid Cmd+D prepares a copy of one selected row while the grid owns keyboard
focus; text editors retain their shortcuts. The grid and record editor share
fresh full-row preparation and the ordinary validated writer. A successful first
creation marks the exact new row's title cell as Duplicated within that workspace/table.

Manual Resolve uses the core's revision-checked `resolveDerived` operation on the
bound hub, followed by ordinary replica sync and a fresh full-row readback.
HTTP-derived fields remain read-only. Require a saved, clean record before the
request, collect retained native Markdown first, and preserve late input against
the readback baseline. Web Resolve saves pending edits and syncs before the request
(`resolve-derived.ts`): the hub checks the revision shown, which an edit saved
moments before has not reached yet. Display provider failures without claiming success.
Never write provider results directly into the replica or implicitly save a draft.

Saved views use the core contract and the canonical `core/schema/saved-views.json`
manifest vendored by `bundle-core.ts`. Only explicit app-owned local/sample
initialization may create missing storage; replicas receive logged DDL through
sync, and external files or name collisions are never adopted or repaired.
Core refuses a new, renamed or Undo-restored view whose name another live view of
the table already has; clients show that refusal, never pick names themselves.
The core bundle source hash includes the manifest. Picker-only refreshes keep the
applied revision. Clean row refreshes adopt the full current view and action revision together.
Definitions control layout; edit queries must return full rows, not the
saved definition's SQL column projection. Preserve imported multi-column sorts.
Native Columns controls and Mac header menus edit ordered visibility through that same definition.
Mac headers drag to reorder columns and actions; primary and right-click share sorting, filtering,
wrapping, Hide column and Show columns. Divider resizing and double-click fitting autosave
widths with the applied view. Fitting scans every matching local page, including rows not
loaded into the grid, and resolves reference labels. Hidden properties retain their layout positions and widths when shown again.
Order, visibility and widths remain separate per saved view and sync through ordinary view writes. Programmatic column changes
do not trigger header edits; moved columns retain their property/action identity.
Startup reopens the most recently visited table from the workspace's device-local recents,
falling back to the normal initial table if it no longer exists. Demo launches stay temporary.
Mac workspace tabs use AppKit window groups. Cmd+N opens a separate window, Cmd+T
adds a tab and Cmd+Shift+[ or ] cycles the group. A closed tab can reopen with its
navigation history for the same workspace. The bounded tab history stays in memory
and holds navigation IDs; editor journals continue to own unfinished input.
Optional Mac sidebar settings load from `iris/sidebar.json` under the user config
directory. The Home Manager module writes it through `programs.iris.sidebar`.
An explicit pin list is authoritative for the Mac presentation and menu bar. An
omitted list uses the workspace pin contract. Config loading must never write pins.
Mac saved-view activity records per-workspace open dates locally. It keeps a
bounded recent history, leaves older recents files independent, and never changes
saved views or treats absent activity as evidence for deleting them.
The configured table display column stays prominent, while hidden fields remain
in the editor draft and are reachable through More columns. New required
fields and validation failures stay visible. A title-only saved view keeps a
catalog-valid title or ID column because core rejects empty projections. Resetting
layout removes the projection; it never removes record values or resets widths.
Native editors share RecordEditorModel and its recovery journal. On Mac, text cells
edit in place and other cell editors open without popover animation. The full-width
record stays in the workspace and keeps the window frame on Escape. Catalog and the
listed row decide inline editability;
immutable/derived fields and recovery use the full presentation. Expand
transfers the existing model, never a reconstructed draft. Full records embed visible
Markdown bodies below their properties. Retain one WebKit holder per exact field
ID through form recycling; collect all holders before save, close, Undo or record
handoff. Terminal close retains stopped holders through sheet dismissal; inline
expansion transfers the live holders with their record model. Explicit
Undo/recovery transitions refresh sessions; ordinary draft
updates must never replace undelivered WebKit input. Keep the active row
visible during background refresh and prevent context-changing actions until close.
Empty-property grouping never hides zero, false, required creation fields or
validation errors, and stays stable while the editor's values change.
Image previews preserve editable source. Only retained file keys use hub auth;
external HTTPS requests are credential-free and refuse redirects. Bound downloads
and decoding. SVG renders as an inert data image inside a network-disabled WebKit
view, never as an executable SVG document. Do not infer personal column names.

Saved-view IDs also require byte-exact list and selection identity. Use the
applied revision for deletion only when its ID bytes match the chosen view.

The usage/notifications API is owned by soma; never add competing hub
endpoints here. soma-core owns service validation, feed pagination and presentation
policy. Isolate cached state by signed-in deployment, deduplicate native/feed
alerts by event id, and never expose bearer tokens in device lists. First contact
baselines history; delivery checkpoints advance after successful scheduling.
Persist alert IDs byte for byte and compare their UTF-8 bytes; Swift String
sets can collapse distinct event IDs. Checkpoint files retain their JSON arrays.
Notification and usage-device rows also use byte-exact keys. Keep the original
event IDs in mark-read requests.
Native permission is requested only by the explicit Enable alerts action. Native push registration uses the
existing authenticated transport and the canonical `apns-registration-v1`
capability. Public profile discovery only offers an explicit browser approval
link; it never grants authority or replaces the existing credential. The app
delegates deliver opaque OS tokens to the current session helper. No provider
facts or signing credentials belong in the client. Readiness is volatile, bound
to the current token and exact UTF-8 deployment/session/profile identifiers. The
existing alert preference remains authoritative across windows. Server revision
checks own retries and installation state; do not add a parallel client store.
Before a registration write, retain an attempted-registration hint in the existing
alert checkpoint. Forget resolves server state whenever that hint is present;
disabled local alerts alone do not prove revocation. Never-enabled connections
remain forgettable offline.
Usage is deployment-scoped; provider-wide billing APIs do not belong in clients.
Registered push owns banners; polling continues to update the inbox. Suppress
local banners only after an authenticated registration receipt matches the current
deployment, session, installation and token generation. Rotation, logout and
replacement invalidate readiness. After every awaited permission or scheduling
operation, recheck the current binding and merge fresh alert preferences and exact
delivered IDs so another window's disable or successful delivery is preserved.

## Data integrity

Components call the shared write path; no component SQL writes.
Typed web link actions are presentation only: keep the original draft text,
restrict websites to HTTP(S), encode email recipient text and reject phone
service codes. Keep open actions available on read-only properties and isolate
external tabs from the editor. Malformed source must not break rendering.
The SQL adapter read path accepts exactly one read-only statement. Parse the
whole input before stepping; reject writes and connection-changing commands
from catalog options/default expressions. Trusted schema replay stays separate. Pass the opened
record's `updated_at` as `expectedUpdatedAt` to prevent stale editor overwrites.
Keep drafts separate from the stored row and reconcile successful writes without
silently discarding later typing. Preserve unknown existing multi-select values.

Record pages save themselves (web `+page.svelte` with `record-autosave.ts`, native
`RecordEditorModel`); there is no Save, Cancel or Discard, only Done (native, Cmd+S and
Escape on Mac) to save what is pending and close. Mac Escape is a hidden `.cancelAction`
button, never `onExitCommand`; the editor owns which field's help popover is open, and the
button closes that popover instead of the record (a popover window is not always key). Choices, dates, checkboxes and
references commit on change, typed fields after 500 ms idle or on blur, Markdown after
its 600 ms pause. Each write carries only changed fields and is one core receipt (one
Undo step), one at a time behind the record's latest revision, so leaving mid-typing
still lands; context changes, unload, background and Undo flush first. A refusal whose
violations all name patched columns keeps those values out of later patches with an
inline error while the rest saves; any other refusal stops retries until the draft
changes. A conflict, a web `change` event or a newer listed revision merges the stored
row into untouched fields, never into the field being typed in. New records are created
by their first valid edit; Duplicate and a non-empty capture create when presented.
A row opened from the list paints in the same frame from the listed row (web form
`inert`, native hit testing off) while the editor reads the fresh full row and, native,
its recovery journals off the main actor; nothing awaits the database before first
paint. Reference labels read in one any-of request per field and show a placeholder pill,
never "Unavailable", until read. Undo and rejected-edit review stay paused until their explicit
Save draft. On Mac, Done presents a save failure in the editor; Escape or clicking away
keeps pending changes when a journal is available. Reopening a listed record restores
one ordinary journal against the same revision without writing. Other variants require
review. iPhone retains its explicit recovery choices on close.

The web view toolbar holds the view switcher (its menu renames, copies, deletes and
sets defaults), Filter, Sort and layout. Filter chips edit `filter-bar.ts` rules:
operators come from the property type, several checked options save as an any-of
group (none-of for "is not"), other groups stay advanced chips, and rules without a
value are never saved. Every view change applies to the query at once;
`createViewAutosave` captures the applied view synchronously and saves it through
ordinary `saveView` with the latest revision this tab wrote, after edits settle and
never while a filter or sort popover is open. Context changes, unload and Undo
flush it first, so Cmd-Z reverts the latest view edit. Search and Trash are browsing
state and are not saved. Below 700 px the chip row wraps (phones hide scrollbars);
wider, it scrolls in its own row.

Loading content shows skeleton placeholders shaped like it, never "Loading…" text or a
spinner: web `Skeleton.svelte` (DOM node views use `skeleton.ts`) with the
`--color-skeleton*` tokens and `.skeleton-bar`/`.skeleton-field` classes in `theme.css`,
native `.skeleton()` and `SkeletonRows` (`Skeleton.swift`, redacted text with a passing
highlight). The highlight stops under reduced motion; a web placeholder is `aria-busy` with
a visually hidden label (`announce={false}` beside an existing status line), a native one is
a single accessibility element with its label. Operation progress (saving, exports, file
staging) and the sync pill are not content loading. A launching native window stays on the
workspace shell's placeholders while `WorkspaceModel.restoring` (until `restoreAtLaunch`
resolves) or an open is running; the welcome screen appears only when nothing is
remembered or the restore failed, with its error. The web app remembers the workspace this
browser last opened (localStorage `iris:workspace`: `mine` or `sample`) and reopens it on the
next visit straight to the shell (`restoring`), honoring the URL's table/view/row. The reopen
passes `existing` to the worker's `open`, which refuses a database no longer in OPFS; the welcome
screen appears only when nothing is remembered or the reopen failed, with its error. Switch
workspace forgets it; a workspace is remembered as soon as it is open. Leaving the page while a
workspace opens never prompts (`beforeNavigate` skips its busy guard for `leave`); unsaved edits
still do. Pages render in the browser only (`ssr = false` in `routes/+layout.ts`; `app.html`
carries a static title until a route sets its own), so no server-rendered welcome frame
precedes the reopen. A page entering the back/forward cache stops its database worker unless a
save is still landing (Chrome can crash the tab evicting a page whose frozen worker is mid-write
to OPFS, and a cached page keeps the database's file handles from the next one) and reloads if
restored; the worker's `open` retries for 5 s while a page that just left still holds the file. A hub-connected workspace reopens its
local replica offline: tokens are session-only, so the pill reads Not connected and Connect to
a hub takes the token again. The web shell shows placeholders until the
opened workspace's first catalog read (`workspaceReady`) and a page's first rows read
(`rowsLoaded`); the empty-workspace guidance and empty-table messages wait for those reads.

Empty values render blank in rows, cells and record property rows; assistive technology
hears "Empty". A picker's or select's clear choice reads "None". A select with catalog
choices offers no typed-value row unless its choices fail to load.

Cell values are presentation only (`cell-values.ts`, `NativePropertyValue`): a
`bool`, or an `int` whose only catalog options are 0 and 1, is a flag shown as a
checkbox (and edited as one on web); `json` lists of plain values are chips,
objects read `key: value` and lists of records as a count; Markdown previews drop
Notion-flavored tags (callout, details, mention-*, file, empty-block) and link
targets; dates and UTC timestamps use the native format, and a floating local time
(`date_or_datetime` `YYYY-MM-DDTHH:MM`) reads as that wall-clock date and time with no
zone (web `dateText`, native `NativePropertyValue.text`). Whole JSON numbers read
as JavaScript writes them (`1`, never `1.0`). Unparseable source shows as stored.
Chips wrap onto new lines (native `ChipFlow`) or clip at the cell edge (web, unless the
column wraps) rather than all shrinking; web grid chips keep a word break between them so a
cell's `aria-label` contains its visible text (axe label-in-name). Snake_case table names break after underscores (`BreakName`,
`wrappingAtUnderscores`, display only), never mid-word or by hyphenation. Table
lists carry no sync details: rejections and skipped tables live in the pill and its
status sheet; a skipped current table shows its own notice.
The web grid passes virtua's `ssrCount` only to server renders: in a browser it
would hold the first rows until a scroll.

The native `FilterBar` (iPhone and Mac) sits above the records with Filter and Sort
popovers and a chip row that scrolls edge to edge, its margin inside the scroll view
so no chip clips at the bar's inset. Filter is a searchable property list (Add filter group
inside) that adds a chip and pushes its type editor: select options as checkmarks,
text, number, date with Today or Now (Now only for before/after), Boolean and the
existing reference picker. Select conditions offer equality, inequality and
empty/not-empty; an imported advanced condition stays visible and retains its
stored meaning. Multiple positive options use an Any group and multiple exclusions
use an All group. Chips edit on tap and remove with x; Sort holds ordered rules with
direction toggles and drag reorder. Edits apply to the query at once; chips without
a usable value neither filter nor save. Closing a popover or the Views sheet, or removing a chip, calls
`WorkspaceModel.scheduleViewSave` (400 ms). It captures the request, so navigating
away still saves the view it was made in, uses the applied revision and ordinary
`saveView` (Undo) and keeps the stored search and Trash. Close and Undo
(`undoLatest`) flush it first. Layout heads the Views sheet; row actions and the
Today boundary live under Row actions and Today. All records appears only when the
table has no available saved view.

A Boolean property whose catalog description names exactly one sibling text column
is a flag with a reason (`flag-filters.ts`, `CatalogField.flagFilters`). Web and
native bars offer it as a dashed quick-filter chip that adds the ordinary `eq true`
rule (saved like any chip); while it is on, the reason column shows beside each
record. Search hits from a table with a `status` select (soma's status
dictionary) show that status with its catalog option description as help
(`search-status.ts`, `QuickFindModel.statusFields`). No lifecycle word is hardcoded.

Saved view version 2 supports bounded all/any groups, host-resolved Today,
ordered option/value sorts, literal row actions and interleaved action columns.
Its optional `wrap` lists the columns whose cells wrap their whole value (absent: none):
the web column header menu's Wrap text and Columns > Wrap all columns, the Mac column
header menu, and the native Views sheet's Layout > Wrap all columns. Web rows grow (virtua
measures them), Mac rows take the measured height of their wrapped cells and iPhone list
rows show wrapped properties in full. It saves through the ordinary view autosave (Undo)
and never re-reads rows.
Preserve every clause and source order when editing or reopening. Browser Intl
and native Foundation resolve the saved timezone's configured local day boundary,
defaulting to midnight, and refresh there and on foreground entry. A definition
without `timeZone` follows the reading device's current zone (empty field in view
options, the default for new views); calendar helpers take the optional zone, and
widgets resolve it at read time. A missing local
time advances to the next valid instant; repeated times use the first occurrence.
The shared JSC core has no Intl.
Calendar contexts are query arguments only, never persisted in definitions. Hosts fill
every slot: `today`, `start`/`end`, the same bounds as floating local times
(`localStart`/`localEnd`) and the clock reading (`now`, `localNow`), so a relative Now
filter (web chips and the native bar offer Now beside Today for before/after) compares a
timed value with the clock while a date-only value counts all day. A view comparing with
Now also re-runs when its next timed value comes due later in the policy day (web
`nextDue` in `view-controls.ts`, native `DueTimes.nextDue` in `runCalendarRefresh`) and on
focus/foreground; the widget publication carries each Now view's upcoming due values, so
the Today widget timeline and the iOS daily section wake then too.
Native due-time alerts (iPhone and Mac, per device): Hub connection > Due-time alerts lists
saved views with a relative date filter or calendar date (default none, stored with the
other integration identities). `NativeIntegrationSettings.reconcileDueAlerts` schedules one
local notification per row and specific due time (floating or instant, never date-only)
for rows those views select apart from their relative filters, nearest first up to 64,
after sync, local edits and setting changes. A floating time in a view without a zone
fires at its wall clock wherever the device is. It schedules only with permission granted
by the explicit Enable alerts action. A tap fills the pending-link banner with the row's
`iris://open/v1` link (`DueAlertLinks`). The web client has no due-time alerts.
Actions use the generated runRowAction operation with the selected full row's
post-save revision and the applied saved-view revision. Disable them during writes
or while view settings are unsaved. Core
resolves the current saved action, validates its ordinary write and publishes
undo only after commit. Local receipts remain subject to sync rejection.

Select and multi-select values render as option chips tinted by the catalog
option's `color` (the ten Notion palette names from core `OPTION_COLORS`); an
uncolored or unknown color stays a neutral outlined chip. Web tokens
`--color-option-*` live in `theme.css` (light and dark, chip ink AA on every
tint, `option-palette.spec.ts`); `OptionChip.svelte` and `option-colors.ts`
serve grids, board headers, filter value lists and pickers. Browsers with
customizable selects (`richSelect()`) show chips inside `<select>` options and
the closed control, with option descriptions as tooltips; others keep plain
text options, so never render rich option content unguarded. Native
`OptionPalette`/`OptionChip` mirror the same hex values; system menus show a
palette dot. Both catalog editors write `color` per option (new options take
the next palette color, never default) and submit option keys they do not show
as stored, so core refuses an unknown key instead of an editor dropping it.

Native catalog choices load through `NativeWorkspace.options`; controls only
change draft bindings. Keep selected unknown choices and exact UTF-8 option keys,
and expose malformed multi-select source for explicit repair. Late option replies
must not replace a closed editor's state. Date controls preserve untouched source
and use explicit UTC for datetimes; invalid values never silently become today. A
`date_or_datetime` field edits a date with an optional floating time (web: a time input
beside the date and Remove time, `splitLocalTime`/`joinLocalTime`; native:
`NativeMixedDateField` with an Add time toggle starting at 09:00). Removing the time
returns to date-only; a stored UTC instant keeps its source text editing.
Link actions require explicit taps and supported schemes. Core remains the only
validator and writer.

Human Undo uses the core's bounded session stack of 100 validated receipts. Display the action as
"Undo last saved change" and submit that displayed receipt ID; never reconstruct
inverses or expose history as undo. Web Undo saves pending record edits first, so it
reverts the latest field edit. Merge unchanged fields from the returned row while
preserving newer drafts; those drafts require Save draft before autosave resumes.
Failures retain the draft and action. A returned tombstone stays read-only until
explicit Restore, which also preserves the retained draft. Text-editor Undo stays
separate. Cmd-Z/Ctrl-Z outside typing controls dispatches the current receipt; never
steal text-input or Markdown undo. Successful Undo exposes the preceding action.
Saved-view changes join the stack and explicit Undo refreshes their list and applied
revision. Reopening a workspace clears the stack.

An affected dirty grid cell moves into the record review panel after Undo,
using the receipt's full baseline plus only the newer raw cell value. Clear an
unchanged affected cell; leave another row's cell draft untouched. Creation Undo
retains the draft beside a read-only tombstone, and Restore preserves it.

Governance presentation imports generated Soma DTOs. The panel remains
unmounted with no API or journal injection until service operations and capability
advertisement are verified. DTOs and the pure inverse planner do not authorize
client previews or writes. Keep the original approval request/key after an uncertain
response; only a matching committed receipt, purged result or authenticated durable
`not_committed` result can settle it. HTTP classification belongs to the core adapter.

Web related-change review uses the separate `bounded-changeset-proposals-v1`
capability and canonical core client. Only an enrolled USER approval connection
can open it; drafts and pending local edits must be resolved/synced first. The
panel reads a supplied proposal ID, displays the entire frozen set and never
writes SQL or edits its operations. Its journal captures endpoint, deployment,
session, principal, full proposal and original request before dispatch. Closing,
auth failure or an uncertain response retains the same key; only a validated
whole-set receipt, purge or durable negative result clears it. A completed hub
approval requires ordinary sync to update local rows. Shared IndexedDB storage
uses strict durability and compare-delete, with immutable captured scope codecs.
Native multi-row review is not mounted. Single-row presentation retains its
separate existing boundary.

Native recovery journals are private, atomic and isolated per editor. Persist
the latest draft and any unacknowledged write before awaiting its receipt.
Keep new-record defaults omitted until a field is explicitly edited. An explicit
clear is null, while copied SQL empty text stays an empty string; unchanged
Markdown snapshots do not count as edits. Duplicate preparation uses a new
nil-recordID journal, preserves older variants and never writes a database row
before Save.
Keep app-owned workspace identities stable across container relocation; external
databases use canonical paths. Recovery never rebases an old draft implicitly.
Copy/review into a fresh editor or explicitly discard the retained draft.
Record and reference IDs are opaque UTF-8 values. Native equality, collection
keys and SwiftUI row identity must preserve their exact bytes; Swift String
canonical equivalence must not merge records, recoveries or reference selections.
Keep the original String values at the core boundary.

Whole Worker requests are serialized. Native instances opening the same physical
file share request admission, including initial schema repair; independent
files and memory databases keep separate admission. Foreground local operations
may pass only a trailing run of passive reference-label reads, preserving order
among foreground operations. Sync, close, transport-bearing requests and
transport continuations remain ordering barriers. Passive label callers wait
outside the database queue, with at most one submitted
reference read per workspace. Reference cells mounted together share one core
`mentionLabels` read of at most 200 targets (`NativeWorkspace.referenceLabels`),
never a row read per cell; trashed and missing targets read as unavailable. This prevents a service or sync barrier from trapping
foreground navigation behind a whole label backlog. Canceling an unsubmitted label
releases its waiter; an admitted label keeps its transaction ownership. Canceled queued
catalog/row reads release their reserved file turn without entering SQLite;
an admitted request always finishes its transaction and callback. Resolve symbolic links before
opening and refuse hard-linked database files so journals have one identity.
`NativeWorkspace.catalog()` asks core for `catalogRevision` first and reuses its
decoded catalog while the revision is unchanged; the whole catalog is about a
megabyte on a large estate, and navigation and every sync round ask for it.
`WorkspaceModel.reload` publishes rows before its four writeability checks, which
walk the schema per table; editing stays unavailable until they answer. A reload of
the shown query (sync pull, write, shared-file commit) rereads every loaded page, in
core reads of at most 200 rows; another query starts again at 100. Scrolling stays
off the database and the model: shown reference labels stay cached per workspace until
the next non-appending reload, so a cell scrolled back in starts from its label;
`WorkspaceSyncPill` alone reads sync and index progress; `properties` is derived once
per catalog and table; the Mac grid reuses cell hosts per column, roots keyed by row ID. Quick
Find searches are cancellable reads, so a superseded keystroke's queued search
never runs. `TableOpenPerformanceTests` holds the open path's request sequence
and budgets on a 10,000-row table; `IRIS_TABLE_OPEN_DB=<disposable copy>` measures
a real database per stage.
Native workspace diagnostics are bounded in-memory timing records, copied only by
explicit user action. Use fixed operation enums, process-local IDs, durations,
counts and byte totals; never record SQL, arguments, table names, errors, URLs,
credentials or content. Snapshotting must not enqueue database work or observe
per-statement updates in SwiftUI. Network suspension remains distinct from local
execution, and post-request DTO decoding attaches to the same retained receipt.
Native requests retain SQLite ownership
across every transaction and local await. HTTP outside a transaction suspends
its request owner so complete foreground requests can run; the HTTP continuation
resumes through that same queue, never inside another request's transaction.
Close refuses new HTTP and cancels every outstanding transport (sync, services,
Resolve, online reads). SQLite closes only after suspended owners unwind; any
still suspended after a 5-second grace is failed and reported as dropped, so close
never waits on the hub. Queued duplicate syncs do not block eligible foreground
requests before close. Keep the sync file lock while suspended.
Native destination waits stay visible outside scrolling content as a placeholder card
and offer Cancel.
Cancellation invalidates only the navigation request and immediately releases its
controls; late results and old defers must not affect a newer request. It never
cancels sync or removes a core continuation. Canceled reloads preserve displayed
rows and errors. Admitted sync and committed mutations own their awaited model
reconciliation, with fresh workspace/query guards, independently of scene-task
cancellation. Sync progress comes from core's `Hub.progress` (native
`__irisSyncProgress`, web `syncprogress` worker events): tables left, rows of a
known full download and time left extrapolated from them; the web pill and the
native status sheet show it. Sync has read-only progress, cooperative transport cancellation
(used by close) and a 15-minute round deadline; there is no manual sync action.
The scene's single foreground task pulls on activation and whenever the hub's
change socket (`HubChangeSignal`: `URLSessionWebSocketTask` on soma's
`GET /v1/changes`, Bearer auth) signals a change or (re)opens. Between signals it
checks every 60 seconds while the socket is live (or down past two minutes) and
every 2 seconds while it reconnects; ping/pong and backoff match the web. The
socket only wakes the loop: it is not a core request and never touches the
database. The pill reads Live, Reconnecting or Checking every minute where it
would say Synced. The system path monitor pauses the loop offline and pulls at
once when a path returns; background scenes stop it and its socket. Successful local record/view saves
and undo debounce catch-up by 750 ms; edits during a round queue another round
after its receipt. Failure delays automatic retry by 60 seconds until the next
activation or reconnection. A round that moved nothing and left the catalog
unchanged refreshes only writeability and status counters, never rows, recents,
pins or the inbox. Workspace/session guards cancel obsolete timers. A hub change
also sends a throttled silent push (`somaSync`); `IrisPushAppDelegate` hands it to
`NativePushNotifications.syncWake`, and each open workspace without a live socket
runs one round (iOS `remote-notification` background mode). It reaches only
installations with a push registration (Enable alerts); a terminated iOS app is
not relaunched into a round.
Native SQLite connections force `legacy_alter_table=OFF` so logged renames
rewrite trigger/view references consistently across hosts. Recovery repairs only
an exact canonical timestamp trigger whose direct table rename is in the local
schema log and whose old table/view name is absent. It changes no rows, pending
edits, or log entries; custom triggers and unproven renames stay untouched.

Native SQLite transactions retain ownership across awaited JS callbacks.
Browser operations hold a Web Lock across tabs; native sync holds the
Python-compatible `<database>.sync.lock`. A demo database must never sync.
Application state lives in OPFS/Application Support, never the source checkout.
Native state lives under Application Support `iris/` (`ApplicationSupport.root()`).
A pre-rename install's `life-ui/` directory moves there once on first launch and
leaves a marker; the hub connection screen then explains that the device must sign
in again (Keychain service `iris.hub` holds no earlier credential) and clears the
marker after the screen closes with a connection. iOS installs under the new bundle
ID start empty. Links use `iris://open/v1`; `life://` is rejected.

Core system tables and `catalog_tables.kind: system` are read-only. Hosts use
the shared `writeability` advisory and display its reason, invalidating stale
answers on workspace/table changes and refreshing after failed sync too.
The writer rechecks every mutation transactionally. Table SQL invariants require
core-certified coverage of their validation dependencies and catalogs. Hosts
provide compiler-derived `readDependencies` on the same connection/transaction,
without executing the supplied statements. SQLite authorizer reads and GRDB
regions include view dependencies; never infer this set by parsing SQL text.
TEMP context ownership comes explicitly from core, not an object's name.
Unknown metadata, attached databases and unsupported storage fail closed.
Adapters without this capability retain the full-global-coverage check.
Ordinary cursors or imported files do not certify completeness.
Custom triggers, declared SQLite FKs and enforced estate rules fail closed.
Missing replica references must not be guessed valid.
The browser incoming panel uses generated `referenceSources`/`referencedBy`,
with metadata-only discovery and lazy 20-row groups. Keep group errors visible,
preserve the offset on retry and deduplicate page IDs. Record/workspace changes
dispose old replies; catalog or skipped-table changes invalidate only the panel,
not the surrounding editor draft. Incoming links use the same fresh-row navigation
and discard guard as outgoing references. No host SQL or inferred reverse links.
Native incoming models decode the same generated operations through NativeWorkspace.
Their panel identity uses workspace generation, target table/ID, catalog values
and the skipped-table set, excluding row revisions and unrelated status counters.
Keep that identity scoped to the incoming child; never recreate the record editor
or its draft when relationship metadata changes. Native requests also capture
view generation so a table round trip cannot revive an old panel.
Incoming row deduplication and SwiftUI row identity use `byteExactID` (UTF-8
bytes), since Swift String equality merges some distinct SQLite record IDs.
Keep the original String ID for requests and navigation.
Native saved-record editors mount incoming references as a separate child section.
`LinkedFromView` (core `mentionedBy`) follows it with its own `.id`: the Mac grouped
form reuses rows by identity, so sibling sections must never share one. The island's
`core` messages reach only `NativeWorkspace.editorRead`'s allowlist; a view link's
Open view closes the editor and then runs the ordinary `openDestination`.
Disposal invalidates pending reads without changing rendered section state during
Form layout or sheet dismissal. Reappearance replaces the disposed model, and
expanded groups reload against that replacement. Never attach panel identity to
the editor or reuse a disposed instance.
Group rows use the existing guarded reference navigation and disable opening while
an editor write is pending. Keep accessibility identifiers off an enclosing
DisclosureGroup: SwiftUI can propagate them over individual child controls.
The macOS table uses byte-exact wrapper identities and opens records through the
same fresh-row navigation as the list. Saved columns affect presentation only; an explicit empty list
still leaves the record-opening column. Keep notices and recovery actions bounded
and scrollable so they cannot consume the grid. Native column resizing is temporary;
persisted layout comes from the saved-view definition. The AppKit grid supports
macOS 14 onward. One click opens the property editor directly; Return edits the
selected row's title. Mac record editors group retired fields under Deprecated
columns. Column pickers offer active fields and preserve retired fields already
in an explicit saved layout unless the user resets the selection. Mac and web cell editors show choices immediately and save
on selection or click-away, without Done, Undo or Open record controls. An outside
click only saves and dismisses; it never activates the control underneath. The explicit open action and row
menu retain the full editor. Column header menus sort (saved like the Sort popover)
or add a property's filter chip and open its editor, or toggle Wrap text.
Keep active drafts mounted through catalog/row refreshes. The Mac grid owns the
editor independently of recycled cells; editing does not expand the row.
The inline text host scrolls alongside the table and appears separately in the
scroll view's accessibility tree. A native table can omit its own overlay from that tree.
The Mac cell popover appears without animation. The Mac grid does not list
recovery journals; the ordinary record or creation editor reads its own journal.
Inline reference pickers use their own search field. Navigation search and toolbar
items belong to the full record picker; publishing them from an AppKit table
popover can cause AppKit to throw during toolbar layout. Disable workspace replacement and
new-record actions while an inline editor is active. Close workspace is always
enabled and dismisses open surfaces itself; edits are already journaled. Property help popovers belong
to their individual buttons.
RecordEditorModel capture preparation retains its handoff UUID in the ordinary
recoverable creation journal. Pending delivery retries preserve edits and refuse
to fork another live editor. Empty captures stay recoverable; the first autosave
creates the row. Entry-point navigation and workspace/writeability checks remain
the host's responsibility.
Markdown previews parse a bounded prefix off the main actor and never rewrite
source. Only the active cell mounts a rich editor. Its prepared record model owns
the live WebKit view across table recycling; dismantling a cell is not an editor
close. Collect a locking snapshot before save, expand, cancel or keep-draft, and
release the host only when the authoritative draft presentation closes. A locking
snapshot wins over delayed intermediate change notifications; nonlocking background
reads still preserve later received changes.
Skipped-table data can be incomplete and the UI must identify that state.
Use core status `skippedTables` after reopen, including offline. Core persists
the last completed pull's exclusions even when pushes are rejected; hosts never
write that state or infer completeness from download preferences.
A skipped table is read-only on that device: core `writeability` and the writer
refuse it (rule `not_synced`), and its own notice replaces the editing-availability
text. Edits queued before the skip stay pending and upload once a round includes
the table; core `skippedDetails` counts them (`waitingEdits`), so the pill reads
"N waiting for <table> to sync", never Syncing. A table visit that starts on a
skipped table (not one that becomes skipped while open; natively every explicit open,
including the current table from iPhone's sidebar) shows the download prompt once:
hub row count and estimated size from `skippedDetails`, and the suggested setting
(include the table, or raise the row limit to its count when only the limit left
it out), adjustable before Download, which saves the setting and runs a round. Not now or Escape keeps it read-only and the next visit asks again; "Don't
show this again for this table" hides it on this device only (web localStorage
`iris:download-prompts`, native `downloads/<endpoint hash>.hidden-prompts.json`),
never synced or consulted for writes. Web Connect to a hub and native Search
settings (Widgets and Search on iOS, Search index on Mac) list hidden tables with
Show prompt; the notice's Download… reopens it. Native waits for an open record
editor to close before presenting it (`skipped-tables.ts`, `SkippedTables.swift`).
Online browsing calls generated `remoteRows`/`remoteRow` through the same
serialized adapter. The core checks the durable endpoint binding before HTTP
and rechecks schema/binding after it. Hosts supply the active connection, never
draft credentials. Keep online rows transient and read-only; never merge them
into local rows, FTS, cursors, coverage or pending edits. Preserve server paging
cursors when deduplicating IDs, re-read a selected ID, show tombstones, and
invalidate late replies on close or workspace/connection changes. Caps are
shown without automatic retries or alternate routes.
Web rejected edits come from the generated core `rejections` operation, never host SQL
or JSON decoding of bookkeeping tables. The inbox loads 100 at a time and shows
the independent status total. A malformed page remains visible with Retry, keeps
loaded entries and its offset, and never deletes stored data or blocks opening
local records. Reset paging after a refreshed snapshot; ignore replies from older
snapshots or closed workspaces. Review uses a fresh full local row and its revision,
with rejected values held as a draft and autosave paused until explicit Save.
Tombstones remain read-only until Restore, preserving that review draft. A saved
correction stays in the inbox until sync accepts it.
The native inbox model uses the same generated read operation and keeps its status
total optional until that read succeeds. It pages by core offsets, preserves exact
UTF-8 table/row identities, and requires a workspace-current closure plus disposal
on close. The workspace Issues sheet owns refresh, paging and disposal, including
refresh after sync and reopening offline. Prepare the review against fresh catalog,
full row and writeability before dismissing Issues. Recheck workspace, query and
request identity after dismissal, then install the already-persisted editor and
record recents. A cancelled handoff keeps its journal and never changes navigation.
Prepare rejected values with `RecordEditorModel.installRejectedDraft` on a fresh
editor before changing navigation. It preserves the current row/revision, copies
only loaded editable fields and persists a distinct, paused journal. Keep existing
recovery variants; never resume an old journal to obtain a fresh rejection review.
Journal failures abort presentation. Explicit Save and Restore use the normal
writer; only accepted sync receipts remove durable inbox entries.

Pending UI edits await the core's own valid receipt; this is not the CLI queue.
Never report a write as saved or a round as synced before its promise succeeds.
Web sync failures also broadcast database changes: individual pulls and receipts
can commit before a later request fails. Refresh rows, counts and writeability
in every open tab while retaining editor drafts and the original sync error.
Connected web workspaces sync by themselves through `sync-status.ts`: push 750 ms
after a committed write (worker `change` events carry the method, so other tabs'
writes count), pull when the hub's wake socket signals a change or (re)opens, wake
on visibility, focus and online, one run at a time, backing off to 60 s on errors.
Between signals the visible, online leader checks every 60 s while the socket is
live and every 2 s while it reconnects. One visible connected tab holds the
`iris:sync-leader:<database>` Web Lock and the socket (`ChangeSocket` on soma's
`GET /v1/changes`, token as the `soma-token.<token>` subprotocol); hidden tabs
release both. A ping every 30 s without a pong within 10 s drops the socket;
reconnects back off from 1 s doubling to 30 s, and after two minutes down the
client retries and checks once a minute. The pill shows Live, Reconnecting or
Checking every minute where it would say Synced. Synthetic test hubs serve the
real `ChangeSignal` through `scripts/fixture-changes.ts`. A script that edits the hub
database directly stamps `hub_at` (replicas pull by arrival) and calls the regression
hub's `changed(tables)` so connected clients pull at once. The
worker broadcasts a sync only when it pulled, pushed or rejected rows, so idle polls
never refresh views. `SyncStatus.svelte` in the sidebar is the only sync/save status;
add no sync or refresh buttons, progress bars or save notices. Cmd/Ctrl+\ toggles
the sidebar, persisted per device in localStorage. It slides in 200 ms (ease-out):
its grid column narrows while the sidebar keeps its width, so the records reflow
and the sidebar never rewraps; it is inert at once and `visibility: hidden` once
out. Reduced motion switches instantly; below 700 px it is simply hidden.

Credentials cross the supported client seam as a hub URL and app-issued token.
Browser tokens are session-only; native tokens use Keychain.
Browser enrollment consumes generated core approval/session/poll/revocation
operations. Hosts own Web Crypto (24 random bytes plus SHA-256), monotonic timing,
fixed bounded GET/POST session transport and cancellation. Never duplicate core
identity or replica eligibility policy. Check the existing main-schema core and
Python hub bindings before showing an approval link or sending session credentials;
sync rechecks its authoritative binding before transport. Reject late results
on cancellation, timeout, replacement or workspace closure. Publish a validated
replacement connection only after sync succeeds or its exact cap response, and
preserve the current connection on failures. Cancel attempts cleanup only for its
own candidate; unauthorized is not revocation proof. Approval URLs carry a hash,
never a bearer. Manual credentials use the same core session validation. Provider credentials
stay service-side. Native SQL callbacks are trusted JSC-only, never exposed to
web content. WebKit input uses parsed arguments and validated messages; the graph
resource forbids navigation/network and contains its own script/style CSP hashes.

Native enrollment generates a candidate credential locally and opens the hub's
approval URL containing only its fingerprint. Shared core validates approval,
session identity, full device scope and replica capability before Keychain or
workspace replacement. Operator credentials never become consumer sessions.
Cancellation revokes only the generated candidate when possible; it must not
remove an existing connection or claim an unused approval URL was revoked.
Established Keychain replicas reopen offline before a sync attempt. Keep the
canonical enrollment fixture synchronized through `bundle-core.ts` and execute
it in JavaScriptCore as well as the core's own tests.

Saved views can select Calendar, Gallery or a select-grouped Board. Keep these
settings in the canonical v2 presentation object. Calendar and Board layout use
shared core operations over loaded rows; hosts supply existing civil-day bounds
and display pagination coverage. Date-only range ends are inclusive; timed ends
are exclusive. A floating local time lands on the day whose local bounds hold it. Board moves use normal revision-checked writes and the same draft
and read-only guards as other edits. Gallery covers use the selected catalog
property and the existing separate retained/public image credential paths.

## Development and verification

`bun install --frozen-lockfile`, then `just dev`. `just test`, `just check`,
and `just build` cover web and Apple targets. `just fmt` formats owned source.
The README documents browser smoke commands and a real Worker synthetic hub.
Fixtures are synthetic only; never copy live personal data into tests or docs.
Run the package suite with `swift test --no-parallel`: independent JSC fixtures share
the one core thread and otherwise starve each other’s admission watchdogs. Tests create
runtimes they hand to a workspace with `IrisCoreRuntime.onCore()` and run any script that
reaches Swift (`IrisSql`, a held request, `__irisFinish`) with `evaluateOnCore`
(`CoreTestSupport.swift`); reading plain JS globals works from the main actor. A test waiting
for state set by the core thread, a URLSession request or a timer uses `waitFor` (a
deadline), never a count of main-actor yields or a fixed sleep: CI runners are slow. Keep explicit
concurrent tasks inside tests and their assertions unchanged.

Workspace browser scripts (`scripts/`, synthetic data, a disposable Chrome and a
`IRIS_DEV_NO_HMR=1` dev server; usage in the README). A reload or revisit reopens the
remembered workspace by itself: a script that needs the welcome screen clicks Switch workspace
(which forgets it) or clears the origin's storage from a page that opens no workspace
(`about:blank`, or `/favicon.svg` through `source-navigation-cdp.ts`, which stays on the fixture
origin), never from a page of the app, which would reopen the workspace first.
- `check-a11y.ts`: keyboard and axe walk of every view, light and dark (`just check`).
- `test-filter-bar.ts`: filter chips, sorts, autosave (also across a view switch while a
  save is in flight) and Undo on the sample workspace.
- `test-auto-sync.ts`: background push/pull, offline pending, sync leader, sidebar toggle.
- `test-skipped-tables.ts`: a skipped table is read-only, waiting edits in the pill, the
  download prompt (Not now, Escape, Don't show again, Show prompt) and approval.
- `test-notes-views.ts`: preferred and related-record views, flag quick filter, status search.
- `test-workspace-regressions.ts`: autosave in flight, write locks, SQL defaults, dynamic options, typed
  filters, columns, workspace switch, pending count; `test-workspace-mutations.ts` breaks each.
- `test-workspace-navigation.ts`: URL destinations, history guards, held replies, graph
  groups, Copy link; `test-navigation-mutations.ts` breaks each.
- `test-saved-views.ts`: projection, Save as new view, Rename conflict, Delete, sample views.
- `test-view-defaults.ts`: preferred view, explicit view links, deleted-preference notice.
- `test-view-options.ts`: Today boundary/timezone, group rule types, row actions guard.
- `test-view-presentations.ts`: Calendar, Gallery and Board layouts with synced moves.
- `test-due-times.ts`: a relative-Now view re-running by itself when a floating time comes
  due, the optional time beside a mixed date (Remove time) and its axe audit, light and dark.
- `test-grid-presentation.ts`: placeholders while a workspace and its rows load (never the
  empty-workspace guidance), a reload reopening the sample with no welcome frame (screencast
  frames under `IRIS_TEST_SHOTS/reopen-frames`), Switch workspace forgetting it, a removed
  database showing the welcome screen with its error, blank empty cells, Wrap text and Wrap all
  columns with Undo.
- `test-workflow-views.ts`: any-of groups, Today across midnight, row actions through
  sync, Save as new view preserving actions, groups and timezone.
- `test-editor-links.ts`: /person mention and /view embed through the slash menu,
  synced Markdown links, render-time labels, click-through, Linked from, Open view
  and an unavailable target. Navigate in-app: a reload drops the session token.
- `test-export.ts`: the Export disclosure (Escape, narrow width), exact JSON/CSV downloads,
  loading blocks export, CSV metadata from the clicked capture, table switches.
- `test-related-view-defaults.ts`: related-record view chosen apart from the table default,
  synced, filtering incoming links.
- `test-resolve-derived.ts`: Resolve refuses an unsaveable draft, pushes an edit saved just
  before, writes provider values with provenance, reports failures and stale revisions.
- `test-retained-files.ts`: retained images and retry, exact source, downloads aborted on
  close or switch, source links.
- `test-source-navigation.ts`: explicit identities and source links, held and superseded
  lookups, leave prompts for refused edits.
- `test-creation-intent.ts`: creation previews and defaults, Duplicate storing its copy at once,
  explicit clears and references; `test-creation-mutations.ts [--browser]` breaks each.
- `test-grid-undo.ts`: Undo over grid cell drafts and creation; `test-grid-undo-mutations.ts`
  breaks each.
- `test-opfs-reopen.ts`: reload with an open replica (two tabs, an abruptly stopped worker) and
  OPFS temporary-file cleanup; `--verify-patch` (CI) checks the installed VFS patch only.

`project.yml` is authoritative; generated Xcode projects and Info.plists are
ignored. Child justfiles expose platform run/test/check/build. Caches and derived
data live outside the synced source tree with environment overrides. Do not
open Xcode on a headless build host. Simulator tests can use local signing;
unsigned builds need no Apple account. Ad Hoc, phone installation, Developer ID,
notarization and installed distribution are separate verification steps.

When changing a user-facing workflow, review macOS, web and iOS together. Keep
macOS and web equivalent in supported actions, saved settings and data semantics;
use each platform's controls without silently leaving a capability behind. Adapt
the same intent to iPhone's smaller screen rather than copying desktop geometry.
Document deliberate platform differences beside the affected behavior here,
including the available alternative and its reason. Verify each affected host
with its own component and interaction tests; shared-core tests alone do not
establish UI parity.

Test behavior before implementation, then verify real SQLite, JSC and browser
flows. Run the full applicable suites after the final source change. Use an
isolated simulator if another project is driving the shared default device.
Native synthetic hosts inject the workspace URL, credential store and services;
injected alert stores bypass installed-directory resolution. Use a fresh named
UserDefaults suite for both workspace and menu-bar scenes. Require its read guard
before test gestures; demo mode alone does not isolate device preferences or stores.
Debug Mac builds accept `IRIS_UI_TEST_PROFILE_ROOT` only for a direct temporary
directory named `iris-ui-<UUID>`. The profile validates ownership before resolving
its `iris.synthetic.<UUID>` suite, rejects unowned data, and injects local-only
workspace/device stores. Reopened trees reject symlinks, multiply linked files
and escaped children before storage resolution; workspace URL resolution checks
the tree again. Each synthetic workspace window owns a fresh model and services;
windows share only the profile storage root and named preferences. Both scenes
share that suite. Supply the environment
through the generated xctestrun's documented `UITargetAppEnvironmentVariables`;
runtime still requires an explicitly admitted synthetic instance.
iOS record screens use inline navigation titles and no extra top list content
margin; keep title, controls and first list row separate and compact.
iOS uses native bottom toolbar actions for Views, Find and Schema graph (Filter and
Sort are in the bar above the records);
workspace actions are in the ellipsis Menu and full sync/location details in the
read-only status sheet. One `SyncPill` (Mac sidebar bottom, iPhone bottom-bar status
slot, Mac menu bar) is the only sync surface: Synced, Syncing (only while rows move, edits upload
or before a first success), N pending, N waiting for <table> to sync (edits in a skipped
table), Offline · N pending, N rejected (opens Issues), Paused: cap reached (hub 429), Sync issue, Shared with CLI or Local only.
Sync failures reach the pill and status sheet, never `model.error`. Ordinary saves
show no progress text. `SyncStatusUITests` drives `navigation-hub.py`'s
accept/reject/offline modes through those states and retains screenshots.
Cmd+K (`WorkspaceCommands`, Edit > Find records) opens Quick Find for the active
workspace even when the sidebar starts hidden. The scene publishes its stable
workspace model while navigation is allowed; the Mac toolbar opens the same Quick Find.
Mac sidebar rows keep table purpose in help and expose pin and recents actions through
context menus and accessibility actions. `SidebarMenuBarUITests` checks hidden-sidebar relaunch, query
focus and visible-sidebar access.
The sidebar control and Cmd+\ (`WorkspaceCommands`, View > Toggle Sidebar) share
one visibility binding with a 0.2 s ease-out animation (none under Reduce Motion), persisted as
`iris.sidebarHidden`; compact iPhone switches sidebar and detail with the system push.
The Mac status item (`WorkspaceMenuBar`, opt-out in Settings) mirrors the most
recently active window: Open, Quick Find, five recents (their stored snapshot
labels, so they need no lookup) and pinned tables by title only. Its commands reach that window through the guarded navigation paths.
MenuBarExtra writes `isInserted` back on every scene update; bind it through a
setter that ignores unchanged values, and publish focused values that compare
equal across renders, or the Mac main menu rebuilds forever at launch.
Keep active errors and incomplete-table notices visible. Do not
reintroduce a permanent multiline sync footer. The graph sheet shares the offline
WebKit coordinator and bundled FK/group component with macOS; dismiss first,
then re-resolve the selected table through guarded navigation. `NativeControlsUITests`
checks menu/status/graph navigation and accessibility text sizing with screenshots.
`HeaderUITests` checks their geometry and retains screenshots. Its empty-workspace
case uses `HeaderUIFixtureTests` with `TEST_RUNNER_IRIS_TEST_HEADER_SIMULATOR`
set to the exact disposable simulator UDID; run the fixture before the UI tests.
`scripts/test-integrations-ios.sh` drives the system entry points on one disposable
simulator (`TEST_RUNNER_IRIS_TEST_WIDGET_SIMULATOR`): a fixture enables synthetic
widget, Spotlight, lookup and daily sources, then UI tests cover the daily section,
the Safari share sheet, Spotlight (its UI runs in `com.apple.Spotlight` and ingests
items minutes after indexing), the Home Screen widget gallery and the Lock Screen
editor (`com.apple.PosterBoard`). `TEST_RUNNER_IRIS_TEST_DAILY_AFTER_BOUNDARY`
checks the daily section after the fixture view's 03:00 boundary passed. Erase the
simulator before a run; Home and Lock Screen edits persist between runs.
`DueTimeUIFixtureTests` (with `TEST_RUNNER_IRIS_TEST_DUE_TIME_SIMULATOR`) replaces that
simulator's local workspace with a fresh sample plus a mixed `due` date and a Now view;
`DueTimeUITests` then drives Add time and Due-time alerts (CI keeps its screenshots as
`due-time-ios-screens`). Without notification permission nothing schedules.
`TableNavigationUIFixtureTests` seeds 50,000 synthetic provenance rows on the
explicit `TEST_RUNNER_IRIS_TEST_TABLE_NAV_SIMULATOR` only. Its local mode tests
repeated table navigation; the optional loopback `navigation-hub.py` mode holds
real sync HTTP while `TableNavigationUITests` verifies cached navigation and
persisted local saves before the response is released.

NativeWorkspace serializes whole database operations across every open instance
of the same file, yielding ownership only
at transaction-free HTTP boundaries. Suspended requests capture their transport;
responses reenter behind complete foreground operations. Close cancels their
transport and waits at most its grace for them to unwind, while duplicate sync
requests do not block local requests ahead of close. The sync file lock lasts through suspension. Progress carries phase,
table, page, row count and start time only. Cancel unwinds transport without
resetting checkpoints or discarding local changes. Synchronous JSC callback failures
reject only their captured request; roll back an unfinished transaction before
releasing file admission. The total deadline is fifteen
minutes, with per-request transport timeouts retained. Core commits each finished
table and resumes an interrupted table at its last applied page, so a round cut
short by the deadline or one failed request continues where it stopped.

App icon master: `assets/icon.svg` (Tabler eye with a table-cell iris). iOS uses an opaque 1024px raster; macOS uses a centered rounded 824px artwork in a transparent 1024px canvas, with all declared sizes generated from it. The web favicon is the rounded SVG derivative.

Web design tokens live in `apps/web/src/theme.css`; use Tabler UI icons,
accessible controls, keyboard focus and narrow-screen layouts. Native views use
SwiftUI semantic styles. The graph initially fits the viewport; zoom keeps the
same offline SVG and table navigation, with one step reaching readable size.
Native graph changes must regenerate the bundled island. The editor and graph
islands embed `theme.css`, so any theme token edit also needs `bun run
bundle:editor` and `bun run bundle:graph` (CI diffs both resources).
`islands.css` explicitly scopes Tailwind sources to the embedded components;
unrelated web files must not change native artifacts. Verify this with
`bun scripts/test-island-builds.ts` before publishing regenerated resources.

Accessibility is checked, not assumed. `scripts/test-cell-editing.ts` checks single-click editing and click-away saves
in a disposable Chrome profile against a running web dev server.
`scripts/check-a11y.ts` (in `just check`
and CI) starts its own dev server and headless Chrome and walks every web view
of the sample workspace with Tab/Enter/Space/Escape in light and dark (dark with
reduced motion): each focus stop needs a visible ring, Escape returns focus to
the opener, and axe-core allows no serious or critical violation. Given a
soma checkout it also walks a hub-connected workspace (sync pill states,
notifications, usage, attachments, rejected edits). Name controls by their
visible text (axe's label-in-name rule); give icon-only buttons an aria-label;
listboxes hold only options. Popovers return focus through `anchored()`;
modals the host unmounts instead of closing call `onDestroy(focusReturn())`.
`IRIS_DEV_NO_HMR=1` keeps a shared checkout's edits from reloading the page
under test. Native `AccessibilityAuditUITests` (iOS at AX5 text, and Mac with
keyboard flows: Cmd+K, Cmd+S, Cmd+\, Escape) run Xcode's accessibility audit on
each screen and attach its element tree; findings the app cannot act on (system
bars, keyboard, SwiftUI-owned containers, text the screenshot shows in full) are
attached as notes with their reason, never silently dropped. CI runs both in the
apple job and uploads them as the `accessibility-audit` artifact. At accessibility
text sizes iPhone layouts stack (filter bar, Quick Find captions) rather than
break words. On touch screens the Markdown island's
document text uses `-apple-system-body`, so it follows Dynamic Type, with headings
capped a step above it and spacing on the fixed rem scale; the record page's editor
height is a `@ScaledMetric`.

## Shared local Mac workspace

Iris-owned local Mac databases prefer WAL so an independent read snapshot
cannot block a record commit. Journal preparation runs through the file gate.
If a concurrent connection holds the file during conversion, reopen later to
retry. Explicitly selected databases keep their current journal policy.

An explicitly opened database is remembered in a private security-scoped bookmark.
Reopening a missing selection fails visibly rather than creating a replacement or
falling back to a different replica. The supported Soma CLI file contract shares
SQLite data/schema and its existing write validation; the CLI background service
owns hub sync in this mode, with its own credential. The observer connection
reads only `_sync_state.hub_url` to show Shared with CLI; the app never syncs it. No consumer credentials are
shared. App hub mode remains an independent replica and clears the local choice.
A separate canonical-path read connection observes PRAGMA data_version while the
window is active. External commits refresh catalog/rows without resetting editor
drafts; optimistic saved revisions still reject conflicting commits. Cancel old
observation on workspace/scene changes. Never poll inside a core transaction or
alter generated core code to implement host observation.

## Nix distribution

`nix/package.nix` preserves the published signed archive without fixup or stripping.
`nix/darwin.nix` exports generic enable/package/migrateFromHomebrew options; early
checks precede application publication and the exact non-zap cask removal precedes
Homebrew cleanup. Legacy cask publishing and managed installation are disabled.
Migration receipts and runtime data never belong in source.

Catalog editing uses canonical `saveCatalogProperty` and `saveCatalogRule` requests
with the displayed metadata revision. Both record an atomic `catalog_log` entry;
new properties also log nullable physical column DDL. Preserve existing record
values, select-option descriptions and ordering metadata. Failed edits retain the
form. Only explicitly app-owned local/demo setup provisions the canonical audit
manifest; imported replicas receive operator-provisioned logged schema through
sync. Schema changes invalidate old coverage, and enforced record rules remain
fail-closed until the ordinary sync establishes their validation dependencies.

Ordinary check workflows run on main pushes and pull requests, with superseded runs canceled. Long UI and accessibility suites run only through manual workflow dispatch.

## Install page icons

The shared OTA install publisher embeds one composed phone-and-download SVG
master and its opaque 180/192/512-pixel home-screen renders. Icon links use
the configured install base URL; verify routes and install links with
`python3 -B scripts/ota_install_test.py`. The publisher stays self-contained.
