#if os(macOS)
  import Testing

  @testable import IrisKit

  @MainActor
  struct MacTableSearchTests {
    @Test(arguments: [
      "https://www.youtube.com/watch?v=Abc_123-XyZ",
      "https://m.youtube.com/shorts/Abc_123-XyZ",
      "https://youtu.be/Abc_123-XyZ?t=20",
      "https://youtube.com/live/Abc_123-XyZ",
    ])
    func exactLookupKeepsCurrentTableFilters(_ url: String) throws {
      let filter = CoreFilter(column: "status", op: .eq, value: .string("Draft"))
      let view = CoreView(table: "notes", filters: [filter], limit: 100, search: url)
      let exact = try #require(MacTableSearch.exactLookup(for: view))
      #expect(exact.table == "notes")
      #expect(exact.search == nil && exact.limit == 1 && exact.offset == nil)
      #expect(
        exact.filters == [
          filter,
          CoreFilter(column: "id", op: .eq, value: .string("Abc_123-XyZ")),
        ])
    }

    @Test(arguments: [
      "https://youtube.com.example.com/watch?v=Abc_123-XyZ",
      "https://username@youtube.com/watch?v=Abc_123-XyZ",
      "https://www.youtube.com/watch?v=Abc_123-XyZ&v=OtherVideo1",
      "https://youtu.be/NotAnID",
      "normal title query",
    ])
    func ordinarySearchKeepsItsOriginalMeaning(_ text: String) {
      #expect(MacTableSearch.exactLookup(for: CoreView(table: "notes", search: text)) == nil)
    }

    @Test func tableSearchFindsAnExactLocalVideoIDWithoutIndexingTheTable() async throws {
      let runtime = try await IrisCoreRuntime.onCore()
      let workspace = try await NativeWorkspace(path: ":memory:", runtime: runtime)
      try await workspace.createSample()
      await runtime.evaluateOnCore(
        """
        IrisSql.run("INSERT INTO notes(id,title,body) VALUES (?,?,?)",
          ["Abc_123-XyZ", "Matching ID without the URL in the title", "Synthetic note"]);
        """)
      try #require(runtime.context.exception == nil)
      let model = WorkspaceModel(credentialStore: MemoryHubCredentials(nil))
      model.client = workspace
      model.catalog = try await workspace.catalog()
      model.table = "notes"
      model.search = "https://www.youtube.com/watch?v=Abc_123-XyZ"
      await model.reload()
      #expect(model.rows.map(\.id) == ["Abc_123-XyZ"])
      await model.close()
    }
  }
#endif
