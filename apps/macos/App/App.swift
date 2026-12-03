import IrisKit
import SwiftUI

@main
struct IrisApp: App {
  @NSApplicationDelegateAdaptor(IrisPushAppDelegate.self) private var pushDelegate
  #if DEBUG
    private let testProfile: NativeUITestProfile? = {
      do {
        return try NativeUITestProfile.configured(environment: ProcessInfo.processInfo.environment)
      } catch {
        preconditionFailure("Invalid synthetic profile: \(error)")
      }
    }()
  #endif

  private var scenePreferences: UserDefaults {
    #if DEBUG
      if let testProfile { return testProfile.preferences }
    #endif
    return .standard
  }

  private var demo: Bool {
    ProcessInfo.processInfo.arguments.contains("--demo")
      || (ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        && !ProcessInfo.processInfo.arguments.contains("--normal-startup"))
  }

  private var sampleAppearance: ColorScheme? {
    #if DEBUG
      if demo, ProcessInfo.processInfo.environment["IRIS_TEST_APPEARANCE"] == "dark" {
        return .dark
      }
    #endif
    return nil
  }

  var body: some Scene {
    WindowGroup(id: WorkspaceMenuBar.windowID, for: UUID.self) { ticket in
      Group {
        #if DEBUG
          if let testProfile {
            testProfile.workspace(demo: demo)
          } else {
            WorkspaceView(demo: demo)
          }
        #else
          WorkspaceView(demo: demo)
        #endif
      }
      .preferredColorScheme(sampleAppearance)
      .modifier(WorkspaceWindowChrome(ticket: ticket.wrappedValue))
    }
    .defaultSize(width: 1000, height: 720)
    .windowToolbarStyle(.unifiedCompact)
    .commands {
      WorkspaceCommands()
      WorkspaceTabCommands()
    }
    .defaultAppStorage(scenePreferences)
    IrisMenuBar().defaultAppStorage(scenePreferences)
  }
}

private struct WorkspaceWindowChrome: ViewModifier {
  let ticket: UUID?
  @State private var tab: MacWorkspaceTabState

  init(ticket: UUID?) {
    self.ticket = ticket
    _tab = State(
      initialValue: MacWorkspaceTabState(
        restoring: WorkspaceTabWindows.shared.restoration(for: ticket)))
  }

  func body(content: Content) -> some View {
    content.workspaceTabState(tab)
      .frame(minWidth: 760, minHeight: 560)
      .background(InitialWorkspaceFrame(tabTicket: ticket, tab: tab).frame(width: 0, height: 0))
  }
}

private struct InitialWorkspaceFrame: NSViewRepresentable {
  let tabTicket: UUID?
  let tab: MacWorkspaceTabState

  func makeNSView(context: Context) -> WorkspaceFrameView {
    let view = WorkspaceFrameView()
    view.tabTicket = tabTicket
    view.tab = tab
    return view
  }

  func updateNSView(_ view: WorkspaceFrameView, context: Context) {}
}

private final class WorkspaceFrameView: NSView {
  var tabTicket: UUID?
  var tab: MacWorkspaceTabState?
  private weak var placedWindow: NSWindow?

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    guard let window, placedWindow !== window else { return }
    placedWindow = window
    window.tabbingMode = WorkspaceTabWindows.shared.tabbingMode(for: tabTicket)
    DispatchQueue.main.async { [weak self, weak window] in
      guard let self, let window, self.window === window else { return }
      if WorkspaceTabWindows.shared.attach(window, ticket: tabTicket, tab: tab) { return }
      guard !window.styleMask.contains(.fullScreen),
        let usable = (window.screen ?? NSScreen.main)?.visibleFrame
      else { return }
      window.setFrame(usable, display: true)
    }
  }
}
