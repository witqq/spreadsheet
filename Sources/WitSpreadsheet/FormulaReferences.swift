// SPDX-License-Identifier: BUSL-1.1
import Foundation
import JavaScriptCore

private enum ReferenceRuntime {
    static let source: Result<String, Error> = Result {
        guard let url = Bundle.module.url(forResource: "references", withExtension: "js") else {
            throw CocoaError(.fileNoSuchFile)
        }
        return try String(contentsOf: url, encoding: .utf8)
    }

    struct Layout: Encodable {
        let rows: [SpreadsheetRow]
        let columns: [SpreadsheetColumn]
        let calculation: [String: SpreadsheetValue]?
        init(_ snapshot: SpreadsheetSnapshot) {
            rows = snapshot.rows
            columns = snapshot.columns
            calculation = snapshot.calculation?.filter { $0.key == "limits" }
        }
        func object() throws -> Any {
            try JSONSerialization.jsonObject(with: JSONEncoder().encode(self))
        }
    }

    struct Edit: Decodable { let row: Int; let column: Int; let value: String }
}

extension SpreadsheetSnapshot {
    /// Preserve the targets of existing A1 operands when inserting, removing or reordering rows or columns.
    /// Call after changing the layout and before persisting the new snapshot.
    public mutating func rebaseFormulaReferences(from previous: SpreadsheetSnapshot) throws {
        guard let context = JSContext() else { throw CocoaError(.coderInvalidValue) }
        context.evaluateScript(try ReferenceRuntime.source.get())
        let runtime = context.objectForKeyedSubscript("WitSpreadsheetReferences")
        let result = runtime?.invokeMethod("rebaseFormulaReferences",
            withArguments: [try ReferenceRuntime.Layout(previous).object(), try ReferenceRuntime.Layout(self).object()])
        if let exception = context.exception {
            throw NSError(domain: "WitSpreadsheet.FormulaReferences", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: exception.toString() ?? "Invalid spreadsheet layout"])
        }
        guard let changes = result?.toArray() else { throw CocoaError(.coderInvalidValue) }
        let bytes = try JSONSerialization.data(withJSONObject: changes)
        let edits = try JSONDecoder().decode([ReferenceRuntime.Edit].self, from: bytes)
        for edit in edits { rows[edit.row].cells[edit.column] = edit.value }
    }
}
