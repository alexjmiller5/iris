#if os(macOS)
  import AppKit
  import SwiftUI

  enum MacGridIcon: String, CaseIterable {
    case listDetails = "tabler:list-details"
    case circleCheck = "tabler:circle-check"
    case sparkles = "noto:sparkles"

    @MainActor private static let images: [Self: NSImage] = Dictionary(
      uniqueKeysWithValues: allCases.compactMap { icon in
        let name = icon.rawValue.replacingOccurrences(of: ":", with: "-")
        guard
          let url = Bundle.module.url(
            forResource: name, withExtension: "svg", subdirectory: "GridIcons"),
          let image = NSImage(contentsOf: url)
        else { return nil }
        image.isTemplate = icon != .sparkles
        return (icon, image)
      })

    @MainActor var image: NSImage? { Self.images[self] }
  }

  struct MacGridGlyph: View {
    let icon: MacGridIcon
    var size: CGFloat = 14

    var body: some View {
      if let image = icon.image {
        Image(nsImage: image)
          .renderingMode(image.isTemplate ? .template : .original)
          .resizable().scaledToFit()
          .frame(width: size, height: size)
          .accessibilityHidden(true)
      }
    }
  }

  /// The Mac grid needs only resolved stable icon keys and exact Soma identifiers.
  struct MacGridIcons: Decodable {
    struct Table: Equatable {
      fileprivate var columns: [Data: MacGridIcon] = [:]
      fileprivate var records: [Data: MacGridIcon] = [:]
      fileprivate var options: [Data: [Data: MacGridIcon]] = [:]

      init() {}

      func column(_ field: String) -> MacGridIcon? { columns[Data(field.utf8)] }
      func record(_ id: Data) -> MacGridIcon? { records[id] }
      func option(_ value: String, field: String) -> MacGridIcon? {
        options[Data(field.utf8)]?[Data(value.utf8)]
      }
      func options(for field: String) -> [Data: MacGridIcon] { options[Data(field.utf8)] ?? [:] }
    }

    private struct Entry: Decodable {
      let table: String
      let field: String?
      let option: String?
      let record: String?
      let icon: String
    }

    private var tables: [Data: Table] = [:]

    init() {}

    init(from decoder: any Decoder) throws {
      let entries = try decoder.singleValueContainer().decode([Entry].self)
      for entry in entries {
        guard !entry.table.isEmpty, let icon = MacGridIcon(rawValue: entry.icon) else { continue }
        let table = Data(entry.table.utf8)
        switch (entry.field, entry.option, entry.record) {
        case (nil, nil, let record?) where !record.isEmpty:
          tables[table, default: Table()].records[Data(record.utf8)] = icon
        case (let field?, nil, nil) where !field.isEmpty:
          tables[table, default: Table()].columns[Data(field.utf8)] = icon
        case (let field?, let option?, nil) where !field.isEmpty:
          tables[table, default: Table()].options[Data(field.utf8), default: [:]][
            Data(option.utf8)] = icon
        default:
          continue
        }
      }
    }

    func table(_ id: String?) -> Table { id.flatMap { tables[Data($0.utf8)] } ?? Table() }
  }

  extension EnvironmentValues {
    @Entry var macGridIcons = MacGridIcons()
    @Entry var macGridOptionIcons: [Data: MacGridIcon] = [:]
  }

  final class MacGridHeaderCell: NSTableHeaderCell {
    var glyph: MacGridIcon?

    override func drawInterior(withFrame cellFrame: NSRect, in controlView: NSView) {
      guard cellFrame.width >= 45, let image = glyph?.image else {
        super.drawInterior(withFrame: cellFrame, in: controlView)
        return
      }
      let rtl = controlView.userInterfaceLayoutDirection == .rightToLeft
      let imageRect = NSRect(
        x: rtl ? cellFrame.maxX - 18 : cellFrame.minX + 5, y: cellFrame.midY - 6,
        width: 12, height: 12)
      let tinted = NSImage(size: imageRect.size, flipped: false) { rect in
        image.draw(in: rect)
        if image.isTemplate {
          NSColor.labelColor.setFill()
          rect.fill(using: .sourceAtop)
        }
        return true
      }
      tinted.draw(
        in: imageRect, from: .zero, operation: .sourceOver, fraction: 1,
        respectFlipped: true, hints: nil)
      let textFrame = NSRect(
        x: cellFrame.minX + (rtl ? 0 : 17), y: cellFrame.minY, width: cellFrame.width - 17,
        height: cellFrame.height)
      super.drawInterior(withFrame: textFrame, in: controlView)
    }
  }
#endif
