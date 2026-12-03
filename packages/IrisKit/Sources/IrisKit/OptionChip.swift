import SwiftUI

#if canImport(UIKit)
  import UIKit
#else
  import AppKit
#endif

/// Select option chip colors: the Notion palette, matching the web theme tokens.
enum OptionPalette {
  static let names = [
    "default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red",
  ]
  /// (light, dark) chip backgrounds; chip text stays legible on every tint.
  private static let tints: [String: (UInt32, UInt32)] = [
    "default": (0xf1f0ef, 0x373737), "gray": (0xe3e2e0, 0x5a5a5a),
    "brown": (0xeee0da, 0x603b2c), "orange": (0xfadec9, 0x854c1d),
    "yellow": (0xfdecc8, 0x89632a), "green": (0xdbeddb, 0x2b593f),
    "blue": (0xd3e5ef, 0x28456c), "purple": (0xe8deee, 0x492f64),
    "pink": (0xf5e0e9, 0x69314c), "red": (0xffe2dd, 0x6e3630),
  ]
  static let ink = Color(light: 0x32302c, dark: 0xffffff)

  static func background(_ name: String?) -> Color? {
    name.flatMap { tints[$0] }.map { Color(light: $0.0, dark: $0.1) }
  }

  /// A new option's starting color: the palette in order, skipping default.
  static func newColor(index: Int) -> String { names[1 + index % (names.count - 1)] }

  static func title(_ name: String) -> String { name.prefix(1).uppercased() + name.dropFirst() }

  /// A colored dot that system menus keep in color. Drawn, not an SF Symbol, so
  /// VoiceOver reads only the option's text.
  static func dot(_ name: String?) -> Image? {
    guard let name, let tint = tints[name] else { return nil }
    // The saturated (dark appearance) tint reads on light and dark menus alike.
    // A 10 pt dot with 4 pt of built-in trailing space: a picker's closed label
    // otherwise sets it against the value text.
    let side: CGFloat = 10
    let dot = CGRect(x: 0, y: 0, width: side, height: side)
    #if canImport(UIKit)
      let image = UIGraphicsImageRenderer(size: CGSize(width: side + 4, height: side)).image { _ in
        UIColor(hex: tint.1).setFill()
        UIBezierPath(ovalIn: dot).fill()
      }
      return Image(uiImage: image.withRenderingMode(.alwaysOriginal))
    #else
      let image = NSImage(size: NSSize(width: side + 4, height: side), flipped: false) { _ in
        NSColor(hex: tint.1).setFill()
        NSBezierPath(ovalIn: dot).fill()
        return true
      }
      image.isTemplate = false
      return Image(nsImage: image)
    #endif
  }
}

/// One select or multi-select value. Uncolored options stay neutral.
struct OptionChip: View {
  let value: String
  let color: String?
  var trailingSymbol: String?
  #if os(macOS)
    var leadingIcon: MacGridIcon?
  #endif

  var body: some View {
    let tint = OptionPalette.background(color)
    HStack(spacing: 4) {
      #if os(macOS)
        if let leadingIcon { MacGridGlyph(icon: leadingIcon, size: 12) }
      #endif
      Text(value.isEmpty ? "Empty value" : value).lineLimit(1)
      if let trailingSymbol {
        Image(systemName: trailingSymbol).imageScale(.small).accessibilityHidden(true)
      }
    }
    .font(.subheadline)
    .padding(.horizontal, 6)
    .padding(.vertical, 1)
    .foregroundStyle(tint == nil ? Color.primary : OptionPalette.ink)
    .background(tint ?? .clear, in: RoundedRectangle(cornerRadius: 4))
    .overlay {
      // Neutral chips are outlined; the pale default tint keeps a hairline so it
      // still reads on grouped backgrounds.
      if tint == nil || color == "default" {
        RoundedRectangle(cornerRadius: 4)
          .strokeBorder(Color.secondary.opacity(tint == nil ? 0.45 : 0.25))
      }
    }
  }
}

/// A field's values as chips, in source order.
struct OptionChips: View {
  let field: CatalogField
  let values: [String]
  #if os(macOS)
    @Environment(\.macGridOptionIcons) private var icons
  #endif

  var body: some View {
    ChipFlow(spacing: 4) {
      ForEach(Array(values.enumerated()), id: \.offset) { _, value in
        #if os(macOS)
          OptionChip(
            value: value, color: field.optionColor(value), leadingIcon: icons[Data(value.utf8)])
        #else
          OptionChip(value: value, color: field.optionColor(value))
        #endif
      }
    }
    .accessibilityRepresentation { Text(values.joined(separator: ", ")) }
  }
}

/// Chips wrap onto as many lines as they need instead of all shrinking to an ellipsis.
struct ChipFlow: Layout {
  var spacing: CGFloat = 4

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    Self.frames(sizes(subviews, proposal), width: proposal.width ?? .infinity, spacing: spacing)
      .size
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let frames = Self.frames(sizes(subviews, proposal), width: bounds.width, spacing: spacing)
      .frames
    for (subview, frame) in zip(subviews, frames) {
      subview.place(
        at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
        proposal: ProposedViewSize(frame.size))
    }
  }

  private func sizes(_ subviews: Subviews, _ proposal: ProposedViewSize) -> [CGSize] {
    subviews.map { subview in
      let natural = subview.sizeThatFits(.unspecified)
      guard let width = proposal.width, natural.width > width else { return natural }
      return subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
    }
  }

  /// Line-by-line placement; a chip wider than the line gets the line's width.
  static func frames(_ sizes: [CGSize], width: CGFloat, spacing: CGFloat)
    -> (size: CGSize, frames: [CGRect])
  {
    var frames: [CGRect] = []
    var x: CGFloat = 0
    var y: CGFloat = 0
    var line: CGFloat = 0
    var widest: CGFloat = 0
    for size in sizes {
      let size = CGSize(width: min(size.width, width), height: size.height)
      if x > 0, x + size.width > width {
        x = 0
        y += line + spacing
        line = 0
      }
      frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
      widest = max(widest, x + size.width)
      x += size.width + spacing
      line = max(line, size.height)
    }
    return (CGSize(width: widest, height: y + line), frames)
  }
}

extension CatalogField {
  /// The catalog's palette color for one value, or nil (neutral).
  func optionColor(_ value: String) -> String? {
    guard case .array(let options) = property["options"] else { return nil }
    for case .object(let option) in options where option["v"]?.text == value {
      guard let color = option["color"]?.text, OptionPalette.names.contains(color) else {
        return nil
      }
      return color
    }
    return nil
  }
}

extension Color {
  init(light: UInt32, dark: UInt32) {
    #if canImport(UIKit)
      self.init(
        uiColor: UIColor {
          $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light)
        }
      )
    #else
      self.init(
        nsColor: NSColor(name: nil) {
          $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(hex: dark) : NSColor(hex: light)
        })
    #endif
  }
}

#if canImport(UIKit)
  extension UIColor {
    fileprivate convenience init(hex: UInt32) {
      self.init(
        red: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255,
        blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
  }
#else
  extension NSColor {
    fileprivate convenience init(hex: UInt32) {
      self.init(
        srgbRed: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255,
        blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
  }
#endif
