import CryptoKit
import Foundation
import Observation
import os

#if canImport(WidgetKit)
  import WidgetKit
#endif

struct WorkspaceEditingContext {
  let workspace: NativeWorkspace
  let table: String
  let draftStore: EditorDraftStore?
}

struct ReplicaDownloadContext {
  let workspace: NativeWorkspace
  let endpoint: String
  let generation: Int
}

@Observable @MainActor
final class WorkspaceModel {
  private static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "IrisKit", category: "workspace")
  @ObservationIgnored private var editorRefresh: Task<Void, Never>?

  var client: NativeWorkspace? {
    didSet {
      if oldValue !== client {
        editorRefresh?.cancel()
        editorRefresh = nil
        stopAutomaticSync()
        localSyncRevision = 0
        uploadedSyncRevision = 0
        automaticRetryAfter = .distantPast
        syncError = nil
        cliSyncBound = false
        linkBinding = nil
        linkIdentityStore = nil
        linkError = nil
        recents?.cancel()
        recents = nil
        pins?.cancel()
        pins = nil
        widgets?.cancel()
        widgets = nil
        integrations?.cancel()
        integrations = nil
        widgetWorkspaceURL = nil
        workspaceGeneration += 1
        undoAction = nil
        undoing = false
        writingRecord = false
        syncing = false
        syncProgress = nil
        resetView()
      }
    }
  }
  private(set) var workspaceGeneration = 0
  private(set) var sidebarConfiguration: NativeSidebarConfiguration?
  private(set) var sidebarConfigurationError: String?
  private let sidebarLoader: @Sendable (Bool) throws -> NativeSidebarConfiguration?

  func loadSidebarConfiguration(sample: Bool) async {
    do {
      let configuration = try await Task.detached(priority: .utility) { [sidebarLoader] in
        try sidebarLoader(sample)
      }.value
      guard !Task.isCancelled else { return }
      sidebarConfiguration = configuration
      sidebarConfigurationError = nil
    } catch {
      guard !Task.isCancelled else { return }
      sidebarConfigurationError =
        "Sidebar configuration could not be read. Check iris/sidebar.json."
    }
  }

  var sidebarTables: NativeSidebarTables {
    NativeSidebarTables(tables, pins: pins?.active ?? [], configuration: sidebarConfiguration)
  }
  var quickFindRequest = 0
  var tableFindRequest = 0
  private(set) var linkBinding: NativeWorkspaceBinding?
  private(set) var linkError: String?
  private var linkIdentityStore: NativeLinkIdentityStore?
  private(set) var widgets: NativeWidgetSettings?
  /// Spotlight, Shortcuts lookup and daily-section choices for the same workspace.
  private(set) var integrations: NativeIntegrationSettings?
  #if os(macOS)
    func tabScope(sample: Bool) -> MacWorkspaceTabState.Scope? {
      guard client != nil else { return nil }
      if case .replica = linkBinding, let linkBinding { return .replica(linkBinding) }
      if let stamp = linkIdentityStore?.openedFileStamp { return .file(stamp) }
      if sample && databaseFile == nil { return .sample }
      return nil
    }
  #endif
  private let widgetLibrary: WidgetLibrary?
  private var widgetWorkspaceURL: URL?

  func prepareWidgets() throws {
    guard widgetLibrary != nil else {
      throw WorkspaceError(
        message: "Open a saved workspace in an app with widget support.", violations: [])
    }
    try configureWidgets(createIdentity: true)
  }

  /// Due-time alerts (and Spotlight and Shortcuts choices) need only a saved workspace,
  /// on the Mac too, where there is no widget library.
  var canPrepareIntegrations: Bool { client != nil && widgetWorkspaceURL != nil }
  func prepareIntegrations() throws { try configureWidgets(createIdentity: true) }

  private func configureWidgets(createIdentity: Bool) throws {
    guard integrations == nil else { return }
    guard let client, let file = widgetWorkspaceURL else {
      if createIdentity {
        throw WorkspaceError(message: "Open a saved workspace first.", violations: [])
      }
      return
    }
    let root = try resolveLocalURL().deletingLastPathComponent()
    let identity = try NativeLinkIdentityStore(root: root, workspace: file).retainingOpenedFile()
    let loaded = try identity.load()
    if let replaced = try identity.replacedBinding(), let widgetLibrary {
      let priorWorkspaceID: String
      switch linkBinding ?? replaced {
      case .local(let id): priorWorkspaceID = "local:" + id.uuidString.lowercased()
      case .replica(let id): priorWorkspaceID = "replica:" + id
      }
      try widgetLibrary.store(workspaceID: priorWorkspaceID).revoke()
    }
    guard let physical = try loaded ?? (createIdentity ? identity.create() : nil),
      case .local(let replica) = physical
    else { return }
    let binding = linkBinding ?? physical
    let workspaceID: String
    switch binding {
    case .local(let id): workspaceID = "local:" + id.uuidString.lowercased()
    case .replica(let id): workspaceID = "replica:" + id
    }
    let preferences = root.appendingPathComponent("widgets", isDirectory: true)
      .appendingPathComponent(replica.uuidString.lowercased() + ".json")
    if let widgetLibrary {
      widgets = NativeWidgetSettings(
        workspace: client, library: widgetLibrary, workspaceID: workspaceID,
        replicaID: replica.uuidString.lowercased(), preferencesURL: preferences, binding: binding,
        didChange: {
          #if canImport(WidgetKit)
            WidgetCenter.shared.reloadAllTimelines()
          #endif
        })
    }
    #if os(iOS)
      let spotlight: SpotlightIndexing? = CoreSpotlightIndex()
    #else
      let spotlight: SpotlightIndexing? = nil
    #endif
    integrations = NativeIntegrationSettings(
      workspace: client, workspaceID: workspaceID, binding: binding,
      preferencesURL: root.appendingPathComponent("integrations", isDirectory: true)
        .appendingPathComponent(replica.uuidString.lowercased() + ".json"),
      spotlight: spotlight, alerts: SystemDueAlertCenter())
    integrations?.scheduleRefresh()
    integrations?.scheduleDueAlerts()
    if linkBinding == nil { linkBinding = physical }
  }
  private struct LoadedRowsContext: Equatable {
    let workspace: Int
    let query: [Data]
    let catalog: Int
  }
  private struct LoadedExportContext: Equatable {
    let rows: LoadedRowsContext
    let request: Int
  }
  private var exportCatalogRevision = 0
  private var loadedRowsContext: LoadedRowsContext?
  /// The query `rows` shows.
  @ObservationIgnored private var rowsQuery: [String]?
  private var loadedExportContext: LoadedExportContext?
  private var currentRowsContext: LoadedRowsContext {
    LoadedRowsContext(
      workspace: workspaceGeneration, query: queryKey.map { Data($0.utf8) },
      catalog: exportCatalogRevision)
  }
  private var currentExportContext: LoadedExportContext {
    LoadedExportContext(rows: currentRowsContext, request: revision)
  }
  var canExportLoadedRows: Bool {
    client != nil && catalog != nil && !loading && !writingRecord && !undoing && !savingView
      && loadedExportContext == currentExportContext
  }

  func captureLoadedRowsForExport(at capturedAt: Date) throws -> RecordExportSnapshot {
    guard canExportLoadedRows, let table else {
      throw WorkspaceError(
        message: "Wait for the current table operation to finish before exporting.", violations: [])
    }
    return RecordExportSnapshot(
      table: table, properties: properties, rows: rows.map(\.record), scope: .loaded,
      completeness: .init(
        rows: .unknown, columns: .full,
        reasons: [
          "Only the loaded local rows are included; filters, pagination and sync may omit records.",
          "Catalog and sync status are acquired separately from rows. Attached bytes are not included.",
        ]),
      acquisition: .init(
        source: .localReplica,
        capturedAt: capturedAt.ISO8601Format(.init(includingFractionalSeconds: true)),
        freshness: .unknown, lastSync: syncStatus?.lastSuccessfulSync,
        skippedTables: syncStatus?.skippedTables ?? [], pendingUiEdits: syncStatus?.pendingUiEdits,
        rejectedEdits: syncStatus?.rejected))
  }

  var hasWorkspaceLinkTarget: Bool {
    client != nil && (linkBinding != nil || linkIdentityStore != nil)
  }

  var canCopyLink: Bool {
    hasWorkspaceLinkTarget && !loading && !writingRecord && !undoing && !savingView
  }

  func prepareBulkRows(ids: [String]) throws -> BulkRecordModel {
    let captured = try captureLoadedRowsForExport(at: Date())
    let loaded = Set(captured.rows.compactMap { $0["id"]?.text }.map { Data($0.utf8) })
    guard let context = editingContext, canWrite, !trash, !ids.isEmpty,
      Set(ids.map { Data($0.utf8) }).count == ids.count,
      ids.allSatisfy({ loaded.contains(Data($0.utf8)) })
    else {
      throw WorkspaceError(
        message: "Select editable records from the loaded table.", violations: [])
    }
    let capturedContext = currentRowsContext
    return BulkRecordModel(
      workspace: context.workspace, table: context.table, ids: ids,
      isCurrent: { [weak self] in
        guard let self else { return false }
        return self.client === context.workspace && self.currentRowsContext == capturedContext
      },
      write: { [self] patch, revision in
        // Ordinary model saves own reconciliation and automatic sync scheduling.
        try await save(patch, original: ["updated_at": .string(revision)], context: context)
      })
  }

  func linkURL(for destination: NativeDestination, context: WorkspaceEditingContext?) throws -> URL
  {
    guard let context, context.workspace === client,
      table.map({ Data($0.utf8) }) == Data(context.table.utf8),
      Data(destination.table.utf8) == Data(context.table.utf8)
    else {
      throw WorkspaceError(message: "The workspace changed. Copy the link again.", violations: [])
    }
    try requireNavigationReady(workspace: context.workspace, generation: workspaceGeneration)
    guard !loading else {
      throw WorkspaceError(message: "Wait for the workspace to open.", violations: [])
    }
    do {
      if let linkIdentityStore { linkBinding = try linkIdentityStore.create() }
      var destination = destination
      var definition = try currentViewDefinition()
      if destination.viewID == appliedView?.id, destination.state == nil,
        definition != (appliedView?.definition ?? CoreSavedViewDefinition(version: 1))
      {
        definition.actions = nil
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let state = String(decoding: try encoder.encode(definition), as: UTF8.self)
        destination = NativeDestination(
          table: destination.table, viewID: destination.viewID,
          rowID: destination.rowID, state: state)
      }
      let url = try NativeDeepLink(destination: destination, workspace: linkBinding).url
      linkError = nil
      return url
    } catch {
      linkError = error.localizedDescription
      throw error
    }
  }

  func linkedDestination(_ link: NativeDeepLink) throws -> NativeDestination {
    guard let client, !loading else {
      throw WorkspaceError(message: "Open the workspace that this link belongs to.", violations: [])
    }
    try requireNavigationReady(workspace: client, generation: workspaceGeneration)
    do {
      // Re-read preferences and the opened file stamp. Incoming URLs never create identity.
      if let linkIdentityStore { linkBinding = try linkIdentityStore.load() }
      let destination = try link.destination(matching: linkBinding)
      linkError = nil
      return destination
    } catch {
      linkError = error.localizedDescription
      throw error
    }
  }
  var catalog: WorkspaceCatalog? {
    didSet {
      catalogRevision += 1
      if !recordExportCatalogsMatch(oldValue, catalog) {
        exportCatalogRevision += 1
        widgets?.scheduleRefresh(partial: isReplica)
        integrations?.scheduleRefresh()
      }
    }
  }
  var table: String? {
    didSet {
      if oldValue != table {
        resetView()
        promptVisit = nil
        downloadPrompt = nil
      }
    }
  }
  var rows: [WorkspaceRow] = []
  var search = ""
  var trash = false
  private(set) var sortRules: [CoreSort] = []
  var sortColumn: String {
    get { sortRules.first?.column ?? "" }
    set {
      if newValue.isEmpty {
        sortRules = []
      } else {
        sortRules =
          [
            CoreSort(
              column: newValue, direction: sortRules.first?.direction ?? .asc,
              mode: newValue == sortRules.first?.column ? sortRules.first?.mode : nil)
          ]
          + sortRules.dropFirst().filter { $0.column != newValue }
      }
    }
  }
  var sortAscending: Bool {
    get { sortRules.first?.direction != .desc }
    set { if !sortRules.isEmpty { sortRules[0].direction = newValue ? .asc : .desc } }
  }
  var filters: [WorkspaceFilter] = []
  var filterGroups: [WorkspaceFilterGroup] = []
  var viewActions: [CoreRowAction] = []
  var viewLayout: [CoreViewLayoutItem]?
  /// Empty follows this device's current zone.
  var viewTimeZone = ""
  var viewDayStartMinutes = 0
  var viewPresentation = CoreViewPresentation(kind: "table")
  private(set) var calendarDay = ""
  var viewFields: [CatalogField] {
    properties.map(CatalogField.init)
      + ["id", "created_at", "updated_at", "deleted_at", "hub_at"].filter { id in
        !properties.contains { $0["col"]?.text == id }
      }.map { id in
        CatalogField(property: [
          "col": .string(id), "type": .string(id == "id" ? "text" : "datetime"),
        ])
      }
  }
  var hasRelativeFilters: Bool {
    (filters + filterGroups.flatMap(\.filters)).contains { $0.relative != nil }
  }
  /// Advances when a timed value a relative-Now filter compares with comes due.
  private(set) var dueGeneration = 0
  /// When the next such value comes due, as last planned.
  private(set) var nextDue: Date?
  private(set) var rowsGeneration = 0
  var nowColumns: [String] {
    var seen: [String] = []
    for filter in filters + filterGroups.flatMap(\.filters)
    where filter.now && !seen.contains(filter.column) {
      seen.append(filter.column)
    }
    return seen
  }
  var calendarRefreshKey: [String] {
    [
      String(workspaceGeneration), table ?? "", viewTimeZone, String(viewDayStartMinutes),
      String(hasRelativeFilters),
    ]
      // A Now view plans its next due time again after every reload (sync, edits).
      + (nowColumns.isEmpty ? [] : nowColumns + [String(rowsGeneration)])
  }
  func refreshCalendar(now: Date = Date()) throws {
    calendarDay =
      hasRelativeFilters
      ? try calendarContext(timeZone: viewTimeZone, now: now, dayStartMinutes: viewDayStartMinutes)
        .today : ""
  }
  /// A due time that passed (while asleep, in the background or just now) re-runs the view.
  func passDueTimes(now: Date = Date()) {
    guard let due = nextDue, due <= now else { return }
    nextDue = nil
    dueGeneration += 1
  }
  func runCalendarRefresh() async {
    guard hasRelativeFilters else { return }
    let key = calendarRefreshKey
    do {
      while !Task.isCancelled, key == calendarRefreshKey {
        try refreshCalendar()
        passDueTimes()
        let day = try calendarContext(timeZone: viewTimeZone, dayStartMinutes: viewDayStartMinutes)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let end = formatter.date(from: day.end) else { return }
        if let client, let table, !nowColumns.isEmpty {
          nextDue = try await DueTimes.nextDue(
            workspace: client, table: table, columns: nowColumns, timeZone: viewTimeZone,
            dayStartMinutes: viewDayStartMinutes)
          guard !Task.isCancelled, key == calendarRefreshKey else { return }
        }
        let wake = min(end, nextDue ?? end)
        try await Task.sleep(for: .seconds(max(0.01, wake.timeIntervalSinceNow)))
      }
    } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
  }
  var canRunRowAction: Bool {
    client != nil && !loading && !writingRecord && !undoing && !savingView && appliedView != nil
      && !viewModified && !trash && writeability?.writable == true
  }
  func runRowAction(_ actionID: String, row: WorkspaceRow, context: WorkspaceEditingContext?)
    async throws
  {
    let context = try requireViewContext(context)
    guard canRunRowAction, let view = appliedView, let viewRevision = view.updatedAt,
      let revision = row.record["updated_at"]?.text
    else {
      throw WorkspaceError(
        message: "Save or reopen this view before running its actions.", violations: [])
    }
    let generation = workspaceGeneration
    let query = queryKey
    let selectedView = viewGeneration
    writingRecord = true
    defer { if generation == workspaceGeneration { writingRecord = false } }
    _ = try await context.workspace.runRowAction(
      CoreRunRowActionArgs(
        viewId: view.id, actionId: actionID, rowId: row.id, expectedUpdatedAt: revision,
        expectedViewUpdatedAt: viewRevision))
    guard client === context.workspace, generation == workspaceGeneration else { return }
    recordLocalChange()
    if selectedView == viewGeneration, query == queryKey {
      let retainedCount = rows.count
      #if os(macOS)
        await removeFilteredActionRow(row, context: context, viewGeneration: selectedView)
      #endif
      await reloadAfterCommit(
        workspace: context.workspace, generation: generation, query: query,
        retainingAtLeast: retainedCount)
    }
  }

  #if os(macOS)
    private func removeFilteredActionRow(
      _ row: WorkspaceRow, context: WorkspaceEditingContext, viewGeneration selectedView: Int
    ) async {
      guard !filters.isEmpty || !filterGroups.isEmpty || !search.isEmpty,
        let expected = loadedRowsContext, expected == currentRowsContext,
        var view = try? currentRowsView(table: context.table),
        MacTableSearch.exactLookup(for: view) == nil
      else { return }
      let request = revision
      view.limit = 1
      view.filters =
        (view.filters ?? []) + [CoreFilter(column: "id", op: .eq, value: .string(row.id))]
      guard let matching = try? await context.workspace.rows(view: view), matching.isEmpty,
        context.workspace === client, request == revision, selectedView == viewGeneration,
        expected == currentRowsContext, !Task.isCancelled
      else { return }
      // The write has committed and the canonical query excludes this row.
      // The page refresh still supplies replacement rows and the latest Undo receipt.
      rows.removeAll { $0.byteExactID == row.byteExactID }
      rowsGeneration += 1
    }
  #endif

  private(set) var savedViews: [CoreSavedViewRecord] = []
  private(set) var appliedView: CoreSavedViewRecord?
  private(set) var savedViewsUnavailable: String?
  private(set) var relatedViewDefault: CoreViewDefault?
  private(set) var relatedDefaultWriteability: CoreWriteability?
  private(set) var viewDefault: CoreViewDefault?
  private(set) var defaultWriteability: CoreWriteability?
  private(set) var defaultViewNotice: String?
  private(set) var savingView = false
  private var viewGeneration = 0
  private var viewsRequest = 0
  private(set) var writeability: CoreWriteability?
  private(set) var viewsWriteability: CoreWriteability?
  private var writeabilityError: String?
  private var writeabilityRequest = 0
  var loading = false
  /// True from launch until `restoreAtLaunch` resolves.
  var restoring = true
  var error: String?
  var location = ""
  var canLoadMore = false
  var syncing = false
  private(set) var syncProgress: WorkspaceSyncProgress?
  private var syncCancelledByUser = false
  var syncResult: WorkspaceSyncResult?
  var syncStatus: WorkspaceSyncStatus?
  private(set) var undoAction: CoreUndoAction?
  private(set) var undoing = false
  private var writingRecord = false
  private var automaticSyncSession: UUID?
  private var automaticSyncTask: Task<Void, Never>?
  private var automaticSyncDebounce: Duration = .milliseconds(750)
  private var automaticRetryAfter = Date.distantPast
  private var localSyncRevision = 0
  private var uploadedSyncRevision = 0
  /// Connectivity from the host's path monitor. Offline pauses automatic rounds.
  private(set) var online = true
  /// The foreground loop's change socket; nil while no loop runs.
  private(set) var liveness: SyncLiveness?
  /// The last automatic round's failure. Shown only through the sync pill.
  private(set) var syncError: String?
  /// Bumped when a round received or sent data, so views refresh only then.
  private(set) var syncDataRevision = 0 {
    didSet {
      integrations?.scheduleRefresh()
      integrations?.scheduleDueAlerts()
    }
  }
  /// A shared CLI file whose own background service owns sync.
  private(set) var cliSyncBound = false
  /// A long backup action in progress (copy, export, restore); the pill shows it.
  var backupActivity: String?
  /// The SQLite file behind this workspace; nil for the in-memory sample.
  var databaseFile: URL? { widgetWorkspaceURL }
  /// An explicitly opened file, such as the CLI's soma.db: its owner restores it.
  private(set) var openedExternalFile = false
  /// Whether a whole-replica restore would discard nothing unsaved or unsynced.
  var canReplaceReplica: Bool {
    client != nil && !loading && !writingRecord && !undoing && !savingView && !syncing
      && (syncStatus?.pendingUiEdits ?? 0) == 0
  }

  /// After a whole-replica restore: reread the catalog and open the first table on its
  /// default view, as a fresh open does, then sync the restored rows soon.
  func reloadAfterRestore() async {
    guard let client else { return }
    do {
      resetView()
      undoAction = nil
      catalog = try await client.catalog()
      table =
        tables.first(where: { $0["id"]?.text == "notes" })?["id"]?.text ?? tables.first?["id"]?.text
      if let table {
        let preferred = try await client.ensureDefaultView(table: table)
        try installSavedView(
          preferred.view,
          context: WorkspaceEditingContext(workspace: client, table: table, draftStore: draftStore))
        defaultViewNotice = preferred.unavailable
      }
      syncStatus = try await client.status()
      await pins?.refresh()
      await reload()
      recordLocalChange()
    } catch { self.error = error.localizedDescription }
  }

  var syncPill: SyncPill {
    if let backupActivity {
      return SyncPill(kind: .syncing, title: backupActivity, symbol: "externaldrive")
    }
    return SyncPill.make(
      replica: isReplica, syncing: syncing, movedRows: syncProgress?.processedRows ?? 0,
      online: online, failure: syncError.map(SyncFailure.init), status: syncStatus,
      cliBound: cliSyncBound, liveness: liveness, indexing: searchIndexing)
  }

  /// Records the search index has yet to index (0 when caught up). Until then search and
  /// links answer from what is indexed.
  private(set) var searchIndexing = 0
  /// Moves when the index catches up, so backlinks and searched rows read it again.
  private(set) var searchIndexRevision = 0
  @ObservationIgnored private var searchIndexTask: Task<Void, Never>?
  @ObservationIgnored private var searchIndexAgain = false
  static let searchIndexBudget = 25
  static let searchIndexQuiet = Duration.milliseconds(150)
  /// Above this many records left, steps wait for foreground quiet; smaller queues (local
  /// edits, a sync round, a small workspace) are indexed at once.
  static let searchIndexCatchUp = 1_000

  /// Only this loop builds the search index: after open, sync rounds and local or shared-file
  /// changes, and while work remains. Each step is short (one request owns the database),
  /// queued as a passive request that foreground reads pass; during a large catch-up a step
  /// runs only once foreground work has been quiet for `searchIndexQuiet`.
  func scheduleSearchIndex() {
    searchIndexAgain = true
    guard searchIndexTask == nil, let client else { return }
    searchIndexTask = Task { @MainActor [weak self] in
      var waiting = ContinuousClock.now
      var catchingUp = false
      while true {
        guard let self, self.client === client, !Task.isCancelled else { break }
        // A large catch-up indexes while idle: foreground work arriving in a burst runs
        // first, though constant foreground work still lets a step through every second.
        let quiet = await client.lastForegroundActivity.duration(to: .now)
        if catchingUp, quiet < Self.searchIndexQuiet, waiting.duration(to: .now) < .seconds(1) {
          try? await Task.sleep(for: Self.searchIndexQuiet - quiet)
          continue
        }
        self.searchIndexAgain = false
        let status: CoreSearchIndexStatus
        do { status = try await client.searchIndexStep(budgetMs: Self.searchIndexBudget) } catch {
          // A failed step rolls back and keeps its work; the next change retries it.
          // Until then nothing is catching up, so the UI stops saying so.
          Self.log.error(
            "Search index step failed: \(error.localizedDescription, privacy: .public)")
          if self.client === client { self.searchIndexing = 0 }
          break
        }
        guard self.client === client else { break }
        let left = status.indexing ? status.pending : 0
        catchingUp = status.pending > Self.searchIndexCatchUp
        if self.searchIndexing > 0, left == 0 {
          self.searchIndexRevision += 1
          if !self.search.isEmpty { await self.reload() }
        }
        self.searchIndexing = left
        if status.done, !self.searchIndexAgain { break }
        try? await Task.sleep(for: .milliseconds(10))
        waiting = .now
      }
      self?.searchIndexTask = nil
    }
  }

  /// A small workspace (the sample, a few local tables) is indexed before open returns, as if
  /// search were synchronous; a large catch-up stops here and continues in the background loop.
  private func indexSmallWorkspace(_ workspace: NativeWorkspace) async {
    do {
      while client === workspace {
        let status = try await workspace.searchIndexStep(budgetMs: 100, background: false)
        searchIndexing = status.indexing ? status.pending : 0
        if status.done || status.pending > Self.searchIndexCatchUp { return }
      }
    } catch {
      Self.log.error("Search index step failed: \(error.localizedDescription, privacy: .public)")
    }
  }

  /// Returns once the index loop has nothing left to do (tests that need an idle UI).
  func searchIndexSettled() async {
    while let task = searchIndexTask { await task.value }
  }

  private func stopSearchIndex() {
    searchIndexTask?.cancel()
    searchIndexTask = nil
    searchIndexing = 0
  }

  /// Coming back online pulls immediately instead of waiting out a failure backoff.
  func setOnline(_ value: Bool) {
    guard value != online else { return }
    online = value
    guard value, automaticSyncSession != nil, !syncing else { return }
    automaticRetryAfter = .distantPast
    automaticSyncTask?.cancel()
    automaticSyncTask = Task { @MainActor [weak self] in await self?.synchronize() }
  }

  @discardableResult
  func undo(_ action: CoreUndoAction, context: WorkspaceEditingContext?) async throws
    -> WorkspaceRecord
  {
    guard let context, context.workspace === client, context.table == table,
      action == undoAction, !undoing, !writingRecord, !savingView
    else {
      throw WorkspaceError(
        message:
          "This saved change is no longer ready to undo. Reopen it after the current operation finishes.",
        violations: [])
    }
    let generation = workspaceGeneration
    let query = queryKey
    undoing = true
    defer { if generation == workspaceGeneration { undoing = false } }
    do {
      let receipt = try await context.workspace.undo(receiptID: action.receiptId)
      guard context.workspace === client, generation == workspaceGeneration,
        context.table == table
      else {
        throw WorkspaceError(
          message:
            "The workspace changed while undoing. Reopen the record to review its saved state.",
          violations: [])
      }
      undoAction = nil
      // The inverse is already committed. A presentation refresh failure must
      // not prevent automatic upload of that durable local change.
      recordLocalChange()
      if ["views", "view_defaults", "related_view_defaults"].contains(action.table),
        query == queryKey
      {
        try await refreshSavedViews(context: context)
        guard context.workspace === client, generation == workspaceGeneration,
          context.table == table
        else {
          throw WorkspaceError(
            message: "The workspace changed while refreshing Undo.", violations: [])
        }
        if appliedView?.id.utf8.elementsEqual(action.rowId.utf8) == true {
          let restored = savedViews.first { $0.id.utf8.elementsEqual(action.rowId.utf8) }
          try installSavedView(restored, context: context)
        }
      }
      await reloadAfterCommit(
        workspace: context.workspace, generation: generation,
        query: action.table == "views" ? queryKey : query)
      guard context.workspace === client, generation == workspaceGeneration, context.table == table
      else {
        throw WorkspaceError(
          message: "The workspace changed while refreshing Undo. Reopen the record.", violations: []
        )
      }
      return receipt
    } catch {
      if context.workspace === client, generation == workspaceGeneration {
        await reload()
      }
      throw error
    }
  }
  var connection: HubCredentials?
  var isReplica = false
  var groups: [String: String] = [:]
  private(set) var recoverableDrafts: [StoredEditorDraft] = []
  private(set) var recents: NativeRecentsModel?
  private(set) var pins: NativePinsModel?
  private var draftStore: EditorDraftStore?
  let services: HubServicesModel
  private var groupsURL: URL?
  var imageTransport: HubTransport? { transport }
  private(set) var attachments: AttachmentController?

  private func configureAttachments(path: String?) throws {
    attachments?.stop()
    attachments = nil
    guard let path else { return }
    let hash = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
    let root =
      path.hasPrefix(":demo:")
      ? FileManager.default.temporaryDirectory.appendingPathComponent(
        "iris-demo-attachments/" + hash)
      : try resolveLocalURL().deletingLastPathComponent().appendingPathComponent(
        "attachments/" + hash)
    let controller = AttachmentController(store: AttachmentStore(root: root))
    attachments = controller
    if let transport {
      controller.upload = { entry, file in try await transport.uploadAttachment(entry, file: file) }
      controller.retry()
    }
    Task { try? await controller.refresh() }
  }
  private var transport: HubTransport?

  func retainedFile(
    _ key: String, context: WorkspaceEditingContext?, maximumBytes: Int = 128 * 1024 * 1024
  ) async throws -> RetainedFile {
    guard let context, context.workspace === client else { throw CancellationError() }
    let generation = workspaceGeneration
    if let attachments,
      let entry = try await attachments.store.entries().first(where: {
        $0.key.utf8.elementsEqual(key.utf8)
      })
    {
      guard entry.bytes <= maximumBytes else {
        throw WorkspaceError(message: "File exceeds the viewing size limit.", violations: [])
      }
      let data = try await attachments.store.localBytes(for: entry.id)
      guard generation == workspaceGeneration, context.workspace === client else {
        throw CancellationError()
      }
      return try RetainedFile(data: data, contentType: entry.contentType, name: entry.name)
    }
    guard let transport else {
      throw WorkspaceError(message: "Connect to your hub to open this file.", violations: [])
    }
    let file = try await transport.retainedFile(key: key, maximumBytes: maximumBytes)
    guard generation == workspaceGeneration, context.workspace === client,
      self.transport?.endpoint == transport.endpoint
    else {
      file.dispose()
      throw WorkspaceError(
        message: "The workspace connection changed. Reopen the file.", violations: [])
    }
    return file
  }
  private var revision = 0
  private var scopedURL: URL?
  private var localObserver: LocalDatabaseObserver?
  private var localSelection: LocalDatabaseSelection {
    get throws { LocalDatabaseSelection(root: try resolveLocalURL().deletingLastPathComponent()) }
  }
  private let resolveLocalURL: @MainActor () throws -> URL
  private let makeTransport: @MainActor (HubCredentials) throws -> HubTransport
  private let makeChangeSignal: @MainActor (HubTransport) -> HubChangeSignal?
  private let credentialStore: any HubCredentialStorage

  private(set) var downloadPreferences = ReplicaPreferences()
  private var downloadStore: ReplicaPreferenceStore?
  var downloadContext: ReplicaDownloadContext? {
    guard isReplica, let client, let transport else { return nil }
    return ReplicaDownloadContext(
      workspace: client, endpoint: transport.endpoint, generation: workspaceGeneration)
  }
  var skippedTables: [String] { isReplica ? syncStatus?.skippedTables ?? [] : [] }
  var skippedDetails: [CoreSkippedTableDetail] {
    isReplica ? syncStatus?.skippedDetails ?? [] : []
  }
  var currentSkip: CoreSkippedTableDetail? {
    table.flatMap { table in skippedDetails.first { $0.table == table } }
  }

  /// Core keeps a skipped table read-only; this says why, or that the next round downloads it.
  var partialTableNotice: String? {
    guard isReplica, let table, skippedTables.contains(table) else { return nil }
    if let detail = currentSkip, downloadPreferences.willDownload(detail) {
      return "Downloading this table on this device. It becomes editable once its rows arrive."
    }
    return "Not synced on this device. Its records here are read-only and may be incomplete."
  }

  /// Tables whose download prompt this device hides, per hub endpoint; never synced.
  private(set) var hiddenDownloadPrompts: [String] = []
  private var promptStore: DownloadPromptStore?
  /// The prompt for the skipped table just opened. Each visit decides once.
  var downloadPrompt: DownloadPromptRequest?
  private var promptVisit: String?

  func makeDownloadPrompt() -> DownloadPromptRequest? {
    guard let detail = currentSkip, let context = downloadContext else { return nil }
    return DownloadPromptRequest(
      detail: detail, choices: downloadPreferences.downloadChoices(for: detail), context: context)
  }

  /// Opening a skipped table asks unless this device hid its prompt; a table that becomes
  /// skipped while open only shows its notice.
  private func considerDownloadPrompt() {
    guard let table, promptVisit != table else { return }
    promptVisit = table
    guard !hiddenDownloadPrompts.contains(table) else { return }
    downloadPrompt = makeDownloadPrompt()
  }

  /// Not now keeps the table read-only; hiding stops the prompt for this table on this device.
  func dismissDownloadPrompt(hide: Bool) {
    if hide, let table = downloadPrompt?.detail.table, !hiddenDownloadPrompts.contains(table) {
      hiddenDownloadPrompts.append(table)
      // ponytail: an unsaved choice only means the prompt shows again after reopening.
      try? promptStore?.save(hiddenDownloadPrompts)
    }
    downloadPrompt = nil
  }

  func showDownloadPrompt(for table: String) {
    hiddenDownloadPrompts.removeAll { $0 == table }
    try? promptStore?.save(hiddenDownloadPrompts)
  }

  /// Saves the approved setting and runs a round; the table turns editable once its rows arrive.
  func approveDownload(_ choice: DownloadChoice, for prompt: DownloadPromptRequest) async throws {
    while syncing { try await Task.sleep(for: .milliseconds(100)) }
    try saveDownloads(
      downloadPreferences.applying(choice, to: prompt.detail.table), context: prompt.context)
    if downloadPrompt?.id == prompt.id { downloadPrompt = nil }
    await synchronize()
  }

  func saveDownloads(_ preferences: ReplicaPreferences, context: ReplicaDownloadContext) throws {
    guard isReplica, context.workspace === client, context.endpoint == transport?.endpoint,
      context.generation == workspaceGeneration, let downloadStore
    else {
      throw WorkspaceError(
        message: "The workspace changed. Reopen Downloads before saving.", violations: [])
    }
    guard !syncing else {
      throw WorkspaceError(
        message: "Wait for sync to finish before changing download settings.", violations: [])
    }
    try downloadStore.save(preferences)
    downloadPreferences = preferences
  }

  private let sampleDraftStore: (() throws -> EditorDraftStore)?

  init(
    localURL: @escaping @MainActor () throws -> URL = WorkspaceModel.localURL,
    makeTransport: @escaping @MainActor (HubCredentials) throws -> HubTransport = {
      try HubTransport(endpoint: $0.endpoint, token: $0.token)
    },
    credentialStore: any HubCredentialStorage = HubCredentialStore(),
    widgetLibrary: WidgetLibrary? = WidgetLibrary.installed(),
    services: HubServicesModel? = nil,
    changeSignal: @escaping @MainActor (HubTransport) -> HubChangeSignal? = {
      HubChangeSignal(transport: $0)
    },
    sidebarLoader: @escaping @Sendable (Bool) throws -> NativeSidebarConfiguration? =
      NativeSidebarConfiguration.loadInstalled,
    sampleDraftStore: (() throws -> EditorDraftStore)? = nil
  ) {
    resolveLocalURL = localURL
    self.makeTransport = makeTransport
    makeChangeSignal = changeSignal
    self.sidebarLoader = sidebarLoader
    self.credentialStore = credentialStore
    self.widgetLibrary = widgetLibrary
    self.services = services ?? HubServicesModel()
    self.sampleDraftStore = sampleDraftStore
  }

  var queryKey: [String] {
    let groups = try? filterGroups.map { try $0.core(fields: viewFields) }
    var key: [String] = [
      table ?? "", search, String(trash), appliedView?.id ?? "", String(viewGeneration),
      viewTimeZone, String(viewDayStartMinutes), calendarDay, String(dueGeneration),
      String(describing: groups),
    ]
    key += sortRules.flatMap { [$0.column, $0.direction.rawValue, $0.mode?.rawValue ?? ""] }
    key += filters.flatMap {
      [$0.column, $0.operation.rawValue, $0.value, $0.relative?.rawValue ?? ""]
    }
    return key
  }

  private func resetView(retainingSavedViews: Bool = false) {
    invalidateWriteability()
    revision += 1
    viewGeneration += 1
    viewsRequest += 1
    if !retainingSavedViews {
      savedViews = []
      savedViewsUnavailable = nil
    }
    appliedView = nil
    visibleRecordColumns = nil
    columnWidths = [:]
    wrapColumns = []
    viewDefault = nil
    relatedViewDefault = nil
    defaultViewNotice = nil
    savingView = false
    viewSaveError = nil
    search = ""
    trash = false
    sortColumn = ""
    sortAscending = true
    filters = []
    filterGroups = []
    viewActions = []
    viewLayout = nil
    viewTimeZone = ""
    viewDayStartMinutes = 0
    viewPresentation = CoreViewPresentation(kind: "table")
    calendarDay = ""
    rows = []
    canLoadMore = false
    loading = false
  }

  func applyViewOptions(
    sortColumn: String, ascending: Bool, filters: [WorkspaceFilter],
    context: WorkspaceEditingContext?
  ) throws {
    guard let context, context.workspace === client, context.table == table else {
      throw WorkspaceError(
        message: "The workspace or table changed. Reopen view options.", violations: [])
    }
    let fields = properties.map(CatalogField.init)
    for filter in filters {
      _ = try filter.coreFilter(field: fields.first { $0.id == filter.column })
    }
    self.sortColumn = sortColumn
    sortAscending = ascending
    self.filters = filters
  }

  func applyWorkflowOptions(
    sorts: [CoreSort], filters: [WorkspaceFilter], groups: [WorkspaceFilterGroup],
    actions: [CoreRowAction], layout: [CoreViewLayoutItem]?, timeZone: String,
    dayStartMinutes: Int = 0, presentation: CoreViewPresentation? = nil,
    context: WorkspaceEditingContext?
  ) throws {
    _ = try requireViewContext(context)
    for filter in filters {
      _ = try filter.coreFilter(field: viewFields.first { $0.id == filter.column })
    }
    for group in groups { _ = try group.core(fields: viewFields) }
    guard (0..<1440).contains(dayStartMinutes) else {
      throw WorkspaceError(message: "Choose a valid day start time.", violations: [])
    }
    if (filters + groups.flatMap(\.filters)).contains(where: { $0.relative != nil }) {
      _ = try calendarContext(timeZone: timeZone, dayStartMinutes: dayStartMinutes)
    }
    sortRules = sorts
    self.filters = filters
    filterGroups = groups
    viewActions = actions
    viewLayout = layout
    viewTimeZone = timeZone
    viewDayStartMinutes = dayStartMinutes
    if let presentation { viewPresentation = presentation }
    try refreshCalendar()
  }

  var editingContext: WorkspaceEditingContext? {
    guard let client, let table else { return nil }
    return WorkspaceEditingContext(workspace: client, table: table, draftStore: draftStore)
  }
  var displayColumn: String {
    tables.first { $0["id"]?.text == table }?["display"]?.text.nonempty ?? "id"
  }
  var tables: [WorkspaceRecord] { catalog?.tables ?? [] }
  @ObservationIgnored private var catalogRevision = 0
  @ObservationIgnored private var cachedProperties:
    (catalog: Int, table: Data?, properties: [WorkspaceRecord])?
  /// Read per row and column header: filtered and sorted once per catalog and table.
  var properties: [WorkspaceRecord] {
    // Reading both observed values keeps views tracking them on a cached answer too.
    let catalog = catalog
    let table = table
    let key = table.map { Data($0.utf8) }
    if let cached = cachedProperties, cached.catalog == catalogRevision, cached.table == key {
      return cached.properties
    }
    let properties = Self.properties(in: catalog, table: table)
    cachedProperties = (catalogRevision, key, properties)
    return properties
  }
  private static func properties(in catalog: WorkspaceCatalog?, table: String?) -> [WorkspaceRecord]
  {
    (catalog?.properties ?? []).filter { $0["tbl"]?.text == table }.sorted {
      let left = Double($0["sort"]?.text ?? "") ?? 0
      let right = Double($1["sort"]?.text ?? "") ?? 0
      return left == right ? ($0["col"]?.text ?? "") < ($1["col"]?.text ?? "") : left < right
    }
  }
  var rules: [WorkspaceRecord] {
    (catalog?.rules ?? []).filter { $0["tbl"]?.text == table || $0["scope"]?.text == "estate" }
  }
  var canWrite: Bool {
    guard let table else { return false }
    return tables.first(where: { $0["id"]?.text == table })?["readOnly"] == .bool(false)
      && !properties.isEmpty && writeability?.writable == true
  }

  var editingUnavailable: String? {
    guard client != nil, table != nil else { return nil }
    return writeabilityError ?? writeability?.reason?.message
      ?? (writeability == nil ? "Checking editing availability…" : nil)
  }

  /// A refusal worth a passive notice: not the transient check, whose brief
  /// appearance would shift the controls below it.
  var editingRefusal: String? {
    writeability == nil && writeabilityError == nil ? nil : editingUnavailable
  }

  var savedViewEditingUnavailable: String? {
    writeabilityError ?? viewsWriteability?.reason?.message
      ?? (viewsWriteability == nil ? "Checking editing availability…" : nil)
  }

  private func invalidateWriteability() {
    writeabilityRequest += 1
    writeability = nil
    viewsWriteability = nil
    defaultWriteability = nil
    relatedDefaultWriteability = nil
    writeabilityError = nil
  }

  func refreshWriteability() async {
    guard let client, let table else {
      invalidateWriteability()
      return
    }
    writeabilityRequest += 1
    let request = writeabilityRequest
    let generation = workspaceGeneration
    do {
      let current = try await client.writeability(table: table)
      let views = table == "views" ? current : try await client.writeability(table: "views")
      let defaults = try? await client.writeability(table: "view_defaults")
      let related = try? await client.writeability(table: "related_view_defaults")
      guard self.client === client, self.table == table,
        generation == workspaceGeneration, request == writeabilityRequest
      else { return }
      writeability = current
      viewsWriteability = views
      defaultWriteability = defaults
      relatedDefaultWriteability = related
      writeabilityError = nil
    } catch {
      guard self.client === client, self.table == table,
        generation == workspaceGeneration, request == writeabilityRequest
      else { return }
      writeability = nil
      viewsWriteability = nil
      defaultWriteability = nil
      relatedDefaultWriteability = nil
      writeabilityError = error.localizedDescription
    }
  }

  private(set) var columnWidths: [String: Double] = [:]
  private(set) var visibleRecordColumns: [String]?
  /// Columns whose values wrap their full text (saved view `wrap`); layout only.
  private(set) var wrapColumns: [String] = []

  func wraps(_ column: String) -> Bool { wrapColumns.contains(column) }
  /// The columns a table layout shows: the title, then the saved selection (or every
  /// non-system property).
  var shownColumns: [String] {
    let system: Set<String> = ["id", "created_at", "updated_at", "deleted_at", "hub_at"]
    let title = titleProperty?.id ?? "id"
    let rest =
      visibleRecordColumns
      ?? properties.compactMap { $0["col"]?.text }.filter {
        !system.contains($0)
      }
    return [title] + rest.filter { $0 != title }
  }
  func wrapsAll(_ columns: [String]) -> Bool { columns.allSatisfy(wraps) }
  /// Column header menus and list rows: Wrap text for one column. Callers schedule the save.
  func setWrap(column: String, _ wrap: Bool) {
    if wrap {
      if !wraps(column) { wrapColumns.append(column) }
    } else {
      wrapColumns.removeAll { $0 == column }
    }
  }
  /// The view's layout options: Wrap all columns on or off.
  func setWrapAll(_ wrap: Bool, columns: [String]) {
    if wrap { for column in columns { setWrap(column: column, true) } } else { wrapColumns = [] }
  }

  private var titleColumn: String? {
    tables.first(where: { $0["id"]?.text == table })?["display"]?.text.nonempty
  }

  var titleProperty: CatalogField? {
    guard let column = titleColumn,
      let property = properties.first(where: { $0["col"]?.text == column })
    else { return nil }
    return CatalogField(property: property)
  }

  func recordTitle(_ record: WorkspaceRecord?) -> String {
    guard let record else { return "New record" }
    func scalar(_ value: JSONValue?) -> String? {
      switch value {
      case .string(let text): return text.trimmingCharacters(in: .whitespacesAndNewlines).nonempty
      case .number(let number) where number.isFinite: return value?.text
      case .bool: return value?.text
      default: return nil
      }
    }
    return titleColumn.flatMap { scalar(record[$0]) } ?? scalar(record["id"]) ?? "Untitled"
  }

  func orderedRecordFields(_ fields: [CatalogField]) -> [CatalogField] {
    let order = [titleProperty?.id].compactMap { $0 } + (visibleRecordColumns ?? [])
    var seen = Set<Data>()
    return (order + fields.map(\.id)).compactMap { id in
      guard seen.insert(Data(id.utf8)).inserted else { return nil }
      return fields.first { Data($0.id.utf8) == Data(id.utf8) }
    }
  }

  func applyPropertyLayout(columns: [String]?, context: WorkspaceEditingContext?) throws {
    _ = try requireViewContext(context)
    if let columns {
      let available = Set(properties.compactMap { $0["col"]?.text }.map { Data($0.utf8) })
      let selected = columns.map { Data($0.utf8) }
      guard Set(selected).count == selected.count, selected.allSatisfy(available.contains) else {
        throw WorkspaceError(
          message: "The columns changed. Reopen Columns and try again.", violations: [])
      }
    }
    visibleRecordColumns = columns
  }

  func setColumnOrder(_ items: [CoreViewLayoutItem]) {
    if var columns = visibleRecordColumns {
      for item in items where item.kind == "column" && !columns.contains(item.id) {
        columns.append(item.id)
      }
      visibleRecordColumns = columns
    }
    let visible = Set(items.filter { $0.kind == "column" }.map(\.id))
    var incoming = items.map { item in
      var item = item
      if item.kind == "action" {
        item.width = viewLayout?.first { $0.kind == "action" && $0.id == item.id }?.width
      }
      return item
    }.makeIterator()
    var ordered: [CoreViewLayoutItem] = []
    for prior in viewLayout ?? [] {
      if prior.kind == "column", !visible.contains(prior.id) {
        ordered.append(prior)
      } else if let next = incoming.next() {
        ordered.append(next)
      }
    }
    ordered.append(contentsOf: incoming)
    viewLayout = ordered
  }

  func setActionColumnWidth(action: String, width: Double) {
    guard width.isFinite, width > 0, viewActions.contains(where: { $0.id == action }) else {
      return
    }
    let title = titleProperty?.id ?? "id"
    if var columns = visibleRecordColumns, !columns.contains(title) {
      columns.insert(title, at: 0)
      visibleRecordColumns = columns
    }
    var layout = viewLayout ?? defaultViewLayout
    if let index = layout.firstIndex(where: { $0.kind == "action" && $0.id == action }) {
      layout[index].width = width
    } else {
      layout.append(CoreViewLayoutItem(kind: "action", id: action, width: width))
    }
    viewLayout = layout
  }

  func setColumnWidth(column: String, width: Double) {
    guard width.isFinite, width > 0,
      column == "id" || properties.contains(where: { $0["col"]?.text == column })
    else {
      return
    }
    columnWidths[column] = width
  }

  /// Measure every matching local row, including pages the user has not scrolled to.
  func fittedColumnWidth(field: CatalogField, measure: (String) -> Double) async throws -> Double {
    let context = try requireViewContext(editingContext)
    let generation = viewGeneration
    let query = queryKey
    let definition = try currentViewDefinition()
    var view = CoreView(
      table: context.table, filters: definition.filters, sort: definition.sort,
      limit: 200, offset: 0, trash: trash, search: search, groups: definition.groups,
      calendar: hasRelativeFilters
        ? try calendarContext(timeZone: viewTimeZone, dayStartMinutes: viewDayStartMinutes) : nil)
    var width = measure(field.label)
    while true {
      try Task.checkCancellation()
      let page = try await context.workspace.rows(view: view)
      for row in page {
        let value = field.formValue(row.record[field.id])
        let text =
          ["ref", "multi_ref"].contains(field.type)
          ? await NativePropertyValue.referenceLabels(
            field: field, value: value, workspace: context.workspace)
          : NativePropertyValue.text(type: field.type, value: value)
        width = max(width, measure(text))
      }
      _ = try requireViewContext(context)
      guard generation == viewGeneration, query == queryKey else { throw CancellationError() }
      if page.count < 200 { return width }
      view.offset = (view.offset ?? 0) + page.count
    }
  }

  var defaultViewLayout: [CoreViewLayoutItem] {
    let title = titleProperty?.id ?? "id"
    let columns =
      [title]
      + (visibleRecordColumns ?? properties.compactMap { $0["col"]?.text }).filter { $0 != title }
    return columns.map { CoreViewLayoutItem(kind: "column", id: $0) }
      + viewActions.map { CoreViewLayoutItem(kind: "action", id: $0.id) }
  }

  func currentViewDefinition() throws -> CoreSavedViewDefinition {
    var definition = appliedView?.definition ?? CoreSavedViewDefinition(version: 1)
    let fields = viewFields
    let currentFilters = filters.compactMap { filter in
      filter.activeCoreFilter(field: fields.first { $0.id == filter.column })
    }
    let groups = filterGroups.compactMap { $0.activeCore(fields: fields) }
    if groups != (definition.groups ?? []) {
      definition.groups = groups
      definition.version = 2
    }
    if viewActions != (definition.actions ?? []) {
      definition.actions = viewActions
      definition.version = 2
    }
    if viewLayout != definition.layout {
      definition.layout = viewLayout
      definition.version = 2
    }
    if viewPresentation.kind != "table" || definition.presentation != nil {
      definition.presentation = viewPresentation
      definition.version = 2
    }
    if hasRelativeFilters || viewPresentation.kind == "calendar" || definition.timeZone != nil {
      definition.timeZone = viewTimeZone.isEmpty ? nil : viewTimeZone
      definition.version = 2
    }
    if viewDayStartMinutes != 0 || definition.dayStartMinutes != nil {
      definition.dayStartMinutes = viewDayStartMinutes
      definition.version = 2
    }
    if currentFilters != (definition.filters ?? []) { definition.filters = currentFilters }
    if sortRules != (definition.sort ?? []) { definition.sort = sortRules }
    if sortRules.contains(where: { $0.mode != nil }) { definition.version = 2 }
    if search != (definition.search ?? "") { definition.search = search }
    if trash != (definition.trash ?? false) { definition.trash = trash }
    if wrapColumns != (definition.wrap ?? []) {
      definition.wrap = wrapColumns.isEmpty ? nil : wrapColumns
      definition.version = 2
    }
    // Core requires a nonempty projection. The title remains visible even when
    // the user hides every secondary property; edit queries still fetch full rows.
    definition.widths = columnWidths.isEmpty ? nil : columnWidths
    definition.columns =
      visibleRecordColumns == [] ? [titleProperty?.id ?? "id"] : visibleRecordColumns
    return definition
  }

  var viewModified: Bool {
    guard let appliedView else { return false }
    return (try? currentViewDefinition()) != appliedView.definition
  }

  private func requireViewContext(_ context: WorkspaceEditingContext?, generation: Int? = nil)
    throws
    -> WorkspaceEditingContext
  {
    guard let context, context.workspace === client, context.table == table,
      generation == nil || generation == workspaceGeneration
    else {
      throw WorkspaceError(
        message: "The workspace or table changed. Reopen saved views.", violations: [])
    }
    return context
  }

  func editCatalog(
    context: WorkspaceEditingContext,
    operation: (NativeWorkspace) async throws -> WorkspaceRecord
  ) async throws -> WorkspaceRecord {
    _ = try requireViewContext(context)
    guard !savingView, !undoing, !writingRecord, !loading else {
      throw WorkspaceError(
        message: "Finish the active operation before editing the catalog.", violations: [])
    }
    let workspace = workspaceGeneration
    let generation = viewGeneration
    savingView = true
    defer { if generation == viewGeneration { savingView = false } }
    let result = try await operation(context.workspace)
    _ = try requireViewContext(context, generation: workspace)
    guard generation == viewGeneration else {
      throw WorkspaceError(
        message: "The view changed. Reopen the catalog to see the saved result.", violations: [])
    }
    let updated = try await context.workspace.catalog()
    _ = try requireViewContext(context, generation: workspace)
    guard generation == viewGeneration else { throw CancellationError() }
    catalog = updated
    recordLocalChange()
    await reloadAfterCommit(workspace: context.workspace, generation: workspace, query: queryKey)
    return result
  }

  func refreshSavedViews(context: WorkspaceEditingContext?) async throws {
    let context = try requireViewContext(context)
    await refreshWriteability()
    _ = try requireViewContext(context)
    viewsRequest += 1
    let request = viewsRequest
    let generation = viewGeneration
    let workspace = workspaceGeneration
    let result = try await context.workspace.listViews(table: context.table)
    let preferred = try await context.workspace.getViewDefault(table: context.table)
    let related = try await context.workspace.getRelatedViewDefault(table: context.table)
    _ = try requireViewContext(context, generation: workspace)
    guard request == viewsRequest, generation == viewGeneration else { return }
    viewDefault = preferred
    relatedViewDefault = related
    savedViews = result.views
    savedViewsUnavailable = result.unavailable
    // The list is current; an applied view retains the revision the user opened.
  }

  func setDefaultView(
    _ saved: CoreSavedViewRecord?, context: WorkspaceEditingContext?, related: Bool = false
  ) async throws {
    let context = try requireViewContext(context)
    guard !savingView, !undoing, let displayed = related ? relatedViewDefault : viewDefault,
      (related ? relatedDefaultWriteability : defaultWriteability)?.writable == true
    else {
      throw WorkspaceError(
        message: "Refresh default-view editing availability first.", violations: [])
    }
    let generation = workspaceGeneration
    let selectedView = viewGeneration
    savingView = true
    defer { if selectedView == viewGeneration { savingView = false } }
    let args = CoreSetViewDefaultArgs(
      table: context.table, viewId: saved?.id, expectedUpdatedAt: displayed.updatedAt)
    let result: CoreViewDefault
    if related {
      result = try await context.workspace.setRelatedViewDefault(args)
    } else {
      result = try await context.workspace.setViewDefault(args)
    }
    _ = try requireViewContext(context, generation: generation)
    guard selectedView == viewGeneration else {
      throw WorkspaceError(message: "The view changed. Reopen saved views.", violations: [])
    }
    if related { relatedViewDefault = result } else { viewDefault = result }
    defaultViewNotice = result.unavailable
    recordLocalChange()
    await reloadAfterCommit(workspace: context.workspace, generation: generation, query: queryKey)
  }

  func applySavedView(
    _ saved: CoreSavedViewRecord?, context: WorkspaceEditingContext?,
    definition: CoreSavedViewDefinition? = nil
  ) throws {
    let context = try requireViewContext(context)
    guard !savingView, !undoing else {
      throw WorkspaceError(message: "Wait for the saved view to finish saving.", violations: [])
    }
    try installSavedView(saved, context: context, transient: definition)
  }

  private func installSavedView(
    _ saved: CoreSavedViewRecord?, context: WorkspaceEditingContext,
    transient: CoreSavedViewDefinition? = nil
  )
    throws
  {
    if let saved {
      guard saved.tbl == context.table, saved.deletedAt == nil,
        saved.unavailable == nil, saved.definition != nil, saved.view != nil
      else {
        throw WorkspaceError(
          message: saved.unavailable ?? "This saved view is unavailable.", violations: [])
      }
    }
    if let definition = transient ?? saved?.definition {
      appliedView = saved
      visibleRecordColumns = definition.columns
      columnWidths = definition.widths ?? [:]
      wrapColumns = definition.wrap ?? []
      search = definition.search ?? ""
      trash = definition.trash ?? false
      sortRules = definition.sort ?? []
      let fields = viewFields
      filterGroups = (definition.groups ?? []).map { WorkspaceFilterGroup($0, fields: fields) }
      viewActions = definition.actions ?? []
      viewLayout = definition.layout
      viewTimeZone = definition.timeZone ?? ""
      viewDayStartMinutes = definition.dayStartMinutes ?? 0
      viewPresentation = definition.presentation ?? CoreViewPresentation(kind: "table")
      filters = (definition.filters ?? []).map { filter in
        WorkspaceFilter(filter, field: fields.first { $0.id == filter.column })
      }
    } else {
      appliedView = nil
      visibleRecordColumns = nil
      columnWidths = [:]
      wrapColumns = []
      search = ""
      trash = false
      sortRules = []
      filters = []
      filterGroups = []
      viewActions = []
      viewLayout = nil
      viewTimeZone = ""
      viewDayStartMinutes = 0
      viewPresentation = CoreViewPresentation(kind: "table")
    }
    viewGeneration += 1
  }

  func saveCurrentView(
    name: String, update: Bool, context: WorkspaceEditingContext?,
    definition override: CoreSavedViewDefinition? = nil
  ) async throws {
    let context = try requireViewContext(context)
    guard !savingView, !undoing else {
      throw WorkspaceError(
        message: "A saved view operation is already in progress.", violations: [])
    }
    let selected = appliedView
    if update && (selected == nil || selected?.updatedAt == nil) {
      throw WorkspaceError(message: "Reopen this saved view before updating it.", violations: [])
    }
    let args = CoreSaveViewArgs(
      table: context.table, name: name,
      definition: try override ?? currentViewDefinition(), id: update ? selected?.id : nil,
      expectedUpdatedAt: update ? selected?.updatedAt : nil)
    let generation = viewGeneration
    let workspace = workspaceGeneration
    viewsRequest += 1
    savingView = true
    defer { if generation == viewGeneration { savingView = false } }
    let saved = try await context.workspace.saveView(args)
    _ = try requireViewContext(context, generation: workspace)
    guard generation == viewGeneration else {
      throw WorkspaceError(
        message: "The selected view changed while saving. Reopen saved views.", violations: [])
    }
    appliedView = saved
    recordLocalChange()
    savedViews.removeAll { $0.byteExactID == saved.byteExactID }
    savedViews.append(saved)
    savedViews.sort {
      $0.name == $1.name
        ? $0.byteExactID.lexicographicallyPrecedes($1.byteExactID) : $0.name < $1.name
    }
    await reloadAfterCommit(workspace: context.workspace, generation: workspace, query: queryKey)
  }

  // MARK: Filter bar

  @discardableResult
  func addFilter(column: String) -> UUID {
    let type = viewFields.first { $0.id == column }?.type ?? "text"
    let filter = WorkspaceFilter(
      column: column, operation: WorkspaceFilter.operations(for: type)[0])
    filters.append(filter)
    return filter.id
  }
  func removeFilter(_ id: UUID) { filters.removeAll { $0.id == id } }
  private func isFlag(_ filter: WorkspaceFilter, _ column: String) -> Bool {
    filter.column == column && filter.operation == .eq && filter.value == "true"
      && filter.relative == nil
  }
  func flagIsOn(_ column: String) -> Bool { filters.contains { isFlag($0, column) } }
  func toggleFlag(_ column: String) {
    if flagIsOn(column) {
      filters.removeAll { isFlag($0, column) }
    } else {
      filters.append(WorkspaceFilter(column: column, value: "true"))
    }
  }
  /// Reason fields of the flag quick filters that are on, shown beside each record.
  var activeFlagReasons: [String] {
    CatalogField.flagFilters(viewFields).filter { flagIsOn($0.flag.id) }.map(\.reason.id)
  }
  @discardableResult
  func addFilterGroup(column: String) -> UUID {
    let type = viewFields.first { $0.id == column }?.type ?? "text"
    let group = WorkspaceFilterGroup(filters: [
      WorkspaceFilter(column: column, operation: WorkspaceFilter.operations(for: type)[0])
    ])
    filterGroups.append(group)
    return group.id
  }
  func removeFilterGroup(_ id: UUID) { filterGroups.removeAll { $0.id == id } }
  /// Header menus and the Sort popover: a chosen column becomes the primary sort.
  func setSort(column: String, ascending: Bool) {
    sortColumn = column
    sortAscending = ascending
  }
  func setSorts(_ sorts: [CoreSort]) { sortRules = sorts }

  // Filter/sort edits apply immediately. Their saved-view write is debounced,
  // revision-checked and undoable. The request is captured when scheduled, so
  // navigating away before it fires still saves the view it was made in.
  private struct PendingViewSave {
    let context: WorkspaceEditingContext
    let args: CoreSaveViewArgs
  }
  private var pendingViewSave: PendingViewSave?
  private var viewSaveTimer: Task<Void, Never>?
  private var viewSaveInFlight: Task<Void, Never>?
  private(set) var viewSaveError: String?
  var hasPendingViewSave: Bool { pendingViewSave != nil }

  /// The applied view with the current settings, keeping its stored search and
  /// Trash: those are browsing state and only an explicit Update view saves them.
  func autosaveDefinition() throws -> CoreSavedViewDefinition? {
    guard let applied = appliedView else { return nil }
    var definition = try currentViewDefinition()
    definition.search = applied.definition?.search
    definition.trash = applied.definition?.trash
    return definition
  }

  /// Human Undo: first save a pending view edit, so Undo reverts the latest change.
  func undoLatest(context: WorkspaceEditingContext?) async throws {
    await flushViewSave()
    guard let action = undoAction else { return }
    try await undo(action, context: context)
  }

  func scheduleViewSave(after delay: Duration = .milliseconds(400)) {
    viewSaveTimer?.cancel()
    guard let context = editingContext, let applied = appliedView, let revision = applied.updatedAt,
      let definition = try? autosaveDefinition(), definition != applied.definition,
      viewTimeZone.isEmpty || TimeZone(identifier: viewTimeZone) != nil
    else {
      pendingViewSave = nil
      return
    }
    pendingViewSave = PendingViewSave(
      context: context,
      args: CoreSaveViewArgs(
        table: context.table, name: applied.name, definition: definition, id: applied.id,
        expectedUpdatedAt: revision))
    viewSaveTimer = Task { [weak self] in
      do { try await Task.sleep(for: delay) } catch { return }
      await self?.flushViewSave()
    }
  }

  func flushViewSave() async {
    await viewSaveInFlight?.value
    guard let pending = pendingViewSave else { return }
    pendingViewSave = nil
    viewSaveTimer?.cancel()
    // Unstructured so a later debounce cancellation never interrupts a write.
    let task = Task { await self.commitViewSave(pending) }
    viewSaveInFlight = task
    await task.value
  }

  private func commitViewSave(_ pending: PendingViewSave) async {
    let context = pending.context
    let id = pending.args.id.map { Data($0.utf8) }
    do {
      if context.workspace === client, context.table == table,
        appliedView.map({ Data($0.id.utf8) }) == id
      {
        while savingView || undoing { try await Task.sleep(for: .milliseconds(50)) }
        // A manual save or Undo may already have settled the change.
        guard let applied = appliedView, Data(applied.id.utf8) == id,
          let definition = try autosaveDefinition(), definition != applied.definition
        else { return }
        try await saveCurrentView(
          name: applied.name, update: true, context: context, definition: definition)
      } else {
        _ = try await context.workspace.saveView(pending.args)
        if context.workspace === client { recordLocalChange() }
      }
      viewSaveError = nil
    } catch {
      if context.workspace === client, context.table == table {
        viewSaveError = error.localizedDescription
      }
    }
  }

  func deleteSavedView(_ saved: CoreSavedViewRecord, context: WorkspaceEditingContext?) async throws
  {
    let context = try requireViewContext(context)
    guard !savingView, !undoing, saved.tbl == context.table, let updatedAt = saved.updatedAt else {
      throw WorkspaceError(message: "Reopen this saved view before deleting it.", violations: [])
    }
    let generation = viewGeneration
    let workspace = workspaceGeneration
    viewsRequest += 1
    savingView = true
    defer { if generation == viewGeneration { savingView = false } }
    _ = try await context.workspace.deleteView(
      CoreDeleteViewArgs(id: saved.id, expectedUpdatedAt: updatedAt))
    _ = try requireViewContext(context, generation: workspace)
    guard generation == viewGeneration else {
      throw WorkspaceError(
        message: "The selected view changed while deleting. Reopen saved views.", violations: [])
    }
    savingView = false
    recordLocalChange()
    savedViews.removeAll { $0.byteExactID == saved.byteExactID }
    if appliedView?.byteExactID == saved.byteExactID { try applySavedView(nil, context: context) }
    await reloadAfterCommit(workspace: context.workspace, generation: workspace, query: queryKey)
  }

  func requireNavigationReady(workspace: NativeWorkspace, generation: Int) throws {
    guard client === workspace, workspaceGeneration == generation else {
      throw WorkspaceError(
        message: "The workspace changed. Open the destination again.", violations: [])
    }
    guard !writingRecord, !undoing, !savingView else {
      throw WorkspaceError(
        message: "Wait for the current operation to finish before navigating.", violations: [])
    }
  }

  func makeRejectionInbox() -> RejectionInboxModel? {
    guard let client else { return nil }
    let generation = workspaceGeneration
    return RejectionInboxModel(
      readStatus: { try await client.status() }, readPage: { try await client.rejections($0) },
      isCurrent: { [weak self] in
        self?.client === client && self?.workspaceGeneration == generation
      })
  }

  func prepareRejectionReview(
    _ entry: CoreRejectedEdit, workspace: NativeWorkspace, generation: Int,
    isCurrent: () -> Bool = { true }
  ) async throws -> PreparedRejectionReview {
    let query = queryKey.map { Data($0.utf8) }
    func current() -> Bool {
      isCurrent() && client === workspace && workspaceGeneration == generation
        && queryKey.map { Data($0.utf8) } == query && !Task.isCancelled
    }
    func check() throws {
      guard current() else { throw CancellationError() }
      try requireNavigationReady(workspace: workspace, generation: generation)
    }
    do {
      try check()
      let resolved = try await NativeDestinationResolver(workspace: workspace).resolve(
        NativeDestination(table: entry.table, rowID: entry.rowID), isCurrent: current)
      try check()
      let permission = try await workspace.writeability(table: entry.table)
      try check()
      guard permission.writable else {
        throw WorkspaceError(
          message: permission.reason?.message ?? "This table cannot be edited on this device.",
          violations: [])
      }
      let context = WorkspaceEditingContext(
        workspace: workspace, table: entry.table, draftStore: draftStore)
      let editor = RecordEditorModel(
        properties: Self.properties(in: resolved.catalog, table: entry.table),
        original: resolved.row?.record, table: entry.table, store: draftStore
      ) { patch, baseline in
        try await self.saveFromEditor(patch, original: baseline, context: context)
      }
      try editor.installRejectedDraft(submitted: entry.submitted)
      return PreparedRejectionReview(
        resolved: resolved, context: context, editor: editor,
        generation: generation, sourceQuery: query)
    } catch {
      try check()
      throw error
    }
  }

  func activateRejectionReview(
    _ prepared: PreparedRejectionReview, isCurrent: () -> Bool = { true }
  ) throws {
    guard isCurrent(), !Task.isCancelled,
      queryKey.map({ Data($0.utf8) }) == prepared.sourceQuery
    else { throw CancellationError() }
    _ = try activateDestination(
      prepared.resolved, workspace: prepared.context.workspace,
      generation: prepared.generation)
  }

  #if os(macOS)
    func initialPageForSavedView(
      _ resolved: NativeResolvedDestination, workspace: NativeWorkspace
    ) async throws -> [WorkspaceRow]? {
      guard resolved.destination.table == table, resolved.destination.state == nil,
        resolved.row == nil, let saved = resolved.view, let definition = saved.definition,
        definition.presentation?.kind ?? "table" == "table", var view = saved.view
      else { return nil }
      view.columns = nil
      view.limit = Self.rowsPageSize
      view.offset = 0
      let filters = (view.filters ?? []) + (view.groups ?? []).flatMap(\.filters)
      if filters.contains(where: { $0.relative != nil }) {
        view.calendar = try calendarContext(
          timeZone: definition.timeZone, dayStartMinutes: definition.dayStartMinutes ?? 0)
      }
      if let exact = MacTableSearch.exactLookup(for: view) {
        let matches = try await workspace.rows(view: exact)
        if !matches.isEmpty { return matches }
      }
      return try await workspace.rows(view: view)
    }
  #endif

  func activateDestination(
    _ resolved: NativeResolvedDestination, workspace: NativeWorkspace, generation: Int,
    initialPage: [WorkspaceRow]? = nil
  ) throws -> WorkspaceEditingContext {
    try requireNavigationReady(workspace: workspace, generation: generation)
    let target = resolved.destination.table
    guard resolved.catalog.tables.contains(where: { $0["id"] == .string(target) }) else {
      throw WorkspaceError(message: "Table is no longer available.", violations: [])
    }
    // Resolution validates the destination. Recheck the host before installing
    // it synchronously, including resetting settings for the same table.
    catalog = resolved.catalog
    if table == target { resetView(retainingSavedViews: true) } else { table = target }
    // An explicit open is a new visit, even of the current table (iPhone's sidebar).
    promptVisit = nil
    let context = WorkspaceEditingContext(
      workspace: workspace, table: target, draftStore: draftStore)
    try applySavedView(resolved.view, context: context, definition: resolved.definition)
    defaultViewNotice = resolved.defaultNotice
    if resolved.row != nil { trash = resolved.isTrashed }
    if let initialPage {
      rows = initialPage
      rowsQuery = queryKey
      rowsGeneration += 1
      canLoadMore = initialPage.count == Self.rowsPageSize
    }
    return context
  }

  func makeCommandPalette() -> QuickFindCoordinator? {
    guard let client, let search = makeQuickFind() else { return nil }
    let generation = workspaceGeneration
    let current = { [weak self] in
      self?.client === client && self?.workspaceGeneration == generation
    }
    let resolver = NativeDestinationResolver(workspace: client)
    return QuickFindCoordinator(
      search: search,
      metadata: NativePaletteModel(workspace: client, isCurrent: current),
      resolve: { destination, isCurrent in
        try await resolver.resolve(destination, isCurrent: isCurrent)
      }, recentDestinations: recents?.destinations ?? [], isCurrent: current)
  }

  func makeQuickFind() -> QuickFindModel? {
    guard let client else { return nil }
    let generation = workspaceGeneration
    var statusFields: [String: CatalogField] = [:]
    for property in catalog?.properties ?? [] {
      let field = CatalogField(property: property)
      if field.id == "status", field.type == "select", let table = property["tbl"]?.text {
        statusFields[table] = field
      }
    }
    return QuickFindModel(
      search: { try await client.search($0) }, read: { try await client.rows(view: $0) },
      isCurrent: { [weak self] in
        self?.client === client && self?.workspaceGeneration == generation
      }, statusFields: statusFields)
  }

  func makeOnlineBrowser(recordID: String? = nil) -> OnlineBrowseModel? {
    guard isReplica, let client, let transport, let table else { return nil }
    let workspace = workspaceGeneration
    let view = viewGeneration
    return OnlineBrowseModel(
      table: table, initialRecordID: recordID,
      load: { cursor in
        try await client.remoteRows(using: transport, table: table, cursor: cursor)
      },
      read: { id in try await client.remoteRow(using: transport, table: table, id: id) },
      isCurrent: { [weak self] in
        self?.isReplica == true && self?.client === client
          && self?.transport?.endpoint == transport.endpoint && self?.table == table
          && self?.workspaceGeneration == workspace && self?.viewGeneration == view
      })
  }

  func activateSearchTable(_ table: String, workspace: NativeWorkspace, generation: Int) throws
    -> WorkspaceEditingContext
  {
    guard client === workspace, workspaceGeneration == generation,
      tables.contains(where: { $0["id"]?.text == table })
    else {
      throw WorkspaceError(
        message: "The workspace changed. Search again to open the record.", violations: [])
    }
    self.table = table
    trash = false
    return WorkspaceEditingContext(workspace: workspace, table: table, draftStore: draftStore)
  }

  func incomingReferencesIdentity(context: WorkspaceEditingContext?, row: WorkspaceRecord?)
    -> IncomingReferencesIdentity?
  {
    guard let context, context.workspace === client, context.table == table,
      let rowID = row?["id"]?.text.nonempty
    else { return nil }
    return IncomingReferencesIdentity(
      workspaceGeneration: workspaceGeneration, table: context.table, rowID: rowID,
      catalog: catalog, skippedTables: Set(skippedTables))
  }

  func makeIncomingReferences(
    context: WorkspaceEditingContext?, row: WorkspaceRecord?,
    isCurrent: @escaping () -> Bool = { true }
  ) -> IncomingReferencesModel? {
    guard let context, let identity = incomingReferencesIdentity(context: context, row: row) else {
      return nil
    }
    let selection = viewGeneration
    return IncomingReferencesModel(
      table: identity.table, rowID: identity.rowID,
      readSources: { try await context.workspace.referenceSources($0) },
      readPage: { try await context.workspace.referencedBy($0) },
      isCurrent: { [weak self] in
        self?.viewGeneration == selection
          && self?.incomingReferencesIdentity(context: context, row: row) == identity && isCurrent()
      })
  }

  func makeLinkedFrom(
    context: WorkspaceEditingContext?, row: WorkspaceRecord?,
    isCurrent: @escaping () -> Bool = { true }
  ) -> LinkedFromModel? {
    guard let context, let identity = incomingReferencesIdentity(context: context, row: row) else {
      return nil
    }
    let selection = viewGeneration
    return LinkedFromModel(
      table: identity.table, rowID: identity.rowID,
      readPage: { try await context.workspace.mentionedBy($0) },
      isCurrent: { [weak self] in
        self?.viewGeneration == selection
          && self?.incomingReferencesIdentity(context: context, row: row) == identity && isCurrent()
      })
  }

  func makeReferenceNavigation(
    editor: RecordEditorModel, context: WorkspaceEditingContext,
    isCurrent: @escaping () -> Bool = { true },
    onOpen: @escaping (ReferenceDestination) -> Void = { _ in }
  ) -> ReferenceNavigationModel {
    let generation = workspaceGeneration
    let selection = viewGeneration
    return ReferenceNavigationModel(
      editor: editor,
      read: { [weak self] view in
        guard self?.tables.contains(where: { $0["id"]?.text == view.table }) == true else {
          throw WorkspaceError(
            message: "The related table is not available on this device.", violations: [])
        }
        return try await context.workspace.rows(view: view)
      },
      isCurrent: { [weak self] in
        self?.client === context.workspace && self?.workspaceGeneration == generation
          && self?.viewGeneration == selection && self?.table == context.table && isCurrent()
      }, onOpen: onOpen)
  }

  static func localURL() throws -> URL {
    try ApplicationSupport.root().appendingPathComponent("local.sqlite")
  }

  func open(demo: Bool = false, url: URL? = nil) async {
    workspaceGeneration += 1
    stopSearchIndex()
    loading = true
    error = nil
    attachments?.stop()
    attachments = nil
    transport = nil
    localObserver = nil
    services.configure(workspace: nil, transport: nil)
    isReplica = false
    downloadStore = nil
    promptStore = nil
    hiddenDownloadPrompts = []
    downloadPrompt = nil
    downloadPreferences = ReplicaPreferences()
    syncResult = nil
    syncStatus = nil
    do {
      if client != nil { try await client?.close() }
      scopedURL?.stopAccessingSecurityScopedResource()
      scopedURL = nil
      let path: String
      let seed: Bool
      if demo {
        path = ":memory:"
        seed = true
      } else {
        let file = try url ?? resolveLocalURL()
        if url != nil, file.startAccessingSecurityScopedResource() { scopedURL = file }
        guard url == nil || FileManager.default.fileExists(atPath: file.path) else {
          throw WorkspaceError(
            message: "The selected database is unavailable. Reopen its file to continue.",
            violations: [])
        }
        path = file.path
        seed = url == nil && !FileManager.default.fileExists(atPath: path)
      }
      try loadGroups(workspace: demo ? nil : path)
      if demo {
        draftStore = try sampleDraftStore?()
        refreshDrafts()
      } else {
        try prepareDrafts(path: path)
      }
      try configureAttachments(path: demo ? ":demo:" + UUID().uuidString : path)
      let recentStore =
        demo
        ? nil
        : NativeRecentsStore(
          root: try resolveLocalURL().deletingLastPathComponent(),
          workspace: URL(fileURLWithPath: path))
      #if os(macOS)
        let workspace = try await NativeWorkspace(path: path, preferWAL: !demo && url == nil)
      #else
        let workspace = try await NativeWorkspace(path: path)
      #endif
      do {
        localObserver = demo ? nil : try LocalDatabaseObserver(path: path)
        if seed { try await workspace.createSample() }
        if !demo, url == nil {
          try await workspace.prepareLocalCatalog()
          try await workspace.prepareLocalViews()
          try await workspace.prepareLocalPins()
        }
        catalog = try await workspace.catalog()
        if !demo {
          if let url { try localSelection.save(url) } else { try localSelection.clear() }
        }
      } catch {
        try? await workspace.close()
        throw error
      }
      client = workspace
      widgetWorkspaceURL = demo ? nil : URL(fileURLWithPath: path)
      openedExternalFile = !demo && url != nil
      cliSyncBound = (try? localObserver?.cliHubBound()) ?? false
      if !demo {
        do {
          linkIdentityStore = try NativeLinkIdentityStore(
            root: resolveLocalURL().deletingLastPathComponent(),
            workspace: URL(fileURLWithPath: path)
          ).retainingOpenedFile()
          linkBinding = try linkIdentityStore?.load()
        } catch { linkError = error.localizedDescription }
      }
      configureRecents(store: recentStore)
      do { try configureWidgets(createIdentity: false) } catch {
        linkError = error.localizedDescription
      }
      location =
        demo
        ? "Sample workspace · temporary"
        : url == nil
          ? "Local workspace · saved on this device" : "Local database · \(url!.lastPathComponent)"
      table =
        rememberedTable
        ?? tables.first(where: { $0["id"]?.text == "notes" })?["id"]?.text
        ?? tables.first?["id"]?.text
      search = ""
      trash = false
      if let table {
        let preferred = try await workspace.ensureDefaultView(table: table)
        if client === workspace {
          try installSavedView(
            preferred.view,
            context: WorkspaceEditingContext(
              workspace: workspace, table: table, draftStore: draftStore))
          defaultViewNotice = preferred.unavailable
        }
      }
      await reload()
      await indexSmallWorkspace(workspace)
      scheduleSearchIndex()
    } catch {
      self.error = error.localizedDescription
      client = nil
      localObserver = nil
    }
    loading = false
  }

  private func refreshAppliedView() async throws {
    guard let context = editingContext, appliedView != nil,
      !viewModified, !savingView, !writingRecord, !undoing, !hasPendingViewSave
    else { return }
    let generation = viewGeneration
    let workspace = workspaceGeneration
    let request = viewsRequest
    let result = try await context.workspace.listViews(table: context.table)
    try Task.checkCancellation()
    guard context.workspace === client, context.table == table, request == viewsRequest,
      workspace == workspaceGeneration, generation == viewGeneration,
      !viewModified, !savingView, !writingRecord, !undoing, !hasPendingViewSave
    else { return }
    savedViews = result.views
    savedViewsUnavailable = result.unavailable
    guard let applied = appliedView,
      let latest = result.views.first(where: { $0.byteExactID == applied.byteExactID }),
      latest.updatedAt != applied.updatedAt, latest.unavailable == nil,
      latest.definition != nil, latest.view != nil
    else { return }
    // Install the entire displayed definition together with its action revision.
    try installSavedView(latest, context: context)
  }

  private static let rowsPageSize = 100

  private func currentRowsView(table: String) throws -> CoreView {
    let definition = try currentViewDefinition()
    return CoreView(
      table: table, filters: definition.filters, sort: definition.sort, trash: trash,
      search: search,
      groups: definition.groups,
      calendar: hasRelativeFilters
        ? try calendarContext(timeZone: viewTimeZone, dayStartMinutes: viewDayStartMinutes) : nil)
  }

  func reload(more: Bool = false, retainingAtLeast minimum: Int = 0) async {
    if !more {
      do { try await refreshAppliedView() } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled else { return }
        self.error = error.localizedDescription
        return
      }
    }
    // A retained prefix is usable only while its successful read context is current.
    // A stale or in-flight prefix requires an ordinary first-page replacement.
    let append =
      more && !loading && !writingRecord && !undoing && !savingView
      && loadedRowsContext == currentRowsContext
    // A failed next page may retry its valid prefix. A full refresh (including
    // post-write reconciliation) invalidates that prefix before awaiting anything.
    if !append {
      loadedRowsContext = nil
      // Every data change ends here, so shown reference labels are read again.
      client?.clearReferenceLabelCache()
    }
    revision += 1
    guard let client, let table else {
      rows = []
      loading = false
      return
    }
    let request = revision
    let query = queryKey
    // A refresh of the shown query (a sync pull, a write, a shared-file commit) keeps
    // every loaded page, so the list neither shrinks nor jumps back to the top.
    let limit =
      append || rowsQuery != query
      ? Self.rowsPageSize
      : max(Self.rowsPageSize, rows.count, minimum)
    let exportContext = currentExportContext
    loading = true
    defer {
      if request == revision, self.client === client, query == queryKey { loading = false }
    }
    do {
      try Task.checkCancellation()
      var view = try currentRowsView(table: table)
      var result: [WorkspaceRow] = []
      #if os(macOS)
        if !append, let exact = MacTableSearch.exactLookup(for: view) {
          result = try await client.rows(view: exact)
        }
      #endif
      if result.isEmpty {
        // Core reads at most 200 rows at a time, so a kept refresh can take a few reads.
        repeat {
          view.offset = (append ? rows.count : 0) + result.count
          view.limit = min(200, limit - result.count)
          let page = try await client.rows(view: view)
          result += page
          if page.count < view.limit ?? 0 { break }
        } while result.count < limit
      }
      try Task.checkCancellation()
      guard request == revision, self.client === client, query == queryKey else { return }
      error = nil
      rows = append ? rows + result : result
      rowsGeneration += 1
      rowsQuery = query
      canLoadMore = result.count == limit
      // Catalog/status are separate reads. Export only a successfully loaded context
      // whose catalog and exact query stayed current throughout this request.
      if exportContext == currentExportContext {
        loadedRowsContext = exportContext.rows
        loadedExportContext = exportContext
      }

      // Paint the canonical sorted/filtered rows before reading the status and Undo receipt.
      // An ancillary read failure cannot erase rows that already loaded successfully.
      do {
        let status = isReplica ? try await client.status() : nil
        let undo = try await client.undoStatus()
        try Task.checkCancellation()
        guard request == revision, self.client === client, query == queryKey else { return }
        syncStatus = status
        if !append { considerDownloadPrompt() }
        undoAction = undo.action
        widgets?.scheduleRefresh(partial: isReplica)
      } catch {
        guard !Task.isCancelled, request == revision, self.client === client, query == queryKey
        else { return }
        self.error = error.localizedDescription
      }
    } catch is CancellationError {
      // A superseded read does not invalidate the last visible data or error.
    } catch {
      guard !Task.isCancelled, request == revision, self.client === client, query == queryKey else {
        return
      }
      self.error = error.localizedDescription
      if !append { rows = [] }
    }
    // After the rows: editing checks cost a schema walk per table and never gate display.
    guard !Task.isCancelled, request == revision, self.client === client, query == queryKey else {
      return
    }
    loading = false
    await refreshWriteability()
  }

  func resolveDerived(column: String, original: WorkspaceRecord, context: WorkspaceEditingContext?)
    async throws -> RecordResolution
  {
    guard let client, let transport, let context, context.workspace === client,
      context.table == table, !syncing, !writingRecord, !undoing,
      let id = original["id"]?.text, let revision = original["updated_at"]?.text
    else {
      throw WorkspaceError(
        message: "Connect to the hub and finish the current operation before resolving.",
        violations: [])
    }
    let generation = workspaceGeneration
    attachments?.retry()
    let outgoingRevision = localSyncRevision
    let current = {
      self.client === client && self.workspaceGeneration == generation
        && self.table == context.table
    }
    writingRecord = true
    syncing = true
    defer {
      if client === self.client, generation == workspaceGeneration {
        writingRecord = false
        syncing = false
        syncProgress = nil
        scheduleAutomaticSync()
      }
    }
    let result = try await client.resolveDerived(
      using: transport, table: context.table,
      id: id, column: column, expectedUpdatedAt: revision)
    guard current() else { throw CancellationError() }
    let sync = try await client.sync(
      using: transport, maxRows: downloadPreferences.maxRows,
      tables: downloadPreferences.tables)
    guard current() else { throw CancellationError() }
    syncResult = sync
    uploadedSyncRevision = max(uploadedSyncRevision, outgoingRevision)
    let resolved = try await NativeDestinationResolver(workspace: client).resolve(
      NativeDestination(table: context.table, rowID: id), isCurrent: current)
    guard let record = resolved.row?.record,
      record["deleted_at"] == nil || record["deleted_at"] == .null,
      result.derived == 0 || record["updated_at"] != original["updated_at"]
    else {
      throw WorkspaceError(
        message: "The resolved record is not available locally yet. Sync and reopen it.",
        violations: [])
    }
    catalog = resolved.catalog
    await reload()
    guard current() else { throw CancellationError() }
    return RecordResolution(record: record, failures: result.failed)
  }

  func prepareDuplicate(
    rowID: String, context: WorkspaceEditingContext,
    isCurrent: @escaping @MainActor () -> Bool,
    onCreated: @escaping @MainActor (String) -> Void = { _ in }
  ) async throws -> RecordEditorModel {
    let generation = workspaceGeneration
    let current: @MainActor () -> Bool = { [self] in
      isCurrent() && context.workspace === client && generation == workspaceGeneration
        && table.map({ Data($0.utf8) }) == Data(context.table.utf8)
    }
    guard current(), !Task.isCancelled else { throw CancellationError() }
    guard canWrite else {
      throw WorkspaceError(
        message: editingUnavailable ?? "This table is read-only.", violations: [])
    }
    let resolved = try await NativeDestinationResolver(workspace: context.workspace).resolve(
      NativeDestination(table: context.table, rowID: rowID), isCurrent: current)
    guard current(), !Task.isCancelled else { throw CancellationError() }
    guard let row = resolved.row?.record, row["deleted_at"]?.text.nonempty == nil else {
      throw WorkspaceError(message: "This record is no longer available locally.", violations: [])
    }
    guard canWrite else {
      throw WorkspaceError(
        message: editingUnavailable ?? "This table is read-only.", violations: [])
    }
    let copy = RecordEditorModel(
      properties: properties, original: nil, table: context.table, store: context.draftStore,
      recovered: nil
    ) { [self] patch, baseline in
      let saved = try await saveFromEditor(patch, original: baseline, context: context)
      if baseline == nil, let id = saved["id"]?.text, !id.isEmpty { onCreated(id) }
      return saved
    }
    try copy.installDuplicateDraft(from: row, isCurrent: current)
    return copy
  }

  /// The stored full row by exact id, active or trashed: what an open editor merges.
  func storedRow(id: String, context: WorkspaceEditingContext) async throws -> WorkspaceRecord? {
    for trash in [false, true] {
      let found = try await context.workspace.rows(
        view: CoreView(
          table: context.table, filters: [CoreFilter(column: "id", op: .eq, value: .string(id))],
          limit: 1, trash: trash))
      if let row = found.first(where: { $0.byteExactID == Data(id.utf8) }) { return row.record }
    }
    return nil
  }

  func saveFromEditor(
    _ patch: WorkspaceRecord, original: WorkspaceRecord?, context: WorkspaceEditingContext?
  ) async throws -> WorkspaceRecord {
    #if os(macOS)
      try await save(patch, original: original, context: context, refreshInBackground: true)
    #else
      try await save(patch, original: original, context: context)
    #endif
  }

  @discardableResult
  func save(
    _ patch: WorkspaceRecord, original: WorkspaceRecord?, context: WorkspaceEditingContext?,
    refreshInBackground: Bool = false
  ) async throws -> WorkspaceRecord {
    guard let client, let table else {
      throw WorkspaceError(message: "Open a workspace before saving.", violations: [])
    }
    guard let context, context.workspace === client, context.table == table else {
      throw WorkspaceError(
        message: "The workspace or table changed. Reopen the record before saving.", violations: [])
    }
    // Another editor's autosave may still be landing: queue behind it.
    while writingRecord { try await Task.sleep(for: .milliseconds(20)) }
    guard context.workspace === self.client, context.table == self.table else {
      throw WorkspaceError(
        message: "The workspace or table changed. Reopen the record before saving.", violations: [])
    }
    guard !undoing else {
      throw WorkspaceError(
        message: "Wait for the current record operation to finish.", violations: [])
    }
    let generation = workspaceGeneration
    let query = queryKey
    writingRecord = true
    defer { if generation == workspaceGeneration { writingRecord = false } }
    let receipt = try await context.workspace.write(
      table: context.table, patch: patch, expectedUpdatedAt: original?["updated_at"]?.text)
    guard context.workspace === self.client, generation == workspaceGeneration else {
      return receipt
    }
    recordLocalChange()
    if refreshInBackground {
      // A durable receipt can advance the draft while the grid and Undo catch up.
      undoAction = nil
      editorRefresh?.cancel()
      editorRefresh = Task { @MainActor [weak self] in
        guard let self, self.client === context.workspace, workspaceGeneration == generation,
          queryKey == query, !Task.isCancelled
        else { return }
        await reload()
      }
    } else {
      await reloadAfterCommit(workspace: context.workspace, generation: generation, query: query)
    }
    return receipt
  }

  /// Create-in-place for an editable reference field, or nil when its target cannot be named.
  func referenceCreator(for field: CatalogField, context: WorkspaceEditingContext?)
    -> ReferenceCreator?
  {
    guard let context, context.workspace === client,
      let target = ReferenceCreator.target(
        of: field, tables: tables, properties: catalog?.properties ?? [])
    else { return nil }
    let workspace = context.workspace
    let generation = workspaceGeneration
    return ReferenceCreator(
      table: target.table, display: target.display,
      properties: Self.properties(in: catalog, table: target.table), workspace: workspace
    ) { [weak self] patch in
      guard let self, self.client === workspace, self.workspaceGeneration == generation else {
        throw WorkspaceError(
          message: "The workspace changed. No record was created.", violations: [])
      }
      return try await self.createRecord(table: target.table, patch: patch, workspace: workspace)
    }
  }

  /// An ordinary local write to another table; sync and Undo pick it up like any save.
  private func createRecord(table: String, patch: WorkspaceRecord, workspace: NativeWorkspace)
    async throws -> WorkspaceRecord
  {
    guard !undoing else {
      throw WorkspaceError(message: "Wait for Undo to finish.", violations: [])
    }
    let permission = try await workspace.writeability(table: table)
    guard permission.writable else {
      throw WorkspaceError(
        message: permission.reason?.message ?? "This table cannot be edited on this device.",
        violations: [])
    }
    let generation = workspaceGeneration
    let receipt = try await workspace.write(table: table, patch: patch)
    if workspace === client, generation == workspaceGeneration {
      recordLocalChange()
      if let undo = try? await workspace.undoStatus(), workspace === client,
        generation == workspaceGeneration
      {
        undoAction = undo.action
      }
    }
    return receipt
  }

  /// A committed operation owns its awaited refresh even when its initiating view leaves.
  private func reloadAfterCommit(
    workspace: NativeWorkspace, generation: Int, query: [String], retainingAtLeast minimum: Int = 0
  ) async {
    await Task { @MainActor in
      guard client === workspace, workspaceGeneration == generation, queryKey == query else {
        return
      }
      await reload(retainingAtLeast: minimum)
    }.value
  }

  private func prepareDrafts(path: String) throws {
    draftStore = nil
    recoverableDrafts = []
    let root = try resolveLocalURL().deletingLastPathComponent().appendingPathComponent("drafts")
    draftStore = EditorDraftStore(root: root, workspace: URL(fileURLWithPath: path))
    refreshDrafts()
  }

  private var rememberedTable: String? {
    guard let last = recents?.destinations.first?.table,
      tables.contains(where: { $0["id"]?.text == last })
    else { return nil }
    return last
  }

  private func configureRecents(store: NativeRecentsStore?) {
    guard let client else { return }
    let resolver = NativeDestinationResolver(workspace: client)
    // Forgetting a credential keeps this database open. Its local history
    // remains usable; replacing/closing the client cancels the old model.
    let current = { [weak self] in self?.client === client }
    if sidebarConfiguration?.pinnedTables == nil {
      pins = NativePinsModel(
        list: { try await client.listSidebarPins() },
        pin: { try await client.pinTable($0) },
        unpin: { try await client.unpinTable($0) },
        move: { try await client.moveTablePin($0) }, isCurrent: current,
        didCommit: { [weak self] in
          guard let self, self.client === client else { return }
          self.recordLocalChange()
          await self.reload()
        })
    }
    recents = NativeRecentsModel(
      store: store,
      resolve: { try await resolver.resolve($0, isCurrent: current) }, isCurrent: current)
  }

  func refreshDrafts() {
    do { recoverableDrafts = try draftStore?.all() ?? [] } catch {
      self.error = "Saved drafts could not be opened. They have been kept."
    }
  }

  func recoveryRecord(_ saved: StoredEditorDraft, context: WorkspaceEditingContext) async throws
    -> WorkspaceRecord?
  {
    guard context.workspace === client, context.table == table, saved.table == context.table else {
      throw WorkspaceError(message: "The workspace changed. Open the draft again.", violations: [])
    }
    guard let id = saved.recordID else { return nil }
    for trashed in [false, true] {
      let rows = try await context.workspace.rows(
        view: CoreView(
          table: context.table,
          filters: [CoreFilter(column: "id", op: .eq, value: .string(id))], limit: 1, trash: trashed
        ))
      guard context.workspace === client, context.table == table else {
        throw WorkspaceError(
          message: "The workspace changed. Open the draft again.", violations: [])
      }
      if let row = rows.first { return row.record }
    }
    return nil
  }

  private func loadGroups(workspace: String?) throws {
    groups = [:]
    groupsURL = nil
    guard let workspace else { return }
    let name = SHA256.hash(data: Data(workspace.utf8)).map { String(format: "%02x", $0) }.joined()
    let url = try resolveLocalURL().deletingLastPathComponent().appendingPathComponent(
      "groups-" + name + ".json")
    groupsURL = url
    if FileManager.default.fileExists(atPath: url.path) {
      groups = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: url))
    }
  }

  func saveGroups(_ groups: [String: String]) {
    let tableIDs = Set(tables.compactMap { $0["id"]?.text })
    let next = groups.filter { tableIDs.contains($0.key) && !$0.value.isEmpty }
    do {
      if let groupsURL { try JSONEncoder().encode(next).write(to: groupsURL, options: .atomic) }
      self.groups = next
    } catch { self.error = "Could not save table groups: " + error.localizedDescription }
  }

  func runLocalObservation(interval: Duration = .milliseconds(250)) async {
    guard let observer = localObserver, let workspace = client else { return }
    let generation = workspaceGeneration
    while !Task.isCancelled, generation == workspaceGeneration, client === workspace {
      do {
        let version = try observer.currentVersion()
        // Index steps commit too; while they run, a version change may be only theirs.
        // ponytail: the change is read once the loop ends, so one extra reload per catch-up.
        if version != observer.version, !loading, !writingRecord, !undoing, !savingView,
          searchIndexTask == nil
        {
          let next = try await workspace.catalog()
          guard !Task.isCancelled, generation == workspaceGeneration, client === workspace else {
            return
          }
          catalog = next
          if !tables.contains(where: { $0["id"]?.text == table }) {
            table = tables.first?["id"]?.text
          }
          await reload()
          guard !Task.isCancelled, generation == workspaceGeneration, client === workspace else {
            return
          }
          cliSyncBound = (try? observer.cliHubBound()) ?? false
          if error == nil { observer.acknowledge(version) }
          // Another writer's rows wait in the index queue.
          scheduleSearchIndex()
        }
      } catch is CancellationError { return } catch {
        guard generation == workspaceGeneration, client === workspace else { return }
        self.error = error.localizedDescription
      }
      do { try await Task.sleep(for: interval) } catch { return }
    }
  }

  /// The launch restore: the remembered workspace, or the sample for demo launches. Until it
  /// resolves the window shows the workspace shell on placeholders, never the welcome screen.
  func restoreAtLaunch(demo: Bool) async {
    defer { restoring = false }
    if demo { await open(demo: true) } else { await resumeConnection() }
  }

  func resumeConnection() async {
    do {
      if let selected = try localSelection.load() {
        await open(url: selected)
        return
      }
      guard let saved = try credentialStore.load() else { return }
      // An established replica must open even when the hub is unreachable.
      let hub = try makeTransport(saved)
      try await installConnection(saved, hub: hub, remember: false, isCurrent: { true })
      await reload()
      await synchronize()
    } catch { self.error = error.localizedDescription }
  }

  nonisolated static func replicaKey(endpoint: String) -> String {
    SHA256.hash(data: Data(endpoint.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  static func replicaURL(root: URL, endpoint: String) -> URL {
    let name = replicaKey(endpoint: endpoint)
    return root.appendingPathComponent("replicas", isDirectory: true).appendingPathComponent(
      name + ".sqlite")
  }

  func connect(
    _ credentials: HubCredentials, remember: Bool = true,
    expectedFingerprint: String? = nil, synchronizeAfter: Bool = true,
    isCurrent: @escaping @MainActor () -> Bool = { true }
  ) async throws {
    let generation = workspaceGeneration
    let current: @MainActor () -> Bool = {
      self.workspaceGeneration == generation && isCurrent() && !Task.isCancelled
    }
    guard current() else { throw CancellationError() }
    let hub = try makeTransport(credentials)
    let core = try EnrollmentCore()
    let fingerprint = SHA256.hash(data: Data(credentials.token.utf8)).map {
      String(format: "%02x", $0)
    }.joined()
    let policy = try await core.policy(fingerprint: fingerprint)
    let reply = try await hub.sessionReply(maxResponseBytes: policy.maxResponseBytes)
    let session: CoreSessionInfo
    if let expectedFingerprint {
      let result = try await core.request(
        CoreRequests.EnrollmentPollResult(
          CoreEnrollmentPollArgs(reply: reply, expectedFingerprint: expectedFingerprint)))
      guard result.state == .approved, let approved = result.session else {
        throw WorkspaceError(message: "This device is not approved yet.", violations: [])
      }
      session = approved
    } else {
      guard reply.status == 200 else {
        throw WorkspaceError(
          message: "Device validation returned HTTP \(reply.status).", violations: [])
      }
      session = try await core.request(
        CoreRequests.ValidateDeviceSession(CoreSessionDataArgs(data: reply.data)))
    }
    guard session.replica.allowed else {
      throw WorkspaceError(
        message: session.replica.reason?.message ?? "This credential cannot sync a replica.",
        violations: [])
    }
    guard current() else { throw CancellationError() }
    try await installConnection(credentials, hub: hub, remember: remember, isCurrent: current)
    if synchronizeAfter { await synchronize() }
  }

  private func installConnection(
    _ credentials: HubCredentials, hub: HubTransport, remember: Bool,
    isCurrent: @MainActor () -> Bool
  ) async throws {
    let generation = workspaceGeneration
    let canonical = HubCredentials(endpoint: hub.endpoint, token: credentials.token)
    let root = try resolveLocalURL().deletingLastPathComponent()
    let path = Self.replicaURL(root: root, endpoint: hub.endpoint)
    let preferencesStore = ReplicaPreferenceStore(
      root: path.deletingLastPathComponent().appendingPathComponent("downloads"),
      endpoint: hub.endpoint)
    let preferences = try preferencesStore.load()
    let prompts = DownloadPromptStore(
      root: path.deletingLastPathComponent().appendingPathComponent("downloads"),
      endpoint: hub.endpoint)
    try FileManager.default.createDirectory(
      at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
    let prepared = try await NativeWorkspace(path: path.path)
    let nextCatalog: WorkspaceCatalog
    let nextObserver: LocalDatabaseObserver
    let nextGroups: [String: String]
    let groupsKey = SHA256.hash(data: Data(path.path.utf8)).map { String(format: "%02x", $0) }
      .joined()
    let nextGroupsURL = root.appendingPathComponent("groups-" + groupsKey + ".json")
    do {
      nextObserver = try LocalDatabaseObserver(path: path.path)
      nextCatalog = try await prepared.catalog()
      nextGroups =
        FileManager.default.fileExists(atPath: nextGroupsURL.path)
        ? try JSONDecoder().decode([String: String].self, from: Data(contentsOf: nextGroupsURL))
        : [:]
      guard generation == workspaceGeneration, isCurrent(), !Task.isCancelled else {
        throw CancellationError()
      }
      // File preparation precedes the synchronous Keychain+workspace commit.
      // A failed credential save restores the previous explicit file choice.
      try localSelection.clear {
        if remember { try credentialStore.save(canonical) }
      }
    } catch {
      try? await prepared.close()
      throw error
    }
    let old = client
    services.configure(workspace: nil, transport: nil)
    scopedURL?.stopAccessingSecurityScopedResource()
    scopedURL = nil
    localObserver = nextObserver
    client = prepared
    linkBinding = .replica(canonicalEndpoint: hub.endpoint)
    widgetWorkspaceURL = path
    openedExternalFile = false
    do { try configureWidgets(createIdentity: false) } catch {
      linkError = error.localizedDescription
    }
    configureRecents(store: NativeRecentsStore(root: root, workspace: path))
    catalog = nextCatalog
    groups = nextGroups
    groupsURL = nextGroupsURL
    draftStore = EditorDraftStore(root: root.appendingPathComponent("drafts"), workspace: path)
    refreshDrafts()
    transport = hub
    try configureAttachments(path: path.path)
    services.configure(workspace: prepared, transport: hub)
    connection = canonical
    downloadStore = preferencesStore
    downloadPreferences = preferences
    promptStore = prompts
    hiddenDownloadPrompts = prompts.load()
    promptVisit = nil
    downloadPrompt = nil
    syncResult = nil
    syncStatus = nil
    isReplica = true
    location = "Hub workspace · local replica"
    table =
      rememberedTable
      ?? tables.first(where: { $0["readOnly"] == .bool(false) })?["id"]?.text
      ?? tables.first?["id"]?.text
    rows = []
    search = ""
    trash = false
    stopSearchIndex()
    scheduleSearchIndex()
    if let old { Task { try? await old.close() } }
  }

  func synchronize() async {
    guard let client, let transport, !syncing else { return }
    let generation = workspaceGeneration
    attachments?.retry()
    let outgoingRevision = localSyncRevision
    var completed = false
    syncCancelledByUser = false
    syncing = true
    defer {
      if client === self.client, generation == workspaceGeneration {
        syncing = false
        syncProgress = nil
        if completed {
          uploadedSyncRevision = max(uploadedSyncRevision, outgoingRevision)
          if !syncCancelledByUser { automaticRetryAfter = .distantPast }
        } else {
          automaticRetryAfter = Date().addingTimeInterval(60)
        }
        scheduleAutomaticSync()
      }
    }
    // Keep the last advisory while offline work continues. The core writer
    // rechecks live metadata/coverage atomically for every actual save.
    let receipt: Result<WorkspaceSyncResult, Error>
    do {
      receipt = .success(
        try await client.sync(
          using: transport, maxRows: downloadPreferences.maxRows,
          tables: downloadPreferences.tables,
          onProgress: { [weak self] progress in
            // Reports hop from the core; one arriving after the round ended is stale.
            guard let self, client === self.client, generation == self.workspaceGeneration,
              self.syncing
            else { return }
            self.syncProgress = progress
          }))
    } catch {
      receipt = .failure(error)
    }
    // The admitted sync owns reconciliation. Scene cancellation only stops its loop.
    completed = await Task { @MainActor in
      do {
        let result = try receipt.get()
        guard client === self.client, generation == workspaceGeneration else { return false }
        let updatedCatalog = try await client.catalog()
        guard client === self.client, generation == workspaceGeneration else { return false }
        syncResult = result
        syncError = nil
        let changed =
          updatedCatalog != catalog || result.pulled > 0 || result.pushed > 0
          || !result.rejected.isEmpty
        if updatedCatalog != catalog { catalog = updatedCatalog }
        if !tables.contains(where: { $0["id"]?.text == table }) {
          table =
            tables.first(where: { $0["readOnly"] == .bool(false) })?["id"]?.text
            ?? tables.first?["id"]?.text
        }
        if changed {
          syncDataRevision += 1
          // Pulled rows wait in the index queue; a quiet round leaves the index alone.
          scheduleSearchIndex()
          await reload()
        } else {
          // A quiet round leaves rows alone; coverage and counters can still change.
          await refreshWriteability()
          if let status = try? await client.status(), client === self.client,
            generation == workspaceGeneration
          {
            syncStatus = status
          }
        }
        return true
      } catch {
        // Keep the replica and queued edits available offline after a failed request.
        guard client === self.client, generation == workspaceGeneration else { return false }
        let cachedCatalog = try? await client.catalog()
        guard client === self.client, generation == workspaceGeneration else { return false }
        if let cachedCatalog { catalog = cachedCatalog }
        if table == nil { table = tables.first?["id"]?.text }
        syncDataRevision += 1
        // A failed round can still have committed the pages it received.
        if (syncProgress?.processedRows ?? 0) > 0 { scheduleSearchIndex() }
        await reload()
        guard client === self.client, generation == workspaceGeneration else { return false }
        if !syncCancelledByUser { syncError = error.localizedDescription }
      }
      return false
    }.value
  }

  func cancelSync() {
    if syncing { syncCancelledByUser = true }
    automaticSyncTask?.cancel()
    automaticSyncTask = nil
    automaticRetryAfter = Date().addingTimeInterval(60)
    client?.cancelSync()
  }

  /// The view runs one loop while this workspace is in the foreground: it pulls
  /// on activation and whenever the hub's change socket signals or (re)opens.
  /// Between signals it checks every `liveInterval` while the socket is live (or
  /// long down) and every `interval` while it reconnects. The socket only wakes
  /// the loop; rounds stay the one request owner of the database. Local commits
  /// only schedule catch-up; neither saves nor navigation await it.
  func runAutomaticSync(
    interval: Duration = .seconds(2), liveInterval: Duration = .seconds(60),
    debounce: Duration = .milliseconds(750)
  ) async {
    guard !Task.isCancelled, client != nil, let transport else { return }
    let generation = workspaceGeneration
    let session = UUID()
    stopAutomaticSync()
    automaticSyncSession = session
    automaticSyncDebounce = debounce
    let (wakes, wake) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let listener = makeChangeSignal(transport).map { signal in
      Task { @MainActor [weak self] in
        for await event in signal.events() {
          guard let self, self.automaticSyncSession == session else { return }
          switch event {
          case .wake: wake.yield()
          case .state(let state):
            // A drop may have lost a message: check now, then on the short cadence.
            if self.liveness == .live, state == .reconnecting { wake.yield() }
            self.liveness = state
          }
        }
      }
    }
    defer {
      listener?.cancel()
      wake.finish()
      if automaticSyncSession == session {
        liveness = nil
        stopAutomaticSync()
      }
    }
    attachments?.retry()
    automaticRetryAfter = .distantPast
    scheduleAutomaticSync()
    var iterator = wakes.makeAsyncIterator()
    var activation = true
    while generation == workspaceGeneration, automaticSyncSession == session, !Task.isCancelled {
      // At activation a round already in flight is fresh enough. A later wake may
      // postdate the running round, so it runs once more after it.
      if online, Date() >= automaticRetryAfter, !(activation && syncing) {
        while syncing {
          do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
        }
        await synchronize()
      }
      activation = false
      let pause = liveness == .live || liveness == .minute ? liveInterval : interval
      let timer = Task {
        try await Task.sleep(for: pause)
        wake.yield()
      }
      let woke = await iterator.next()
      timer.cancel()
      guard woke != nil, generation == workspaceGeneration, automaticSyncSession == session,
        !Task.isCancelled
      else { return }
    }
  }

  /// A silent hub push while no foreground loop holds a live socket (a backgrounded
  /// or hidden app): one round. True when it moved data.
  func pushWake() async -> Bool {
    guard isReplica, client != nil, transport != nil, !cliSyncBound, liveness != .live else {
      return false
    }
    while syncing {
      do { try await Task.sleep(for: .milliseconds(100)) } catch { return false }
    }
    let revision = syncDataRevision
    await synchronize()
    return syncError == nil && syncDataRevision != revision
  }

  /// Routes the app delegate's silent pushes here for as long as the view lives.
  func observePushWakes(_ device: NativePushNotifications = .shared) async {
    let id = device.observeSyncWake { [weak self] in await self?.pushWake() ?? false }
    defer { device.removeSyncWake(id) }
    while !Task.isCancelled { try? await Task.sleep(for: .seconds(86_400)) }
  }

  private func recordLocalChange() {
    localSyncRevision += 1
    scheduleSearchIndex()
    widgets?.scheduleRefresh(partial: isReplica)
    integrations?.scheduleRefresh()
    integrations?.scheduleDueAlerts()
    scheduleAutomaticSync()
  }

  private func stopAutomaticSync() {
    automaticSyncSession = nil
    automaticSyncTask?.cancel()
    automaticSyncTask = nil
  }

  private func scheduleAutomaticSync() {
    guard let session = automaticSyncSession, transport != nil,
      localSyncRevision > uploadedSyncRevision
    else { return }
    let generation = workspaceGeneration
    automaticSyncTask?.cancel()
    automaticSyncTask = Task { @MainActor [weak self] in
      guard let self else { return }
      do {
        try await Task.sleep(for: self.automaticSyncDebounce)
        while self.syncing { try await Task.sleep(for: .milliseconds(100)) }
        let delay = self.automaticRetryAfter.timeIntervalSinceNow
        if delay > 0 { try await Task.sleep(for: .seconds(delay)) }
      } catch { return }
      guard !Task.isCancelled, generation == self.workspaceGeneration, self.online,
        self.automaticSyncSession == session, self.localSyncRevision > self.uploadedSyncRevision
      else { return }
      await self.synchronize()
    }
  }

  func forgetConnection() async throws {
    try await services.revokePushBeforeForgetting()
    try widgets?.revoke()
    try await integrations?.removeAll()
    try credentialStore.remove()
    stopAutomaticSync()
    workspaceGeneration += 1
    syncing = false
    connection = nil
    transport = nil
    services.configure(workspace: nil, transport: nil)
    isReplica = false
    downloadStore = nil
    promptStore = nil
    hiddenDownloadPrompts = []
    downloadPrompt = nil
    downloadPreferences = ReplicaPreferences()
  }

  @ObservationIgnored private var closingWorkspace = false
  func close() async {
    // A repeated Close while the first one unwinds must not report "closed" as an error.
    guard !closingWorkspace else { return }
    closingWorkspace = true
    defer { closingWorkspace = false }
    await flushViewSave()
    attachments?.stop()
    attachments = nil
    stopAutomaticSync()
    workspaceGeneration += 1
    revision += 1
    services.configure(workspace: nil, transport: nil)
    // Native close cancels every outstanding hub request and waits a bounded time.
    do {
      let dropped = try await client?.close() ?? []
      if !dropped.isEmpty {
        let methods = dropped.joined(separator: ", ")
        Self.log.notice("Closed workspace; dropped hub requests: \(methods, privacy: .public)")
      }
    } catch {
      Self.log.error("Close workspace failed: \(error.localizedDescription, privacy: .public)")
      self.error = error.localizedDescription
      return
    }
    stopSearchIndex()
    client = nil
    localObserver = nil
    transport = nil
    isReplica = false
    downloadStore = nil
    promptStore = nil
    hiddenDownloadPrompts = []
    downloadPrompt = nil
    downloadPreferences = ReplicaPreferences()
    syncResult = nil
    syncStatus = nil
    catalog = nil
    rows = []
    draftStore = nil
    recoverableDrafts = []
    scopedURL?.stopAccessingSecurityScopedResource()
    scopedURL = nil
  }
}
