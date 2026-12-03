import Foundation

struct NativeSidebarConfiguration: Decodable, Sendable {
  enum Section: String, CaseIterable, Decodable, Sendable {
    case recents
    case pins
    case tables
    case systemTables
  }

  let sections: [Section]?
  let pinnedTables: [String]?
  let tables: [String]?

  enum CodingKeys: String, CodingKey {
    case sections
    case pinnedTables
    case tables
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    sections = try values.decodeIfPresent([Section].self, forKey: .sections)
    pinnedTables = try values.decodeIfPresent([String].self, forKey: .pinnedTables)
    tables = try values.decodeIfPresent([String].self, forKey: .tables)
    if let sections, sections.count != Set(sections).count {
      throw DecodingError.dataCorruptedError(
        forKey: .sections, in: values, debugDescription: "Sidebar sections must be unique.")
    }
    for (key, identifiers) in [(CodingKeys.pinnedTables, pinnedTables), (.tables, tables)] {
      guard let identifiers else { continue }
      let bytes = identifiers.map { Data($0.utf8) }
      if bytes.count > 256 || bytes.contains(where: \.isEmpty) || bytes.count != Set(bytes).count {
        throw DecodingError.dataCorruptedError(
          forKey: key, in: values, debugDescription: "Use up to 256 unique, non-empty table IDs.")
      }
    }
  }

  static func loadInstalled(sample: Bool) throws -> Self? {
    #if os(macOS)
      guard !sample else { return nil }
      let xdg = ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"]
      let directory =
        xdg.flatMap {
          $0.hasPrefix("/") ? URL(fileURLWithPath: $0, isDirectory: true) : nil
        } ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config")
      return try load(from: directory.appendingPathComponent("iris/sidebar.json"))
    #else
      return nil
    #endif
  }

  static func load(from url: URL) throws -> Self? {
    do {
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let maxBytes = 64 * 1024
      let data = try handle.read(upToCount: maxBytes + 1) ?? Data()
      guard data.count <= maxBytes else { throw CocoaError(.fileReadTooLarge) }
      return try JSONDecoder().decode(Self.self, from: data)
    } catch let error as CocoaError
      where [.fileNoSuchFile, .fileReadNoSuchFile].contains(error.code)
    {
      return nil
    }
  }
}
