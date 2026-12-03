import SwiftUI

struct QuickFindView: View {
  @Bindable var model: QuickFindCoordinator
  let incomplete: Bool
  /// Records the search index has yet to index; results cover the rest.
  var indexing = 0
  let onOpen: (NativeResolvedDestination) throws -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        QuickFindQuery(model: model, incomplete: incomplete, indexing: indexing, onOpen: onOpen)
        if let error = model.metadata.error {
          QuickFindMessage(
            message: error, retryTitle: "Retry destinations",
            disabled: model.metadata.loading || model.opening != nil,
            retry: { Task { await model.refreshMetadata() } }
          )
          .accessibilityIdentifier("quick-find-metadata-error")
        }
        if let error = model.error ?? model.search.error {
          QuickFindMessage(
            message: error, retryTitle: "Search again",
            disabled: model.search.loading || model.opening != nil,
            retry: { Task { await searchAgain() } }
          )
          .accessibilityIdentifier("quick-find-error")
        }
        QuickFindResults(model: model, incomplete: incomplete, indexing: indexing, onOpen: onOpen)
        QuickFindFooter(
          count: model.entries.count,
          searching: model.search.loading, discovering: model.metadata.loading,
          opening: model.opening != nil, canLoadMore: model.search.canLoadMore,
          loadMore: { Task { await model.reloadSearch(more: true) } })
      }
      .navigationTitle("Quick Find")
      #if os(iOS)
        // A large title would leave no room for results above the keyboard.
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") {
            model.cancel()
            dismiss()
          }
          .keyboardShortcut(.cancelAction)
          .accessibilityIdentifier("quick-find-cancel")
        }
      }
      .task { await model.loadMetadata() }
      .task(id: model.query) {
        do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
        await model.reloadSearch()
      }
      .onChange(of: indexing) { old, new in
        // The index caught up: what was missing may match now.
        if old > 0, new == 0 { Task { await model.reloadSearch() } }
      }
      .onDisappear { model.cancel() }
    }
    #if os(macOS)
      .frame(minWidth: 520, idealWidth: 640, minHeight: 480, idealHeight: 620)
    #endif
  }

  func searchAgain() async {
    await model.reloadSearch()
  }
}

private struct QuickFindQuery: View {
  @Bindable var model: QuickFindCoordinator
  let incomplete: Bool
  let indexing: Int
  let onOpen: (NativeResolvedDestination) throws -> Void
  @FocusState private var focused: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      TextField("Find tables, views, and records", text: $model.query)
        .textFieldStyle(.roundedBorder)
        .focused($focused)
        .submitLabel(.go)
        .accessibilityIdentifier("quick-find-query")
        .onSubmit {
          Task {
            guard model.opening == nil else { return }
            await model.activateSelection(commit: onOpen)
          }
        }
        #if os(macOS)
          .background {
            QuickFindArrowKeys(enabled: focused, move: model.moveSelection)
            .frame(width: 0, height: 0)
          }
        #else
          .onKeyPress(keys: [.upArrow, .downArrow]) { press in
            guard press.modifiers.isEmpty else { return .ignored }
            model.moveSelection(press.key == .upArrow ? -1 : 1)
            return .handled
          }
        #endif
      // At accessibility sizes the notes follow the results (QuickFindNotes) so the
      // results keep their room above the keyboard.
      if !textSize.isAccessibilitySize {
        QuickFindNotes(incomplete: incomplete, indexing: indexing)
      }
    }
    .padding()
    .task { focused = true }
  }
}

#if os(macOS)
  private struct QuickFindArrowKeys: NSViewRepresentable {
    let enabled: Bool
    let move: (Int) -> Void

    func makeNSView(context: Context) -> KeyView { KeyView() }

    func updateNSView(_ view: KeyView, context: Context) {
      view.move = enabled ? move : nil
    }

    static func dismantleNSView(_ view: KeyView, coordinator: ()) { view.stop() }

    final class KeyView: NSView {
      var move: ((Int) -> Void)?
      private var monitor: Any?

      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        stop()
        guard window != nil else { return }
        // The AppKit field editor handles vertical arrows before SwiftUI's onKeyPress.
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
          guard let self, let window = self.window, window.isKeyWindow,
            event.window === window, let move = self.move,
            let text = window.firstResponder as? NSTextView, text.isFieldEditor,
            !text.hasMarkedText(),
            event.modifierFlags.intersection([.shift, .control, .option, .command]).isEmpty
          else { return event }
          switch event.specialKey {
          case .upArrow: move(-1)
          case .downArrow: move(1)
          default: return event
          }
          return nil
        }
      }

      func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
      }
    }
  }
#endif

private struct QuickFindNotes: View {
  let incomplete: Bool
  let indexing: Int

  var body: some View {
    Text("Search only records stored on this device.")
      .font(.caption).foregroundStyle(.secondary)
      .fixedSize(horizontal: false, vertical: true)
    if indexing > 0 {
      Text(
        "Indexing… \(indexing.formatted()) \(indexing == 1 ? "record" : "records") left. Results may be incomplete until then."
      )
      .font(.caption).foregroundStyle(.secondary)
      .fixedSize(horizontal: false, vertical: true)
      .accessibilityIdentifier("quick-find-indexing")
    }
    if incomplete {
      Text("Some hub tables were skipped during sync and may be incomplete here.")
        .font(.caption).foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

private struct QuickFindResults: View {
  @Bindable var model: QuickFindCoordinator
  let incomplete: Bool
  let indexing: Int
  let onOpen: (NativeResolvedDestination) throws -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    ScrollViewReader { scroll in
      List {
        if model.entries.isEmpty && !model.search.loading && !model.metadata.loading
          && model.error == nil && model.search.error == nil && model.metadata.error == nil
        {
          ContentUnavailableView(
            "No matches", systemImage: "magnifyingglass",
            description: Text("Find a table, saved view, or words in a record."))
        }
        ForEach(model.entries) { entry in
          Button {
            Task { await model.activate(entry.id, commit: onOpen) }
          } label: {
            QuickFindEntryRow(
              entry: entry, opening: model.opening == entry.id,
              selected: model.selection == entry.id)
          }
          .buttonStyle(.plain)
          .disabled(entry.unavailable != nil || model.opening != nil)
          .listRowBackground(
            model.selection == entry.id ? Color.accentColor.opacity(0.15) : Color.clear
          )
          .accessibilityAddTraits(model.selection == entry.id ? .isSelected : [])
          .accessibilityIdentifier(accessibilityID(entry.id))
          .id(entry.id)
        }
        if model.search.loading || model.metadata.loading {
          SkeletonRows(
            count: model.entries.isEmpty ? 5 : 2,
            label: model.search.loading ? "Searching" : "Loading destinations")
        }
        if textSize.isAccessibilitySize {
          Section { QuickFindNotes(incomplete: incomplete, indexing: indexing) }
        }
      }
      .accessibilityLabel("Results")
      .scrollDismissesKeyboard(.interactively)
      .onChange(of: model.enabledIDs, initial: true) { model.reconcileSelection() }
      .onChange(of: model.selection) {
        if let selected = model.selection { scroll.scrollTo(selected) }
      }
    }
  }

  private func accessibilityID(_ destination: NativeDestination) -> String {
    if let row = destination.rowID { return "quick-find-result-\(destination.table)-\(row)" }
    if let view = destination.viewID { return "quick-find-view-\(destination.table)-\(view)" }
    return "quick-find-table-\(destination.table)"
  }
}

private struct QuickFindEntryRow: View {
  let entry: QuickFindCoordinator.Entry
  let opening: Bool
  /// Secondary text loses contrast on the tinted selection and at accessibility sizes,
  /// so it turns primary there.
  let selected: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    HStack(alignment: .top) {
      VStack(alignment: .leading, spacing: 4) {
        Text(entry.label.wrappingAtUnderscores).font(.headline).foregroundStyle(.primary)
          .lineLimit(2).accessibilityLabel(entry.label)
        // Kind, table and status stack at accessibility sizes instead of breaking words.
        let caption =
          textSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
          : AnyLayout(HStackLayout(spacing: 4))
        caption {
          if entry.id.rowID != nil {
            Text("Record")
          } else if entry.id.viewID != nil {
            Text("Saved view")
          } else {
            Text("Table")
          }
          if entry.id.rowID != nil || entry.id.viewID != nil {
            Text(entry.id.table.wrappingAtUnderscores).accessibilityLabel(entry.id.table)
          }
          if let status = entry.status {
            Text(status.value)
              .padding(.horizontal, 6)
              .overlay(Capsule().strokeBorder(.secondary.opacity(0.5)))
              .help(status.help ?? status.value)
              .accessibilityLabel("Status \(status.value)")
              .accessibilityHint(status.help ?? "")
              .accessibilityIdentifier("quick-find-status")
          }
        }.font(.caption).foregroundStyle(
          selected || textSize.isAccessibilitySize ? .primary : .secondary)
        if !entry.excerpt.isEmpty {
          Text(entry.excerpt).font(.callout).foregroundStyle(
            selected || textSize.isAccessibilitySize ? .primary : .secondary
          )
          .lineLimit(3)
        }
        if let reason = entry.unavailable {
          Text(reason).font(.callout).foregroundStyle(.secondary)
        }
      }
      Spacer()
      if opening { Text("Open").skeleton("Opening") }
    }
    .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
  }
}

private struct QuickFindMessage: View {
  let message: String
  let retryTitle: LocalizedStringKey
  let disabled: Bool
  let retry: () -> Void

  var body: some View {
    HStack(alignment: .top) {
      Text(message).foregroundStyle(.red).textSelection(.enabled)
      Spacer()
      Button(retryTitle, action: retry).disabled(disabled)
    }.font(.callout).padding(.horizontal).padding(.bottom)
  }
}

private struct QuickFindFooter: View {
  let count: Int
  let searching: Bool
  let discovering: Bool
  let opening: Bool
  let canLoadMore: Bool
  let loadMore: () -> Void

  var body: some View {
    HStack {
      Text(count == 1 ? "1 result" : "\(count) results")
        .font(.caption).foregroundStyle(.secondary)
      Spacer()
      if canLoadMore {
        Button("Load more", action: loadMore)
          .disabled(searching || opening)
          .accessibilityIdentifier("quick-find-more")
      }
    }.padding().background(.bar)
  }
}

#Preview("Quick Find notes while indexing") {
  VStack(alignment: .leading, spacing: 8) {
    QuickFindNotes(incomplete: true, indexing: 683_952)
  }.padding()
}
