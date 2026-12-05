// SPDX-License-Identifier: BUSL-1.1
import XCTest

final class SpreadsheetTests: XCTestCase {
    private func capture(_ name: String) {
        let artifact = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        artifact.name = name
        artifact.lifetime = .keepAlways
        add(artifact)
    }
    func testEmbeddedAndExpandedOfflineDocument() {
        let app = XCUIApplication()
        app.launchArguments = ["--fresh"]
        app.launch()
        let status = app.staticTexts["status"]
        XCTAssertTrue(app.staticTexts["Ready"].waitForExistence(timeout: 12), app.debugDescription)
        capture("embedded-light")
        app.buttons["Edit price"].tap()
        let editor = app.webViews.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 6), app.debugDescription)
        editor.tap()
        editor.typeText("004")
        capture("editing-keyboard")
        editor.typeText("\n")
        XCTAssertTrue(app.staticTexts["Saved"].waitForExistence(timeout: 6), status.label)
        XCTAssertEqual(app.staticTexts["writes"].label, "Writes 1")
        app.buttons["Expand"].tap()
        app.buttons["Dark"].tap()
        capture("standalone-dark")
        app.buttons["Export"].tap()
        let destination = app.navigationBars.buttons.matching(NSPredicate(format:"label IN %@",["Move","Save","Переместить","Сохранить"])).firstMatch
        XCTAssertTrue(destination.waitForExistence(timeout: 8), app.debugDescription)
        capture("system-export")
        destination.tap()
        app.terminate()
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(app.staticTexts["Ready"].waitForExistence(timeout: 12))
        XCTAssertEqual(app.staticTexts["writes"].label, "Writes 0")
        capture("reopened")
    }
}
