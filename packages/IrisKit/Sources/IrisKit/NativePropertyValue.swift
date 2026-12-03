import SwiftUI

/// Read-only presentation shares the editor's typed helpers and reference labels.
struct NativePropertyValue: View {
  let field: CatalogField
  let value: String
  let workspace: NativeWorkspace?
  let transport: HubTransport?
  var imageSize: CGFloat = 32
  var expandsStructuredValues = false

  var body: some View {
    let images = ImageReference.previews(type: field.type, value: value)
    Group {
      if !images.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: 4) {
            ForEach(Array(images.prefix(8)), id: \.self) { image in
              NativeImagePreview(
                reference: image, label: field.label, transport: transport, size: imageSize)
            }
            if images.count > 8 { Text("+\(images.count - 8)").font(.caption) }
          }
        }
      } else if ["ref", "multi_ref"].contains(field.type) {
        ReferenceValue(field: field, value: value, workspace: workspace)
          .id(Self.referenceID(field: field, value: value, workspace: workspace))
      } else if field.type == "markdown" && !value.isEmpty {
        NativeMarkdownPreview(value: value)
      } else if field.isFlag, let on = Self.flagValue(value) {
        Image(systemName: on ? "checkmark.square.fill" : "square")
          .foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
          .accessibilityLabel(on ? "Yes" : "No")
      } else if let values = Self.choiceValues(type: field.type, value: value) {
        OptionChips(field: field, values: values)
      } else if expandsStructuredValues, field.type == "json",
        let items = Self.structuredItems(value)
      {
        StructuredPropertyList(items: items)
      } else {
        Text(Self.text(type: field.type, value: value))
      }
    }
  }

  /// Empty values show nothing; the row carrying the value says "Empty" to VoiceOver
  /// (`emptyValueAccessibility`).
  nonisolated static func isEmpty(_ value: String) -> Bool {
    value.trimmingCharacters(in: .whitespaces).isEmpty || value == "[]"
  }

  nonisolated static func text(type: String, value: String, locale: Locale = .current) -> String {
    guard !value.isEmpty else { return "" }
    if type == "markdown" { return String(NativeMarkdownPreview.render(value).characters) }
    if ["ref", "multi_ref"].contains(type) { return "Unavailable" }
    if let kind = type == "date_or_datetime"
      ? NativeDateValue.mixedKind(value)
      : ["date", "datetime"].contains(type)
        ? NativeDateKind(rawValue: type) : nil,
      let date = NativeDateValue.parse(value, kind: kind)
    {
      // A floating local time is its wall clock: shown in UTC arithmetic, with no zone label.
      let format = Date.FormatStyle(
        date: .abbreviated, time: kind == .date ? .omitted : .shortened, locale: locale,
        timeZone: TimeZone(secondsFromGMT: 0)!)
      return date.formatted(format) + (kind == .datetime ? " UTC" : "")
    }
    if type == "bool", let on = flagValue(value) { return on ? "Yes" : "No" }
    if type == "json" { return jsonText(value) }
    if type == "multi_select",
      let values = try? JSONDecoder().decode([String].self, from: Data(value.utf8))
    {
      return values.joined(separator: ", ")
    }
    return value
  }

  /// Stored flag source as true/false; empty and anything else is nil.
  nonisolated static func flagValue(_ value: String) -> Bool? {
    if ["true", "1", "1.0"].contains(value) { return true }
    if ["false", "0", "0.0"].contains(value) { return false }
    return nil
  }

  /// Select, multi-select and json lists of plain values as chips; nil keeps the text fallback.
  nonisolated static func choiceValues(type: String, value: String) -> [String]? {
    if type == "select" { return value.isEmpty ? nil : [value] }
    if type == "json" {
      guard
        case .array(let items)? = try? JSONDecoder().decode(JSONValue.self, from: Data(value.utf8)),
        !items.isEmpty, items.allSatisfy(\.isScalar)
      else { return nil }
      return items.map(\.text)
    }
    guard type == "multi_select",
      let values = try? JSONDecoder().decode([String].self, from: Data(value.utf8)),
      !values.isEmpty
    else { return nil }
    return values
  }

  nonisolated static func structuredItems(_ value: String) -> [String]? {
    guard
      case .array(let items)? = try? JSONDecoder().decode(JSONValue.self, from: Data(value.utf8)),
      items.contains(where: { !$0.isScalar })
    else { return nil }
    return items.map { item in
      if case .object(let fields) = item {
        if let title = structuredTitle(item) { return title }
        return fields.filter { $0.value != .null }.sorted { $0.key < $1.key }
          .map { "\($0.key): \($0.value.text)" }.joined(separator: ", ")
      }
      return item.text
    }
  }

  nonisolated private static func structuredTitle(_ item: JSONValue) -> String? {
    guard case .object(let fields) = item else { return nil }
    for key in ["name", "title"] {
      if case .string(let title) = fields[key], let value = title.nonempty { return value }
    }
    return nil
  }

  /// JSON previews use names where available and a count for unnamed records.
  nonisolated static func jsonText(_ value: String) -> String {
    guard let json = try? JSONDecoder().decode(JSONValue.self, from: Data(value.utf8)) else {
      return value
    }
    switch json {
    case .array(let items) where items.isEmpty: return ""
    case .array(let items) where items.allSatisfy(\.isScalar):
      return items.map(\.text).joined(separator: ", ")
    case .array(let items):
      let titles = items.prefix(2).compactMap(structuredTitle)
      if titles.isEmpty { return "\(items.count) \(items.count == 1 ? "item" : "items")" }
      let rest = items.count - titles.count
      return titles.joined(separator: " · ") + (rest > 0 ? " +\(rest)" : "")
    case .object(let fields):
      return fields.filter { $0.value != .null }.sorted { $0.key < $1.key }
        .map { "\($0.key): \($0.value.text)" }
        .joined(separator: ", ")
    default: return json.text
    }
  }

  struct ReferenceID: Hashable {
    let fields: [Data]
    let workspace: ObjectIdentifier?
  }
  static func referenceID(field: CatalogField, value: String, workspace: NativeWorkspace?)
    -> ReferenceID
  {
    ReferenceID(
      fields: [
        field.property["tbl"]?.text ?? "", field.id, field.type,
        field.property["ref_table"]?.text ?? "", value,
      ].map { Data($0.utf8) }, workspace: workspace.map(ObjectIdentifier.init))
  }

  /// A cell's text without a read: empty and invalid values, or labels already shown.
  @MainActor static func cachedReferenceLabels(
    field: CatalogField, value: String, workspace: NativeWorkspace
  ) -> String? {
    let (targets, text) = referenceTargets(field: field, value: value)
    guard let targets else { return text }
    return workspace.cachedReferenceLabels(targets).map { labelText(targets, $0) }
  }

  /// Live labels for one cell's references, read with the other cells rendered alongside.
  @MainActor static func referenceLabels(
    field: CatalogField, value: String, workspace: NativeWorkspace
  ) async -> String {
    let (targets, text) = referenceTargets(field: field, value: value)
    guard let targets else { return text }
    let labels = (try? await workspace.referenceLabels(targets)) ?? []
    guard !Task.isCancelled else { return "Unavailable" }
    return labelText(targets, labels)
  }

  /// The targets a value names, or nil and the text of a value with none to read.
  private static func referenceTargets(field: CatalogField, value: String)
    -> (targets: [CoreRecordTarget]?, text: String)
  {
    guard !value.isEmpty else { return (nil, "") }
    guard let table = field.property["ref_table"]?.text.nonempty,
      let selection = try? ReferenceSelection(value: value, multiple: field.type == "multi_ref")
    else { return (nil, "Unavailable") }
    guard !selection.ids.isEmpty else { return (nil, "") }
    return (selection.ids.map { CoreRecordTarget(table: table, id: $0) }, "")
  }

  /// Trashed and missing targets read as unavailable, as in the reference picker.
  private static func labelText(_ targets: [CoreRecordTarget], _ labels: [CoreMentionLabel])
    -> String
  {
    targets.map { target in
      labels.first { Data($0.id.utf8) == Data(target.id.utf8) && !$0.trashed }?.label
        ?? "Unavailable"
    }.joined(separator: ", ")
  }

  private struct ReferenceValue: View {
    let field: CatalogField
    let value: String
    let workspace: NativeWorkspace?
    @State private var resolved: String?
    @State private var request: UUID?

    init(field: CatalogField, value: String, workspace: NativeWorkspace?) {
      self.field = field
      self.value = value
      self.workspace = workspace
      // A cell scrolled back into view shows its label at once, so its height never jumps.
      _resolved = State(
        initialValue: workspace.flatMap {
          NativePropertyValue.cachedReferenceLabels(field: field, value: value, workspace: $0)
        })
    }

    var body: some View {
      Group {
        if resolved == nil && !value.isEmpty && workspace != nil {
          Text("Related record").skeleton()
        } else {
          Text(resolved ?? (value.isEmpty ? "" : "Unavailable"))
        }
      }
      .task {
        let ticket = UUID()
        request = ticket
        guard let workspace else {
          resolved = value.isEmpty ? "" : "Unavailable"
          return
        }
        let label = await NativePropertyValue.referenceLabels(
          field: field, value: value, workspace: workspace)
        guard request == ticket, !Task.isCancelled else { return }
        resolved = label
      }
    }
  }
}

extension View {
  /// A blank value is still announced: the element carrying it reads "Empty" to VoiceOver.
  @ViewBuilder func emptyValueAccessibility(_ empty: Bool) -> some View {
    if empty { accessibilityValue(Text("Empty")) } else { self }
  }
}

private struct StructuredPropertyList: View {
  let items: [String]
  @State private var limit = 30

  var body: some View {
    DisclosureGroup("\(items.count) \(items.count == 1 ? "item" : "items")") {
      VStack(alignment: .leading, spacing: 4) {
        ForEach(Array(items.prefix(limit).enumerated()), id: \.offset) { _, item in
          Text(item).textSelection(.enabled)
        }
        if limit < items.count {
          Button("Show more") { limit += 30 }
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}
