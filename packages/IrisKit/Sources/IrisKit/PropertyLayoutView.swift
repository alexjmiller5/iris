import SwiftUI

struct PropertyLayoutView: View {
  let model: WorkspaceModel
  private let context: WorkspaceEditingContext?
  private let generation: Int
  private let previouslySelectedDeprecated: [String]
  @Environment(\.dismiss) private var dismiss
  @State private var fields: [CatalogField]
  @State private var selected: Set<String>
  @State private var useDefault: Bool
  @State private var error: String?

  init(model: WorkspaceModel) {
    self.model = model
    context = model.editingContext
    generation = model.workspaceGeneration
    let catalogFields = model.orderedRecordFields(model.properties.map(CatalogField.init))
    let fields = Self.choices(catalogFields, title: model.titleProperty?.id)
    let available = Set(fields.map { Data($0.id.utf8) })
    previouslySelectedDeprecated = (model.visibleRecordColumns ?? []).filter { column in
      column != model.titleProperty?.id && !available.contains(Data(column.utf8))
        && catalogFields.contains { field in
          Data(field.id.utf8) == Data(column.utf8) && field.property["deprecated"]?.isTrue == true
        }
    }
    _fields = State(initialValue: fields)
    _selected = State(initialValue: Set(model.visibleRecordColumns ?? fields.map(\.id)))
    _useDefault = State(initialValue: model.visibleRecordColumns == nil)
  }

  var body: some View {
    List {
      Section {
        if let title = model.titleProperty {
          LabeledContent("Title", value: title.label)
        }
        Button("Show all columns") {
          fields = Self.choices(
            model.properties.map(CatalogField.init), title: model.titleProperty?.id)
          selected = Set(fields.map(\.id))
          useDefault = true
        }.accessibilityIdentifier("properties-show-all")
        Button("Title only") {
          selected = []
          useDefault = false
        }.accessibilityIdentifier("properties-title-only")
      } footer: {
        Text(
          "The title stays visible. Reorder columns and choose which to show. Hidden values are kept in More columns when you open a row."
        )
      }
      Section("Columns") {
        ForEach(fields) { field in
          Toggle(
            field.label,
            isOn: Binding(
              get: { selected.contains(field.id) },
              set: { visible in
                if visible { selected.insert(field.id) } else { selected.remove(field.id) }
                useDefault = false
              }
            )
          )
          .accessibilityIdentifier("property-visible-\(field.id)")
          .contextMenu {
            Button("Move up") { move(field.id, by: -1) }
              .disabled(fields.first?.id == field.id)
            Button("Move down") { move(field.id, by: 1) }
              .disabled(fields.last?.id == field.id)
          }
          .accessibilityAction(named: "Move up") { move(field.id, by: -1) }
          .accessibilityAction(named: "Move down") { move(field.id, by: 1) }
        }
        .onMove { source, destination in
          fields.move(fromOffsets: source, toOffset: destination)
          useDefault = false
        }
      }
      if let error { Text(error).foregroundStyle(.red) }
    }
    .accessibilityIdentifier("property-layout")
    #if os(iOS)
      .environment(\.editMode, .constant(.active))
    #endif
    .navigationTitle("Columns")
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button("Apply") {
          do {
            guard generation == model.workspaceGeneration else { throw CancellationError() }
            try model.applyPropertyLayout(
              columns: useDefault
                ? nil
                : fields.filter { selected.contains($0.id) }.map(\.id)
                  + previouslySelectedDeprecated.filter { selected.contains($0) },
              context: context)
            dismiss()
          } catch { self.error = error.localizedDescription }
        }.accessibilityIdentifier("apply-property-layout")
      }
    }
  }

  static func choices(_ fields: [CatalogField], title: String?) -> [CatalogField] {
    fields.filter { field in
      guard field.id != title else { return false }
      #if os(macOS)
        return field.property["deprecated"]?.isTrue != true
      #else
        return true
      #endif
    }
  }

  private func move(_ id: String, by offset: Int) {
    guard let index = fields.firstIndex(where: { $0.id == id }),
      fields.indices.contains(index + offset)
    else { return }
    fields.swapAt(index, index + offset)
    useDefault = false
  }
}
