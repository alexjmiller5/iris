#if os(macOS)
  import Foundation
  import SwiftUI

  /// Recent saved-view visits are device-local, scoped to the open workspace.
  actor NativeViewActivityStore {
    static let shared = NativeViewActivityStore()
    private static let retainedDays: TimeInterval = 90 * 24 * 60 * 60
    private static let limit = 1_024

    private struct Entry: Codable {
      let destination: NativeDestination
      let opened: Date
    }

    func read(file: URL, now: Date = Date()) throws -> [NativeDestination: Date] {
      do {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        let maxBytes = 512 * 1024
        let data = try handle.read(upToCount: maxBytes + 1) ?? Data()
        guard data.count <= maxBytes else { throw CocoaError(.fileReadTooLarge) }
        let stored = try JSONDecoder().decode([Entry].self, from: data)
        let earliest = now.addingTimeInterval(-Self.retainedDays)
        var activity: [NativeDestination: Date] = [:]
        for entry in stored.prefix(Self.limit) where entry.opened >= earliest && entry.opened <= now
        {
          if activity[entry.destination].map({ $0 < entry.opened }) ?? true {
            activity[entry.destination] = entry.opened
          }
        }
        return activity
      } catch let error as CocoaError
        where [.fileNoSuchFile, .fileReadNoSuchFile].contains(error.code)
      {
        return [:]
      }
    }

    func visit(_ destination: NativeDestination, file: URL, now: Date = Date()) throws {
      var activity = try read(file: file, now: now)
      activity[destination] = now
      let entries = activity.sorted { $0.value > $1.value }.prefix(Self.limit)
        .map { Entry(destination: $0.key, opened: $0.value) }
      let directory = file.deletingLastPathComponent()
      try FileManager.default.createDirectory(
        at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      let data = try JSONEncoder().encode(entries)
      try data.write(to: file, options: .atomic)
      try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }
  }

  struct NativeViewActivity: View {
    let views: [CoreSavedViewRecord]
    let recents: NativeRecentsModel
    @State private var opened: [NativeDestination: Date] = [:]
    @State private var failed = false
    @State private var loaded = false

    private func lastOpened(_ view: CoreSavedViewRecord) -> Date? {
      opened[NativeDestination(table: view.tbl, viewID: view.id)]
    }

    var body: some View {
      List {
        if failed {
          Text("View activity could not be read.").foregroundStyle(.secondary)
        } else if loaded {
          Section {
            ForEach(
              views.sorted {
                (lastOpened($0) ?? .distantPast) > (lastOpened($1) ?? .distantPast)
              }, id: \.byteExactID
            ) { view in
              LabeledContent(view.name) {
                if let date = lastOpened(view) {
                  Text(date.formatted(date: .abbreviated, time: .omitted))
                } else {
                  Text("No open recorded")
                }
              }
            }
          } footer: {
            Text("Shows recorded opens on this Mac from the last 90 days.")
          }
        } else {
          ProgressView("Loading view activity")
        }
      }
      .navigationTitle("View activity")
      .task {
        do {
          opened = try await recents.viewActivity()
          loaded = true
        } catch {
          failed = true
        }
      }
    }
  }
#endif
