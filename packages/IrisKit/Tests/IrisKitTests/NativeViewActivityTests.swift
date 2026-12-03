#if os(macOS)
  import Foundation
  import Testing

  @testable import IrisKit

  struct NativeViewActivityTests {
    @Test func viewActivityKeepsRecentOpensGroupedByExactViewAndWorkspace() async throws {
      let root = FileManager.default.temporaryDirectory.appendingPathComponent(
        "iris-view-activity-" + UUID().uuidString, isDirectory: true)
      defer { try? FileManager.default.removeItem(at: root) }
      let first = root.appendingPathComponent("first.json")
      let second = root.appendingPathComponent("second.json")
      let store = NativeViewActivityStore()
      let date = Date(timeIntervalSince1970: 1_800_000_000)
      let opened = NativeDestination(table: "notes", viewID: "active")
      let older = NativeDestination(table: "notes", viewID: "old")
      let sameIDOtherTable = NativeDestination(table: "topics", viewID: "active")
      let day: TimeInterval = 24 * 60 * 60

      #expect(try await store.read(file: first, now: date).isEmpty)
      try await store.visit(older, file: first, now: date.addingTimeInterval(-91 * day))
      try await store.visit(opened, file: first, now: date.addingTimeInterval(-day))
      try await store.visit(opened, file: first, now: date)
      try await store.visit(sameIDOtherTable, file: first, now: date)
      let recorded = try await store.read(file: first, now: date)
      #expect(recorded == [opened: date, sameIDOtherTable: date])
      #expect(try await store.read(file: second, now: date).isEmpty)
    }
  }
#endif
