// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "WitSpreadsheet",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "WitSpreadsheet", targets: ["WitSpreadsheet"])],
    targets: [
        .target(name: "WitSpreadsheetWebKit"),
        .target(name: "WitSpreadsheet", dependencies: ["WitSpreadsheetWebKit"], resources: [.process("Resources")])
    ]
)
