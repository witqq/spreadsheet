// SPDX-License-Identifier: BUSL-1.1
import XCTest

final class SpreadsheetTests: XCTestCase {
    func testContextMenuWritesOneStructuralCommand() {
        let app = XCUIApplication()
        app.launchArguments = ["--fresh"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Ready"].waitForExistence(timeout:12))
        let grid = app.webViews.firstMatch
        let row = grid.coordinate(withNormalizedOffset:CGVector(dx:0,dy:0)).withOffset(CGVector(dx:22,dy:47))
        row.press(forDuration:0.8)
        let insert = app.staticTexts["Insert Row Above"]
        XCTAssertTrue(insert.waitForExistence(timeout:4),app.debugDescription)
        capture("row-context-menu")
        insert.tap()
        XCTAssertTrue(app.staticTexts["Writes 1"].waitForExistence(timeout:5))
        capture("after-row-insertion")
        let tapMode = app.switches["Tap to edit"]
        XCTAssertFalse(grid.textViews.firstMatch.exists)
        tapMode.coordinate(withNormalizedOffset:CGVector(dx:0.94,dy:0.5)).tap()
        XCTAssertEqual(tapMode.value as? String,"0")
        let cell = grid.coordinate(withNormalizedOffset:CGVector(dx:0,dy:0)).withOffset(CGVector(dx:85,dy:75))
        cell.tap()
        XCTAssertFalse(grid.textViews.firstMatch.exists)
        tapMode.coordinate(withNormalizedOffset:CGVector(dx:0.94,dy:0.5)).tap()
        XCTAssertEqual(tapMode.value as? String,"1")
        cell.tap()
        XCTAssertTrue(grid.textViews.firstMatch.waitForExistence(timeout:4))
        XCTAssertEqual(grid.textViews.firstMatch.value as? String,"1500")
    }

    func testEmbeddedColumnMenuScrollsToTheLastCommand() {
        let app = XCUIApplication()
        app.launchArguments = ["--fresh"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Ready"].waitForExistence(timeout: 12))
        let grid = app.webViews.firstMatch
        let origin = grid.coordinate(withNormalizedOffset: .zero)
        origin.withOffset(CGVector(dx: 85, dy: 16)).press(forDuration: 0.8)
        XCTAssertTrue(app.staticTexts["Filter column"].waitForExistence(timeout: 5), app.debugDescription)
        let delete = app.staticTexts["Delete Column"]
        origin.withOffset(CGVector(dx: 150, dy: grid.frame.height - 20))
            .press(forDuration: 0.1, thenDragTo: origin.withOffset(CGVector(dx: 150, dy: 16)))
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            delete.isHittable && grid.frame.contains(delete.frame)
        }, object: nil)], timeout: 5), .completed, app.debugDescription)
        capture("compact-column-menu")
        delete.tap()
        XCTAssertTrue(app.staticTexts["Writes 1"].waitForExistence(timeout: 5), app.debugDescription)
        origin.withOffset(CGVector(dx: 85, dy: 47)).tap()
        let editor = grid.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue((editor.value as? String)?.contains("#REF!") == true, String(describing: editor.value))
    }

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
