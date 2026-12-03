import SwiftUI
import WebKit

#if os(macOS)
  import CryptoKit
#endif

@MainActor struct MarkdownWebView {
  static let resourceURL = Bundle.module.url(forResource: "editor", withExtension: "html")
  let session: MarkdownEditorSession
  func makeCoordinator() -> Coordinator { Coordinator(session: session) }

  @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    let session: MarkdownEditorSession
    private weak var view: WKWebView?
    private var lastSent: MarkdownDocument?
    private var fileTasks: [String: Task<Void, Never>] = [:]

    init(session: MarkdownEditorSession) { self.session = session }

    func makeView() -> WKWebView {
      session.ready = false
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      config.userContentController.add(self, name: "editor")
      let view = WKWebView(frame: .zero, configuration: config)
      #if os(macOS)
        // The Mac has no Dynamic Type for this content; pinch zoom enlarges the text.
        view.allowsMagnification = true
      #endif
      self.view = view
      view.navigationDelegate = self
      session.snapshot = { [weak self] lock in
        guard let self else {
          throw WorkspaceError(message: "The editor is unavailable.", violations: [])
        }
        return try await self.snapshot(lock: lock)
      }
      session.resumeEditing = { [weak self] in
        self?.lastSent = nil
        self?.render()
      }
      if let url = MarkdownWebView.resourceURL,
        let html = try? String(contentsOf: url, encoding: .utf8)
      {
        #if os(macOS)
          view.loadHTMLString(Self.macDocumentHTML(html), baseURL: nil)
        #else
          view.loadHTMLString(html, baseURL: nil)
        #endif
      } else {
        session.fail("The editor could not load. Your Markdown source is available below.")
      }
      return view
    }

    #if os(macOS)
      private static let macDocumentStyle = """
        :root {
          --mac-paper: #faf9ff;
          --mac-muted-surface: #eeecf6;
          --mac-ink: #241f31;
          --mac-muted: #5f566c;
          --mac-rule: #d8d2e4;
          --mac-accent: #5640a4;
        }
        @media (prefers-color-scheme: dark) {
          :root {
            --mac-paper: #171621;
            --mac-muted-surface: #252237;
            --mac-ink: #f3eefc;
            --mac-muted: #bdb3cd;
            --mac-rule: #3d3751;
            --mac-accent: #b4a1fb;
          }
        }
        body:has(.native-editor) {
          background: var(--mac-paper);
          color: var(--mac-ink);
        }
        .native-editor {
          --color-paper: var(--mac-paper);
          --color-bone: var(--mac-muted-surface);
          --color-ink: var(--mac-ink);
          --color-muted: var(--mac-muted);
          --color-rule: var(--mac-rule);
          --color-accent: var(--mac-accent);
          font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        }
        .native-editor .markdown-editor {
          background: transparent;
          border: 0;
        }
        .native-editor .rich-document .ProseMirror {
          font-size: 16px;
          line-height: 1.65;
          min-height: max(16rem, 100vh);
          padding: 1.25rem 3.5rem 2rem 1.25rem;
        }
        .native-editor .rich-document .ProseMirror:focus-visible {
          box-shadow: inset 0 0 0 1px var(--color-accent);
        }
        """

      private static func macDocumentHTML(_ resource: String) -> String {
        guard let styleDirective = resource.range(of: "style-src ") else { return resource }
        let hash = Data(SHA256.hash(data: Data(macDocumentStyle.utf8))).base64EncodedString()
        var html = resource
        html.insert(contentsOf: "'sha256-\(hash)' ", at: styleDirective.upperBound)
        guard let head = html.range(of: "</head>") else { return resource }
        html.insert(
          contentsOf: "<style id=\"mac-editor-style\">\(macDocumentStyle)</style>",
          at: head.lowerBound)
        return html
      }
    #endif

    func render() {
      guard session.ready, let view, lastSent != session.document else { return }
      let document = session.document
      if let lastSent, lastSent.id != document.id {
        for task in fileTasks.values { task.cancel() }
        fileTasks.removeAll()
      }
      guard let data = try? JSONEncoder().encode(document),
        let payload = try? JSONSerialization.jsonObject(with: data)
      else { return }
      lastSent = document
      view.callAsyncJavaScript(
        "window.irisEditor.setDocument(document)", arguments: ["document": payload], in: nil,
        in: .page
      ) { [weak self] result in
        guard let self, self.session.document.id == document.id else { return }
        if case .failure = result {
          self.session.fail(
            "The editor is unavailable. Your last received source is available below.")
        }
      }
    }

    func snapshot(lock: Bool = false) async throws -> MarkdownDocument {
      guard session.ready, let view else {
        throw WorkspaceError(
          message: "The editor is unavailable. Your draft has been kept.", violations: [])
      }
      let json: String = try await withCheckedThrowingContinuation { continuation in
        view.callAsyncJavaScript(
          """
          const document = window.irisEditor.getDocument();
          if (lock) window.irisEditor.setDocument({...document, readOnly: true});
          return JSON.stringify(document);
          """, arguments: ["lock": lock], in: nil, in: .page
        ) { result in
          switch result {
          case .success(let value):
            if let json = value as? String {
              continuation.resume(returning: json)
            } else {
              continuation.resume(
                throwing: WorkspaceError(
                  message: "The editor returned an invalid document.", violations: []))
            }
          case .failure(let error): continuation.resume(throwing: error)
          }
        }
      }
      return try JSONDecoder().decode(MarkdownDocument.self, from: Data(json.utf8))
    }

    func userContentController(
      _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
    ) {
      guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any] else { return }
      if body["type"] as? String == "ready" {
        session.markReady()
        lastSent = nil
        render()
      } else if ["file", "openFile", "openLink", "core"].contains(body["type"] as? String ?? "") {
        receiveFileRequest(body)
      } else if session.receive(body) {
        // Do not echo a keystroke back through setDocument and reset the selection.
        if lastSent?.id == session.document.id { lastSent = session.document }
      }
    }

    private func receiveFileRequest(_ body: [String: Any]) {
      guard session.ready, let id = body["id"] as? String, id == session.document.id,
        let request = body["request"] as? String, request.hasPrefix(id + ":"),
        UInt(request.dropFirst(id.count + 1)) != nil,
        fileTasks[request] == nil, let value = body["value"] as? String,
        let type = body["type"] as? String
      else { return }
      fileTasks[request] = Task { [weak self] in
        guard let self else { return }
        defer { self.fileTasks[request] = nil }
        var reply: [String: Any] = ["id": id, "request": request]
        do {
          if type == "file" {
            guard let resolve = session.resolveFile else {
              throw WorkspaceError(
                message: "Connect to your hub to view this image.", violations: [])
            }
            let file = try await resolve(value)
            defer { file.dispose() }
            reply["base64"] = try await file.imagePreview().base64EncodedString()
            reply["contentType"] = "image/png"
          } else if type == "openFile" {
            guard let open = session.openFile else {
              throw WorkspaceError(
                message: "Connect to your hub to open this file.", violations: [])
            }
            try await open(value)
          } else if type == "core" {
            guard let request = session.coreRequest,
              let call = try JSONSerialization.jsonObject(with: Data(value.utf8)) as? [String: Any],
              let method = call["op"] as? String
            else {
              throw WorkspaceError(message: "Links are unavailable in this editor.", violations: [])
            }
            let arguments = try JSONSerialization.data(
              withJSONObject: call["args"] ?? [String: Any](), options: .fragmentsAllowed)
            let result = try await request(method, String(decoding: arguments, as: UTF8.self))
            reply["result"] = try JSONSerialization.jsonObject(
              with: JSONEncoder().encode(result), options: .fragmentsAllowed)
          } else {
            reply["opened"] = try await session.openLink?(value) ?? false
          }
          try Task.checkCancellation()
        } catch { reply["error"] = error.localizedDescription }
        guard !Task.isCancelled, session.ready, session.document.id == id, let view else { return }
        _ = try? await view.callAsyncJavaScript(
          "window.irisEditor.receiveFile(reply)", arguments: ["reply": reply], in: nil,
          contentWorld: .page)
      }
    }

    static func allowsNavigation(_ url: URL?) -> Bool { url?.absoluteString == "about:blank" }
    func webView(
      _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
      decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
      if navigationAction.navigationType == .linkActivated,
        let url = navigationAction.request.url,
        ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
        url.user == nil, url.password == nil
      {
        session.openExternal?(url)
      }
      decisionHandler(Self.allowsNavigation(navigationAction.request.url) ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
      session.fail("The editor is unavailable. Your last received source is available below.")
    }
    func webView(
      _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
      withError error: Error
    ) {
      session.fail("The editor could not load. Your Markdown source is available below.")
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      session.fail("The editor stopped. Your last received source is available below.")
    }
    func stop(_ view: WKWebView) {
      for task in fileTasks.values { task.cancel() }
      fileTasks.removeAll()
      view.configuration.userContentController.removeScriptMessageHandler(forName: "editor")
      view.navigationDelegate = nil
      view.stopLoading()
      session.invalidate()
    }
  }
}

#if os(macOS)
  extension MarkdownWebView: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView { context.coordinator.makeView() }
    func updateNSView(_ view: WKWebView, context: Context) { context.coordinator.render() }
    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
      coordinator.stop(view)
    }
  }
#else
  extension MarkdownWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { context.coordinator.makeView() }
    func updateUIView(_ view: WKWebView, context: Context) { context.coordinator.render() }
    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
      coordinator.stop(view)
    }
  }
#endif
