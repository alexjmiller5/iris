import SwiftUI
import UniformTypeIdentifiers

public struct WorkspaceView: View {
  @Environment(\.scenePhase) private var scenePhase
  #if os(macOS)
    @Environment(\.macWorkspaceTab) private var macWorkspaceTab
    @Environment(\.macGridIcons) private var macGridIcons
  #endif
  #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
  #endif
  @AppStorage("iris.sidebarHidden") private var sidebarHidden = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var model = WorkspaceModel()
  @State private var importing = false
  @State private var settings = false
  @State private var recordExport: RecordExportTarget?
  @State private var rowSelection: RecordSelectionTarget?
  @State private var nativeSelection = NativeRowSelection()
  @State private var duplicateMarker:
    (workspace: ObjectIdentifier, generation: Int, table: Data, row: Data)?
  @State private var catalogEditor: CatalogEditorModel?
  @State private var filterEditing: FilterBarTarget?
  @State private var savedViews = false
  #if os(macOS)
    @State private var showingTableInfo = false
  #endif
  @State private var showingGraph = false
  @State private var showingStatus = false
  @State private var widgetSettings = false
  @State private var pendingGraphTable: (table: String, generation: Int)?
  @State private var preferredColumn: NavigationSplitViewColumn = .detail
  @State private var navigationHistory = NativeNavigationHistory()
  @State private var navigationRequest = 0
  @State private var openingDestination = false
  @State private var navigationError: String?
  @State private var tableSearchPresented = false
  @State private var editor: EditorTarget?
  @State private var online: OnlineBrowseModel?
  @State private var quickFind: QuickFindCoordinator?
  @State private var rejectionInbox: RejectionInboxModel?
  @State private var rejectionError: String?
  @State private var pendingRejection: (review: PreparedRejectionReview, request: Int)?
  @State private var pendingSearchEditor:
    (target: EditorTarget, generation: Int, resolved: NativeResolvedDestination)?
  @State private var pendingReferenceEditor:
    (destination: ReferenceDestination, source: WorkspaceEditingContext, generation: Int)?
  /// A Markdown view embed's Open view: the editor closes, then the view opens.
  @State private var pendingViewDestination: (destination: NativeDestination, generation: Int)?
  @State private var pendingLink = PendingNativeLink()
  @State private var pendingQuickAdd: WidgetQuickAdd?
  @State private var quickAddError: String?
  @State private var quickAddPreparing = false
  @State private var discardQuickAdd = false
  @State private var discardQuickAddID: UUID?
  @State private var pendingDuplicateEditor: (target: EditorTarget, generation: Int)?
  private let demo: Bool

  public init(demo: Bool = false) { self.demo = demo }

  init(model: WorkspaceModel, demo: Bool = false) {
    self.demo = demo
    _model = State(initialValue: model)
  }

  public var body: some View {
    VStack(spacing: 0) {
      pendingLinkBanner
      quickAddBanner
      DestinationProgress(isOpening: openingDestination) {
        // Queued calls keep their ownership; only this navigation request is cancelled.
        navigationRequest += 1
        openingDestination = false
        navigationError = nil
      } content: {
        content
      }
    }
    // Receiving a URL only retains it; navigation waits for an explicit Open.
    .savedUndoShortcut(
      enabled: editor == nil && canFind && (model.undoAction != nil || model.hasPendingViewSave)
    ) {
      undoSavedChange()
    }
    .onOpenURL { pendingLink.receive($0) }
    .onChange(of: DueAlertLinks.shared.link?.revision) {
      if let url = DueAlertLinks.shared.link?.url { pendingLink.receive(url) }
    }
    #if os(iOS)
      .modifier(NativeIntegrationHandlers(model: model) { pendingLink.receive($0) })
    #endif
    .task(
      id:
        "\(model.widgets.map(ObjectIdentifier.init).map(String.init(describing:)) ?? "none")|\(scenePhase == .active)"
    ) {
      guard scenePhase == .active, model.widgets != nil else { return }
      // The intent may finish in another process after foreground activation.
      // ponytail: one protected-file read per active second; use file events if
      // this bounded inbox grows beyond a single draft handoff.
      while !Task.isCancelled {
        do {
          pendingQuickAdd = try model.retainedQuickAdd()
          if pendingQuickAdd == nil { quickAddError = nil }
        } catch { quickAddError = error.localizedDescription }
        do { try await Task.sleep(for: .seconds(1)) } catch { return }
      }
    }
    .confirmationDialog("Discard the pending Quick Add input?", isPresented: $discardQuickAdd) {
      Button("Discard Quick Add", role: .destructive) {
        guard let id = discardQuickAddID else { return }
        defer { discardQuickAddID = nil }
        do {
          try model.discardQuickAdd(id: id)
          if pendingQuickAdd?.id == id { pendingQuickAdd = nil }
          quickAddError = nil
        } catch { quickAddError = error.localizedDescription }
      }
    }
    // An open window keeps its workspace context instead of spawning an empty one.
    .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
  }

  private var content: some View {
    Group {
      if model.client == nil {
        if Self.showsWelcome(restoring: model.restoring, opening: model.loading) {
          welcome
        } else {
          openingShell
        }
      } else {
        NavigationSplitView(
          columnVisibility: sidebarVisibility,
          preferredCompactColumn: $preferredColumn
        ) {
          List {
            #if os(iOS)
              Button(action: showQuickFind) {
                Label("Find records", systemImage: "magnifyingglass")
              }
              .disabled(!canFind)
              .accessibilityIdentifier("quick-find-sidebar")
              Button {
                showingGraph = true
              } label: {
                Label("Schema graph", systemImage: "point.3.connected.trianglepath.dotted")
              }.disabled(!canFind).accessibilityIdentifier("schema-graph-sidebar")
              DailySection(model: model) { openDestination($0) }.disabled(!canFind)
            #endif
            WorkspaceSidebar(
              tables: model.sidebarTables, recents: model.recents, pins: model.pins,
              sections: model.sidebarConfiguration?.sections
                ?? NativeSidebarConfiguration.Section.allCases,
              selectedTable: model.table, disabled: !canFind,
              error: navigationError ?? model.sidebarConfigurationError,
              onOpen: { openDestination($0) })
          }
          .accessibilityElement(children: .contain)
          .accessibilityLabel("Sidebar")
          .navigationTitle("Iris")
          #if os(iOS)
            .navigationSplitViewColumnWidth(min: 200, ideal: 240)
            .toolbar {
              ToolbarItem(placement: .bottomBar) { statusPill }
              ToolbarItem(placement: .bottomBar) { Spacer() }
              ToolbarItem(placement: .bottomBar) { workspaceMenu }
            }
          #else
            .navigationSplitViewColumnWidth(min: 210, ideal: 240)
            .listStyle(.sidebar)
            .safeAreaInset(edge: .bottom) {
              HStack {
                statusPill
                Spacer(minLength: 0)
              }.padding(.horizontal, 12).padding(.vertical, 8)
            }
          #endif
        } detail: {
          #if os(macOS)
            if let target = editor, target.fullWidth {
              recordEditor(target)
                .id(target.id)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if showingGraph, let catalog = model.catalog {
              SchemaGraphView(
                catalog: catalog, groups: model.groups,
                openTable: { table in
                  openDestination(NativeDestination(table: table))
                }, saveGroups: model.saveGroups
              )
              .disabled(openingDestination)
              .navigationTitle("Schema graph")
              .toolbar {
                Button("Back to records", systemImage: "tablecells") { showingGraph = false }
              }
            } else {
              records
            }
          #else
            records
          #endif
        }
        #if os(macOS)
          .toolbar(removing: .sidebarToggle)
          .toolbar {
            ToolbarItem(placement: .navigation) {
              Button {
                // The AppKit toolbar click can supply a non-animated transaction.
                // Start the shared transition after that event has returned.
                Task { @MainActor in toggleSidebar() }
              } label: {
                Label(sidebarHidden ? "Show Sidebar" : "Hide Sidebar", systemImage: "sidebar.left")
                .labelStyle(.iconOnly)
              }
              .accessibilityIdentifier("toggle-sidebar-toolbar")
              .help(sidebarHidden ? "Show Sidebar" : "Hide Sidebar")
            }
          }
        #endif
        .onChange(of: model.table) { showingGraph = false }
        .focusedSceneValue(\.toggleSidebar, sidebarToggle)
        .focusedSceneValue(\.quickFindWorkspace, canFind ? model : nil)
        .onChange(of: model.quickFindRequest) { showQuickFind() }
        .onChange(of: model.tableFindRequest) {
          guard canFind, model.table != nil else { return }
          showingGraph = false
          tableSearchPresented = true
        }
      }
    }
    .task {
      await model.loadSidebarConfiguration(sample: demo)
      await model.restoreAtLaunch(demo: demo)
      #if os(macOS)
        restoreClosedTab()
      #endif
    }
    #if os(macOS)
      .onChange(of: tabSnapshot, initial: true) { macWorkspaceTab?.update(tabSnapshot) }
    #endif
    .task(id: "\(model.services.generation)|\(scenePhase == .active)") {
      guard scenePhase == .active else { return }
      await model.services.poll()
    }
    .task(
      id:
        "\(model.client.map(ObjectIdentifier.init).map(String.init(describing:)) ?? "none")|\(scenePhase == .active)"
    ) {
      guard scenePhase == .active else { return }
      await model.runLocalObservation()
    }
    .task(id: model.queryKey) { await model.reload() }
    .task(id: model.calendarRefreshKey + [String(scenePhase == .active)]) {
      guard scenePhase == .active else { return }
      await model.runCalendarRefresh()
    }
    .task(id: "\(model.workspaceGeneration)|\(scenePhase == .active)") {
      guard scenePhase == .active else { return }
      await model.pins?.refresh()
      await model.recents?.refresh()
      guard !Task.isCancelled else { return }
      await model.runAutomaticSync()
    }
    .task(id: scenePhase == .active) {
      guard scenePhase == .active else { return }
      for await reachable in networkReachability() { model.setOnline(reachable) }
    }
    // Silent hub pushes reach this workspace in the background too.
    .task { await model.observePushWakes() }
    // Quiet periodic rounds change nothing; refresh dependents only when data moved.
    .onChange(of: model.syncDataRevision) {
      let recents = model.recents
      let pins = model.pins
      let inbox = rejectionInbox
      Task {
        await pins?.refresh()
        await recents?.refresh()
        await inbox?.refresh()
      }
    }
    #if os(macOS)
      .onChange(of: scenePhase, initial: true) {
        if scenePhase == .active { WorkspaceMenuBar.shared.attach(model) }
      }
      .onDisappear { WorkspaceMenuBar.shared.detach(model) }
      .onChange(of: WorkspaceMenuBar.shared.requestID, initial: true) { performMenuBarCommand() }
      .onChange(of: canFind) { performMenuBarCommand() }
    #endif
    .sheet(
      item: Binding(
        get: { editor?.inlineField == nil && editor?.fullWidth != true ? editor : nil },
        set: { editor = $0 }), onDismiss: finishEditorDismissal
    ) { target in
      recordEditor(target)
    }
    .sheet(
      item: $online,
      onDismiss: {
        online?.cancel()
        online = nil
      }
    ) { browser in
      OnlineBrowseView(model: browser, fields: model.properties.map(CatalogField.init))
    }
    .onChange(of: selectionScope) {
      nativeSelection.retain(in: selectionScope, rows: model.rows)
    }
    .onChange(of: model.rows.map(\.byteExactID)) {
      nativeSelection.retain(in: selectionScope, rows: model.rows)
    }
    .onChange(of: model.table) {
      online?.cancel()
      online = nil
      #if os(macOS)
        showingTableInfo = false
      #endif
    }
    .onChange(of: model.isReplica) {
      online?.cancel()
      online = nil
    }
    #if os(iOS)
      .sheet(
        isPresented: $showingGraph,
        onDismiss: {
          guard let pending = pendingGraphTable else { return }
          pendingGraphTable = nil
          guard pending.generation == model.workspaceGeneration else { return }
          openDestination(NativeDestination(table: pending.table))
        }
      ) {
        NavigationStack {
          if let catalog = model.catalog {
            SchemaGraphView(
              catalog: catalog, groups: model.groups,
              openTable: { table in
                guard showingGraph, canFind else { return }
                pendingGraphTable = (table, model.workspaceGeneration)
                showingGraph = false
              }, saveGroups: model.saveGroups
            )
            .navigationTitle("Schema graph")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
              ToolbarItem(placement: .confirmationAction) {
                Button("Done") { showingGraph = false }.accessibilityIdentifier("graph-done")
              }
            }
          }
        }
      }
    #endif
    .sheet(isPresented: $showingStatus) { WorkspaceStatusSheet(model: model) }
    // Opening a skipped table asks to download it; an open record editor goes first.
    .sheet(
      item: Binding(
        get: { editor == nil ? model.downloadPrompt : nil },
        set: { if $0 == nil { model.dismissDownloadPrompt(hide: false) } })
    ) { prompt in
      DownloadPromptView(model: model, prompt: prompt)
    }
    .sheet(isPresented: $settings) { HubConnectionView(model: model) }
    .sheet(item: $catalogEditor) { CatalogEditorView(model: $0) }
    .sheet(isPresented: $widgetSettings) {
      if let widgets = model.widgets { WidgetSettingsView(model: model, settings: widgets) }
    }
    .sheet(item: $recordExport) { target in
      RecordExportView(snapshot: target.snapshot)
    }
    .sheet(item: $rowSelection) { target in
      RecordSelectionView(
        snapshot: target.snapshot, rows: target.rows, workspace: target.workspace,
        writable: target.writable, isCurrent: target.isCurrent, prepare: target.prepare,
        onSelectionChanged: target.onSelectionChanged, selection: target.selectedIDs)
    }
    .sheet(isPresented: $savedViews) {
      SavedViewsView(model: model) { recordNavigationSucceeded($0) }
    }
    .sheet(item: $quickFind, onDismiss: openSearchEditor) { find in
      QuickFindView(
        model: find, incomplete: !model.skippedTables.isEmpty, indexing: model.searchIndexing
      ) { resolved in
        guard find.isCurrent, quickFind === find, editor == nil, let client = model.client else {
          throw CancellationError()
        }
        let generation = model.workspaceGeneration
        let context = try model.activateDestination(
          resolved, workspace: client, generation: generation)
        if let row = resolved.row {
          pendingSearchEditor = (
            EditorTarget(row: row.record, context: context), generation, resolved
          )
        }
        tableSearchPresented = false
        showingGraph = false
        preferredColumn = .detail
        model.error = nil
        navigationError = nil
        quickFind = nil
        if resolved.row == nil { recordNavigationSucceeded(resolved) }
      }
    }
    .sheet(item: $rejectionInbox, onDismiss: finishRejectionDismissal) { inbox in
      NavigationStack {
        List {
          if let rejectionError {
            Text(rejectionError).foregroundStyle(.red).textSelection(.enabled)
          }
          RejectionInboxView(model: inbox, isBusy: openingDestination) { entry in
            reviewRejected(entry, inbox: inbox)
          }
        }
        .navigationTitle("Issues")
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Done") { rejectionInbox = nil }
          }
        }
      }
      #if os(macOS)
        .frame(minWidth: 520, minHeight: 480)
      #endif
      .task { await inbox.refresh() }
      .onDisappear { inbox.dispose() }
    }
    .onChange(of: model.workspaceGeneration) {
      navigationHistory = NativeNavigationHistory()
      navigationRequest += 1
      openingDestination = false
      navigationError = nil
      showingGraph = false
      pendingGraphTable = nil
      preferredColumn = .detail
      online?.cancel()
      online = nil
      quickFind?.cancel()
      quickFind = nil
      pendingSearchEditor = nil
      pendingReferenceEditor = nil
      pendingViewDestination = nil
      pendingDuplicateEditor = nil
      rejectionInbox?.dispose()
      rejectionInbox = nil
      pendingRejection = nil
      rejectionError = nil
    }
    .fileImporter(isPresented: $importing, allowedContentTypes: [.data]) { result in
      switch result {
      case .success(let url): Task { await model.open(url: url) }
      case .failure(let error): model.error = error.localizedDescription
      }
    }
  }

  @State private var inlineCloseRequest = 0

  private func recordEditor(_ target: EditorTarget) -> some View {
    let generation = model.workspaceGeneration
    return RecordEditor(
      model: model, original: target.row, context: target.context, recovered: target.recovered,
      preparedEditor: target.preparedEditor, inlineField: target.inlineField,
      provisional: target.provisional, fullWidth: target.fullWidth,
      inlineCloseRequest: inlineCloseRequest,
      onExpand: { prepared in
        editor = EditorTarget(row: target.row, context: target.context, preparedEditor: prepared)
      }, linkWaiting: pendingLink.request != nil,
      isCurrent: { editor?.id == target.id },
      onReference: { destination in
        guard editor?.id == target.id, let source = target.context,
          source.workspace === model.client, source.table == model.table
        else { return }
        pendingReferenceEditor = (destination, source, model.workspaceGeneration)
        closeEditor(target)
      },
      onDuplicate: { copy in
        guard editor?.id == target.id, let source = target.context,
          source.workspace === model.client, source.table == model.table
        else { return }
        pendingDuplicateEditor = (
          EditorTarget(row: nil, context: source, preparedEditor: copy),
          model.workspaceGeneration
        )
        closeEditor(target)
      },
      onView: { destination in
        guard editor?.id == target.id, target.context?.workspace === model.client else { return }
        pendingViewDestination = (destination, model.workspaceGeneration)
        closeEditor(target)
      },
      onCreatedDuplicate: { id in
        markDuplicate(id, context: target.context, generation: generation)
      },
      onSaved: {
        closeEditor(target)
      })
  }

  /// Close is always available and dismisses every open surface itself. Edits are
  /// journaled as they happen, so an open draft stays recoverable after reopening.
  /// The workspace generation change resets navigation, Find and online state.
  private func closeWorkspace() {
    editor?.preparedEditor?.endInlineMarkdown()
    editor = nil
    settings = false
    savedViews = false
    importing = false
    recordExport = nil
    rowSelection = nil
    catalogEditor = nil
    filterEditing = nil
    showingStatus = false
    widgetSettings = false
    tableSearchPresented = false
    Task { await model.close() }
  }

  private func closeEditor(_ target: EditorTarget) {
    guard editor?.id == target.id else { return }
    target.preparedEditor?.endInlineMarkdown()
    editor = nil
    if target.inlineField != nil || target.fullWidth { finishEditorDismissal() }
  }

  private var canFind: Bool {
    model.client != nil && !openingDestination && !quickAddPreparing && editor == nil
      && online == nil && quickFind == nil
      && pendingSearchEditor == nil && pendingDuplicateEditor == nil
      && pendingReferenceEditor == nil && rejectionInbox == nil && pendingRejection == nil
      && !settings && !savedViews && !importing && recordExport == nil
      && catalogEditor == nil && rowSelection == nil
  }

  private var canExportLoadedRows: Bool {
    canFind && !showingGraph && !showingStatus && model.canExportLoadedRows
  }

  private var catalogEditorButton: some View {
    Button {
      guard canFind, !model.loading, let context = model.editingContext else { return }
      catalogEditor = CatalogEditorModel(workspace: model, context: context)
    } label: {
      Label("Edit catalog", systemImage: "list.bullet.rectangle")
    }
    .disabled(
      !canFind || model.loading
        || model.tables.first { $0["id"]?.text == model.table }?["readOnly"] != .bool(false)
    )
    .accessibilityIdentifier("edit-catalog")
  }

  private var exportLoadedRowsAction: some View {
    Button {
      guard canExportLoadedRows else { return }
      do {
        // Freeze persisted values before presentation or any asynchronous preparation.
        recordExport = RecordExportTarget(
          snapshot: try model.captureLoadedRowsForExport(at: Date()))
      } catch { model.error = error.localizedDescription }
    } label: {
      Label("Export loaded rows", systemImage: "square.and.arrow.up")
    }
    .disabled(!canExportLoadedRows).accessibilityIdentifier("export-loaded-rows")
  }

  private var selectLoadedRowsAction: some View {
    Button {
      guard canExportLoadedRows, let workspace = model.client else { return }
      do {
        let snapshot = try model.captureLoadedRowsForExport(at: Date())
        let generation = model.workspaceGeneration
        let query = model.queryKey.map { Data($0.utf8) }
        let catalog = model.catalog
        let current = {
          model.client === workspace && model.workspaceGeneration == generation
            && model.queryKey.map { Data($0.utf8) } == query
            && recordExportCatalogsMatch(catalog, model.catalog)
        }
        rowSelection = RecordSelectionTarget(
          snapshot: snapshot, rows: model.rows, workspace: workspace,
          writable: model.canWrite && !model.trash, isCurrent: current,
          selectedIDs: gridSelection.wrappedValue,
          onSelectionChanged: { ids in
            guard current() else { return }
            gridSelection.wrappedValue = ids
          },
          prepare: { ids in
            guard current() else {
              throw WorkspaceError(
                message: "The workspace changed. Select rows again.", violations: [])
            }
            return try model.prepareBulkRows(ids: ids)
          })
      } catch { model.error = error.localizedDescription }
    } label: {
      Label(
        gridSelection.wrappedValue.isEmpty
          ? "Select loaded rows" : "Selected rows (\(gridSelection.wrappedValue.count))",
        systemImage: "checklist")
    }.disabled(!canExportLoadedRows || model.rows.isEmpty).accessibilityIdentifier(
      "select-loaded-rows")
  }

  /// Records a committed visit with the label this window shows for it, so the
  /// recent paints its title at once; a view or table names itself.
  private func recordNavigationSucceeded(
    _ destination: NativeDestination, label: String? = nil, record: WorkspaceRecord? = nil,
    historyOffset: Int? = nil, rememberVisit: Bool = true
  ) {
    if let historyOffset {
      navigationHistory.arrive(at: destination, offset: historyOffset)
    } else if rememberVisit {
      navigationHistory.visit(destination)
    }
    guard let recents = model.recents else { return }
    let generation = model.workspaceGeneration
    var label = label
    if label == nil, destination.rowID == nil {
      if let viewID = destination.viewID {
        if let view = model.appliedView, view.id.utf8.elementsEqual(viewID.utf8) {
          label = view.name
        }
      } else {
        label = destination.table
      }
    }
    let shown = label
    let isTrashed = NativeResolvedDestination.isTrashed(record)
    #if os(macOS)
      let openedView =
        destination.rowID == nil ? (destination.viewID ?? model.appliedView?.id) : nil
    #endif
    Task {
      guard generation == model.workspaceGeneration else { return }
      #if os(macOS)
        if let openedView {
          await recents.recordViewOpen(table: destination.table, viewID: openedView)
        }
      #endif
      await recents.navigationSucceeded(destination, label: shown, isTrashed: isTrashed)
    }
  }

  private func recordNavigationSucceeded(
    _ resolved: NativeResolvedDestination, historyOffset: Int? = nil
  ) {
    recordNavigationSucceeded(
      resolved.destination, label: resolved.label, record: resolved.row?.record,
      historyOffset: historyOffset)
  }

  #if os(macOS)
    private var tabSnapshot: MacWorkspaceTabState.Snapshot? {
      guard macWorkspaceTab != nil, let scope = model.tabScope(sample: demo),
        let table = model.table
      else { return nil }
      // A cell editor belongs to its grid. Reopening a tab restores navigation,
      // while the draft journal remains responsible for unfinished edits.
      let row = editor.flatMap { $0.inlineField == nil ? $0.row?["id"]?.text : nil }
      let destination = NativeDestination(table: table, viewID: model.appliedView?.id, rowID: row)
      var history = navigationHistory
      let current = history.destination(offset: 0)
      let matchesCurrent =
        current?.table == table && current?.rowID == row
        && (current?.viewID == nil || current?.viewID == destination.viewID)
      if !matchesCurrent { history.visit(destination) }
      return .init(scope: scope, destination: destination, history: history)
    }

    private func restoreClosedTab() {
      guard let snapshot = macWorkspaceTab?.takeRestoration() else { return }
      guard snapshot.scope == model.tabScope(sample: demo) else {
        navigationError = "The closed tab belonged to a different workspace."
        return
      }
      let destination =
        demo ? NativeDestination(table: snapshot.destination.table) : snapshot.destination
      openDestination(destination) {
        navigationHistory = snapshot.history
      }
    }
  #endif

  private var selectionScope: NativeRowSelection.Scope? {
    guard let client = model.client, let table = model.table else { return nil }
    return .init(
      workspace: ObjectIdentifier(client), generation: model.workspaceGeneration,
      table: Data(table.utf8))
  }

  private var gridSelection: Binding<Set<Data>> {
    let scope = selectionScope
    return Binding(
      get: { nativeSelection.selected(in: scope, rows: model.rows) },
      set: { ids in
        guard scope == selectionScope else { return }
        nativeSelection.set(ids, in: scope, rows: model.rows)
      })
  }

  private var duplicatedRow: Data? {
    guard let marker = duplicateMarker, let client = model.client, let table = model.table,
      marker.workspace == ObjectIdentifier(client), marker.generation == model.workspaceGeneration,
      marker.table == Data(table.utf8)
    else { return nil }
    return marker.row
  }

  private func markDuplicate(_ id: String, context: WorkspaceEditingContext?, generation: Int) {
    guard let context, context.workspace === model.client, let table = model.table,
      generation == model.workspaceGeneration, Data(table.utf8) == Data(context.table.utf8)
    else { return }
    duplicateMarker = (
      ObjectIdentifier(context.workspace), generation, Data(context.table.utf8), Data(id.utf8)
    )
  }

  private func duplicateListed(_ row: WorkspaceRow) -> Bool {
    guard canFind, model.canWrite, let context = model.editingContext else { return false }
    navigationRequest += 1
    let request = navigationRequest
    let generation = model.workspaceGeneration
    openingDestination = true
    navigationError = nil
    let current: @MainActor () -> Bool = {
      navigationRequest == request && editor == nil && model.client === context.workspace
        && model.workspaceGeneration == generation
        && model.table.map({ Data($0.utf8) }) == Data(context.table.utf8)
    }
    Task {
      defer { if navigationRequest == request { openingDestination = false } }
      do {
        let copy = try await model.prepareDuplicate(
          rowID: row.id, context: context, isCurrent: current,
          onCreated: { markDuplicate($0, context: context, generation: generation) })
        guard current() else {
          try copy.discardDraft()
          return
        }
        editor = EditorTarget(row: nil, context: context, preparedEditor: copy)
      } catch is CancellationError {
      } catch { if current() { navigationError = error.localizedDescription } }
    }
    return true
  }

  private func openRecord(_ row: WorkspaceRow) {
    openListed(row)
  }

  /// A listed row opens in the same frame: the editor paints it at once and reads the
  /// fresh full row itself (a listed row can be projected, truncated or stale), so
  /// nothing awaits the database before the first paint.
  private func openListed(
    _ row: WorkspaceRow, inlineField: String? = nil, fullWidth: Bool = false
  ) {
    guard canFind, let context = model.editingContext else { return }
    // Supersedes a queued destination; its late result no longer applies.
    navigationRequest += 1
    openingDestination = false
    navigationError = nil
    let prepared = inlineField.map { _ in
      RecordEditorModel(
        properties: model.properties, original: row.record, table: context.table,
        store: context.draftStore, loaded: false, recovered: nil
      ) { patch, baseline in
        try await model.saveFromEditor(patch, original: baseline, context: context)
      }
    }
    // Catalog and stored state decide editability, including immutable/derived fields.
    let editable =
      prepared.map { candidate in
        candidate.recovery == nil && !candidate.isTrashed && model.canWrite
          && candidate.draft.fields.contains { field in
            inlineField.map { field.id.utf8.elementsEqual($0.utf8) } == true
          }
      } ?? false
    showingGraph = false
    preferredColumn = .detail
    editor = EditorTarget(
      row: row.record, context: context, preparedEditor: prepared,
      inlineField: editable ? inlineField : nil, inlineUndo: model.undoAction, provisional: true,
      fullWidth: fullWidth)
    model.error = nil
    recordNavigationSucceeded(
      NativeDestination(table: context.table, viewID: model.appliedView?.id, rowID: row.id),
      label: row.label, record: row.record, rememberVisit: !editable)
  }

  private func openDestination(
    _ destination: NativeDestination, historyOffset: Int? = nil,
    onOpened: (() -> Void)? = nil, onFailed: ((String) -> Void)? = nil
  ) {
    guard canFind, let workspace = model.client else { return }
    if navigationHistory.isEmpty, let table = model.table {
      navigationHistory.visit(NativeDestination(table: table, viewID: model.appliedView?.id))
    }
    let generation = model.workspaceGeneration
    let query = model.queryKey
    navigationRequest += 1
    let request = navigationRequest
    openingDestination = true
    navigationError = nil
    let current = {
      model.client === workspace && model.workspaceGeneration == generation
        && navigationRequest == request && model.queryKey == query
        && editor == nil && quickFind == nil && online == nil
        && rejectionInbox == nil && pendingRejection == nil
        && !settings && !savedViews && !importing
    }
    Task {
      defer { if navigationRequest == request { openingDestination = false } }
      do {
        // A view edit saves before leaving it; an in-flight autosave would refuse navigation.
        await model.flushViewSave()
        let resolved = try await NativeDestinationResolver(workspace: workspace).resolve(
          destination, isCurrent: current)
        #if os(macOS)
          let initialPage = try? await model.initialPageForSavedView(resolved, workspace: workspace)
        #else
          let initialPage: [WorkspaceRow]? = nil
        #endif
        guard !Task.isCancelled, current() else { return }
        let context = try model.activateDestination(
          resolved, workspace: workspace, generation: generation, initialPage: initialPage)
        tableSearchPresented = false
        showingGraph = false
        preferredColumn = .detail
        if let row = resolved.row {
          editor = EditorTarget(row: row.record, context: context)
        }
        model.error = nil
        recordNavigationSucceeded(resolved, historyOffset: historyOffset)
        onOpened?()
      } catch is CancellationError {
        // A closed or superseded workspace owns the next UI state.
      } catch {
        guard current() else { return }
        navigationError = error.localizedDescription
        model.error = error.localizedDescription
        onFailed?(error.localizedDescription)
        await model.recents?.refresh()
      }
    }
  }

  @ViewBuilder private var pendingLinkBanner: some View {
    if pendingLink.request != nil || pendingLink.error != nil {
      VStack(alignment: .leading, spacing: 6) {
        if pendingLink.request != nil {
          Text(
            model.client == nil
              ? "A link is waiting. Open the workspace it belongs to, then open the link."
              : "A link is waiting to open.")
        }
        if let error = pendingLink.error {
          Text(error).foregroundStyle(.red).textSelection(.enabled)
            .accessibilityIdentifier("pending-link-error")
        }
        HStack {
          if pendingLink.request != nil {
            Button("Open link", action: openPendingLink).disabled(!canFind)
              .accessibilityIdentifier("open-pending-link")
          }
          Button("Dismiss") { pendingLink.dismiss() }
            .accessibilityIdentifier("dismiss-pending-link")
        }
      }
      .font(.callout).padding(.horizontal).padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading).background(.bar)
    }
  }

  private func openPendingLink() {
    guard let request = pendingLink.requestToOpen(allowed: canFind) else { return }
    do {
      let destination = try model.linkedDestination(request.link)
      openDestination(
        destination, onOpened: { pendingLink.complete(request.id) },
        onFailed: { pendingLink.fail(request.id, message: $0) })
    } catch { pendingLink.fail(request.id, message: error.localizedDescription) }
  }

  @ViewBuilder private var quickAddBanner: some View {
    if pendingQuickAdd != nil || quickAddError != nil {
      VStack(alignment: .leading, spacing: 6) {
        Text(
          editor == nil
            ? "A Quick Add draft is waiting."
            : "A Quick Add draft is waiting. Finish the current editor first.")
        if let error = quickAddError {
          Text(error).foregroundStyle(.red).accessibilityIdentifier("quick-add-error")
        }
        if pendingQuickAdd != nil {
          HStack {
            Button("Open Quick Add", action: openQuickAdd).disabled(!canFind || quickAddPreparing)
              .accessibilityIdentifier("open-quick-add")
            Button("Discard") {
              discardQuickAddID = pendingQuickAdd?.id
              discardQuickAdd = true
            }.disabled(quickAddPreparing)
              .accessibilityIdentifier("discard-quick-add")
          }
        }
      }.font(.callout).padding(8).frame(maxWidth: .infinity, alignment: .leading).background(.bar)
    }
  }

  private func openQuickAdd() {
    guard canFind, !quickAddPreparing, let request = pendingQuickAdd else { return }
    do {
      let destination = try model.quickAddDestination(request)
      openDestination(
        destination,
        onOpened: {
          let generation = model.workspaceGeneration
          quickAddPreparing = true
          Task { @MainActor in
            defer { quickAddPreparing = false }
            do {
              let prepared = try await model.prepareQuickAdd(request)
              guard model.workspaceGeneration == generation, editor == nil, !Task.isCancelled else {
                return
              }
              editor = EditorTarget(
                row: nil, context: model.editingContext, preparedEditor: prepared)
              pendingQuickAdd = nil
              quickAddError = nil
            } catch {
              if model.workspaceGeneration == generation {
                quickAddError = error.localizedDescription
              }
            }
          }
        }, onFailed: { quickAddError = $0 })
    } catch { quickAddError = error.localizedDescription }
  }

  private func copyLink(
    _ destination: NativeDestination, context: WorkspaceEditingContext?
  ) throws {
    let url = try model.linkURL(for: destination, context: context)
    CopyDraftButton.copy(url.absoluteString)
  }

  private func showRejections() {
    guard canFind else { return }
    rejectionError = nil
    rejectionInbox = model.makeRejectionInbox()
  }

  private func reviewRejected(_ entry: CoreRejectedEdit, inbox: RejectionInboxModel) {
    guard rejectionInbox === inbox, !openingDestination, editor == nil,
      pendingRejection == nil, let workspace = model.client
    else { return }
    let generation = model.workspaceGeneration
    let query = model.queryKey.map { Data($0.utf8) }
    navigationRequest += 1
    let request = navigationRequest
    openingDestination = true
    rejectionError = nil
    let current = {
      rejectionInbox === inbox && navigationRequest == request
        && model.client === workspace && model.workspaceGeneration == generation
        && model.queryKey.map({ Data($0.utf8) }) == query
        && editor == nil && quickFind == nil && online == nil
        && pendingSearchEditor == nil && pendingReferenceEditor == nil
        && !settings && !savedViews && !importing
    }
    Task {
      defer { if navigationRequest == request { openingDestination = false } }
      do {
        let review = try await model.prepareRejectionReview(
          entry, workspace: workspace, generation: generation, isCurrent: current)
        guard current() else { return }
        pendingRejection = (review, request)
        rejectionInbox = nil
      } catch is CancellationError {
        // The saved draft survives a cancelled handoff; the newer context owns the UI.
      } catch {
        guard current() else { return }
        rejectionError = error.localizedDescription
      }
    }
  }

  private func finishRejectionDismissal() {
    guard let pending = pendingRejection else { return }
    pendingRejection = nil
    let current = {
      navigationRequest == pending.request && rejectionInbox == nil
        && editor == nil && quickFind == nil && online == nil
        && pendingSearchEditor == nil && pendingReferenceEditor == nil
        && !settings && !savedViews && !importing
    }
    do {
      try model.activateRejectionReview(pending.review, isCurrent: current)
      editor = EditorTarget(
        row: pending.review.resolved.row?.record, context: pending.review.context,
        preparedEditor: pending.review.editor)
      tableSearchPresented = false
      showingGraph = false
      preferredColumn = .detail
      model.error = nil
      navigationError = nil
      recordNavigationSucceeded(pending.review.resolved)
    } catch is CancellationError {
      model.refreshDrafts()
    } catch {
      guard current() else { return }
      model.refreshDrafts()
      model.error = error.localizedDescription
    }
  }

  private func showQuickFind() {
    guard canFind else { return }
    quickFind = model.makeCommandPalette()
  }

  private func openSearchEditor() {
    guard let pending = pendingSearchEditor else { return }
    pendingSearchEditor = nil
    guard editor == nil, pending.generation == model.workspaceGeneration,
      pending.target.context?.workspace === model.client,
      pending.target.context?.table == model.table
    else { return }
    editor = pending.target
    recordNavigationSucceeded(pending.resolved)
  }

  private func finishEditorDismissal() {
    model.refreshDrafts()
    if let pending = pendingDuplicateEditor {
      pendingDuplicateEditor = nil
      // A superseded copy keeps its journal and stays available as an unsaved draft.
      guard editor == nil, pending.generation == model.workspaceGeneration,
        pending.target.context?.workspace === model.client,
        pending.target.context?.table == model.table
      else { return }
      editor = pending.target
      return
    }
    if let pending = pendingViewDestination {
      pendingViewDestination = nil
      guard editor == nil, pending.generation == model.workspaceGeneration else { return }
      openDestination(pending.destination)
      return
    }
    guard let pending = pendingReferenceEditor else { return }
    pendingReferenceEditor = nil
    guard editor == nil, pending.generation == model.workspaceGeneration,
      pending.source.workspace === model.client, pending.source.table == model.table
    else { return }
    do {
      tableSearchPresented = false
      let context = try model.activateSearchTable(
        pending.destination.table,
        workspace: pending.source.workspace, generation: pending.generation)
      showingGraph = false
      editor = EditorTarget(row: pending.destination.row.record, context: context)
      recordNavigationSucceeded(
        NativeDestination(
          table: pending.destination.table, viewID: model.appliedView?.id,
          rowID: pending.destination.row.id),
        label: pending.destination.row.label, record: pending.destination.row.record)
    } catch { model.error = error.localizedDescription }
  }

  /// The welcome screen appears only once nothing is restoring or opening: a remembered
  /// workspace never flashes it at launch.
  nonisolated static func showsWelcome(restoring: Bool, opening: Bool) -> Bool {
    !restoring && !opening
  }

  /// The workspace shell on placeholders while the launch restore or a chosen open runs.
  private var openingShell: some View {
    NavigationSplitView(preferredCompactColumn: .constant(.detail)) {
      List { SkeletonRows(count: 6, label: "Loading tables", compact: true) }
        .navigationTitle("Iris")
    } detail: {
      List { SkeletonRows(count: 8, label: "Opening workspace") }
        #if os(iOS)
          .contentMargins(.top, 0, for: .scrollContent)
        #endif
    }
  }

  private var welcome: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 22) {
        Image(systemName: "square.grid.2x2").font(.largeTitle).foregroundStyle(.tint)
        Text("Your workspace, locally.").font(.largeTitle.bold())
          .fixedSize(horizontal: false, vertical: true)
        Text(
          "Browse your catalog, write a note, and keep its Markdown source. Work locally or connect a hub to sync across devices."
        )
        .foregroundStyle(.secondary)
        Button("Connect to hub") { settings = true }.buttonStyle(.borderedProminent)
        Button("Open local workspace") { Task { await model.open() } }
          .buttonStyle(.borderedProminent).accessibilityIdentifier("open-local")
        Button("Try sample workspace") { Task { await model.open(demo: true) } }
          .accessibilityIdentifier("open-sample")
        #if os(macOS)
          Button("Open a local database…") { importing = true }
          Text(
            "Choose the file shown by soma path to share offline edits with the CLI. This choice is remembered."
          )
          .font(.caption).foregroundStyle(.secondary)
        #endif
        Text("A new local workspace includes a sample note. The sample preview is temporary.")
          .font(.caption).foregroundStyle(.secondary)
        if let error = model.error { Text(error).foregroundStyle(.red).textSelection(.enabled) }
      }
      .disabled(model.loading)
      .padding(32).frame(maxWidth: 560, alignment: .leading)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .navigationTitle("Iris")
    }
  }

  private func undoSavedChange() {
    guard model.undoAction != nil || model.hasPendingViewSave else { return }
    let context = model.editingContext
    Task {
      do { try await model.undoLatest(context: context) } catch {
        model.error = error.localizedDescription
      }
    }
  }

  @ViewBuilder private var recordNotices: some View {
    #if os(iOS)
      if let message = model.partialTableNotice {
        PartialReplicaNotice(model: model, message: message)
      }
      if let reason = model.editingRefusal, model.writeability?.reason?.rule != "not_synced" {
        Text(reason).font(.caption).foregroundStyle(.secondary)
          .accessibilityIdentifier("editing-availability")
      }
    #endif
    #if os(iOS)
      undoNotice
    #endif
    #if os(iOS)
      ForEach(model.recoverableDrafts.filter { $0.table == model.table }) { saved in
        Button {
          guard let context = model.editingContext else { return }
          Task {
            do {
              let current = try await model.recoveryRecord(saved, context: context)
              editor = EditorTarget(row: current, context: context, recovered: saved)
              if let id = current?["id"]?.text {
                recordNavigationSucceeded(
                  NativeDestination(
                    table: context.table, viewID: model.appliedView?.id, rowID: id),
                  label: model.recordTitle(current), record: current)
              }
            } catch { model.error = error.localizedDescription }
          }
        } label: {
          VStack(alignment: .leading) {
            Label("Resume unsaved draft", systemImage: "square.and.pencil")
            if let field = saved.draft.fields.first,
              let value = saved.draft.values[field.id]?.nonempty
            {
              Text(value).lineLimit(1)
            }
            Text(saved.modifiedAt.formatted(date: .abbreviated, time: .standard)).font(.caption)
          }
        }.disabled(!canFind).accessibilityIdentifier("resume-unsaved-draft")
      }
    #endif
    // Rejections and skipped tables live in the pill and its status sheet; the current
    // table's own incompleteness is PartialReplicaNotice above.
    if let error = model.error { Text(error).foregroundStyle(.red).textSelection(.enabled) }
    #if os(iOS)
      if let purpose = tablePurpose {
        Text(purpose).font(.callout).foregroundStyle(.secondary)
      }
    #endif
  }

  private var tablePurpose: String? {
    model.tables.first(where: { $0["id"]?.text == model.table })?["purpose"]?.text.nonempty
  }

  @ViewBuilder private var undoNotice: some View {
    // Autosave may create an Undo receipt while a finger is targeting a cell
    // action. Keep this notice stable until the inline presentation closes.
    if let action = editor?.inlineField == nil ? model.undoAction : editor?.inlineUndo {
      Button {
        let context = model.editingContext
        let inline = editor?.inlineField != nil
        Task {
          do {
            // Outside inline editing, a pending view save lands first so Undo reverts it.
            if inline {
              try await model.undo(action, context: context)
            } else {
              try await model.undoLatest(context: context)
            }
          } catch {
            model.error = error.localizedDescription
          }
        }
      } label: {
        Label("Undo last saved change", systemImage: "arrow.uturn.backward")
      }.disabled(model.undoing || !canFind).accessibilityIdentifier("undo-saved-change")
    }
  }

  /// Empty-list guidance never invites an action the table cannot take.
  nonisolated static func emptyRecordsMessage(filtered: Bool, trash: Bool, canCreate: Bool)
    -> String
  {
    if filtered { return "Try a different search or filter." }
    if trash { return "Deleted records appear here." }
    return canCreate ? "Create a record to get started." : "This table has no records yet."
  }

  private var recordList: some View {
    ScrollViewReader { scroll in
      let title = model.titleProperty
      let reasons = model.activeFlagReasons
      let fields = model.orderedRecordFields(model.viewFields).filter { field in
        field.id == title?.id || reasons.contains(field.id)
          || (model.visibleRecordColumns?.contains(field.id)
            ?? !["id", "created_at", "updated_at", "deleted_at", "hub_at"].contains(field.id))
      }
      let items = NativeGridItem.items(
        columns: fields.map { NativeGridColumn(field: $0, width: 180) },
        actions: model.viewActions, layout: model.viewLayout)
      List {
        recordNotices
        if displayedRows.isEmpty && !model.loading {
          ContentUnavailableView(
            model.trash ? "Trash is empty" : "No records", systemImage: "tray",
            description: Text(
              Self.emptyRecordsMessage(
                filtered: !model.search.isEmpty || !model.filters.isEmpty
                  || !model.filterGroups.isEmpty,
                trash: model.trash, canCreate: model.canWrite)))
        }
        ForEach(displayedRows, id: \.byteExactID) { row in
          VStack(alignment: .leading, spacing: 2) {
            if let target = editor, target.inlineField != nil,
              target.row?["id"]?.text.utf8.elementsEqual(row.id.utf8) == true
            {
              recordHeader(row, title: title)
              recordEditor(target).id(target.id)
            } else {
              if title == nil { recordHeader(row, title: nil) }
              let empty = NativeEditorFields.emptyColumns(
                fields: fields, values: row.record.mapValues(\.text))
              ForEach(
                items.filter { item in
                  item.action != nil || item.column?.id == title?.id
                    || item.column.map { !empty.contains(Data($0.id.utf8)) } == true
                }
              ) { item in
                if let action = item.action {
                  Button(action.label) { runRowAction(action.id, row) }
                    .buttonStyle(.bordered)
                    .disabled(!canFind || !model.canRunRowAction)
                    .accessibilityIdentifier("row-action-" + action.id)
                    .frame(minHeight: 44)
                } else if let field = item.column?.field {
                  if field.id == title?.id {
                    recordHeader(row, title: title)
                  } else {
                    propertyButton(field, row: row)
                  }
                }
              }
              let emptyFields = fields.filter {
                $0.id != title?.id && empty.contains(Data($0.id.utf8))
              }
              if !emptyFields.isEmpty {
                DisclosureGroup {
                  ForEach(emptyFields) { field in propertyButton(field, row: row) }
                } label: {
                  Text("Empty columns").frame(minHeight: 44)
                }.font(.caption).foregroundStyle(.secondary)
              }
            }
          }
          .buttonStyle(.borderless)
          .listRowInsets(EdgeInsets(top: 2, leading: 16, bottom: 4, trailing: 16))
        }
        if model.canLoadMore {
          Button("Load more") { Task { await model.reload(more: true) } }
            .disabled(model.loading)
        }
        if model.loading && displayedRows.isEmpty { SkeletonRows(count: 6) }
      }
      #if os(iOS)
        .contentMargins(.top, 0, for: .scrollContent)
        .onReceive(
          NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)
        ) { _ in
          guard let target = editor, target.inlineField != nil, let id = target.row?["id"]?.text
          else { return }
          scroll.scrollTo(Data(id.utf8), anchor: .bottom)
        }
      #endif
    }
  }

  private func recordHeader(_ row: WorkspaceRow, title: CatalogField?) -> some View {
    HStack {
      if let title, model.canWrite && !model.trash {
        propertyButton(title, row: row, title: true)
      } else {
        Text(row.label).font(.headline).lineLimit(model.wraps(title?.id ?? "id") ? nil : 2)
      }
      Spacer(minLength: 4)
      Button {
        openRecord(row)
      } label: {
        Image(systemName: "arrow.up.left.and.arrow.down.right")
          .frame(minWidth: 44, minHeight: 44)
      }
      .accessibilityLabel(row.label + ", Open record")
      .accessibilityIdentifier("open-record-\(row.id)")
      .disabled(!canFind)
    }
  }

  private var displayedRows: [WorkspaceRow] {
    guard let target = editor, target.inlineField != nil, let row = target.row,
      let id = row["id"]?.text,
      !model.rows.contains(where: { $0.id.utf8.elementsEqual(id.utf8) })
    else { return model.rows }
    return [WorkspaceRow(record: row, label: model.recordTitle(row))] + model.rows
  }

  @ViewBuilder private func propertyButton(
    _ field: CatalogField, row: WorkspaceRow, title: Bool = false
  )
    -> some View
  {
    let open = {
      #if os(iOS)
        let inlineField = model.canWrite && !model.trash ? field.id : nil
      #else
        let inlineField: String? = nil
      #endif
      openListed(row, inlineField: inlineField)
    }
    Group {
      if title {
        Button(action: open) {
          Text(row.label).foregroundStyle(.primary).font(.headline)
            .lineLimit(model.wraps(field.id) ? nil : 2)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
        }.accessibilityLabel("Edit \(field.label)").accessibilityValue(row.label)
      } else {
        Button(action: open) {
          LabeledContent(field.label) {
            NativePropertyValue(
              field: field, value: row.record[field.id]?.text ?? "",
              workspace: model.client, transport: model.imageTransport
            )
            .lineLimit(model.wraps(field.id) ? nil : 2)
          }.font(.subheadline).foregroundStyle(.secondary)
            .frame(minHeight: 44).contentShape(.rect)
        }
        .emptyValueAccessibility(NativePropertyValue.isEmpty(row.record[field.id]?.text ?? ""))
      }
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("inline-property-\(field.id)")
    .disabled(!canFind)
  }

  private var macRecordColumns: [NativeGridColumn] {
    var columns = NativeGridColumn.columns(
      properties: model.visibleRecordColumns == nil
        ? model.properties : model.viewFields.map(\.property),
      selected: model.visibleRecordColumns, widths: model.columnWidths
    )
    .filter { $0.id != model.titleProperty?.id }
    // An applied flag quick filter shows its reason first.
    for id in model.activeFlagReasons.reversed() where !columns.contains(where: { $0.id == id }) {
      if let field = model.viewFields.first(where: { $0.id == id }) {
        columns.insert(NativeGridColumn(field: field, width: 220), at: 0)
      }
    }
    // A refreshed catalog may remove a property while its draft is open. Keep
    // that editor reachable; the writer still validates against the fresh catalog.
    if let target = editor, let id = target.inlineField,
      id != model.titleProperty?.id, !columns.contains(where: { $0.id == id }),
      let field = target.preparedEditor?.draft.fields.first(where: { $0.id == id })
    {
      columns.append(NativeGridColumn(field: field, width: 280))
    }
    return columns
  }

  private func runRowAction(_ id: String, _ row: WorkspaceRow) {
    guard canFind, model.canRunRowAction else { return }
    let workspace = model.client
    let generation = model.workspaceGeneration
    let query = model.queryKey
    let view = model.appliedView
    Task {
      guard model.client === workspace, model.workspaceGeneration == generation,
        model.queryKey == query, model.appliedView?.byteExactID == view?.byteExactID,
        model.appliedView?.updatedAt == view?.updatedAt
      else { return }
      await model.runRowActionReportingFailure(id, row: row)
    }
  }

  @ViewBuilder private var recordContent: some View {
    if model.viewPresentation.kind != "table" {
      VStack(alignment: .leading, spacing: 0) {
        ScrollView { recordNotices.padding(.horizontal) }
          .scrollBounceBehavior(.basedOnSize)
          .frame(maxHeight: 180)
          .fixedSize(horizontal: false, vertical: true)
        RecordPresentationView(
          model: model, rows: displayedRows, canAct: canFind, onOpen: openRecord)
      }
    } else {
      #if os(macOS)
        VStack(alignment: .leading, spacing: 0) {
          if model.error != nil {
            ScrollView { recordNotices.padding(.horizontal).padding(.vertical, 5) }
              .scrollBounceBehavior(.basedOnSize)
              .frame(maxHeight: 180)
              .fixedSize(horizontal: false, vertical: true)
          }
          MacRecordTable(
            rows: displayedRows,
            columns: macRecordColumns,
            titleField: model.titleProperty,
            editingRow: editor?.inlineField != nil
              ? editor?.row?["id"]?.text.data(using: .utf8) : nil,
            editingColumn: editor?.inlineField, editorID: editor?.id,
            actionsEnabled: canFind || editor?.inlineField != nil, onOpen: openRecord,
            onEdit: { row, column in
              if let target = editor, target.inlineField != nil {
                guard target.row?["id"]?.text != row.id || target.inlineField != column else {
                  return
                }
                inlineCloseRequest += 1
              } else {
                openListed(row, inlineField: column)
              }
            },
            onOpenFullWidth: { openListed($0, fullWidth: true) },
            onDuplicate: duplicateListed, duplicatedRow: duplicatedRow, selection: gridSelection,
            onDismissEditor: { inlineCloseRequest += 1 },
            onSort: { column, ascending in
              guard canFind else { return }
              model.setSort(column: column, ascending: ascending)
              model.scheduleViewSave()
            },
            onFilter: { column in
              guard canFind else { return }
              filterEditing = .filter(model.addFilter(column: column))
            }, workspace: model.client, transport: model.imageTransport,
            actions: model.viewActions, layout: model.viewLayout,
            canRunAction: model.canRunRowAction, onAction: runRowAction,
            wrapped: Set(model.wrapColumns),
            onWrap: { column, wrap in
              guard canFind else { return }
              model.setWrap(column: column, wrap)
              model.scheduleViewSave()
            },
            availableFields: model.properties.filter { $0["deprecated"]?.isTrue != true }
              .map(CatalogField.init),
            icons: macGridIcons.table(model.table),
            columnWidths: model.columnWidths,
            onColumnVisibility: { column, visible in
              guard canFind else { return }
              var columns = model.shownColumns
              if visible {
                if !columns.contains(column) { columns.append(column) }
              } else {
                columns.removeAll { $0 == column }
              }
              do {
                try model.applyPropertyLayout(columns: columns, context: model.editingContext)
                model.scheduleViewSave()
              } catch { model.error = error.localizedDescription }
            },
            onColumnOrder: { order in
              guard canFind else { return }
              model.setColumnOrder(order)
              model.scheduleViewSave()
            },
            onColumnWidth: { column, width in
              guard canFind else { return }
              model.setColumnWidth(column: column, width: width)
              model.scheduleViewSave()
            },
            onActionColumnWidth: { action, width in
              guard canFind else { return }
              model.setActionColumnWidth(action: action, width: width)
              model.scheduleViewSave()
            },
            onFitColumn: { field in
              do {
                return try await model.fittedColumnWidth(field: field) { text in
                  let font = NSFont.systemFont(ofSize: NSFont.systemFontSize)
                  let width =
                    text.components(separatedBy: .newlines).map {
                      ($0 as NSString).size(withAttributes: [.font: font]).width
                    }.max() ?? 0
                  return Double(ceil(width) + (field.id == model.titleProperty?.id ? 44 : 24))
                }
              } catch {
                if !(error is CancellationError) { model.error = error.localizedDescription }
                throw error
              }
            }
          ) {
            if let target = editor, target.inlineField != nil {
              recordEditor(target)
            }
          }
          .id(selectionScope)
          .overlay {
            if displayedRows.isEmpty && !model.loading {
              if model.isReplica, !model.trash, let id = MacTableSearch.videoID(in: model.search) {
                ContentUnavailableView {
                  Label("No local match", systemImage: "tray")
                } actions: {
                  Button("Look up video online") {
                    guard canFind else { return }
                    tableSearchPresented = false
                    online = model.makeOnlineBrowser(recordID: id)
                  }
                  .disabled(!canFind).accessibilityIdentifier("lookup-video-online")
                }
              } else {
                ContentUnavailableView(
                  model.trash ? "Trash is empty" : "No records", systemImage: "tray",
                  description: Text("Create a record or try a different search or filter."))
              }
            } else if displayedRows.isEmpty {
              SkeletonRows(count: 8).padding(.horizontal).padding(.top, 36)
                .frame(maxHeight: .infinity, alignment: .top)
            }
          }
          HStack {
            if model.loading && model.rows.isEmpty {
              Text("Records loaded").font(.caption).skeleton("Loading records")
            } else {
              Text(
                model.rows.count == 1 ? "1 record loaded" : "\(model.rows.count) records loaded"
              ).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if model.canLoadMore {
              Button("Load more") { Task { await model.reload(more: true) } }
                .disabled(model.loading)
            }
          }.padding(12)
        }
      #else
        recordList
      #endif
    }
  }

  /// The one sync status: rejected edits open the inbox, everything else the details.
  private var statusPill: some View {
    WorkspaceSyncPill(model: model) { kind in
      if kind == .rejected && canFind {
        showRejections()
      } else {
        showingStatus = true
      }
    }
  }

  private var sidebarVisibility: Binding<NavigationSplitViewVisibility> {
    SidebarToggle.visibility(hidden: $sidebarHidden, reduceMotion: reduceMotion)
  }

  private var sidebarToggle: SidebarToggle {
    #if os(iOS)
      let compact = sizeClass == .compact
    #else
      let compact = false
    #endif
    return SidebarToggle(window: ObjectIdentifier(model), compact: compact, perform: toggleSidebar)
  }

  /// Cmd+\: the sidebar column on regular widths, the sidebar/detail page on compact iPhone.
  private func toggleSidebar() {
    #if os(iOS)
      if sizeClass == .compact {
        preferredColumn = preferredColumn == .sidebar ? .detail : .sidebar
        return
      }
    #endif
    // The column slides; Reduce Motion switches it at once.
    sidebarVisibility.wrappedValue = sidebarHidden ? .all : .detailOnly
  }

  #if os(macOS)
    private func performMenuBarCommand() {
      guard canFind, let command = WorkspaceMenuBar.shared.take(for: model) else { return }
      switch command {
      case .quickFind: showQuickFind()
      case .open(let destination): openDestination(destination)
      }
    }
  #endif

  #if os(iOS)
    private var workspaceMenu: some View {
      Menu {
        if model.isReplica {
          Button {
            guard canFind else { return }
            tableSearchPresented = false
            online = model.makeOnlineBrowser()
          } label: {
            Label("Browse online", systemImage: "cloud")
          }
          .disabled(!canFind || model.table == nil).accessibilityIdentifier("browse-online")
        }
        Button {
          settings = true
        } label: {
          Label("Hub connection", systemImage: "gearshape")
        }.disabled(editor != nil)
        exportLoadedRowsAction
        catalogEditorButton
        selectLoadedRowsAction
        Button {
          do {
            try model.prepareWidgets()
            widgetSettings = true
          } catch { model.error = error.localizedDescription }
        } label: {
          Label("Widgets and Search", systemImage: "square.grid.2x2")
        }
        .disabled(editor != nil).accessibilityIdentifier("widget-settings")
        Button(action: showRejections) { Label("Issues", systemImage: "exclamationmark.bubble") }
          .disabled(!canFind).accessibilityIdentifier("workspace-issues")
        Divider()
        Button {
          guard let table = model.table else { return }
          do {
            try copyLink(
              NativeDestination(table: table, viewID: model.appliedView?.id),
              context: model.editingContext)
          } catch { model.error = error.localizedDescription }
        } label: {
          Label("Copy link", systemImage: "link")
        }
        .disabled(!canFind || !model.canCopyLink || model.table == nil).accessibilityIdentifier(
          "copy-workspace-link")
        Button {
          model.trash.toggle()
        } label: {
          Label(
            model.trash ? "Show active records" : "Show trash",
            systemImage: model.trash ? "tray" : "trash")
        }.disabled(editor != nil).accessibilityIdentifier("toggle-trash")
        Divider()
        Button(action: closeWorkspace) {
          Label("Close workspace", systemImage: "xmark.circle")
        }
      } label: {
        Label("Workspace actions", systemImage: "ellipsis")
          .labelStyle(.iconOnly)
      }
      .accessibilityIdentifier("workspace-menu")
    }
  #endif

  #if os(macOS)
    private var macTableControlBackground: some View {
      Rectangle().fill(.regularMaterial)
        .overlay(Color(nsColor: MacWorkspacePalette.controls).opacity(0.72))
    }

    private var macTableHeader: some View {
      HStack(spacing: 10) {
        HStack(spacing: 3) {
          historyButton(offset: -1, title: "Back", icon: "chevron.left", key: "[")
          historyButton(offset: 1, title: "Forward", icon: "chevron.right", key: "]")
        }
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 4) {
            if model.savedViews.isEmpty {
              Text(model.appliedView?.name ?? "All records")
                .font(.callout.weight(.medium)).padding(.vertical, 5)
            }
            ForEach(model.savedViews, id: \.byteExactID) { view in
              let active = model.appliedView?.byteExactID == view.byteExactID
              Button {
                guard let table = model.table, !active else { return }
                openDestination(NativeDestination(table: table, viewID: view.id))
              } label: {
                HStack(spacing: 5) {
                  Text(view.name).fontWeight(active ? .semibold : .regular)
                  if active && model.viewModified {
                    Circle().fill(Color(nsColor: MacWorkspacePalette.accent)).frame(
                      width: 5, height: 5)
                  }
                }
                .padding(.horizontal, 9).padding(.vertical, 5)
                .background(
                  active ? Color(nsColor: MacWorkspacePalette.accent).opacity(0.15) : .clear,
                  in: .rect(cornerRadius: 5)
                )
                .contentShape(.rect)
              }
              .buttonStyle(.plain)
              .disabled(!canFind || view.unavailable != nil)
              .accessibilityAddTraits(active ? .isSelected : [])
              .accessibilityValue(active && model.viewModified ? "Modified" : "")
              .accessibilityIdentifier("saved-view-tab-" + view.id)
              .help(view.unavailable ?? view.name)
            }
          }.font(.callout)
        }
        Button {
          savedViews = true
        } label: {
          Label("Manage views", systemImage: "rectangle.stack").labelStyle(.iconOnly)
        }
        .disabled(!canFind || model.client == nil)
        .accessibilityIdentifier("saved-views")
        .help("Manage views")
        catalogEditorButton.labelStyle(.iconOnly).help("Edit catalog")
        if let purpose = tablePurpose {
          Button {
            showingTableInfo = true
          } label: {
            Label("About this table", systemImage: "info.circle").labelStyle(.iconOnly)
          }
          .help("About this table")
          .popover(isPresented: $showingTableInfo) {
            Text(purpose).textSelection(.enabled)
              .padding().frame(idealWidth: 280, maxWidth: 320, alignment: .leading)
          }
        }
        undoNotice.labelStyle(.iconOnly).help("Undo last saved change")
        Button(action: showRejections) {
          Label("Issues", systemImage: "exclamationmark.bubble").labelStyle(.iconOnly)
        }
        .disabled(!canFind).accessibilityIdentifier("workspace-issues").help("Issues")
        Button {
          guard let table = model.table else { return }
          do {
            try copyLink(
              NativeDestination(table: table, viewID: model.appliedView?.id),
              context: model.editingContext)
          } catch { model.error = error.localizedDescription }
        } label: {
          Label("Copy link", systemImage: "link").labelStyle(.iconOnly)
        }
        .disabled(!canFind || !model.canCopyLink || model.table == nil)
        .accessibilityIdentifier("copy-workspace-link")
        .help("Copy link")
      }
      .controlSize(.small)
      .buttonStyle(MacWorkspaceButtonStyle())
      .transaction { $0.animation = nil }
    }
    private func historyButton(offset: Int, title: String, icon: String, key: KeyEquivalent)
      -> some View
    {
      Button {
        guard let destination = navigationHistory.destination(offset: offset) else { return }
        openDestination(destination, historyOffset: offset)
      } label: {
        Label(title, systemImage: icon).labelStyle(.iconOnly)
      }
      .disabled(!canFind || navigationHistory.destination(offset: offset) == nil)
      .keyboardShortcut(key, modifiers: .command)
      .help(title)
    }

    private var macRecordControls: some View {
      VStack(alignment: .leading, spacing: 0) {
        if let message = model.partialTableNotice {
          PartialReplicaNotice(model: model, message: message).padding(.horizontal, 12)
        }
        if let reason = model.editingRefusal, model.writeability?.reason?.rule != "not_synced" {
          Text(reason).font(.caption).foregroundStyle(.secondary).lineLimit(3)
            .padding(.horizontal, 12)
            .accessibilityIdentifier("editing-availability")
        }
        if let notice = model.defaultViewNotice {
          Text(notice).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 12)
            .accessibilityIdentifier("default-view-notice")
        }
        macTableHeader.padding(.horizontal, 8).padding(.top, 2)
        if model.table != nil {
          FilterBar(model: model, editing: $filterEditing, disabled: !canFind)
        }
        Divider()
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .background { macTableControlBackground }
    }
  #endif

  private var records: some View {
    recordContent
      #if os(macOS)
        .safeAreaInset(edge: .top, spacing: 0) { macRecordControls }
      #else
        .safeAreaInset(edge: .top, spacing: 0) {
          if model.table != nil {
            FilterBar(model: model, editing: $filterEditing, disabled: editor != nil || !canFind)
            .background(.bar)
          }
        }
        .safeAreaInset(edge: .top) {
          if let notice = model.defaultViewNotice {
            Text(notice).font(.caption).foregroundStyle(.secondary).padding(.horizontal)
            .accessibilityIdentifier("default-view-notice")
          }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
          if let applied = model.appliedView {
            Text(applied.name + (model.viewModified ? " · Modified" : ""))
            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
          }
        }
      #endif
      .navigationTitle(model.table ?? "Workspace")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(editor?.inlineField != nil)
      #endif
      .searchable(
        text: Binding(get: { model.search }, set: { if editor == nil { model.search = $0 } }),
        isPresented: $tableSearchPresented, prompt: "Search this table"
      )
      .refreshable { await model.reload() }
      .toolbar {
        #if os(iOS)
          ToolbarItemGroup(placement: .primaryAction) {
            workspaceMenu
            if model.canWrite && !model.trash {
              Button {
                editor = EditorTarget(row: nil, context: model.editingContext)
              } label: {
                Label("New record", systemImage: "plus").labelStyle(.iconOnly).frame(
                  minWidth: 44, minHeight: 44)
              }.disabled(editor != nil).accessibilityIdentifier("new-record")
            }
          }
          // The bottom bar's status slot keeps long states from squeezing the title.
          ToolbarItem(placement: .status) { statusPill }
          ToolbarItemGroup(placement: .bottomBar) {
            Button {
              savedViews = true
            } label: {
              Label("Views", systemImage: "rectangle.stack").labelStyle(.iconOnly).frame(
                minWidth: 44, minHeight: 44)
            }.disabled(editor != nil || model.client == nil).accessibilityIdentifier("saved-views")
            Spacer()
            Button(action: showQuickFind) {
              Label("Find", systemImage: "magnifyingglass").labelStyle(.iconOnly).frame(
                minWidth: 44, minHeight: 44)
            }
            .disabled(!canFind).accessibilityIdentifier("quick-find")
            Spacer()
            Button {
              showingGraph = true
            } label: {
              Label("Schema graph", systemImage: "point.3.connected.trianglepath.dotted")
                .labelStyle(.iconOnly)
            }.disabled(!canFind).accessibilityIdentifier("schema-graph")
          }
        #else
          ToolbarItemGroup(placement: .primaryAction) {
            Button(action: showQuickFind) {
              Label("Find across workspace", systemImage: "magnifyingglass").labelStyle(.iconOnly)
            }
            .disabled(!canFind).accessibilityIdentifier("quick-find")
            .help("Find across workspace (Command-K)")
            Menu {
              if model.isReplica, model.table != nil {
                Button {
                  guard canFind else { return }
                  tableSearchPresented = false
                  online = model.makeOnlineBrowser()
                } label: {
                  Label("Browse online", systemImage: "cloud")
                }
                .disabled(!canFind).accessibilityIdentifier("browse-online")
              }
              Button {
                settings = true
              } label: {
                Label("Hub connection", systemImage: "gearshape")
              }.disabled(!canFind)
              Button("Schema graph", systemImage: "point.3.connected.trianglepath.dotted") {
                showingGraph = true
              }.disabled(!canFind).accessibilityIdentifier("schema-graph-sidebar")
              exportLoadedRowsAction
              selectLoadedRowsAction
              Button {
                model.trash.toggle()
              } label: {
                Label(
                  model.trash ? "Show active records" : "Show trash",
                  systemImage: model.trash ? "tray" : "trash")
              }.disabled(editor != nil).accessibilityIdentifier("toggle-trash")
              Divider()
              Button("Close workspace", systemImage: "xmark.circle", action: closeWorkspace)
            } label: {
              Label("Workspace actions", systemImage: "ellipsis").labelStyle(.iconOnly)
            }
            .accessibilityIdentifier("workspace-menu")
            if model.canWrite && !model.trash {
              Button {
                editor = EditorTarget(row: nil, context: model.editingContext)
              } label: {
                Label("New record", systemImage: "plus")
              }
              .disabled(!canFind).accessibilityIdentifier("new-record")
            }
          }
        #endif
      }
      .disabled(openingDestination)
  }
}

#if os(macOS)
  struct MacWorkspaceButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
      configuration.label
        .font(.system(size: 12))
        .foregroundStyle(enabled ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
        .padding(.horizontal, 6)
        .frame(minWidth: 26, minHeight: 24)
        .background(
          .primary.opacity(configuration.isPressed && enabled ? 0.12 : 0),
          in: .rect(cornerRadius: 5)
        )
        .contentShape(.rect)
    }
  }
#endif

private struct RecordExportTarget: Identifiable {
  let id = UUID()
  let snapshot: RecordExportSnapshot
}

private struct RecordSelectionTarget: Identifiable {
  let id = UUID()
  let snapshot: RecordExportSnapshot
  let rows: [WorkspaceRow]
  let workspace: NativeWorkspace
  let writable: Bool
  let isCurrent: () -> Bool
  let selectedIDs: Set<Data>
  let onSelectionChanged: (Set<Data>) -> Void
  let prepare: ([String]) throws -> BulkRecordModel
}

private struct EditorTarget: Identifiable {
  let id = UUID()
  let row: WorkspaceRecord?
  let context: WorkspaceEditingContext?
  var recovered: StoredEditorDraft? = nil
  var preparedEditor: RecordEditorModel? = nil
  var inlineField: String? = nil
  var inlineUndo: CoreUndoAction? = nil
  /// Painted from the listed row; the editor reads the fresh full row itself.
  var provisional = false
  var fullWidth = false
}

private struct RecordEditor: View {
  let inlineField: String?
  let inlineCloseRequest: Int
  let fullWidth: Bool
  let onExpand: (RecordEditorModel) -> Void
  let model: WorkspaceModel
  let context: WorkspaceEditingContext?
  let onSaved: () -> Void
  let recordFields: [CatalogField]
  let linkWaiting: Bool
  let onDuplicate: (RecordEditorModel) -> Void
  let onCreatedDuplicate: @MainActor (String) -> Void
  let onView: (NativeDestination) -> Void
  let isCurrent: @MainActor () -> Bool
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.openURL) private var openURL
  /// The record page's Markdown editor grows with Dynamic Type, up to a cap.
  @ScaledMetric(relativeTo: .body) private var markdownHeight: CGFloat = 320
  @State private var editorViewportHeight: CGFloat = 0
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var editor: RecordEditorModel
  @State private var inlineMarkdown: InlineMarkdownEditor?
  @State private var referenceNavigation: ReferenceNavigationModel?
  @State private var confirmReference = false
  @State private var saving = false
  #if os(macOS)
    @State private var closeFeedback: String?
  #else
    @State private var discard = false
  #endif
  @State private var actionFailure: String?
  @State private var duplicating = false
  @State private var preparedCopy: RecordEditorModel?
  @State private var confirmDuplicate = false
  @State private var pageCapture: PageCapturePresentation?
  @State private var captureFailure: String?
  @State private var emptyColumns: Set<Data>
  #if os(macOS)
    // Keep the opening layout after the first autosave gives the draft a row ID.
    @State private var openedAsNew: Bool
  #endif
  /// The field whose help popover is open; Mac Escape closes it before the record.
  @State private var helpField: String?
  @State private var backgroundFlush: Task<Void, Never>?
  /// The focused field once typed in: a remote edit never replaces it.
  @State private var typedInFocus: String?
  #if os(iOS)
    @State private var backgroundTask = UIBackgroundTaskIdentifier.invalid
  #endif
  @FocusState private var focusedField: String?

  init(
    model: WorkspaceModel, original: WorkspaceRecord?, context: WorkspaceEditingContext?,
    recovered: StoredEditorDraft?, preparedEditor: RecordEditorModel? = nil,
    inlineField: String? = nil, provisional: Bool = false, fullWidth: Bool = false,
    inlineCloseRequest: Int = 0,
    onExpand: @escaping (RecordEditorModel) -> Void = { _ in },
    linkWaiting: Bool = false, isCurrent: @escaping @MainActor () -> Bool,
    onReference: @escaping (ReferenceDestination) -> Void,
    onDuplicate: @escaping (RecordEditorModel) -> Void = { _ in },
    onView: @escaping (NativeDestination) -> Void = { _ in },
    onCreatedDuplicate: @escaping @MainActor (String) -> Void = { _ in },
    onSaved: @escaping () -> Void
  ) {
    self.onView = onView
    self.inlineField = inlineField
    self.fullWidth = fullWidth
    self.inlineCloseRequest = inlineCloseRequest
    self.onExpand = onExpand
    self.model = model
    self.context = context
    self.onSaved = onSaved
    self.isCurrent = isCurrent
    self.linkWaiting = linkWaiting
    self.onDuplicate = onDuplicate
    self.onCreatedDuplicate = onCreatedDuplicate
    recordFields = model.properties.map(CatalogField.init)
    let source =
      preparedEditor
      ?? RecordEditorModel(
        properties: model.properties,
        original: original, table: context?.table ?? "", store: context?.draftStore,
        loaded: !provisional, recovered: recovered
      ) { patch, baseline in
        try await model.saveFromEditor(patch, original: baseline, context: context)
      }
    if let context, source.latest == nil {
      source.latest = { [weak source] in
        guard let id = source?.draft.original?["id"]?.text else { return nil }
        return try await model.storedRow(id: id, context: context)
      }
    }
    _editor = State(initialValue: source)
    #if os(macOS)
      _openedAsNew = State(initialValue: source.isNew)
    #endif
    if let field = source.draft.fields.first(where: {
      $0.id == inlineField && $0.type == "markdown"
    }) {
      _inlineMarkdown = State(initialValue: source.markdownEditor(for: field))
    } else {
      _inlineMarkdown = State(initialValue: nil)
    }
    _emptyColumns = State(
      initialValue: NativeEditorFields.emptyColumns(
        fields: recordFields,
        values: (source.draft.original ?? [:]).mapValues(\.text)
          .merging(source.draft.values) { _, draft in draft }))
    _referenceNavigation = State(
      initialValue: context.map {
        model.makeReferenceNavigation(
          editor: source, context: $0, isCurrent: isCurrent,
          onOpen: { destination in
            source.endInlineMarkdown()
            onReference(destination)
          })
      })
  }

  var body: some View {
    Group {
      if inlineField == nil { NavigationStack { editorContent } } else { editorContent }
    }
    #if os(macOS)
      .frame(minWidth: inlineField == nil ? 520 : nil, minHeight: inlineField == nil ? 560 : nil)
      .onGeometryChange(
        for: CGFloat.self, of: { $0.size.height },
        action: { height in if fullWidth { editorViewportHeight = height } }
      )
    #endif
  }

  private var directCell: Bool {
    #if os(macOS)
      inlineField != nil
    #else
      false
    #endif
  }

  private var editorFields: some View {
    Group {
      if let inlineField, let field = presentedFields.first(where: { $0.id == inlineField }) {
        VStack(alignment: .leading, spacing: 8) {
          if let inlineMarkdown {
            InlineMarkdownField(editor: inlineMarkdown)
              .onAppear { configureMarkdownActions(inlineMarkdown) }
            ForEach(editor.fieldViolations.filter { $0.col == field.id }, id: \.rule) { violation in
              Text(violation.message).font(.caption).foregroundStyle(.red)
            }
          } else {
            #if os(macOS)
              presentedFieldRow(field).labelsHidden()
            #else
              presentedFieldRow(field)
            #endif
          }
          if let failure = actionFailure ?? editor.failure {
            Text(failure).font(.caption).foregroundStyle(.red)
          }
          // Cross-property violations stay reachable in the full editor.
          ForEach(editor.fieldViolations.filter { $0.col != inlineField }, id: \.rule) {
            violation in
            Text(violation.message).font(.caption).foregroundStyle(.red)
          }
          #if os(iOS)
            HStack {
              if let action = model.undoAction {
                Button {
                  undoSavedChange(action)
                } label: {
                  Label("Undo", systemImage: "arrow.uturn.backward")
                }.disabled(
                  editor.recovery != nil || editor.needsReview || model.undoing
                )
                .accessibilityIdentifier("undo-inline")
              }
              Spacer()
              Button("Open record") {
                withMarkdownSnapshot {
                  focusedField = nil
                  onExpand(editor)
                }
              }
              .accessibilityIdentifier("inline-open-record")
              Button("Done", action: done)
                .buttonStyle(.borderedProminent).accessibilityIdentifier("inline-done")
            }.font(.subheadline)
          #endif
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inline-record-editor")
        .accessibilityValue(editor.status)
        .onAppear { if editor.loaded, editor.recovery == nil { focusedField = inlineField } }
        .onChange(of: editor.loaded) { _, loaded in
          if loaded, editor.recovery == nil { focusedField = inlineField }
        }
        .onChange(of: inlineCloseRequest) { _, _ in
          if !saving { finishEditing(leave: true) }
        }
      } else {
        Form {
          if editor.draft.original != nil, let context {
            Menu {
              Button("Open as page capture") {
                guard editorIsCurrent(), let original = editor.draft.original else { return }
                do {
                  let attempt = try PageCapture(record: original)
                  let generation = model.workspaceGeneration
                  pageCapture = PageCapturePresentation(attempt: attempt) { key, limit in
                    guard await model.workspaceGeneration == generation else {
                      throw CancellationError()
                    }
                    return try await model.retainedFile(
                      key, context: context, maximumBytes: limit)
                  }
                  actionFailure = nil
                } catch { captureFailure = error.localizedDescription }
              }
              .disabled(editor.saving || editor.recovery != nil || editor.needsReview)
              .accessibilityIdentifier("open-page-capture")
            } label: {
              // A two-line menu label clips at accessibility sizes; one word fits.
              Label(
                textSize.isAccessibilitySize ? "Actions" : "Record actions", systemImage: "ellipsis"
              )
            }
            .accessibilityLabel("Record actions")
            // Sized on the menu, not its label, so large text wraps instead of clipping.
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .accessibilityIdentifier("record-menu")
          }
          if linkWaiting {
            Section {
              Text("A link is waiting. Save or close this record to open it.")
                .foregroundStyle(.secondary).accessibilityIdentifier("link-waiting-editor")
            }
          }
          if editor.autosavePaused || editor.isTrashed {
            Section {
              Text(editor.status).foregroundStyle(.secondary)
              if editor.isTrashed && model.canWrite, let id = editor.draft.original?["id"] {
                Button("Restore record") { save(["id": id, "deleted_at": .null]) }
                  .disabled(editor.recovery != nil || editor.needsReview)
                  .accessibilityIdentifier("trash-record")
              } else if model.canWrite {
                // A reviewed draft (rejected edit, Undo) is stored only when chosen.
                Button("Save draft") { save() }
                  .disabled(saving || editor.recovery != nil || editor.needsReview)
                  .accessibilityIdentifier("save-draft")
              }
            }
          }
          if editor.recovery != nil {
            Section("Unsaved draft") {
              Text("Continue your unsaved changes or start with the saved record.")
              ForEach(editor.recoveryChoices) { saved in
                if editor.recoveryChoices.count > 1 {
                  Text(saved.modifiedAt.formatted(date: .abbreviated, time: .standard)).font(
                    .caption)
                  if let first = saved.draft.fields.first,
                    let value = saved.draft.values[first.id]
                  {
                    Text(value).lineLimit(2)
                  }
                }
                Button("Resume draft") {
                  editor.resumeDraft(saved)
                  editor.refreshMarkdownEditors()
                }
                Button("Discard draft", role: .destructive) {
                  do { try editor.discardRecovery(saved) } catch {
                    actionFailure = error.localizedDescription
                  }
                }
              }
              Button(editor.isNew ? "Start new record" : "Open saved record") {
                editor.openSavedRecord()
                editor.refreshMarkdownEditors()
              }
              Text("Your unsaved drafts will remain available until you discard them.")
                .font(.caption).foregroundStyle(.secondary)
            }
          }
          if editor.needsReview {
            Section("Review recovered changes") {
              Text(
                "Copy the values you want to keep, then keep the draft and close. Open the saved record to review and paste your changes."
              )
            }
          }
          if let reason = model.editingUnavailable {
            Section { Text(reason).foregroundStyle(.secondary) }
          }
          #if os(macOS)
            let isNewLayout = openedAsNew
            let separateDeprecated = true
          #else
            let isNewLayout = editor.isNew
            let separateDeprecated = false
          #endif
          let layout = NativeEditorFields(
            fields: presentedFields,
            visibleColumns: model.visibleRecordColumns, titleColumn: model.titleProperty?.id,
            isNew: isNewLayout, invalidColumns: editor.violations.compactMap(\.col),
            emptyColumns: emptyColumns, separateDeprecated: separateDeprecated)
          ForEach(layout.primary.filter { $0.type != "markdown" }) { field in
            presentedFieldRow(field)
          }
          if layout.empty.contains(where: { $0.type != "markdown" }) {
            DisclosureGroup("Empty columns") {
              ForEach(layout.empty.filter { $0.type != "markdown" }) { field in
                presentedFieldRow(field)
              }
            }
          }
          if !layout.additional.isEmpty {
            DisclosureGroup("More columns") {
              ForEach(layout.additional) { field in presentedFieldRow(field) }
            }
          }
          // A visible body remains a writing surface even when it is empty.
          // Explicitly hidden Markdown properties stay in More properties.
          ForEach((layout.primary + layout.empty).filter { $0.type == "markdown" }) { field in
            Section { presentedFieldRow(field) }
          }
          if !layout.deprecated.isEmpty {
            DisclosureGroup("Deprecated columns") {
              ForEach(layout.deprecated) { field in presentedFieldRow(field) }
            }
          }
          if let action = model.undoAction {
            Section {
              Button {
                undoSavedChange(action)
              } label: {
                Label("Undo last saved change", systemImage: "arrow.uturn.backward")
              }
              .disabled(
                editor.recovery != nil || editor.needsReview || model.undoing
              )
              .accessibilityIdentifier("undo-editor")
            }
          }
          if editor.isTrashed && editor.dirty {
            Section("Kept draft") {
              Text("Restore the record first, then review and save these changes.")
              ForEach(editor.draft.fields.filter { editor.draft.patch[$0.id] != nil }) { field in
                LabeledContent(field.label) {
                  Text(editor.draft.values[field.id] ?? "").textSelection(.enabled)
                }
                CopyDraftButton(
                  title: "Copy \(field.label)", value: editor.draft.values[field.id] ?? "")
              }
            }
          }
          if !editor.draft.unknownValues.isEmpty {
            Section("Unavailable fields") {
              Text("These draft values have been kept and will not be included when saving.")
              ForEach(editor.draft.unknownValues.keys.sorted(), id: \.self) { key in
                LabeledContent(key) {
                  Text(editor.draft.unknownValues[key] ?? "").textSelection(.enabled)
                }
                CopyDraftButton(title: "Copy \(key)", value: editor.draft.unknownValues[key] ?? "")
              }
            }
          }
          if let original = editor.draft.original {
            // Backlinks read after the fresh row: their search preparation can be slow
            // and must never hold the open behind it.
            if editor.loaded,
              let identity = model.incomingReferencesIdentity(context: context, row: original)
            {
              IncomingReferencesView(
                makeModel: {
                  model.makeIncomingReferences(
                    context: context, row: original, isCurrent: editorIsCurrent)
                },
                canOpen: true, onOpenRecord: openReference
              )
              .id(identity)
              LinkedFromView(
                makeModel: {
                  model.makeLinkedFrom(context: context, row: original, isCurrent: editorIsCurrent)
                },
                canOpen: true, onOpenRecord: openReference
              )
              // Distinct from the incoming section's identity: the Mac form reuses rows by ID.
              // A caught-up search index reads the backlinks again.
              .id([
                AnyHashable("linked-from"), AnyHashable(identity),
                AnyHashable(model.searchIndexRevision),
              ])
            }
            Section {
              if let id = original["id"]?.text {
                CopyDraftButton(title: "Copy row ID", value: id)
                  .accessibilityIdentifier("copy-row-id")
              }
              DisclosureGroup("Record details") {
                ForEach(original.keys.filter(Self.metadataKeys.contains).sorted(), id: \.self) {
                  key in
                  LabeledContent(key) { Text(original[key]?.text ?? "").textSelection(.enabled) }
                }
              }
            }
            if model.canWrite && !editor.isTrashed {
              Section {
                Button("Duplicate record", action: duplicate)
                  .disabled(
                    duplicating || editor.saving || editor.recovery != nil || editor.needsReview
                  )
                  .accessibilityIdentifier("duplicate-record")
                Button(
                  "Move to trash", role: .destructive
                ) {
                  save(["id": original["id"]!, "deleted_at": .bool(true)])
                }.accessibilityIdentifier("trash-record").disabled(editor.recovery != nil)
              }
            }
          }
          if let failure = actionFailure ?? editor.failure {
            Section {
              Text(failure).foregroundStyle(.red).textSelection(.enabled)
              if editor.recovery == nil && !editor.needsReview && !editor.autosavePaused
                && !editor.isTrashed
              {
                Button("Retry saving") {
                  Task {
                    do {
                      try await editor.flushAutosave(retry: true)
                      actionFailure = nil
                    } catch { actionFailure = error.localizedDescription }
                  }
                }.disabled(editor.saving)
              }
            }
          }
          if !model.rules.isEmpty {
            Section {
              NavigationLink {
                Form {
                  ForEach(model.rules, id: \.["id"]) { rule in
                    Text(rule["text"]?.text ?? rule["id"]?.text ?? "")
                      .textSelection(.enabled)
                  }
                }
                .navigationTitle("Catalog rules")
                #if os(iOS)
                  .navigationBarTitleDisplayMode(.inline)
                #endif
              } label: {
                Text("Catalog rules").font(.footnote)
              }
              .accessibilityIdentifier("catalog-rules")
              .simultaneousGesture(TapGesture().onEnded { focusedField = nil })
            }
          }
        }
        .formStyle(.grouped)
        .accessibilityIdentifier("record-form")
      }
    }
  }

  private func undoSavedChange(_ action: CoreUndoAction) {
    focusedField = nil
    saving = true
    Task {
      defer {
        editor.resumeMarkdownEditors()
        saving = false
      }
      do {
        // Undo reverts the latest edit, so pending edits save first.
        try? await editor.flushAutosave()
        let action = model.undoAction ?? action
        try await editor.performUndo(
          action, isCurrent: editorIsCurrent,
          collect: { try await collectMarkdown(lock: true) }
        ) {
          try await model.undo(action, context: context)
        }
        editor.refreshMarkdownEditors()
        actionFailure = nil
      } catch { actionFailure = error.localizedDescription }
    }
  }

  private var editorToolbarContent: some View {
    editorFields
      .allowsHitTesting(editor.loaded)
      .savedUndoShortcut(
        enabled: focusedField == nil && !saving
          && editor.recovery == nil && !editor.needsReview && !model.undoing
          && model.undoAction != nil
      ) {
        if let action = model.undoAction { undoSavedChange(action) }
      }
      .onChange(of: scenePhase) { _, phase in
        if phase == .inactive { flushInBackground() }
      }
      .onChange(of: focusedField) { old, _ in
        // Leaving a field commits it at once.
        typedInFocus = nil
        if old != nil { editor.commitPending() }
      }
      .task {
        // Painted from the listed row: read the fresh full row, then unlock editing.
        guard !editor.loaded, let latest = editor.latest else { return }
        await editor.prepareRecovery()
        do {
          guard let row = try await latest() else {
            actionFailure = "This record is no longer available locally."
            return
          }
          guard editorIsCurrent() else { return }
          editor.adoptStored(row)
          #if os(macOS)
            editor.restoreCurrentDraft()
            if inlineField != nil, editor.recovery != nil { onExpand(editor) }
          #endif
        } catch is CancellationError {
        } catch { actionFailure = error.localizedDescription }
      }
      .onAppear {
        // A prepared copy or capture is creation intent: store it now.
        if editor.isNew && editor.dirty { editor.commitPending() }
      }
      .onChange(of: listedRevision) { _, revision in
        // Sync or another window changed the record: merge it into the open editor.
        guard editor.loaded, let revision, revision != editor.draft.original?["updated_at"]?.text,
          let latest = editor.latest
        else { return }
        Task {
          guard let row = try? await latest() else { return }
          editor.adoptStored(row, focused: typedInFocus)
        }
      }
      .onChange(of: editor.saving) { was, now in
        guard was && !now else { return }
        AccessibilityNotification.Announcement(
          editor.fieldViolations.isEmpty && editor.failure == nil ? "Saved" : editor.status
        ).post()
      }
      #if os(macOS)
        // Escape closes like Done, but first closes an open help popover: the popover's
        // window is not always key, so the key equivalent can reach this button instead.
        .background {
          Button("Close record") {
            if helpField != nil { helpField = nil } else { finishEditing(leave: true) }
          }
          .keyboardShortcut(.cancelAction)
          .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
          if fullWidth {
            Button("Back to table", action: done)
            .keyboardShortcut("[", modifiers: .command)
            .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
          }
        }
      #endif
      .onChange(of: editor.recovery == nil) { _, ready in
        if ready {
          emptyColumns = NativeEditorFields.emptyColumns(
            fields: presentedFields,
            values: (editor.draft.original ?? [:]).mapValues(\.text)
              .merging(editor.draft.values) { _, draft in draft })
        }
      }
      .navigationTitle(
        inlineField != nil ? (model.table ?? "Workspace") : (editor.isNew ? "New record" : "Record")
      )
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        if inlineField == nil {
          if !editor.isNew {
            ToolbarItem(placement: .principal) {
              Text(recordHeading).font(.headline).lineLimit(1)
                .accessibilityShowsLargeContentViewer()
                .accessibilityIdentifier("record-heading")
            }
          }
          if let id = editor.draft.original?["id"]?.text, let context {
            ToolbarItem(placement: .primaryAction) {
              Button {
                do {
                  let url = try model.linkURL(
                    for: NativeDestination(table: context.table, rowID: id), context: context)
                  CopyDraftButton.copy(url.absoluteString)
                  actionFailure = nil
                } catch { actionFailure = error.localizedDescription }
              } label: {
                Label("Copy link", systemImage: "link")
              }.disabled(!model.canCopyLink).accessibilityIdentifier("copy-record-link")
            }
          }
          // Edits save themselves; Done (Cmd+S, Escape) saves what is pending and closes.
          ToolbarItem(placement: .confirmationAction) {
            Button("Done", action: done)
              .keyboardShortcut("s", modifiers: .command)
              .accessibilityIdentifier("done-record")
          }
        }
      }
      .disabled(
        saving || editor.undoing || editor.resolving || referenceNavigation?.loading == true)
  }

  private var editorContent: some View {
    editorToolbarContent
      .sheet(item: $pageCapture) { capture in PageCaptureView(model: capture) }
      .alert(
        "Cannot open page capture",
        isPresented: Binding(
          get: { captureFailure != nil }, set: { if !$0 { captureFailure = nil } })
      ) {
        Button("OK") { captureFailure = nil }
      } message: {
        Text(captureFailure ?? "")
      }
      .onChange(of: model.workspaceGeneration) {
        pageCapture?.cancel()
        pageCapture = nil
        captureFailure = nil
      }
      .interactiveDismissDisabled(
        inlineField == nil
          && (saving || editor.saving || editor.dirty || editor.recovery != nil
            || editor.draft.fields.contains(where: { $0.type == "markdown" }))
      )
      .confirmationDialog(
        "Discard unsaved changes and duplicate?", isPresented: $confirmDuplicate,
        titleVisibility: .visible
      ) {
        Button("Discard changes and duplicate", role: .destructive) {
          guard let copy = preparedCopy else { return }
          preparedCopy = nil
          do {
            try editor.discardDraft()
            editor.endInlineMarkdown()
            onDuplicate(copy)
          } catch {
            discardPreparedCopy(copy)
            actionFailure = error.localizedDescription
          }
        }
      }
      .onChange(of: confirmDuplicate) {
        // Keeping the source draft also removes the unused copy's journal.
        if !confirmDuplicate, let copy = preparedCopy {
          preparedCopy = nil
          discardPreparedCopy(copy)
        }
      }
      #if os(macOS)
        .safeAreaInset(edge: .bottom, spacing: 0) {
          if inlineField == nil, let closeFeedback {
            Text(closeFeedback)
            .font(.callout)
            .foregroundStyle(.primary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(8)
            .background(Color(nsColor: MacWorkspacePalette.controls))
            .accessibilityIdentifier("record-save-feedback")
          }
        }
        .onChange(of: editor.draft.values) { closeFeedback = nil }
      #else
        .confirmationDialog(
          "Some changes could not be saved", isPresented: $discard, titleVisibility: .visible
        ) {
          Button("Keep draft and close") {
            do {
              try editor.keepDraft()
              closeRecord()
            } catch { actionFailure = error.localizedDescription }
          }.accessibilityIdentifier("keep-record-draft")
          Button("Discard changes", role: .destructive) { discardSavedDraft(close: true) }
          Button("Keep editing", role: .cancel) {}
        } message: {
          Text(editor.status)
        }
      #endif
      .alert(
        referenceNavigation?.error == nil
          ? "Discard unsaved changes and open the related record?" : "Cannot open record",
        isPresented: $confirmReference
      ) {
        if referenceNavigation?.error != nil {
          Button("OK") { referenceNavigation?.cancel() }
        } else {
          Button("Discard changes and open", role: .destructive) {
            Task { _ = await referenceNavigation?.discardAndOpen() }
          }
          Button("Keep editing", role: .cancel) { referenceNavigation?.cancel() }
        }
      } message: {
        if let error = referenceNavigation?.error { Text(error) }
      }
      .onChange(of: referenceNavigation?.confirmation) {
        confirmReference = referenceNavigation?.confirmation != nil
      }
      .onChange(of: referenceNavigation?.error) {
        if referenceNavigation?.error != nil { confirmReference = true }
      }
      .onDisappear { referenceNavigation?.cancel() }
      .onChange(of: model.workspaceGeneration) { referenceNavigation?.cancel() }
      .onChange(of: model.table) { referenceNavigation?.cancel() }
  }

  private static let metadataKeys: Set<String> = [
    "id", "created_at", "updated_at", "deleted_at", "hub_at",
  ]

  private var presentedFields: [CatalogField] {
    guard let original = editor.draft.original else {
      return model.orderedRecordFields(editor.draft.fields)
    }
    var fields = recordFields.filter { !Self.metadataKeys.contains($0.id) }
    for key in original.keys.sorted()
    where !Self.metadataKeys.contains(key)
      && !fields.contains(where: { Data($0.id.utf8) == Data(key.utf8) })
    {
      fields.append(CatalogField(property: ["col": .string(key)]))
    }
    return model.orderedRecordFields(fields)
  }

  @ViewBuilder private func presentedFieldRow(_ field: CatalogField) -> some View {
    if model.canWrite && !editor.isTrashed
      && editor.draft.fields.contains(where: { Data($0.id.utf8) == Data(field.id.utf8) })
    {
      fieldRow(field)
    } else {
      LabeledContent(field.label) {
        if ["ref", "multi_ref"].contains(field.type), let workspace = context?.workspace,
          field.property["ref_table"]?.text.nonempty != nil
        {
          ReferenceField(
            field: field, value: .constant(editor.draft.original?[field.id]?.text ?? ""),
            workspace: workspace, canEdit: false,
            availability: referenceAvailability(field), onOpenRecord: openReference)
        } else {
          NativePropertyValue(
            field: field, value: editor.draft.original?[field.id]?.text ?? "",
            workspace: context?.workspace, transport: model.imageTransport, imageSize: 96,
            expandsStructuredValues: inlineField == nil
          )
          .textSelection(.enabled)
        }
      }
      .emptyValueAccessibility(
        NativePropertyValue.isEmpty(editor.draft.original?[field.id]?.text ?? ""))
      if field.property["derived_by"]?.text.hasPrefix("http:") == true,
        field.property["deprecated"]?.isTrue != true
      {
        Button("Resolve \(field.label)") {
          Task {
            do {
              try await editor.resolveDerived(isCurrent: editorIsCurrent) { original in
                try await model.resolveDerived(
                  column: field.id, original: original, context: context)
              }
            } catch { actionFailure = error.localizedDescription }
          }
        }
        .accessibilityIdentifier("resolve-\(field.id)")
        .disabled(
          editor.saving || editor.isTrashed || editor.isNew || !model.canWrite || model.syncing)
      }
    }
  }

  private var documentEditorHeight: CGFloat {
    let defaultHeight = min(markdownHeight, 640)
    guard fullWidth else { return defaultHeight }
    return max(defaultHeight, editorViewportHeight * 0.72)
  }

  @ViewBuilder private func fieldRow(_ field: CatalogField) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      if field.type == "markdown" {
        fieldLabel(field).font(.subheadline).foregroundStyle(.secondary)
        if editor.recovery == nil {
          let markdown = editor.markdownEditor(for: field)
          InlineMarkdownField(editor: markdown, height: documentEditorHeight)
            .onAppear { configureMarkdownActions(markdown) }
            .accessibilityIdentifier("field-\(field.id)")
          Text(editor.status).font(.caption).foregroundStyle(.secondary)
            .accessibilityIdentifier("markdown-save-status")
        }
      } else {
        LabeledContent {
          if field.type == "file" {
            AttachmentPropertyField(
              value: Binding(
                get: { editor.draft.values[field.id] ?? "" },
                set: { editor.setValue($0, for: field.id) }),
              label: field.label, attachments: model.attachments, isCurrent: editorIsCurrent,
              resolve: { try await model.retainedFile($0, context: context) })
          } else {
            FieldInput(
              field: field, workspace: context?.workspace, transport: model.imageTransport,
              direct: directCell, compactTitle: directCell && field.id == model.titleProperty?.id,
              focus: $focusedField,
              editor: editor, onOpenReference: openReference,
              isCurrent: editorIsCurrent,
              referenceAvailability: referenceAvailability(field),
              referenceCreator: model.referenceCreator(for: field, context: context),
              value: Binding(
                get: { editor.draft.values[field.id] ?? "" },
                set: {
                  editor.setValue($0, for: field.id)
                  if directCell
                    && (["ref", "bool"].contains(field.type)
                      || field.type == "select"
                        && (!field.options.isEmpty
                          || field.property["options_sql"]?.text.nonempty != nil))
                  {
                    done()
                  }
                  if focusedField == field.id { typedInFocus = field.id }
                })
            )
            .labelsHidden()
          }
        } label: {
          fieldLabel(field)
        }
      }
      // Copying is for a draft under review. A live autosave refusal leaves the rows as they
      // are, so typing on in another field is not disturbed.
      if editor.failure != nil && (editor.needsReview || editor.autosavePaused) {
        Button("Copy \(field.label)") {
          withMarkdownSnapshot { CopyDraftButton.copy(editor.draft.values[field.id] ?? "") }
        }
      }
      ForEach(editor.fieldViolations.filter { $0.col == field.id }, id: \.rule) { violation in
        Text(violation.message).foregroundStyle(.red).font(.callout)
          .accessibilityIdentifier("violation-\(field.id)")
      }
      VStack(alignment: .leading, spacing: 4) {
        if editor.isNew, let preview = field.defaultPreview {
          if editor.draft.usesDefault(field.id) {
            // Choice pickers already name the default as their empty choice.
            if !["select", "multi_select"].contains(field.type) {
              Text("Default: \(preview)")
            }
            Button("Leave empty") { editor.setValue("", for: field.id, explicit: true) }
              .accessibilityIdentifier("leave-empty-\(field.id)")
          } else if (editor.draft.values[field.id] ?? "").isEmpty {
            Text("Saved empty instead of the default.")
              .accessibilityIdentifier("empty-instead-of-default-\(field.id)")
          }
        }
      }
    }
    .buttonStyle(.borderless)
    .disabled(editor.recovery != nil)
  }

  private func fieldLabel(_ field: CatalogField) -> some View {
    HStack(spacing: 4) {
      Text(field.label)
      if field.required {
        Image(systemName: "asterisk").font(.caption2).foregroundStyle(.secondary)
          .accessibilityLabel("Required")
      }
      if !field.description.isEmpty || field.property["pattern"]?.text.nonempty != nil {
        PropertyHelpButton(
          field: field,
          presented: Binding(
            get: { helpField == field.id },
            set: { open in
              if open { helpField = field.id } else if helpField == field.id { helpField = nil }
            }))
      }
    }
  }

  private var listedRevision: String? {
    guard let id = editor.draft.original?["id"]?.text else { return nil }
    return model.rows.first { $0.id.utf8.elementsEqual(id.utf8) }?.record["updated_at"]?.text
  }

  private var recordHeading: String {
    guard var record = editor.draft.original else { return "New record" }
    if let title = model.titleProperty?.id, let value = editor.draft.values[title] {
      // A cleared title reads as untitled, never as the opaque record ID.
      if value.isEmpty { return "Untitled" }
      record[title] = .string(value)
    }
    return model.recordTitle(record)
  }

  private func editorIsCurrent() -> Bool {
    isCurrent() && context?.workspace === model.client && context?.table == model.table
  }

  private func referenceAvailability(_ field: CatalogField) -> String? {
    guard let table = field.property["ref_table"]?.text else { return nil }
    if !model.tables.contains(where: { $0["id"]?.text == table }) {
      return "The related table is not available on this device."
    }
    return model.skippedTables.contains(table)
      ? "Some records in this table were skipped during sync. Stored records can still be opened."
      : nil
  }

  private func openReference(table: String, id: String) {
    focusedField = nil
    saving = true
    Task {
      defer {
        editor.resumeMarkdownEditors()
        saving = false
      }
      do {
        try await collectMarkdown(lock: true)
        _ = await referenceNavigation?.open(table: table, id: id)
      } catch { actionFailure = error.localizedDescription }
    }
  }

  private func configureMarkdownActions(_ holder: InlineMarkdownEditor) {
    guard holder.session.isActive else { return }
    let model = model
    let source = editor
    let navigation = referenceNavigation
    let context = context
    let presentationIsCurrent = isCurrent
    let generation = model.workspaceGeneration
    let busy = $saving
    let openURL = openURL
    let current = { [weak model] in
      presentationIsCurrent() && model?.workspaceGeneration == generation
        && context?.workspace === model?.client && context?.table == model?.table
    }
    holder.attachments = model.attachments
    holder.attachmentsAreCurrent = current
    holder.configureFileActions(
      resolveFile: { [weak model] key in
        guard let model, current() else { throw CancellationError() }
        return try await model.retainedFile(key, context: context)
      }, isCurrent: current)
    holder.session.resolveFile = { [weak model] key in
      guard let model, current() else { throw CancellationError() }
      return try await model.retainedFile(key, context: context, maximumBytes: 8 * 1024 * 1024)
    }
    holder.session.openExternal = { url in
      guard current() else { return }
      openURL(url)
    }
    holder.session.coreRequest = { method, arguments in
      guard let context, current() else { throw CancellationError() }
      return try await context.workspace.editorRead(method, arguments: arguments)
    }
    let onView = onView
    holder.session.openLink = { [weak source, weak navigation] href in
      guard let source, let context, current(), !busy.wrappedValue, !source.saving else {
        return false
      }
      busy.wrappedValue = true
      defer { busy.wrappedValue = false }
      return try await source.openMarkdownLink(href, isCurrent: current) { url in
        let result = try await context.workspace.resolveSourceLink(url)
        guard current(), !Task.isCancelled else { return false }
        if let view = result.view {
          onView(NativeDestination(table: view.table, viewID: view.view))
          return true
        }
        guard let destination = result.destination else { return false }
        let opened = await navigation?.open(table: destination.table, id: destination.row)
        if let error = navigation?.error {
          navigation?.cancel()
          throw WorkspaceError(message: error, violations: [])
        }
        return opened != nil
      }
    }
  }

  private func duplicate() {
    guard let context, let id = editor.draft.original?["id"]?.text, !duplicating else { return }
    focusedField = nil
    duplicating = true
    saving = true
    actionFailure = nil
    Task {
      defer {
        editor.resumeMarkdownEditors()
        duplicating = false
        saving = false
      }
      do {
        try await collectMarkdown(lock: true)
        let copy = try await model.prepareDuplicate(
          rowID: id, context: context, isCurrent: editorIsCurrent,
          onCreated: onCreatedDuplicate)
        guard editorIsCurrent() else {
          discardPreparedCopy(copy)
          return
        }
        if editor.dirty {
          preparedCopy = copy
          confirmDuplicate = true
        } else {
          editor.endInlineMarkdown()
          onDuplicate(copy)
        }
      } catch is CancellationError {
      } catch { actionFailure = error.localizedDescription }
    }
  }

  private func discardPreparedCopy(_ copy: RecordEditorModel) {
    do { try copy.discardDraft() } catch { actionFailure = error.localizedDescription }
  }

  #if os(iOS)
    private func discardSavedDraft(close: Bool) {
      do {
        try editor.discardDraft()
        if close { closeRecord() }
      } catch { actionFailure = error.localizedDescription }
    }
  #endif

  private func closeRecord() {
    editor.endInlineMarkdown()
    onSaved()
  }

  private func done() {
    finishEditing(leave: false)
  }

  private func finishEditing(leave: Bool) {
    guard !saving else { return }
    focusedField = nil
    saving = true
    actionFailure = nil
    #if os(macOS)
      closeFeedback = nil
    #endif
    Task {
      defer {
        editor.resumeMarkdownEditors()
        saving = false
      }
      var collected = false
      do {
        try await collectMarkdown(lock: true)
        collected = true
        if !editor.autosavePaused && !editor.isTrashed && editor.recovery == nil
          && !editor.needsReview
        {
          try await editor.flushAutosave()
        }
      } catch is CancellationError {
        return
      } catch {
        if !collected { actionFailure = error.localizedDescription }
      }
      guard editorIsCurrent() else { return }
      if collected, !editor.dirty, editor.failure == nil {
        closeRecord()
        return
      }
      #if os(macOS)
        if leave, collected, editor.hasDraftStore {
          do {
            try editor.keepDraft()
            closeRecord()
            return
          } catch { actionFailure = error.localizedDescription }
        }
        let feedback =
          actionFailure ?? editor.failure ?? editor.fieldViolations.first?.message
          ?? editor.status
        if inlineField == nil {
          closeFeedback = feedback
        } else if editor.fieldViolations.isEmpty {
          actionFailure = feedback
        }
        AccessibilityNotification.Announcement(feedback).post()
        if let field = inlineField ?? editor.fieldViolations.first?.col { focusedField = field }
      #else
        discard = true
      #endif
    }
  }

  private func save(_ patch: WorkspaceRecord? = nil) {
    saving = true
    actionFailure = nil
    Task {
      defer {
        editor.resumeMarkdownEditors()
        saving = false
      }
      do {
        try await collectMarkdown(lock: true)
        try await editor.saveAll(patch)
        if patch != nil { editor.refreshMarkdownEditors() }
        if editor.dirty {
          actionFailure =
            "The saved fields are up to date. Your remaining draft values have been kept."
        } else {
          closeRecord()
        }
      } catch { actionFailure = error.localizedDescription }
    }
  }

  private func collectMarkdown(lock: Bool) async throws {
    try await editor.collectMarkdownEditors(lock: lock)
    guard editorIsCurrent() else { throw CancellationError() }
  }

  private func withMarkdownSnapshot(_ action: @escaping @MainActor () -> Void) {
    saving = true
    actionFailure = nil
    Task {
      defer {
        editor.resumeMarkdownEditors()
        saving = false
      }
      do {
        try await collectMarkdown(lock: true)
        action()
      } catch { actionFailure = error.localizedDescription }
    }
  }

  private func flushInBackground() {
    guard backgroundFlush == nil, !saving else { return }
    #if os(iOS)
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Save draft") {
        Task { @MainActor in
          backgroundFlush?.cancel()
          endBackgroundTime()
        }
      }
    #endif
    backgroundFlush = Task {
      defer {
        endBackgroundTime()
        backgroundFlush = nil
      }
      do {
        try await collectMarkdown(lock: false)
        try Task.checkCancellation()
        if editor.autosavePaused || editor.isTrashed {
          try editor.keepDraft()
        } else {
          try await editor.flushAutosave()
        }
      } catch {
        if !(error is CancellationError) { actionFailure = error.localizedDescription }
      }
    }
  }

  private func endBackgroundTime() {
    #if os(iOS)
      if backgroundTask != .invalid {
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
      }
    #endif
  }
}

struct PropertyHelpButton: View {
  let field: CatalogField
  @Binding var presented: Bool

  var body: some View {
    Button {
      presented = true
    } label: {
      Image(systemName: "info.circle")
    }
    .buttonStyle(.borderless)
    .accessibilityLabel("About \(field.label)")
    .popover(isPresented: $presented) {
      Text(field.help)
        .frame(idealWidth: 280, maxWidth: 320, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .padding().presentationCompactAdaptation(.popover)
    }
  }
}

struct FieldInput: View {
  let field: CatalogField
  let workspace: NativeWorkspace?
  let transport: HubTransport?
  var direct = false
  var compactTitle = false
  let focus: FocusState<String?>.Binding
  let editor: RecordEditorModel
  let onOpenReference: (String, String) -> Void
  let isCurrent: @MainActor () -> Bool
  let referenceAvailability: String?
  var referenceCreator: ReferenceCreator? = nil
  @Binding var value: String
  @State private var linkOpening = false
  @State private var linkError: String?

  var body: some View {
    Group {
      if !ImageReference.previews(type: field.type, value: value).isEmpty {
        NativeImageField(field: field, focus: focus, value: $value, transport: transport)
      } else if compactTitle, field.type == "text" {
        TextField(field.label, text: $value)
          .textFieldStyle(.plain)
          .foregroundStyle(.primary)
          .focused(focus, equals: field.id)
          .accessibilityIdentifier("field-\(field.id)")
      } else if ["ref", "multi_ref"].contains(field.type) {
        if let workspace, field.property["ref_table"]?.text.nonempty != nil {
          ReferenceField(
            field: field, value: $value, workspace: workspace, onOpen: { focus.wrappedValue = nil },
            availability: referenceAvailability,
            creator: referenceCreator, onOpenRecord: direct ? nil : onOpenReference, direct: direct)
        } else {
          Text("Reference choices are unavailable. The original value has been preserved.")
            .foregroundStyle(.secondary)
        }
      } else if ["select", "multi_select"].contains(field.type) {
        NativeChoiceField(
          field: field, isNew: editor.isNew, value: $value, workspace: workspace,
          focus: focus, isCurrent: isCurrent, direct: direct)
      } else if ["date", "datetime"].contains(field.type),
        let kind = NativeDateKind(rawValue: field.type)
      {
        NativeDateField(field: field, kind: kind, direct: direct, focus: focus, value: $value)
      } else if field.type == "date_or_datetime" {
        NativeMixedDateField(field: field, direct: direct, focus: focus, value: $value)
      } else if ["url", "email", "phone"].contains(field.type) {
        NativeLinkField(field: field, focus: focus, value: $value)
      } else if field.type == "json" {
        VStack(alignment: .leading, spacing: 8) {
          Text("JSON source").font(.caption)
            .foregroundStyle(.secondary)
          TextEditor(text: $value).font(.system(.body, design: .monospaced)).frame(minHeight: 180)
            .focused(focus, equals: field.id)
            .accessibilityLabel(field.label).accessibilityIdentifier("field-\(field.id)")
        }
      } else if field.type == "bool" && direct {
        HStack {
          Button("Yes") { value = "true" }
          Button("No") { value = "false" }
          if !field.required { Button("Clear") { value = "" } }
        }
      } else if field.type == "bool" {
        Picker(field.label, selection: $value) {
          Text("None").tag("")
          Text("True").tag("true")
          Text("False").tag("false")
        }.accessibilityIdentifier("field-\(field.id)")
      } else {
        VStack(alignment: .leading, spacing: 6) {
          TextField(field.label, text: $value, axis: .vertical)
            .fixedSize(horizontal: false, vertical: true)
            .focused(focus, equals: field.id)
            .accessibilityIdentifier("field-\(field.id)")
            .autocorrectionDisabled(field.type != "text")
          if !direct, field.type == "text", NativeFieldLink.isRecordReference(value) {
            Button(linkOpening ? "Opening record…" : "Open record") {
              openRecord()
            }
            .buttonStyle(.borderless)
            .disabled(linkOpening)
            .accessibilityIdentifier("open-record-\(field.id)")
            if let linkError { Text(linkError).font(.caption).foregroundStyle(.red) }
          }
        }
      }
    }
  }

  private func openRecord() {
    guard !linkOpening, isCurrent(), let workspace else { return }
    let original = value
    linkOpening = true
    linkError = nil
    Task {
      defer { linkOpening = false }
      do {
        let result = try await workspace.resolveSourceLink(original)
        guard isCurrent(), Data(value.utf8) == Data(original.utf8),
          !Task.isCancelled
        else { return }
        guard let destination = result.destination else {
          linkError = "This record is not available in this workspace."
          return
        }
        onOpenReference(destination.table, destination.row)
      } catch {
        guard isCurrent(), Data(value.utf8) == Data(original.utf8), !Task.isCancelled else {
          return
        }
        linkError = error.localizedDescription
      }
    }
  }
}

#Preview { WorkspaceView(demo: true) }

// The row-button boundary owns presentation of operation failures.
extension WorkspaceModel {
  func runRowActionReportingFailure(_ id: String, row: WorkspaceRow) async {
    let context = editingContext
    let generation = workspaceGeneration
    let query = queryKey
    do { try await runRowAction(id, row: row, context: context) } catch {
      guard context?.workspace === client, generation == workspaceGeneration,
        queryKey == query, !Task.isCancelled
      else { return }
      self.error = error.localizedDescription
    }
  }
}
