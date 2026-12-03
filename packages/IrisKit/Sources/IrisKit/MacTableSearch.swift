#if os(macOS)
  import Foundation

  enum MacTableSearch {
    /// An external video ID can be the local record's primary key. Use the current
    /// table and filters, without waiting for matching words in a full-text index.
    static func exactLookup(for view: CoreView) -> CoreView? {
      guard let search = view.search, let id = videoID(in: search) else { return nil }
      var exact = view
      exact.filters = (view.filters ?? []) + [CoreFilter(column: "id", op: .eq, value: .string(id))]
      exact.search = nil
      exact.limit = 1
      exact.offset = nil
      return exact
    }

    static func videoID(in query: String) -> String? {
      let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
      guard let url = URLComponents(string: query), let scheme = url.scheme?.lowercased(),
        scheme == "https" || scheme == "http", url.user == nil, url.password == nil,
        url.port == nil, let host = url.host?.lowercased()
      else { return nil }
      let path = url.path.split(separator: "/")
      let id: String?
      switch host {
      case "youtu.be":
        id = path.count == 1 ? path.first.map(String.init) : nil
      case "youtube.com", "www.youtube.com", "m.youtube.com":
        if url.path == "/watch" {
          let values = (url.queryItems ?? []).filter { $0.name == "v" }
          id = values.count == 1 ? values.first?.value : nil
        } else if path.count == 2, path.first == "shorts" || path.first == "live" {
          id = path.last.map(String.init)
        } else {
          id = nil
        }
      default:
        return nil
      }
      guard let id, id.utf8.count == 11,
        id.utf8.allSatisfy({
          (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
            || $0 == 45 || $0 == 95
        })
      else { return nil }

      return id
    }
  }
#endif
