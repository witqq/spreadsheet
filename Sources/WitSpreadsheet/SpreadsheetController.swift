// SPDX-License-Identifier: BUSL-1.1
#if canImport(WebKit)
import Foundation
import WebKit
import WitSpreadsheetWebKit
import Combine

public enum SpreadsheetBridgeError: LocalizedError {
    case unavailable, untrustedDocument, invalidResponse
    public var errorDescription: String? {
        switch self {
        case .unavailable: return "The spreadsheet is not mounted."
        case .untrustedDocument: return "The spreadsheet requires a trusted local document."
        case .invalidResponse: return "Invalid spreadsheet bridge response."
        }
    }
}

private struct SessionState: Encodable {
    let snapshot: SpreadsheetSnapshot
    let editable: Bool
    let configuration: SpreadsheetConfiguration
    let presence: [SpreadsheetPresence]
}

@MainActor
public final class SpreadsheetController: NSObject, ObservableObject {
    public var onCommand: (SpreadsheetCommand, UUID) async throws -> Void
    public var onPending: ((SpreadsheetCommand, UUID) -> Void)?
    public var onDraftChange: ((SpreadsheetDraft?) -> Void)?
    public var onDetachedDraft: ((SpreadsheetDraft) -> Void)?
    public var onConflict: ((SpreadsheetDraft) -> Void)?
    public var onSelectionChange: ((SpreadsheetSelection?) -> Void)?
    public var onLink: ((String) -> Void)?
    public var onError: ((Error) -> Void)?
    public var onReady: (() -> Void)?

    private weak var webView: WKWebView?
    private var handler: MessageHandler?
    private var token = ""
    private var documentURL: URL?
    private var editable = false
    private var hasSelection = false
    private var projection: (id: UUID, task: Task<Void, Error>)?

    public init(onCommand: @escaping (SpreadsheetCommand, UUID) async throws -> Void) {
        self.onCommand = onCommand
        super.init()
    }

    private static let runtime: Result<String, Error> = Result {
        guard let url = Bundle.module.url(forResource: "spreadsheet", withExtension: "js")
        else { throw SpreadsheetBridgeError.unavailable }
        return try String(contentsOf: url, encoding: .utf8)
    }

    /// Call after the host's trusted file or about:blank document has loaded its slot.
    public func mount(in webView: WKWebView, slotID: String, snapshot: SpreadsheetSnapshot,
                      editable: Bool, configuration: SpreadsheetConfiguration = .init(),
                      presence: [SpreadsheetPresence] = []) async throws {
        if !token.isEmpty { await unmount() }
        let url = webView.url
        guard url == nil || url?.isFileURL == true || url?.absoluteString == "about:blank"
        else { throw SpreadsheetBridgeError.untrustedDocument }
        documentURL = Self.documentIdentity(url)
        self.webView = webView
        self.editable = editable
        let key = "witSpreadsheet" + UUID().uuidString.replacingOccurrences(of: "-", with: "")
        token = key
        let handler = MessageHandler(controller: self)
        self.handler = handler
        webView.configuration.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: key)
        do {
            let code = try Self.runtime.get()
            try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
                webView.evaluateJavaScript("if (!globalThis.WitSpreadsheetRuntime) { " + code + "\n globalThis.WitSpreadsheetRuntime = WitSpreadsheetRuntime; } true;") { _, error in
                    if let error { reply.resume(throwing: error) } else { reply.resume() }
                }
            }
            guard token == key else { throw SpreadsheetBridgeError.unavailable }
            let state = SessionState(snapshot: snapshot, editable: editable, configuration: configuration, presence: presence)
            _ = try await invoke("mount", ["slotID": slotID, "state": try Self.object(state)])
        } catch {
            if token == key { disconnect() }
            throw error
        }
    }

    public func update(snapshot: SpreadsheetSnapshot, editable: Bool,
                       configuration: SpreadsheetConfiguration = .init(), presence: [SpreadsheetPresence] = []) async throws {
        let session = token
        guard !session.isEmpty else { throw SpreadsheetBridgeError.unavailable }
        let state = SessionState(snapshot: snapshot, editable: editable, configuration: configuration, presence: presence)
        let encoded = try Self.object(state)
        let previous = projection?.task
        let id = UUID()
        let task = Task { @MainActor in
            if let previous { _ = await previous.result }
            guard token == session else { throw SpreadsheetBridgeError.unavailable }
            _ = try await invoke("update", ["state": encoded])
            guard token == session else { throw SpreadsheetBridgeError.unavailable }
            self.editable = editable
        }
        projection = (id,task)
        defer { if projection?.id == id { projection = nil } }
        try await task.value
    }

    public func selectCell(_ address: SpreadsheetAddress) async throws {
        _ = try await invoke("select", ["address": try Self.object(address)])
    }

    @discardableResult
    public func editCell(_ address: SpreadsheetAddress, value: String? = nil, originalValue: String? = nil) async throws -> Bool {
        var args: [String: Any] = ["address": try Self.object(address)]
        if let value { args["value"] = value }
        if let originalValue { args["originalValue"] = originalValue }
        return try await invoke("edit", args) as? Bool == true
    }

    /// Captures the open input and waits for submitted commands. Leaves the editor open.
    public func flush() async throws -> SpreadsheetDraft? {
        try await Self.decodeOptional(SpreadsheetDraft.self, invoke("flush"))
    }

    @discardableResult
    public func commitEditing(force: Bool = false) async throws -> Bool {
        try await invoke("commit", ["force": force]) as? Bool == true
    }

    @discardableResult
    public func retryCommand(_ id: UUID) async throws -> Bool {
        try await invoke("retry", ["id": id.uuidString.lowercased()]) as? Bool == true
    }

    @discardableResult
    public func discardCommand(_ id: UUID) async throws -> Bool {
        try await invoke("discard", ["id": id.uuidString.lowercased()]) as? Bool == true
    }

    public func exportExcel() async throws -> Data {
        guard let encoded = try await invoke("export") as? String, let data = Data(base64Encoded: encoded)
        else { throw SpreadsheetBridgeError.invalidResponse }
        return data
    }

    public func importExcel(_ data: Data) async throws {
        _ = try await invoke("import", ["base64": data.base64EncodedString()])
    }

    /// Flush before removing a document when the caller must await durable acknowledgement.
    public func unmount() async {
        guard !token.isEmpty else { return }
        let view = webView
        let key = token
        disconnect()
        guard let view else { return }
        _ = try? await Self.call(view, token: key, action: "destroy", arguments: [:])
    }

    /// Releases the session only if it still belongs to the view being removed.
    public func unmount(from view: WKWebView) async {
        guard webView === view else { return }
        await unmount()
    }

    private func disconnect() {
        projection = nil
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: token, contentWorld: .page)
        token = ""
        handler = nil
        webView = nil
        editable = false
        // The channel is already closed, so its final JS callback cannot
        // cross it. End only this session's selection before awaiting cleanup.
        if hasSelection {
            hasSelection = false
            onSelectionChange?(nil)
        }
    }

    private func invoke(_ action: String, _ arguments: [String: Any] = [:]) async throws -> Any? {
        guard let view = webView, Self.documentIdentity(view.url) == documentURL, !token.isEmpty else { throw SpreadsheetBridgeError.unavailable }
        return try await Self.call(view, token: token, action: action, arguments: arguments)
    }

    private static func call(_ view: WKWebView, token: String, action: String, arguments: [String: Any]) async throws -> Any? {
        try await withCheckedThrowingContinuation { reply in
            WITInvokeSpreadsheet(view, ["token": token, "action": action, "args": arguments]) { value, error in
                if let error { reply.resume(throwing: error) } else { reply.resume(returning: value) }
            }
        }
    }

    private static func object<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    private static func documentIdentity(_ url: URL?) -> URL? {
        guard let url, var components = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return nil }
        components.fragment = nil
        return components.url
    }
    private static func decode<T: Decodable>(_ type: T.Type, _ object: Any) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed]))
    }
    private static func decodeOptional<T: Decodable>(_ type: T.Type, _ object: Any?) throws -> T? {
        guard let object, !(object is NSNull) else { return nil }
        return try decode(type, object)
    }

    private struct Delivery: Decodable { let command: SpreadsheetCommand; let id: UUID }

    fileprivate func receive(_ message: WKScriptMessage) async throws {
        guard let view = webView, message.webView === view, message.frameInfo.isMainFrame,
              Self.documentIdentity(view.url) == documentURL, message.name == token, let packet = message.body as? [String: Any],
              let event = packet["event"] as? String, let body = packet["body"] else { throw SpreadsheetBridgeError.unavailable }
        switch event {
        case "onPending", "command":
            let delivery = try Self.decode(Delivery.self, body)
            if event == "onPending" { onPending?(delivery.command, delivery.id) }
            else {
                // A concurrent role change is authoritative only after its complete projection settles.
                while let pending = projection {
                    _ = await pending.task.result
                    if projection?.id == pending.id { break }
                }
                guard message.name == token, Self.documentIdentity(view.url) == documentURL, editable
                else { throw SpreadsheetBridgeError.unavailable }
                try await onCommand(delivery.command, delivery.id)
            }
        case "onDraftChange", "onDraftOpen": onDraftChange?(try Self.decode(SpreadsheetDraft.self, body))
        case "onDraftClose", "onDraftCancel": onDraftChange?(nil)
        case "onDetachedDraft":
            let draft = try Self.decode(SpreadsheetDraft.self, body)
            onDraftChange?(draft)
            onDetachedDraft?(draft)
        case "onSelectionChange":
            let selection = try Self.decodeOptional(SpreadsheetSelection.self, body)
            hasSelection = selection != nil
            onSelectionChange?(selection)
        case "conflict": onConflict?(try Self.decode(SpreadsheetDraft.self, body))
        case "onLink": if let url = body as? String { onLink?(url) }
        case "ready": onReady?()
        case "onCommandError":
            let message = (body as? [String: Any])?["message"] as? String ?? "Spreadsheet command failed"
            onError?(NSError(domain: "WitSpreadsheet", code: 1, userInfo: [NSLocalizedDescriptionKey: message]))
        default: throw SpreadsheetBridgeError.invalidResponse
        }
    }
}

@MainActor private final class MessageHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var controller: SpreadsheetController?
    init(controller: SpreadsheetController) { self.controller = controller }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        Task { @MainActor in
            do {
                guard let controller else { throw SpreadsheetBridgeError.unavailable }
                try await controller.receive(message)
                replyHandler(true, nil)
            } catch { replyHandler(nil, error.localizedDescription) }
        }
    }
}
#endif
