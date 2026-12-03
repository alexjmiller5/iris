#if os(macOS)
  import AppKit
  import SwiftUI

  enum MacWorkspacePalette {
    static let canvas = adaptive(light: (252, 251, 255), dark: (20, 21, 31))
    static let controls = adaptive(light: (245, 243, 252), dark: (30, 29, 44))
    static let accent = adaptive(light: (80, 62, 171), dark: (187, 172, 255))

    private static func adaptive(light: (Int, Int, Int), dark: (Int, Int, Int)) -> NSColor {
      NSColor(name: nil) { appearance in
        let darkMode = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        let (red, green, blue) = darkMode ? dark : light
        return NSColor(
          srgbRed: CGFloat(red) / 255, green: CGFloat(green) / 255,
          blue: CGFloat(blue) / 255, alpha: 1)
      }
    }
  }

  /// AppKit owns cell clicks and header menus. SwiftUI retains the shared
  /// field controls, validation, and recovery draft inside the selected cell.
  struct MacRecordTable<Editor: View>: NSViewRepresentable {
    let rows: [WorkspaceRow]
    let columns: [NativeGridColumn]
    let titleField: CatalogField?
    let editingRow: Data?
    let editingColumn: String?
    let editorID: UUID?
    let actionsEnabled: Bool
    let onOpen: (WorkspaceRow) -> Void
    let onEdit: (WorkspaceRow, String) -> Void
    var onOpenFullWidth: ((WorkspaceRow) -> Void)? = nil
    var onDuplicate: ((WorkspaceRow) -> Bool)? = nil
    var duplicatedRow: Data? = nil
    var selection: Binding<Set<Data>>? = nil
    var onDismissEditor: () -> Void = {}
    let onSort: (String, Bool) -> Void
    let onFilter: (String) -> Void
    var workspace: NativeWorkspace? = nil
    var transport: HubTransport? = nil
    var actions: [CoreRowAction] = []
    var layout: [CoreViewLayoutItem]?
    var canRunAction = false
    var onAction: (String, WorkspaceRow) -> Void = { _, _ in }
    /// Property IDs whose cells wrap their whole value; their rows grow to fit.
    var wrapped: Set<String> = []
    var onWrap: (String, Bool) -> Void = { _, _ in }
    var availableFields: [CatalogField] = []
    var icons = MacGridIcons.Table()
    var columnWidths: [String: Double] = [:]
    var onColumnVisibility: (String, Bool) -> Void = { _, _ in }
    var onColumnOrder: ([CoreViewLayoutItem]) -> Void = { _ in }
    var onColumnWidth: (String, Double) -> Void = { _, _ in }
    var onActionColumnWidth: (String, Double) -> Void = { _, _ in }
    var onFitColumn: ((CatalogField) async throws -> Double)?
    @ViewBuilder let editor: () -> Editor

    private var gridItems: [NativeGridItem] {
      let title =
        titleField ?? CatalogField(property: ["col": .string("id"), "label": .string("Record")])
      return NativeGridItem.items(
        columns: [NativeGridColumn(field: title, width: columnWidths[title.id] ?? 240)]
          + columns.filter { Data($0.id.utf8) != Data(title.id.utf8) },
        actions: actions, layout: layout)
    }

    private func isTitle(_ item: NativeGridItem) -> Bool {
      item.column.map { Data($0.id.utf8) == Data((titleField?.id ?? "id").utf8) } ?? false
    }

    private func identifier(_ item: NativeGridItem) -> String {
      if isTitle(item) { return "record" }
      if let action = item.action { return "action:" + action.id }
      return "property:" + item.column!.id
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
      let scroll = RecordGridScrollView()
      scroll.hasVerticalScroller = true
      scroll.hasHorizontalScroller = true
      scroll.autohidesScrollers = true
      let table = RecordTableView()
      table.didAttach = { [weak coordinator = context.coordinator] in coordinator?.updateEditor() }
      table.style = .inset
      table.rowHeight = 28
      table.intercellSpacing = NSSize(width: 12, height: 4)
      table.usesAutomaticRowHeights = false
      table.backgroundColor = MacWorkspacePalette.canvas
      table.gridStyleMask = .solidHorizontalGridLineMask
      table.gridColor = .separatorColor.withAlphaComponent(0.35)
      table.allowsColumnReordering = true
      table.allowsColumnResizing = true
      table.columnAutoresizingStyle = .noColumnAutoresizing
      table.dataSource = context.coordinator
      table.delegate = context.coordinator
      table.target = context.coordinator
      table.action = #selector(Coordinator.editSelectedCell(_:))
      table.duplicateSelection = { [weak coordinator = context.coordinator] in
        coordinator?.duplicateSelectedRecord() ?? false
      }
      table.editSelection = { [weak coordinator = context.coordinator, weak table] in
        guard let coordinator, let table else { return }
        guard let title = coordinator.items.firstIndex(where: { coordinator.parent.isTitle($0) })
        else { return }
        guard table.selectedRowIndexes.count == 1 else { return }
        coordinator.edit(row: table.selectedRow, column: title + coordinator.columnOffset)
      }
      table.setAccessibilityIdentifier("record-grid")
      table.setAccessibilityLabel("Records")
      context.coordinator.table = table
      let header = RecordTableHeaderView()
      header.makeMenu = { [weak coordinator = context.coordinator] column in
        coordinator?.columnMenu(column)
      }
      header.fitColumn = { [weak coordinator = context.coordinator] index in
        Task { await coordinator?.fitColumn(index) }
      }
      header.onResizeTracking = { [weak coordinator = context.coordinator] tracking in
        coordinator?.setResizeTracking(tracking)
      }
      context.coordinator.presentHeaderMenu = { [weak header] menu, column in
        guard let header, header.window != nil else { return }
        let rect = header.headerRect(ofColumn: column)
        menu.popUp(positioning: nil, at: NSPoint(x: rect.minX, y: rect.maxY), in: header)
      }
      table.headerView = header
      let menu = NSMenu()
      menu.autoenablesItems = false
      let open = NSMenuItem(
        title: "Open record", action: #selector(Coordinator.openSelectedRecord(_:)),
        keyEquivalent: "")
      open.target = context.coordinator
      menu.addItem(open)
      if onOpenFullWidth != nil {
        let full = NSMenuItem(
          title: "Open full width", action: #selector(Coordinator.openFullWidth(_:)),
          keyEquivalent: "")
        full.target = context.coordinator
        menu.addItem(full)
      }
      let copyIDs = NSMenuItem(
        title: "Copy row IDs", action: #selector(Coordinator.copySelectedRecordIDs(_:)),
        keyEquivalent: "")
      copyIDs.target = context.coordinator
      menu.addItem(copyIDs)
      table.copySelectionIDs = { [weak coordinator = context.coordinator] in
        coordinator?.copySelectedRecordIDs() ?? false
      }
      table.menu = menu
      scroll.documentView = table
      return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
      guard let table = scroll.documentView as? NSTableView else { return }
      let coordinator = context.coordinator
      let previous = coordinator.parent
      coordinator.applyingColumns = true
      defer { coordinator.applyingColumns = false }
      coordinator.parent = self
      coordinator.items = gridItems
      let items = coordinator.items
      for item in table.menu?.items ?? [] { item.isEnabled = actionsEnabled }
      table.allowsMultipleSelection = selection != nil
      let identifiers = (selection == nil ? [] : ["selection"]) + items.map(identifier)
      let columnsChanged = table.tableColumns.map { $0.identifier.rawValue } != identifiers
      let rowsChanged = previous.rows.map(\.byteExactID) != rows.map(\.byteExactID)
      let editorChanged =
        previous.editingRow != editingRow || previous.editingColumn != editingColumn
      let contentChanged =
        previous.rows.map(\.record) != rows.map(\.record)
        || previous.rows.map(\.label) != rows.map(\.label)
        || previous.actionsEnabled != actionsEnabled
        || previous.duplicatedRow != duplicatedRow
        || previous.columns.map { $0.field.property } != columns.map { $0.field.property }
        || previous.titleField?.property != titleField?.property
        || previous.actions != actions || previous.canRunAction != canRunAction
        || previous.wrapped != wrapped
        || previous.columnWidths != columnWidths
        || previous.layout != layout
        || previous.icons != icons
        || previous.columns.map(\.width) != columns.map(\.width)
      let wrappingChanged = previous.wrapped != wrapped || columnsChanged
      if wrappingChanged { coordinator.wrapHeights = [:] }
      guard columnsChanged || rowsChanged || contentChanged else {
        if editorChanged {
          for (recordID, propertyID) in [
            (previous.editingRow, previous.editingColumn), (editingRow, editingColumn),
          ] {
            guard let id = recordID, let field = propertyID,
              let row = rows.firstIndex(where: { $0.byteExactID == id }),
              let item = items.firstIndex(where: { $0.column?.id == field })
            else { continue }
            let column = item + coordinator.columnOffset
            if let host = table.view(atColumn: column, row: row, makeIfNecessary: false)?
              .subviews.first as? NSHostingView<MacRecordCell>
            {
              host.rootView = coordinator.cell(row: row, column: column)
            }
          }
        }
        coordinator.restoreSelection()
        coordinator.updateEditor()
        scrollToEditedColumn(in: table, replacing: previous.editorID)
        return
      }
      let selected =
        previous.rows.indices.contains(table.selectedRow)
        ? previous.rows[table.selectedRow].byteExactID : nil
      if columnsChanged {
        // Clear row views before changing column structure so AppKit does not
        // reuse constraints attached to removed cells.
        table.dataSource = nil
        table.reloadData()
        for column in table.tableColumns { table.removeTableColumn(column) }
        for (index, id) in identifiers.enumerated() {
          let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier(id))
          if selection != nil && index == 0 {
            column.title = ""
            column.minWidth = 32
            column.maxWidth = 32
            column.width = 32
            table.addTableColumn(column)
            continue
          }
          let index = index - coordinator.columnOffset
          column.title = items[index].label
          column.minWidth = isTitle(items[index]) ? 100 : 48
          column.maxWidth = .greatestFiniteMagnitude
          column.width = items[index].width
          table.addTableColumn(column)
        }
        table.dataSource = coordinator
      }
      for (index, column) in table.tableColumns.enumerated() {
        guard let index = coordinator.itemIndex(index) else { continue }
        let glyph = items[index].column.flatMap { icons.column($0.id) }
        if let header = column.headerCell as? MacGridHeaderCell {
          header.glyph = glyph
        } else if let glyph {
          let header = MacGridHeaderCell(textCell: items[index].label)
          header.font = column.headerCell.font
          header.alignment = column.headerCell.alignment
          header.glyph = glyph
          column.headerCell = header
        }
        column.title = items[index].label
        if abs(column.width - items[index].width) > 0.5 { column.width = items[index].width }
      }
      if previous.icons != icons { table.headerView?.needsDisplay = true }
      if columnsChanged || rowsChanged {
        table.reloadData()
        if selection == nil, let selected,
          let index = rows.firstIndex(where: { $0.byteExactID == selected })
        {
          table.selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
        }
      } else {
        // Replacing existing roots preserves an active field's focus and draft.
        table.enumerateAvailableRowViews { _, row in
          guard rows.indices.contains(row) else { return }
          for column in table.tableColumns.indices {
            if let cell = table.view(atColumn: column, row: row, makeIfNecessary: false),
              let host = cell.subviews.first as? NSHostingView<MacRecordCell>
            {
              host.rootView = coordinator.cell(row: row, column: column)
            }
          }
        }
      }
      coordinator.restoreSelection()
      if wrappingChanged && !columnsChanged {
        table.noteHeightOfRows(withIndexesChanged: IndexSet(integersIn: rows.indices))
      }
      coordinator.updateEditor()
      scrollToEditedColumn(in: table, replacing: previous.editorID)
    }

    private func scrollToEditedColumn(in table: NSTableView, replacing previousID: UUID?) {
      if editorID != nil, previousID != editorID,
        let column = table.tableColumns.firstIndex(where: {
          $0.identifier.rawValue == "property:" + (editingColumn ?? "")
        })
      {
        table.scrollColumnToVisible(column)
      }
    }

    static func dismantleNSView(_ view: NSScrollView, coordinator: Coordinator) {
      coordinator.closeEditor()
    }

    @MainActor
    final class Coordinator: NSObject, NSTableViewDataSource, NSTableViewDelegate, NSPopoverDelegate
    {
      var parent: MacRecordTable
      private let popover = NSPopover()
      private var editorHost: NSHostingController<MacCellEditor<Editor>>?
      private var presentedEditorID: UUID?
      private var outsideClickMonitor: Any?

      func popoverShouldClose(_ popover: NSPopover) -> Bool {
        parent.onDismissEditor()
        return false  // Flush pending input through the shared editor before closing.
      }

      func closeEditor() {
        if let outsideClickMonitor { NSEvent.removeMonitor(outsideClickMonitor) }
        outsideClickMonitor = nil
        popover.close()
        popover.contentViewController = nil
        (table?.enclosingScrollView as? RecordGridScrollView)?.inlineEditor = nil
        editorHost?.view.removeFromSuperview()
        editorHost = nil
        presentedEditorID = nil
      }

      func updateEditor() {
        guard let id = parent.editorID, parent.editingColumn != nil else {
          closeEditor()
          return
        }
        guard let table, table.window != nil,
          let row = parent.rows.firstIndex(where: { $0.byteExactID == parent.editingRow }),
          let column = items.firstIndex(where: { $0.column?.id == parent.editingColumn })
        else {
          closeEditor()
          return
        }
        let embedded = items[column].column?.field.type == "text"
        let cell = table.frameOfCell(atColumn: column + columnOffset, row: row)
        let content = MacCellEditor(content: parent.editor(), embedded: embedded)
        if presentedEditorID == id, let editorHost {
          editorHost.rootView = content
          if embedded {
            placeEditor(editorHost.view, at: cell, in: table)
          }
          return
        }
        closeEditor()
        let host = NSHostingController(rootView: content)
        editorHost = host
        presentedEditorID = id
        if embedded {
          host.sizingOptions = []
          host.view.setAccessibilityIdentifier("mac-inline-cell-editor")
          placeEditor(host.view, at: cell, in: table)
        } else {
          host.sizingOptions = [.preferredContentSize]
          popover.contentViewController = host
          popover.behavior = .transient
          popover.animates = false
          popover.delegate = self
          popover.show(relativeTo: cell, of: table, preferredEdge: .maxY)
        }
        outsideClickMonitor = NSEvent.addLocalMonitorForEvents(matching: [
          .leftMouseDown, .rightMouseDown, .otherMouseDown,
        ]) {
          [weak self, weak table] event in
          guard let self, let table, let editorView = self.editorHost?.view,
            let editorWindow = editorView.window
          else { return event }
          if event.window === editorWindow {
            guard embedded else { return event }
            if editorView.bounds.contains(editorView.convert(event.locationInWindow, from: nil)) {
              return event
            }
          } else {
            // Child windows include native pickers and property-help popovers.
            var window = event.window
            while let candidate = window {
              if candidate === editorWindow { return event }
              window = candidate.parent
            }
          }
          guard event.window === table.window else { return event }
          self.parent.onDismissEditor()
          return nil  // Dismiss only; the underlying control must not receive this click.
        }
      }
      private func placeEditor(_ view: NSView, at cell: NSRect, in table: NSTableView) {
        guard let scroll = table.enclosingScrollView as? RecordGridScrollView else { return }
        let clip = scroll.contentView
        let rect = clip.convert(cell, from: table)
        view.frame = NSRect(
          x: rect.minX, y: rect.minY, width: rect.width,
          height: max(rect.height, view.fittingSize.height))
        if view.superview !== clip {
          clip.addSubview(view, positioned: .above, relativeTo: table)
          view.setAccessibilityParent(scroll)
          scroll.inlineEditor = view
        }
      }

      weak var table: NSTableView?
      var presentHeaderMenu: ((NSMenu, Int) -> Void)?
      /// Measured heights of wrapped cells by row and property.
      var wrapHeights: [Data: [String: CGFloat]] = [:]
      private var trackingResize = false
      private var pendingWrapHeights: [Data: [String: CGFloat]] = [:]
      var applyingColumns = false
      var items: [NativeGridItem]
      var columnOffset: Int { parent.selection == nil ? 0 : 1 }
      func itemIndex(_ column: Int) -> Int? {
        let index = column - columnOffset
        return items.indices.contains(index) ? index : nil
      }
      var selectedIDs: Set<Data> {
        (parent.selection?.wrappedValue ?? []).intersection(Set(parent.rows.map(\.byteExactID)))
      }
      func restoreSelection() {
        guard parent.selection != nil, let table else { return }
        let selected = selectedIDs
        let indices = IndexSet(
          parent.rows.indices.filter { selected.contains(parent.rows[$0].byteExactID) })
        let previous = applyingColumns
        applyingColumns = true
        defer { applyingColumns = previous }
        if table.selectedRowIndexes != indices {
          table.selectRowIndexes(indices, byExtendingSelection: false)
        }
        for row in parent.rows.indices {
          if let button = table.view(atColumn: 0, row: row, makeIfNecessary: false) as? NSButton {
            button.state = selected.contains(parent.rows[row].byteExactID) ? .on : .off
            button.isEnabled = parent.actionsEnabled
          }
        }
      }
      func tableViewSelectionDidChange(_ notification: Notification) {
        guard !applyingColumns, let table, notification.object as? NSTableView === table,
          let selection = parent.selection
        else { return }
        let ids = Set(
          table.selectedRowIndexes.compactMap {
            parent.rows.indices.contains($0) ? parent.rows[$0].byteExactID : nil
          })
        if selection.wrappedValue != ids { selection.wrappedValue = ids }
        restoreSelection()
      }
      func tableView(
        _ tableView: NSTableView, shouldReorderColumn column: Int, toColumn newColumn: Int
      ) -> Bool {
        parent.selection == nil || (column > 0 && newColumn > 0)
      }
      @objc func toggleSelectedRow(_ sender: NSButton) {
        guard parent.actionsEnabled, let selection = parent.selection,
          let id = sender.cell?.representedObject as? Data,
          parent.rows.contains(where: { $0.byteExactID == id })
        else { return }
        var ids = selectedIDs
        if !ids.insert(id).inserted { ids.remove(id) }
        selection.wrappedValue = ids
        restoreSelection()
        if let table { table.window?.makeFirstResponder(table) }
      }
      init(_ parent: MacRecordTable) {
        self.parent = parent
        items = parent.gridItems
      }
      func tableView(_ tableView: NSTableView, didClick tableColumn: NSTableColumn) {
        guard tableView === table,
          let column = tableView.tableColumns.firstIndex(of: tableColumn),
          let menu = columnMenu(column)
        else { return }
        presentHeaderMenu?(menu, column)
      }
      func tableViewColumnDidMove(_ notification: Notification) {
        guard !applyingColumns, let table = notification.object as? NSTableView else { return }
        let reordered = table.tableColumns.compactMap { column in
          items.first { parent.identifier($0) == column.identifier.rawValue }
        }
        guard reordered.count == items.count else { return }
        items = reordered
        parent.onColumnOrder(
          items.map {
            CoreViewLayoutItem(
              kind: $0.action == nil ? "column" : "action", id: $0.action?.id ?? $0.column!.id)
          })
        wrapHeights = [:]
        table.reloadData()
        updateEditor()
      }

      func setResizeTracking(_ tracking: Bool) {
        trackingResize = tracking
        guard !tracking, let table else { return }
        publishColumnWidths(table)
        updateEditor()
        let measured = pendingWrapHeights
        pendingWrapHeights.removeAll()
        var changed = IndexSet()
        for (row, columns) in measured {
          guard let index = parent.rows.firstIndex(where: { $0.byteExactID == row }) else {
            continue
          }
          for (column, height) in columns where parent.wrapped.contains(column) {
            wrapHeights[row, default: [:]][column] = height
            changed.insert(index)
          }
        }
        if !changed.isEmpty { table.noteHeightOfRows(withIndexesChanged: changed) }
      }

      func tableViewColumnDidResize(_ notification: Notification) {
        guard !trackingResize, let table = notification.object as? NSTableView else { return }
        publishColumnWidths(table)
      }

      private func publishColumnWidths(_ table: NSTableView) {
        guard !applyingColumns else { return }
        for column in table.tableColumns {
          guard
            let item = items.first(where: { parent.identifier($0) == column.identifier.rawValue })
          else { continue }
          if let action = item.action {
            if abs(item.width - column.width) > 0.5 {
              parent.onActionColumnWidth(action.id, column.width)
            }
          } else if let field = item.column?.field,
            abs((parent.columnWidths[field.id] ?? item.width) - column.width) > 0.5
          {
            parent.onColumnWidth(field.id, column.width)
          }
        }
      }

      func fitColumn(_ index: Int) async {
        guard let itemIndex = itemIndex(index), let table else { return }
        if let action = items[itemIndex].action {
          let width =
            (action.label as NSString).size(withAttributes: [
              .font: NSFont.systemFont(ofSize: NSFont.systemFontSize)
            ]).width + 32
          table.tableColumns[index].width = max(table.tableColumns[index].minWidth, ceil(width))
          parent.onActionColumnWidth(action.id, table.tableColumns[index].width)
          return
        }
        guard let field = items[itemIndex].column?.field,
          let fit = parent.onFitColumn
        else { return }
        let workspace = parent.workspace
        do {
          let width = try await fit(field)
          guard parent.workspace === workspace,
            let column = table.tableColumns.first(where: { column in
              items.first(where: { parent.identifier($0) == column.identifier.rawValue })?.column?
                .id == field.id
            })
          else { return }
          column.width = max(column.minWidth, width)
          parent.onColumnWidth(field.id, column.width)
        } catch is CancellationError { return } catch {
          // The host reports a read failure; leave the existing width intact.
          return
        }
      }

      func numberOfRows(in tableView: NSTableView) -> Int { parent.rows.count }
      func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
        guard parent.rows.indices.contains(row) else { return 28 }
        let id = parent.rows[row].byteExactID
        let wrapped = wrapHeights[id]?.filter { parent.wrapped.contains($0.key) }.values.max() ?? 0
        // Cells start 6 points down; keep the same space below the tallest wrapped value.
        return max(28, ceil(wrapped) + 12)
      }
      func resizeWrapped(_ height: CGFloat, row: Data, column: String) {
        // Measured after the representable update, like the editor height.
        Task { @MainActor [weak self] in
          guard let self, parent.wrapped.contains(column),
            let index = parent.rows.firstIndex(where: { $0.byteExactID == row }),
            abs((wrapHeights[row]?[column] ?? 0) - height) > 0.5
          else { return }
          if trackingResize {
            pendingWrapHeights[row, default: [:]][column] = height
          } else {
            wrapHeights[row, default: [:]][column] = height
            table?.noteHeightOfRows(withIndexesChanged: IndexSet(integer: index))
          }
        }
      }
      func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int)
        -> NSView?
      {
        guard let tableColumn, let column = tableView.tableColumns.firstIndex(of: tableColumn),
          parent.rows.indices.contains(row)
        else { return nil }
        if parent.selection != nil && column == 0 {
          let item = parent.rows[row]
          let button = NSButton(
            checkboxWithTitle: "", target: self, action: #selector(toggleSelectedRow(_:)))
          button.cell?.representedObject = item.byteExactID
          button.state =
            parent.selection?.wrappedValue.contains(item.byteExactID) == true ? .on : .off
          button.isEnabled = parent.actionsEnabled
          button.setAccessibilityLabel("Select " + item.label)
          button.setAccessibilityIdentifier("select-row-" + item.id)
          return button
        }
        // A cell scrolled out serves the row scrolled in: a new root costs about a third of
        // a new hosting view. The root's row identity keeps SwiftUI state per row.
        if let view = tableView.makeView(withIdentifier: tableColumn.identifier, owner: nil),
          let host = view.subviews.first as? NSHostingView<MacRecordCell>
        {
          host.rootView = cell(row: row, column: column)
          return view
        }
        let view = NSTableCellView()
        view.identifier = tableColumn.identifier
        let host = NSHostingView(rootView: cell(row: row, column: column))
        host.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host)
        NSLayoutConstraint.activate([
          host.leadingAnchor.constraint(equalTo: view.leadingAnchor),
          host.trailingAnchor.constraint(equalTo: view.trailingAnchor),
          host.topAnchor.constraint(equalTo: view.topAnchor),
          host.bottomAnchor.constraint(equalTo: view.bottomAnchor),
          view.heightAnchor.constraint(greaterThanOrEqualToConstant: 24),
        ])
        return view
      }

      func cell(row: Int, column: Int) -> MacRecordCell {
        let columnItem = items[itemIndex(column)!]
        let title = parent.isTitle(columnItem)
        let field = title ? parent.titleField : columnItem.column?.field
        let item = parent.rows[row]
        let wraps = field.map { parent.wrapped.contains($0.id) } ?? false
        return MacRecordCell(
          row: item, field: field, isTitle: title,
          duplicated: title && parent.duplicatedRow == item.byteExactID,
          editingText: parent.editingRow == item.byteExactID && parent.editingColumn == field?.id
            && field?.type == "text", wraps: wraps,
          onWrapHeight: { [weak self, id = item.byteExactID, column = field?.id ?? ""] height in
            self?.resizeWrapped(height, row: id, column: column)
          },
          action: columnItem.action, canRunAction: parent.canRunAction, onAction: parent.onAction,
          actionsEnabled: parent.actionsEnabled,
          onOpen: parent.onOpen, workspace: parent.workspace, transport: parent.transport,
          icon: title ? parent.icons.record(item.byteExactID) : nil,
          optionIcons: field.map { parent.icons.options(for: $0.id) } ?? [:])
      }

      @objc func editSelectedCell(_ table: NSTableView) {
        guard table.selectedRowIndexes.count <= 1 else { return }
        let row = table.clickedRow
        let column = table.clickedColumn >= 0 ? table.clickedColumn : 0
        edit(row: row, column: column)
      }

      func edit(row: Int, column: Int) {
        guard parent.actionsEnabled, parent.rows.indices.contains(row),
          let column = itemIndex(column), items[column].action == nil
        else { return }
        let field = parent.isTitle(items[column]) ? parent.titleField : items[column].column?.field
        if let field {
          parent.onEdit(parent.rows[row], field.id)
        } else {
          parent.onOpen(parent.rows[row])
        }
      }

      func duplicateSelectedRecord() -> Bool {
        guard parent.actionsEnabled, let table, table.selectedRowIndexes.count == 1,
          parent.rows.indices.contains(table.selectedRow), let duplicate = parent.onDuplicate
        else { return false }
        return duplicate(parent.rows[table.selectedRow])
      }

      @objc func copySelectedRecordIDs(_ sender: NSMenuItem) {
        _ = copySelectedRecordIDs()
      }

      func copySelectedRecordIDs() -> Bool {
        guard parent.actionsEnabled, parent.editorID == nil, let table else { return false }
        let ids = table.selectedRowIndexes.compactMap { index in
          parent.rows.indices.contains(index) ? parent.rows[index].id : nil
        }
        guard let text = NativeRecordIDCopy.text(ids) else { return false }
        CopyDraftButton.copy(text)
        return true
      }

      @objc func openFullWidth(_ sender: NSMenuItem) {
        guard parent.actionsEnabled, let table, table.selectedRowIndexes.count == 1,
          parent.rows.indices.contains(table.selectedRow)
        else { return }
        parent.onOpenFullWidth?(parent.rows[table.selectedRow])
      }

      @objc func openSelectedRecord(_ sender: NSMenuItem) {
        guard parent.actionsEnabled, let table, table.selectedRowIndexes.count == 1,
          parent.rows.indices.contains(table.selectedRow)
        else { return }
        parent.onOpen(parent.rows[table.selectedRow])
      }

      func columnMenu(_ column: Int) -> NSMenu? {
        guard let column = itemIndex(column), items[column].action == nil else { return nil }
        let field = parent.isTitle(items[column]) ? parent.titleField : items[column].column?.field
        guard let field else { return nil }
        let menu = NSMenu()
        menu.autoenablesItems = false
        for (tag, title) in ["Sort ascending", "Sort descending", "Filter…", "Wrap text"]
          .enumerated()
        {
          if tag == 3 { menu.addItem(.separator()) }
          let item = NSMenuItem(
            title: title, action: #selector(columnAction(_:)), keyEquivalent: "")
          item.target = self
          item.representedObject = field.id
          item.tag = tag
          item.isEnabled = parent.actionsEnabled
          if tag == 3 { item.state = parent.wrapped.contains(field.id) ? .on : .off }
          menu.addItem(item)
        }
        menu.addItem(.separator())
        if !parent.isTitle(items[column]) {
          let hide = NSMenuItem(
            title: "Hide column", action: #selector(columnAction(_:)), keyEquivalent: "")
          hide.target = self
          hide.representedObject = field.id
          hide.tag = 4
          hide.isEnabled = parent.actionsEnabled
          menu.addItem(hide)
        }
        let show = NSMenuItem(title: "Show columns", action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        submenu.autoenablesItems = false
        for candidate in parent.availableFields {
          let item = NSMenuItem(
            title: candidate.label, action: #selector(columnAction(_:)), keyEquivalent: "")
          item.target = self
          item.representedObject = candidate.id
          item.tag = 5
          item.state = items.contains(where: { $0.column?.id == candidate.id }) ? .on : .off
          item.isEnabled = parent.actionsEnabled && candidate.id != parent.titleField?.id
          submenu.addItem(item)
        }
        show.submenu = submenu
        menu.addItem(show)
        return menu
      }

      @objc func columnAction(_ item: NSMenuItem) {
        guard parent.actionsEnabled, let id = item.representedObject as? String else { return }
        switch item.tag {
        case 2: parent.onFilter(id)
        case 3: parent.onWrap(id, !parent.wrapped.contains(id))
        case 4: parent.onColumnVisibility(id, false)
        case 5: parent.onColumnVisibility(id, item.state != .on)
        default: parent.onSort(id, item.tag == 0)
        }
      }
    }
  }

  private struct MacCellEditor<Content: View>: View {
    let content: Content
    let embedded: Bool

    var body: some View {
      if embedded {
        content.padding(.horizontal, 3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.vertical, 3)
          .background(Color(nsColor: .textBackgroundColor), in: .rect(cornerRadius: 4))
          .overlay {
            RoundedRectangle(cornerRadius: 4)
              .strokeBorder(Color(nsColor: MacWorkspacePalette.accent), lineWidth: 1)
              .allowsHitTesting(false)
          }
      } else {
        content.padding(10).frame(width: 340).fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  struct MacRecordCell: View {
    let row: WorkspaceRow
    let field: CatalogField?
    let isTitle: Bool
    var duplicated = false
    var editingText = false
    let wraps: Bool
    let onWrapHeight: (CGFloat) -> Void
    let action: CoreRowAction?
    let canRunAction: Bool
    let onAction: (String, WorkspaceRow) -> Void
    let actionsEnabled: Bool
    let onOpen: (WorkspaceRow) -> Void
    let workspace: NativeWorkspace?
    let transport: HubTransport?
    var icon: MacGridIcon?
    var optionIcons: [Data: MacGridIcon] = [:]

    var body: some View {
      Group {
        if let action {
          Button(action.label) { onAction(action.id, row) }
            .buttonStyle(.bordered).controlSize(.small)
            .disabled(!actionsEnabled || !canRunAction)
            .accessibilityIdentifier("row-action-" + action.id)
        } else if !editingText {
          HStack(spacing: 6) {
            Group {
              if isTitle {
                HStack(spacing: 5) {
                  if let icon { MacGridGlyph(icon: icon) }
                  Text(row.label)
                }
              } else if let field {
                let value = field.formValue(row.record[field.id])
                NativePropertyValue(
                  field: field, value: value, workspace: workspace, transport: transport,
                  imageSize: 20
                )
                .environment(\.macGridOptionIcons, optionIcons)
                .accessibilityElement(children: .combine)
                .emptyValueAccessibility(NativePropertyValue.isEmpty(value))
              }
            }
            .lineLimit(wraps ? nil : 1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: wraps)
            .onGeometryChange(for: CGFloat.self) {
              $0.size.height
            } action: {
              if wraps { onWrapHeight($0) }
            }
            if isTitle {
              if duplicated {
                Text("Duplicated").font(.caption).foregroundStyle(.secondary)
                  .accessibilityIdentifier("duplicated-row-" + row.id)
              }
              Button {
                onOpen(row)
              } label: {
                Image(systemName: "arrow.up.left.and.arrow.down.right")
              }.buttonStyle(.borderless)
                .accessibilityLabel("Open " + row.label)
                .accessibilityIdentifier("grid-open-" + row.id)
                .disabled(!actionsEnabled)
            }
          }
        }
      }
      .padding(.top, 6)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .id(row.byteExactID)
    }
  }

  /// The inline editor is a sibling of the table so the table's specialized
  /// accessibility model cannot omit its field from the window's UI hierarchy.
  final class RecordGridScrollView: NSScrollView {
    weak var inlineEditor: NSView?

    override func accessibilityChildren() -> [Any]? {
      let children = super.accessibilityChildren() ?? []
      guard let inlineEditor else { return children }
      return children + NSAccessibility.unignoredChildren(from: [inlineEditor])
    }
  }

  final class RecordTableView: NSTableView {
    var didAttach: (() -> Void)?
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      if window != nil { DispatchQueue.main.async { [weak self] in self?.didAttach?() } }
    }

    var duplicateSelection: (() -> Bool)?
    static func acceptsDuplicate(_ event: NSEvent) -> Bool {
      !event.isARepeat && event.charactersIgnoringModifiers?.lowercased() == "d"
        && event.modifierFlags.intersection([.command, .control, .shift, .option]) == .command
    }
    func handleDuplicateShortcut(_ event: NSEvent, responder: NSResponder?) -> Bool {
      guard responder === self, Self.acceptsDuplicate(event) else { return false }
      return duplicateSelection?() ?? false
    }
    var copySelectionIDs: (() -> Bool)?
    var editSelection: (() -> Void)?
    override func keyDown(with event: NSEvent) {
      if let window, window.isKeyWindow, event.window === window,
        handleDuplicateShortcut(event, responder: window.firstResponder)
      {
        return
      }
      if let window, window.isKeyWindow, event.window === window, window.firstResponder === self,
        !event.isARepeat, event.charactersIgnoringModifiers?.lowercased() == "c",
        event.modifierFlags.intersection([.command, .shift, .control, .option]) == [
          .command, .shift,
        ],
        copySelectionIDs?() == true
      {
        return
      }
      if event.charactersIgnoringModifiers == "\r" {
        editSelection?()
      } else {
        super.keyDown(with: event)
      }
    }
    override func menu(for event: NSEvent) -> NSMenu? {
      let row = row(at: convert(event.locationInWindow, from: nil))
      guard row >= 0 else { return nil }
      if !selectedRowIndexes.contains(row) {
        selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
      }
      return super.menu(for: event)
    }
  }

  private final class RecordTableHeaderView: NSTableHeaderView {
    var makeMenu: ((Int) -> NSMenu?)?
    private var pressedColumn: NSTableColumn?
    private var pressX: CGFloat = 0
    private var lastDragX: CGFloat = 0
    private var dragged = false

    override func menu(for event: NSEvent) -> NSMenu? {
      makeMenu?(column(at: convert(event.locationInWindow, from: nil)))
    }
    var fitColumn: ((Int) -> Void)?
    var onResizeTracking: ((Bool) -> Void)?

    override func mouseDown(with event: NSEvent) {
      pressedColumn = nil
      let point = convert(event.locationInWindow, from: nil)
      let resize = tableView?.tableColumns.indices.first {
        abs(headerRect(ofColumn: $0).maxX - point.x) <= 5
      }
      if event.clickCount == 2, let resize {
        fitColumn?(resize)
        return
      }
      // AppKit still tracks resize handles. Track column presses here so a header drag
      // moves the column even when the native header never emits a reorder notification.
      if resize == nil, event.clickCount == 1, let tableView, tableView.allowsColumnReordering {
        let index = column(at: point)
        if tableView.tableColumns.indices.contains(index),
          tableView.delegate?.tableView?(tableView, shouldReorderColumn: index, toColumn: index)
            != false
        {
          pressedColumn = tableView.tableColumns[index]
          pressX = point.x
          lastDragX = point.x
          dragged = false
          return
        }
      }
      if resize != nil { onResizeTracking?(true) }
      defer { if resize != nil { onResizeTracking?(false) } }
      super.mouseDown(with: event)
    }

    override func mouseDragged(with event: NSEvent) {
      guard let pressedColumn else { return super.mouseDragged(with: event) }
      let point = convert(event.locationInWindow, from: nil)
      let delta = point.x - lastDragX
      lastDragX = point.x
      guard dragged || abs(point.x - pressX) >= 5 else { return }
      dragged = true
      guard let tableView, let source = tableView.tableColumns.firstIndex(of: pressedColumn) else {
        return
      }
      let destination = column(at: point)
      guard tableView.tableColumns.indices.contains(destination), destination != source else {
        return
      }
      let midpoint = headerRect(ofColumn: destination).midX
      let crossed =
        destination < source
        ? delta < 0 && point.x < midpoint
        : delta > 0 && point.x > midpoint
      guard crossed,
        tableView.delegate?.tableView?(
          tableView, shouldReorderColumn: source, toColumn: destination)
          != false
      else { return }
      tableView.moveColumn(source, toColumn: destination)
    }

    override func mouseUp(with event: NSEvent) {
      guard let pressedColumn else { return super.mouseUp(with: event) }
      self.pressedColumn = nil
      let point = convert(event.locationInWindow, from: nil)
      if !dragged, bounds.contains(point), let tableView,
        let index = tableView.tableColumns.firstIndex(of: pressedColumn), column(at: point) == index
      {
        tableView.delegate?.tableView?(tableView, didClick: pressedColumn)
      }
    }
  }
#endif
