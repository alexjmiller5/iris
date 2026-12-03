import Foundation

struct NativeSidebarTable: Identifiable, Equatable {
  let id: String
  let purpose: String?
  var available = true
}

struct NativeSidebarTables {
  private(set) var ordinary: [NativeSidebarTable] = []
  private(set) var system: [NativeSidebarTable] = []

  private(set) var configuredPins: [NativeSidebarTable]?

  init(
    _ tables: [WorkspaceRecord], pins: [CoreSidebarPin] = [],
    configuration: NativeSidebarConfiguration? = nil
  ) {
    let pinned = Set(
      (configuration?.pinnedTables ?? pins.filter { $0.deletedAt == nil }.map(\.tbl))
        .map { Data($0.utf8) })
    var pinnedMetadata: [Data: NativeSidebarTable] = [:]
    for table in tables {
      guard let id = table["id"]?.text, !id.isEmpty else { continue }
      let item = NativeSidebarTable(id: id, purpose: table["purpose"]?.text.nonempty)
      let key = Data(id.utf8)
      if pinned.contains(key) {
        pinnedMetadata[key] = item
      } else if table["readOnly"] == .bool(true) {
        system.append(item)
      } else {
        ordinary.append(item)
      }
    }
    configuredPins = configuration?.pinnedTables?.map { id in
      pinnedMetadata[Data(id.utf8)] ?? NativeSidebarTable(id: id, purpose: nil, available: false)
    }
    if let order = configuration?.tables {
      var visible: [Data: NativeSidebarTable] = [:]
      for table in ordinary { visible[Data(table.id.utf8)] = table }
      ordinary = order.compactMap { visible[Data($0.utf8)] }
    }
  }
}
