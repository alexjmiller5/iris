import SwiftUI

struct WorkspaceSidebar: View {
  let tables: NativeSidebarTables
  let recents: NativeRecentsModel?
  let pins: NativePinsModel?
  var sections = NativeSidebarConfiguration.Section.allCases
  let selectedTable: String?
  let disabled: Bool
  let error: String?
  let onOpen: (NativeDestination) -> Void
  @State private var systemExpanded = false

  var body: some View {
    if let error {
      Text(error).font(.callout).foregroundStyle(.red)
        .accessibilityIdentifier("sidebar-navigation-error")
    }
    ForEach(sections, id: \.self) { section in
      switch section {
      case .recents:
        if let recents {
          RecentDestinations(recents: recents, disabled: disabled, onOpen: onOpen)
        }
      case .pins:
        if let configured = tables.configuredPins {
          if !configured.isEmpty {
            Section("Pinned tables") { ForEach(configured) { tableRow($0, canPin: false) } }
          }
        } else if let pins {
          PinnedTablesSection(
            pins: pins, selected: selectedTable, disabled: disabled, onOpen: onOpen)
        }
      case .tables:
        if !tables.ordinary.isEmpty {
          Section("Tables") { ForEach(tables.ordinary) { tableRow($0) } }
        }
      case .systemTables:
        if !tables.system.isEmpty {
          DisclosureGroup("System tables", isExpanded: $systemExpanded) {
            ForEach(tables.system) { tableRow($0) }
          }
          .onChange(of: selectedTable, initial: true) {
            if tables.system.contains(where: { $0.id == selectedTable }) { systemExpanded = true }
          }
        }
      }
    }
  }

  private func tableRow(_ table: NativeSidebarTable, canPin: Bool = true) -> some View {
    let pin = canPin ? pins : nil
    return SidebarTableRow(
      table: table, selected: selectedTable == table.id, disabled: disabled || !table.available,
      pinDisabled: pin?.disabled ?? true,
      onPin: pin.map { pin in { Task { await pin.pin(table.id) } } }
    ) {
      onOpen(NativeDestination(table: table.id))
    }
  }
}

private struct SidebarTableRow: View {
  let table: NativeSidebarTable
  let selected: Bool
  let disabled: Bool
  var pinDisabled = true
  var onPin: (() -> Void)? = nil
  let onOpen: () -> Void

  var body: some View {
    #if os(macOS)
      Button(action: onOpen) {
        Label {
          Text(table.id.replacingOccurrences(of: "_", with: " "))
            .lineLimit(1)
            .foregroundStyle(.primary)
        } icon: {
          Image(systemName: "tablecells")
            .foregroundStyle(selected ? Color.accentColor : .secondary)
            .accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .disabled(disabled)
      .help(
        table.available
          ? table.purpose.map { table.id + "\n" + $0 } ?? table.id
          : "Unavailable in this workspace"
      )
      .listRowBackground(selected ? Color.accentColor.opacity(0.14) : Color.clear)
      .accessibilityAddTraits(selected ? .isSelected : [])
      .accessibilityIdentifier("sidebar-table-" + table.id)
      .contextMenu {
        if let onPin {
          Button("Pin Table", systemImage: "pin", action: onPin).disabled(disabled || pinDisabled)
        }
      }
      .accessibilityActions {
        if let onPin, !disabled, !pinDisabled { Button("Pin Table", action: onPin) }
      }
    #else
      HStack {
        Button(action: onOpen) {
          Label {
            VStack(alignment: .leading, spacing: 3) {
              Text(table.id.wrappingAtUnderscores).foregroundStyle(.primary)
                .accessibilityLabel(table.id)
              if !table.available {
                Text("Unavailable in this workspace").font(.caption).foregroundStyle(.secondary)
              } else if let purpose = table.purpose {
                Text(purpose).font(.caption).foregroundStyle(.secondary).lineLimit(2)
              }
            }.frame(maxWidth: .infinity, alignment: .leading)
          } icon: {
            Image(systemName: "tablecells")
          }.contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .listRowBackground(selected ? Color.accentColor.opacity(0.12) : Color.clear)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("sidebar-table-" + table.id)
        if let onPin {
          Button(action: onPin) { Image(systemName: "pin").frame(minWidth: 44, minHeight: 44) }
            .buttonStyle(.borderless).disabled(disabled || pinDisabled)
            .accessibilityLabel("Pin \(table.id)").help("Pin table")
        }
      }
    #endif
  }
}

private struct RecentDestinations: View {
  let recents: NativeRecentsModel
  let disabled: Bool
  let onOpen: (NativeDestination) -> Void

  private var visible: Bool {
    #if os(macOS)
      !recents.entries.isEmpty || recents.storageError != nil
    #else
      true
    #endif
  }

  var body: some View {
    if visible {
      Section("Recents") {
        if recents.entries.isEmpty {
          Text("Opened tables, views and records appear here.")
            .font(.caption).foregroundStyle(.secondary)
        }
        ForEach(recents.entries) { entry in
          RecentDestinationRow(
            entry: entry, disabled: disabled,
            onOpen: { onOpen(entry.destination) },
            onRemove: { Task { await recents.remove(entry.destination) } })
        }
        if let error = recents.storageError {
          Text(error).font(.caption).foregroundStyle(.secondary)
            .accessibilityIdentifier("recents-storage-error")
        }
      }
    }
  }
}

private struct RecentDestinationRow: View {
  let entry: NativeRecentEntry
  let disabled: Bool
  let onOpen: () -> Void
  let onRemove: () -> Void

  var body: some View {
    #if os(macOS)
      Button(action: onOpen) {
        Label {
          Text(entry.label).lineLimit(1).foregroundStyle(.primary)
        } icon: {
          Image(systemName: entry.isTrashed ? "trash" : symbol).foregroundStyle(.secondary)
            .accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .disabled(disabled || entry.loading || entry.unavailable != nil)
      .help(entry.unavailable ?? entry.label + " (" + entry.destination.table + ")")
      .accessibilityIdentifier("open-recent")
      .contextMenu {
        Button("Remove from Recents", systemImage: "xmark", action: onRemove).disabled(disabled)
      }
      .accessibilityActions {
        if !disabled { Button("Remove from Recents", action: onRemove) }
      }
    #else
      HStack(alignment: .top, spacing: 6) {
        VStack(alignment: .leading, spacing: 3) {
          Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 3) {
              if entry.loading {
                Text("Recent destination").skeleton("Loading recent")
              } else {
                Text(entry.label).foregroundStyle(.primary).lineLimit(2)
              }
              if entry.destination.rowID != nil {
                Text("Record · \(entry.destination.table)").font(.caption).foregroundStyle(
                  .secondary)
              } else if entry.destination.viewID != nil {
                Text("View · \(entry.destination.table)").font(.caption).foregroundStyle(.secondary)
              } else {
                Text("Table").font(.caption).foregroundStyle(.secondary)
              }
              if entry.isTrashed {
                Label("In Trash", systemImage: "trash").font(.caption).foregroundStyle(.secondary)
              }
            }.frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
          }
          .disabled(disabled || entry.loading || entry.unavailable != nil)
          .accessibilityIdentifier("open-recent")
          if let reason = entry.unavailable {
            Text(reason).font(.caption).foregroundStyle(.secondary)
          }
        }
        Button(action: onRemove) {
          Image(systemName: "xmark").frame(minWidth: 28, minHeight: 28)
        }
        .disabled(disabled)
        .accessibilityLabel("Remove recent \(entry.label)")
        .accessibilityIdentifier("remove-recent")
        .help("Remove from Recents")
      }.buttonStyle(.borderless)
    #endif
  }

  private var symbol: String {
    if entry.destination.rowID != nil { return "doc.text" }
    if entry.destination.viewID != nil { return "rectangle.stack" }
    return "tablecells"
  }
}
