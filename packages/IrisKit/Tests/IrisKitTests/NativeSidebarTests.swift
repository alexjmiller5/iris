import Foundation
import Testing

@testable import IrisKit

struct NativeSidebarTests {
  @Test func onlyCoreReadOnlyGroupsTablesAndKeepsCatalogOrderAndPurpose() {
    let tables = NativeSidebarTables([
      ["id": .string("notes"), "purpose": .string("Capture Markdown"), "readOnly": .bool(false)],
      [
        "id": .string("custom_service"), "purpose": .string("Service-owned records"),
        "readOnly": .bool(true),
      ],
      ["id": .string("history_like_name"), "readOnly": .bool(false)],
      ["id": .string("unknown_flag")],
      ["id": .string("catalog_custom"), "readOnly": .bool(true)],
    ])
    #expect(tables.ordinary.map(\.id) == ["notes", "history_like_name", "unknown_flag"])
    #expect(tables.system.map(\.id) == ["custom_service", "catalog_custom"])
    #expect(tables.ordinary.first?.purpose == "Capture Markdown")
    #expect(tables.system.first?.purpose == "Service-owned records")
    #expect(tables.ordinary.last?.purpose == nil)
  }

  @Test func configuredPinsReplaceTheVisibleSyncedPinsAndTablesFollowTheList() throws {
    let config = try JSONDecoder().decode(
      NativeSidebarConfiguration.self,
      from: Data(
        #"{"sections":["pins","tables"],"pinnedTables":["tasks"],"tables":["topics","notes"]}"#.utf8
      ))
    let records: [WorkspaceRecord] = ["notes", "tasks", "topics", "extra"].map {
      ["id": .string($0)]
    }
    let tables = NativeSidebarTables(
      records,
      pins: [
        CoreSidebarPin(
          id: "old", tbl: "notes", position: 0, updatedAt: "", deletedAt: nil, unavailable: nil)
      ], configuration: config)
    #expect(tables.configuredPins?.map(\.id) == ["tasks"])
    #expect(tables.ordinary.map(\.id) == ["topics", "notes"])
    #expect(config.sections == [.pins, .tables])
  }

  @Test func emptyConfiguredPinsKeepTheSyncedTableInOrdinaryNavigation() throws {
    let config = try JSONDecoder().decode(
      NativeSidebarConfiguration.self, from: Data(#"{"pinnedTables":[]}"#.utf8))
    let tables = NativeSidebarTables(
      [["id": .string("notes")]],
      pins: [
        CoreSidebarPin(
          id: "old", tbl: "notes", position: 0, updatedAt: "", deletedAt: nil, unavailable: nil)
      ], configuration: config)
    #expect(tables.configuredPins == [])
    #expect(tables.ordinary.map(\.id) == ["notes"])
  }

  @Test func absentSidebarFileUsesTheWorkspaceSidebar() throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    #expect(try NativeSidebarConfiguration.load(from: file) == nil)
  }

  @Test func duplicateSectionsAndTableIDsAreRejected() {
    for text in [#"{"sections":["pins","pins"]}"#, #"{"pinnedTables":["notes","notes"]}"#] {
      #expect(throws: DecodingError.self) {
        try JSONDecoder().decode(NativeSidebarConfiguration.self, from: Data(text.utf8))
      }
    }
  }

  @Test func refreshedCoreMetadataMovesATableWithoutDroppingIt() {
    let before = NativeSidebarTables([["id": .string("notes"), "readOnly": .bool(false)]])
    let after = NativeSidebarTables([["id": .string("notes"), "readOnly": .bool(true)]])
    #expect(before.ordinary.map(\.id) == ["notes"] && before.system.isEmpty)
    #expect(after.ordinary.isEmpty && after.system.map(\.id) == ["notes"])
  }
}
