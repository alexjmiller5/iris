import AppKit
import IrisKit
import SwiftUI

/// An explicit tab request joins only the window created for that request.
@MainActor
final class WorkspaceTabWindows: NSObject {
  static let shared = WorkspaceTabWindows()

  private let workspaces = NSMapTable<NSWindow, MacWorkspaceTabState>.weakToStrongObjects()
  private let tabMembers = NSHashTable<NSWindow>.weakObjects()
  private final class Request {
    weak var origin: NSWindow?
    let restoration: MacWorkspaceTabState.Snapshot?
    let separateWindow: Bool

    init(
      origin: NSWindow?, restoration: MacWorkspaceTabState.Snapshot?, separateWindow: Bool = false
    ) {
      self.origin = origin
      self.restoration = restoration
      self.separateWindow = separateWindow
    }
  }
  private var requests: [UUID: Request] = [:]
  private var closed: [MacWorkspaceTabState.Snapshot] = []

  private override init() {
    super.init()
    NotificationCenter.default.addObserver(
      self, selector: #selector(willClose(_:)), name: NSWindow.willCloseNotification, object: nil)
  }

  private var activeWorkspace: NSWindow? {
    guard let window = NSApp.keyWindow, workspaces.object(forKey: window) != nil else { return nil }
    return window
  }

  func request(reopening: Bool) -> UUID? {
    let origin = activeWorkspace
    let restoration = reopening ? closed.popLast() : nil
    guard reopening ? restoration != nil : origin != nil else { return nil }
    let ticket = UUID()
    requests[ticket] = Request(origin: origin, restoration: restoration)
    return ticket
  }

  func newWindow() -> UUID {
    let ticket = UUID()
    requests[ticket] = Request(origin: nil, restoration: nil, separateWindow: true)
    return ticket
  }

  func tabbingMode(for ticket: UUID?) -> NSWindow.TabbingMode {
    guard let ticket, requests[ticket]?.separateWindow == true else { return .automatic }
    return .disallowed
  }

  func restoration(for ticket: UUID?) -> MacWorkspaceTabState.Snapshot? {
    ticket.flatMap { requests[$0]?.restoration }
  }

  func attach(_ window: NSWindow, ticket: UUID?, tab: MacWorkspaceTabState?) -> Bool {
    if let tab { workspaces.setObject(tab, forKey: window) }
    guard let ticket, let request = requests.removeValue(forKey: ticket), !request.separateWindow
    else {
      let group = window.tabGroup?.windows ?? []
      guard group.count > 1 else { return false }
      group.forEach { tabMembers.add($0) }
      return true
    }
    tabMembers.add(window)
    guard let origin = request.origin, origin !== window, origin.isVisible else { return false }
    tabMembers.add(origin)
    origin.tabbingMode = .automatic
    window.tabbingMode = .automatic
    window.tabbingIdentifier = origin.tabbingIdentifier
    origin.addTabbedWindow(window, ordered: .above)
    window.makeKeyAndOrderFront(nil)
    return true
  }

  @objc private func willClose(_ notification: Notification) {
    guard let window = notification.object as? NSWindow else { return }
    let state = workspaces.object(forKey: window)
    workspaces.removeObject(forKey: window)
    let wasTab = tabMembers.contains(window) || (window.tabGroup?.windows.count ?? 0) > 1
    tabMembers.remove(window)
    guard wasTab, let snapshot = state?.snapshot else { return }
    closed.append(snapshot)
    if closed.count > 20 { closed.removeFirst() }
  }

  func switchTab(forward: Bool) {
    guard let window = activeWorkspace, (window.tabGroup?.windows.count ?? 0) > 1 else {
      return
    }
    if forward { window.selectNextTab(nil) } else { window.selectPreviousTab(nil) }
  }
}

struct WorkspaceTabCommands: Commands {
  @Environment(\.openWindow) private var openWindow

  var body: some Commands {
    CommandGroup(replacing: .newItem) {
      Button("New Window") {
        openWindow(id: WorkspaceMenuBar.windowID, value: WorkspaceTabWindows.shared.newWindow())
      }
      .keyboardShortcut("n", modifiers: .command)
    }
    CommandMenu("Tabs") {
      Button("New Workspace Tab") {
        if let ticket = WorkspaceTabWindows.shared.request(reopening: false) {
          openWindow(id: WorkspaceMenuBar.windowID, value: ticket)
        } else {
          openWindow(id: WorkspaceMenuBar.windowID)
        }
      }
      .keyboardShortcut("t", modifiers: .command)
      Button("Reopen Closed Tab") {
        guard let ticket = WorkspaceTabWindows.shared.request(reopening: true) else { return }
        openWindow(id: WorkspaceMenuBar.windowID, value: ticket)
      }
      .keyboardShortcut("t", modifiers: [.command, .shift])
      Button("Select Previous Tab") { WorkspaceTabWindows.shared.switchTab(forward: false) }
        .keyboardShortcut("[", modifiers: [.command, .shift])
      Button("Select Next Tab") { WorkspaceTabWindows.shared.switchTab(forward: true) }
        .keyboardShortcut("]", modifiers: [.command, .shift])
    }
  }
}
