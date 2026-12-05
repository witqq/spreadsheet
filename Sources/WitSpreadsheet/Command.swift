// SPDX-License-Identifier: BUSL-1.1
import Foundation

public enum SpreadsheetCommand: Codable, Equatable, Sendable {
    public enum Position: String, Codable, Sendable { case before, after }
    case setCells([SpreadsheetEdit])
    case insertRow(rowId: String, position: Position)
    case deleteRow(rowId: String)
    case insertColumn(columnId: String, position: Position)
    case deleteColumn(columnId: String)
    case setView(SpreadsheetViewSettings)
    case replaceTable(SpreadsheetSnapshot)

    private enum Keys: String, CodingKey { case type, edits, rowId, columnId, position, view, snapshot }
    private enum Kind: String, Codable { case setCells, insertRow, deleteRow, insertColumn, deleteColumn, setView, replaceTable }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let kind = try c.decode(Kind.self, forKey: .type)
        switch kind {
        case .setCells: self = .setCells(try c.decode([SpreadsheetEdit].self, forKey: .edits))
        case .insertRow: self = .insertRow(rowId: try c.decode(String.self, forKey: .rowId), position: try c.decode(Position.self, forKey: .position))
        case .deleteRow: self = .deleteRow(rowId: try c.decode(String.self, forKey: .rowId))
        case .insertColumn: self = .insertColumn(columnId: try c.decode(String.self, forKey: .columnId), position: try c.decode(Position.self, forKey: .position))
        case .deleteColumn: self = .deleteColumn(columnId: try c.decode(String.self, forKey: .columnId))
        case .setView: self = .setView(try c.decode(SpreadsheetViewSettings.self, forKey: .view))
        case .replaceTable: self = .replaceTable(try c.decode(SpreadsheetSnapshot.self, forKey: .snapshot))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        let kind: Kind
        switch self {
        case .setCells(let edits):
            kind = .setCells
            try c.encode(edits, forKey: .edits)
        case .insertRow(let id, let position):
            kind = .insertRow
            try c.encode(id, forKey: .rowId)
            try c.encode(position, forKey: .position)
        case .deleteRow(let id):
            kind = .deleteRow
            try c.encode(id, forKey: .rowId)
        case .insertColumn(let id, let position):
            kind = .insertColumn
            try c.encode(id, forKey: .columnId)
            try c.encode(position, forKey: .position)
        case .deleteColumn(let id):
            kind = .deleteColumn
            try c.encode(id, forKey: .columnId)
        case .setView(let view):
            kind = .setView
            try c.encode(view, forKey: .view)
        case .replaceTable(let snapshot):
            kind = .replaceTable
            try c.encode(snapshot, forKey: .snapshot)
        }
        try c.encode(kind, forKey: .type)
    }
}
