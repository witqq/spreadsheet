// SPDX-License-Identifier: BUSL-1.1
import SwiftUI
import WitSpreadsheet

@main struct SpreadsheetExampleApp: App {
    var body: some Scene { WindowGroup { ExampleScreen() } }
}

@MainActor final class Document: ObservableObject {
    @Published var snapshot: SpreadsheetSnapshot
    @Published var status = "Loading"
    @Published var draft: SpreadsheetDraft?
    @Published var writes = 0
    var acceptWrites = true
    var lastPending: UUID?
    lazy var controller: SpreadsheetController = {
        let control = SpreadsheetController { [weak self] command, id in
            guard let self, self.acceptWrites else { throw CocoaError(.fileWriteNoPermission) }
            try self.apply(command, id: id)
        }
        control.onReady = { [weak self] in self?.status = "Ready" }
        control.onPending = { [weak self] _, id in self?.lastPending = id }
        control.onError = { [weak self] error in self?.status = error.localizedDescription }
        control.onDraftChange = { [weak self] in self?.draft = $0 }
        control.onConflict = { [weak self] _ in self?.status = "Changed on another device" }
        return control
    }()

    init() {
        let defaults = UserDefaults.standard
        if ProcessInfo.processInfo.arguments.contains("--fresh") { defaults.removeObject(forKey: "document") }
        snapshot = defaults.data(forKey: "document").flatMap { try? JSONDecoder().decode(SpreadsheetSnapshot.self, from: $0) } ??
            SpreadsheetSnapshot(columns: [.init(id: "price", title: "Price"), .init(id: "total", title: "Calculated total")],
                                rows: [.init(id: "part", cells: ["1500", "=A1*2"]), .init(id: "other", cells: ["25", "=A2*2"])])
    }

    private func apply(_ command: SpreadsheetCommand, id: UUID) throws {
        var next = snapshot
        switch command {
        case .setCells(let edits):
            for edit in edits {
                guard let r = next.rows.firstIndex(where: { $0.id == edit.rowId }),
                      let c = next.columns.firstIndex(where: { $0.id == edit.columnId }) else { throw CocoaError(.fileNoSuchFile) }
                next.rows[r].cells[c] = edit.value
            }
        case .setView(let view): next.view = view
        case .replaceTable(let sheet): next = sheet
        case .insertRow(let rowId, let position):
            guard let index = next.rows.firstIndex(where: { $0.id == rowId }) else { throw CocoaError(.fileNoSuchFile) }
            next.rows.insert(.init(id:id.uuidString, cells:Array(repeating:"",count:next.columns.count)), at:index + (position == .after ? 1 : 0))
        case .deleteRow(let rowId): next.rows.removeAll { $0.id == rowId }
        case .insertColumn(let columnId, let position):
            guard let index = next.columns.firstIndex(where: { $0.id == columnId }) else { throw CocoaError(.fileNoSuchFile) }
            let at = index + (position == .after ? 1 : 0)
            next.columns.insert(.init(id:id.uuidString, title:"Column"), at:at)
            for i in next.rows.indices { next.rows[i].cells.insert("", at:at) }
        case .deleteColumn(let columnId):
            guard let at = next.columns.firstIndex(where: { $0.id == columnId }) else { throw CocoaError(.fileNoSuchFile) }
            next.columns.remove(at:at)
            for i in next.rows.indices { next.rows[i].cells.remove(at:at) }
        }
        switch command {
        case .insertRow, .deleteRow, .insertColumn, .deleteColumn:
            try next.rebaseFormulaReferences(from:snapshot)
        default: break
        }
        UserDefaults.standard.set(try JSONEncoder().encode(next), forKey:"document")
        snapshot = next
        writes += 1
        status = "Saved"
    }
}

struct ExampleScreen: View {
    @StateObject private var doc = Document()
    @State private var expanded = false
    @State private var dark = false
    @State private var editOnTap = true
    @State private var exported: SpreadsheetWorkbookDocument?
    @State private var saveFile = false
    @State private var openFile = false
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(expanded ? "Parts spreadsheet" : "Parts estimate").font(.title2)
                Spacer()
                Button(expanded ? "Embed" : "Expand") { expanded.toggle() }
            }
            if !expanded { Text("Unit price and calculated total").foregroundStyle(.secondary) }
            SpreadsheetView(snapshot: doc.snapshot, controller: doc.controller, editable: true,
                presence:[.init(clientId:"buyer",name:"Buyer",color:"#476aac",rowId:"other",columnId:"total")],
                configuration:.init(appearance:dark ? .dark : .light,locale:.en,defaultColumnWidth:136,editOnTap:editOnTap))
                .frame(minHeight: 140, maxHeight: expanded ? .infinity : 192)
            HStack {
                Button("Edit price") { Task { try? await doc.controller.editCell(.init(rowId:"part",columnId:"price"), value:"") } }
                Button("Save cell") { Task { do { _ = try await doc.controller.commitEditing(); _ = try await doc.controller.flush() } catch { doc.status = error.localizedDescription } } }
                Button("Read draft") { Task { do { doc.status = try await doc.controller.flush()?.value ?? "No draft" } catch { doc.status = error.localizedDescription } } }
            }
            HStack {
                Button("Export") { Task { do { exported = SpreadsheetWorkbookDocument(data:try await doc.controller.exportExcel()); saveFile = true } catch { doc.status = error.localizedDescription } } }
                Button("Import") { openFile = true }
                Button(dark ? "Light" : "Dark") { dark.toggle() }
            }
            Text(doc.status).accessibilityIdentifier("status")
            Toggle("Tap to edit",isOn:$editOnTap)
            Text("Writes " + String(doc.writes)).accessibilityIdentifier("writes")
            Spacer(minLength: 0)
        }
        .padding()
        .preferredColorScheme(dark ? .dark : .light)
        .fileExporter(isPresented:$saveFile, document:exported, contentType:SpreadsheetWorkbookDocument.contentType, defaultFilename:"Parts.xlsx") { result in
            if case .failure(let error) = result { doc.status = error.localizedDescription }
        }
        .fileImporter(isPresented:$openFile, allowedContentTypes:[SpreadsheetWorkbookDocument.contentType]) { result in
            Task {
                do {
                    let url = try result.get()
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    try await doc.controller.importExcel(Data(contentsOf:url))
                    _ = try await doc.controller.flush()
                } catch { doc.status = error.localizedDescription }
            }
        }
    }
}
