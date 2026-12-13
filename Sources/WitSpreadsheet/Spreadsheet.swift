// SPDX-License-Identifier: BUSL-1.1
import Foundation

public struct SpreadsheetColumn: Codable, Equatable, Sendable {
    public var id: String
    public var title: String

    public init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

public struct SpreadsheetRow: Codable, Equatable, Sendable {
    public var id: String
    public var cells: [String]

    public init(id: String, cells: [String]) {
        self.id = id
        self.cells = cells
    }
}

public struct SpreadsheetAddress: Codable, Equatable, Sendable {
    public var rowId: String
    public var columnId: String

    public init(rowId: String, columnId: String) {
        self.rowId = rowId
        self.columnId = columnId
    }
}

public struct SpreadsheetRange: Codable, Equatable, Sendable {
    public var rowIds: [String]
    public var columnIds: [String]

    public init(rowIds: [String], columnIds: [String]) {
        self.rowIds = rowIds
        self.columnIds = columnIds
    }
}

public struct SpreadsheetSelection: Codable, Equatable, Sendable {
    public var rowId: String
    public var columnId: String
    public var endRowId: String?
    public var endColumnId: String?

    public var ranges: [SpreadsheetRange]?

    public init(rowId: String, columnId: String, endRowId: String? = nil, endColumnId: String? = nil, ranges: [SpreadsheetRange]? = nil) {
        self.ranges = ranges
        self.rowId = rowId
        self.columnId = columnId
        self.endRowId = endRowId
        self.endColumnId = endColumnId
    }
}

public struct SpreadsheetPresence: Codable, Equatable, Sendable {
    public var clientId: String
    public var name: String
    public var color: String
    public var rowId: String
    public var columnId: String
    public var endRowId: String?
    public var endColumnId: String?

    public var ranges: [SpreadsheetRange]?

    public init(clientId: String, name: String, color: String, rowId: String, columnId: String, endRowId: String? = nil, endColumnId: String? = nil, ranges: [SpreadsheetRange]? = nil) {
        self.ranges = ranges
        self.clientId = clientId
        self.name = name
        self.color = color
        self.rowId = rowId
        self.columnId = columnId
        self.endRowId = endRowId
        self.endColumnId = endColumnId
    }
}

public struct SpreadsheetDraft: Codable, Equatable, Sendable {
    public var rowId: String
    public var columnId: String
    public var originalValue: String
    public var value: String

    public init(rowId: String, columnId: String, originalValue: String, value: String) {
        self.rowId = rowId
        self.columnId = columnId
        self.originalValue = originalValue
        self.value = value
    }
}

public struct SpreadsheetEdit: Codable, Equatable, Sendable {
    public var rowId: String
    public var columnId: String
    public var value: String

    public init(rowId: String, columnId: String, value: String) {
        self.rowId = rowId
        self.columnId = columnId
        self.value = value
    }
}

public struct SpreadsheetSnapshot: Codable, Equatable, Sendable {
    public var columns: [SpreadsheetColumn]
    public var rows: [SpreadsheetRow]
    public var view: SpreadsheetViewSettings?
    public var calculation: [String: SpreadsheetValue]?

    public init(columns: [SpreadsheetColumn], rows: [SpreadsheetRow], view: SpreadsheetViewSettings? = nil, calculation: [String: SpreadsheetValue]? = nil) {
        self.columns = columns
        self.rows = rows
        self.view = view
        self.calculation = calculation
    }
}

public struct SpreadsheetConfiguration: Codable, Equatable, Sendable {
    public enum Appearance: String, Codable, Sendable { case light, dark }
    public enum Locale: String, Codable, Sendable { case en, ru }
    public var appearance: Appearance
    public var locale: Locale
    public var defaultColumnWidth: Double?
    public var editOnTap: Bool

    public init(appearance: Appearance = .light, locale: Locale = .en, defaultColumnWidth: Double? = nil, editOnTap: Bool = true) {
        self.appearance = appearance
        self.locale = locale
        self.defaultColumnWidth = defaultColumnWidth
        self.editOnTap = editOnTap
    }
}
