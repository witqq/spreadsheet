// SPDX-License-Identifier: BUSL-1.1
#if canImport(UIKit) && canImport(SwiftUI)
import SwiftUI
import WebKit
import UniformTypeIdentifiers

/// A self-contained spreadsheet backed by the package's offline runtime.
@MainActor public struct SpreadsheetView: UIViewRepresentable {
    public var snapshot: SpreadsheetSnapshot
    public let controller: SpreadsheetController
    public var editable: Bool
    public var presence: [SpreadsheetPresence]
    public var configuration: SpreadsheetConfiguration

    public init(snapshot: SpreadsheetSnapshot, controller: SpreadsheetController, editable: Bool,
                presence: [SpreadsheetPresence] = [], configuration: SpreadsheetConfiguration = .init()) {
        self.snapshot = snapshot
        self.controller = controller
        self.editable = editable
        self.presence = presence
        self.configuration = configuration
    }

    public func makeCoordinator() -> Coordinator { Coordinator(self) }

    public func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.scrollView.isScrollEnabled = false
        view.navigationDelegate = context.coordinator
        if let page = Bundle.module.url(forResource: "sheet", withExtension: "html") {
            view.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
        }
        return view
    }

    public func updateUIView(_ uiView: WKWebView, context: Context) { context.coordinator.show(self, in: uiView) }

    public static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.stop(uiView)
        uiView.navigationDelegate = nil
    }

    @MainActor public final class Coordinator: NSObject, WKNavigationDelegate {
        private var latest: SpreadsheetView
        private var revision = 0
        private var loaded = false
        private var mounted: SpreadsheetController?
        private var job: Task<Void, Never>?
        fileprivate init(_ value: SpreadsheetView) { latest = value }

        fileprivate func show(_ value: SpreadsheetView, in view: WKWebView) {
            latest = value
            revision += 1
            guard loaded, job == nil else { return }
            job = Task { @MainActor [weak self, weak view] in
                guard let self, let view else { return }
                defer { self.job = nil }
                while !Task.isCancelled {
                    let version = self.revision
                    let current = self.latest
                    do {
                        if self.mounted !== current.controller {
                            if let previous = self.mounted { await previous.unmount(from: view) }
                            self.mounted = nil
                            try await current.controller.mount(in: view, slotID: "spreadsheet", snapshot: current.snapshot,
                                                               editable: current.editable, configuration: current.configuration,
                                                               presence: current.presence)
                            if Task.isCancelled || !self.loaded || self.latest.controller !== current.controller {
                                await current.controller.unmount(from: view)
                            } else {
                                self.mounted = current.controller
                            }
                        } else {
                            try await current.controller.update(snapshot: current.snapshot, editable: current.editable,
                                                                configuration: current.configuration, presence: current.presence)
                        }
                    } catch {
                        if !Task.isCancelled { current.controller.onError?(error) }
                    }
                    if self.revision == version { break }
                }
            }
        }

        public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            show(latest, in: webView)
        }

        public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let resource = Bundle.module.url(forResource: "sheet", withExtension: "html")
            decisionHandler(navigationAction.request.url == resource ? .allow : .cancel)
        }

        fileprivate func stop(_ view: WKWebView) {
            loaded = false
            job?.cancel()
            if let mounted { Task { await mounted.unmount(from: view) } }
        }
    }
}

public struct SpreadsheetWorkbookDocument: FileDocument {
    public static let contentType = UTType(filenameExtension: "xlsx") ?? .data
    public static var readableContentTypes: [UTType] { [contentType] }
    public var data: Data
    public init(data: Data) { self.data = data }
    public init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        data = bytes
    }
    public func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
#endif
