// SPDX-License-Identifier: BUSL-1.1
import XCTest
import SwiftUI
import WebKit
import WitSpreadsheet

@MainActor final class EmbeddedTests: XCTestCase {
    func testStandaloneMountRecoversAfterRejectedSnapshot() async throws {
        let valid = SpreadsheetSnapshot(columns:[.init(id:"c",title:"Value")],rows:[.init(id:"r",cells:["1"])])
        let invalid = SpreadsheetSnapshot(columns:valid.columns,rows:valid.rows + valid.rows)
        let controller = SpreadsheetController { _,_ in }
        let failed = expectation(description:"First mount rejected duplicate IDs")
        let ready = expectation(description:"Same view mounted the corrected document")
        controller.onError = { _ in failed.fulfill() }
        controller.onReady = { ready.fulfill() }
        let host = UIHostingController(rootView:SpreadsheetView(snapshot:invalid,controller:controller,editable:true))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene:scene)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        await fulfillment(of:[failed],timeout:8)
        func webView(_ view: UIView) -> WKWebView? {
            if let web = view as? WKWebView { return web }
            return view.subviews.lazy.compactMap(webView).first
        }
        let first = try XCTUnwrap(webView(host.view))
        host.rootView = SpreadsheetView(snapshot:valid,controller:controller,editable:true)
        await fulfillment(of:[ready],timeout:8)
        XCTAssertTrue(first === webView(host.view))
        let bytes = try await controller.exportExcel()
        XCTAssertTrue(bytes.starts(with:[80,75]))
    }

    final class Loading: NSObject, WKNavigationDelegate {
        let ready: XCTestExpectation
        init(_ ready: XCTestExpectation) { self.ready = ready }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { ready.fulfill() }
    }

    func testTwoSlotsDraftConflictAndOfflineWorkbook() async throws {
        let view = WKWebView(frame:CGRect(x:0,y:0,width:390,height:640))
        let loaded = expectation(description:"Host page loaded")
        let delegate = Loading(loaded)
        view.navigationDelegate = delegate
        view.loadHTMLString("<main><h1>Inventory</h1><section id='first' style='position:relative;height:160px'></section><h2 id='anchor'>Second sheet</h2><section id='second' style='position:relative;height:160px'></section></main>", baseURL:nil)
        await fulfillment(of:[loaded], timeout:8)
        let a = SpreadsheetAddress(rowId:"r",columnId:"a")
        let source = SpreadsheetSnapshot(columns:[.init(id:"a",title:"Units"),.init(id:"b",title:"Total")],
            rows:[.init(id:"r",cells:["2","=A1*2"]),.init(id:"other",cells:["4","=A2*2"])])
        var deliveries = [(SpreadsheetCommand, UUID)]()
        var accept = false
        let first = SpreadsheetController { cmd, id in
            deliveries.append((cmd,id))
            if !accept { throw CocoaError(.fileWriteNoPermission) }
        }
        let second = SpreadsheetController { _,_ in XCTFail("Second slot sent a command") }
        var pending: UUID?
        first.onPending = { _, id in pending = id }
        try await first.mount(in:view,slotID:"first",snapshot:source,editable:true)
        try await second.mount(in:view,slotID:"second",snapshot:source,editable:false)
        let started = try await first.editCell(a,value:"\u{FEFF}004")
        XCTAssertTrue(started)
        let draft = try await first.flush()
        XCTAssertEqual(draft?.value, "\u{FEFF}004")
        XCTAssertEqual(draft?.originalValue,"2")
        XCTAssertTrue(deliveries.isEmpty)
        var incoming = source
        incoming.rows[0].cells[0] = "3"
        incoming.rows.swapAt(0,1)
        try await first.update(snapshot:incoming,editable:true,presence:[.init(clientId:"v",name:"Viewer",color:"#125588",rowId:"other",columnId:"b")])
        let preserved = try await first.flush()
        XCTAssertEqual(preserved, draft)
        let ordinary = try await first.commitEditing()
        XCTAssertFalse(ordinary)
        let forced = try await first.commitEditing(force:true)
        XCTAssertTrue(forced)
        do { _ = try await first.flush(); XCTFail("Denied command was acknowledged") } catch { }
        let id = try XCTUnwrap(pending)
        let firstDelivery = try XCTUnwrap(deliveries.first)
        XCTAssertEqual(firstDelivery.1,id)
        XCTAssertEqual(firstDelivery.0,.setCells([.init(rowId:"r",columnId:"a",value:"\u{FEFF}004")]))
        try await first.update(snapshot:incoming,editable:false)
        let revoked = try await first.retryCommand(id)
        XCTAssertFalse(revoked)
        XCTAssertEqual(deliveries.count,1)
        accept = true
        try await first.update(snapshot:incoming,editable:true)
        let retry = try await first.retryCommand(id)
        XCTAssertTrue(retry)
        XCTAssertEqual(deliveries.map(\.1),[id,id])
        _ = try await first.flush()
        let xlsx = try await second.exportExcel()
        XCTAssertTrue(xlsx.starts(with:[80,75]))
        try await first.importExcel(xlsx)
        _ = try await first.flush()
        guard case .replaceTable(let imported) = deliveries.last?.0 else { return XCTFail("Missing XLSX replacement") }
        XCTAssertEqual(imported.rows.map(\.cells),source.rows.map(\.cells))
        await first.unmount()
        let secondData = try await second.exportExcel()
        XCTAssertGreaterThan(secondData.count,100)
        await second.unmount()
        withExtendedLifetime(delegate) {}
    }
}
