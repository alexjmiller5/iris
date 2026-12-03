#if os(macOS)
  import SwiftUI

  /// In-memory state shared between a workspace scene and its AppKit tab.
  @MainActor
  public final class MacWorkspaceTabState {
    enum Scope: Equatable {
      case sample
      case replica(NativeWorkspaceBinding)
      case file(NativeLinkIdentityStore.FileStamp)
    }

    public struct Snapshot: Equatable {
      let scope: Scope
      let destination: NativeDestination
      let history: NativeNavigationHistory
    }

    public private(set) var snapshot: Snapshot?
    private var restoration: Snapshot?

    public init(restoring: Snapshot?) { restoration = restoring }

    func update(_ snapshot: Snapshot?) { self.snapshot = snapshot }

    func takeRestoration() -> Snapshot? {
      defer { restoration = nil }
      return restoration
    }
  }

  private struct MacWorkspaceTabKey: EnvironmentKey {
    static let defaultValue: MacWorkspaceTabState? = nil
  }

  extension EnvironmentValues {
    var macWorkspaceTab: MacWorkspaceTabState? {
      get { self[MacWorkspaceTabKey.self] }
      set { self[MacWorkspaceTabKey.self] = newValue }
    }
  }

  extension View {
    public func workspaceTabState(_ state: MacWorkspaceTabState) -> some View {
      environment(\.macWorkspaceTab, state)
    }
  }
#endif
