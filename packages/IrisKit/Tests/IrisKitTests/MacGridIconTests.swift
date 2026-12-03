#if os(macOS)
  import Foundation
  import SwiftUI
  import Testing

  @testable import IrisKit

  @MainActor
  struct MacGridIconTests {
    @Test func decorationsUseExactScopedIdentifiersAndIgnoreUnbundledKeys() throws {
      let icons = try JSONDecoder().decode(
        MacGridIcons.self,
        from: Data(
          """
          [
            {"table":"notes","field":"title","icon":"tabler:list-details"},
            {"table":"notes","field":"status","option":"Completed","icon":"tabler:circle-check"},
            {"table":"notes","record":"caf\u{e9}","icon":"noto:sparkles"},
            {"table":"notes","record":"unknown","icon":"external:unknown"}
          ]
          """.utf8))
      let notes = icons.table("notes")
      #expect(notes.column("title") == .listDetails)
      #expect(notes.option("Completed", field: "status") == .circleCheck)
      #expect(notes.option("Completed", field: "topic") == nil)
      #expect(notes.record(Data("café".utf8)) == .sparkles)
      #expect(notes.record(Data("cafe\u{301}".utf8)) == nil)
      #expect(notes.record(Data("unknown".utf8)) == nil)
      #expect(icons.table("tasks").column("title") == nil)
    }

    @Test func approvedIconsDecodeFromTheOfflineBundle() {
      for icon in MacGridIcon.allCases {
        #expect(icon.image != nil)
        #expect(icon.image?.isTemplate == (icon != .sparkles))
      }
    }

    @Test func appKitGridUsesIconsOnlyForAssignedCells() throws {
      let icons = try JSONDecoder().decode(
        MacGridIcons.self,
        from: Data(
          #"[{"table":"notes","record":"decorated","icon":"noto:sparkles"},{"table":"notes","field":"status","option":"Completed","icon":"tabler:circle-check"}]"#
            .utf8))
      let title = CatalogField(property: ["col": .string("title"), "type": .string("text")])
      let status = CatalogField(property: ["col": .string("status"), "type": .string("select")])
      let rows = [
        WorkspaceRow(record: ["id": .string("decorated")], label: "With an icon"),
        WorkspaceRow(record: ["id": .string("ordinary")], label: "Plain title"),
      ]
      let grid = MacRecordTable(
        rows: rows, columns: [NativeGridColumn(field: status, width: 160)], titleField: title,
        editingRow: nil, editingColumn: nil, editorID: nil, actionsEnabled: false,
        onOpen: { _ in }, onEdit: { _, _ in }, onSort: { _, _ in }, onFilter: { _ in },
        icons: icons.table("notes"), editor: { EmptyView() })
      let coordinator = grid.makeCoordinator()
      #expect(coordinator.cell(row: 0, column: 0).icon == .sparkles)
      #expect(coordinator.cell(row: 1, column: 0).icon == nil)
      #expect(coordinator.cell(row: 0, column: 0).optionIcons.isEmpty)
      #expect(
        coordinator.cell(row: 0, column: 1).optionIcons[Data("Completed".utf8)] == .circleCheck)
    }
  }
#endif
