// SPDX-License-Identifier: BUSL-1.1
import XCTest
import SwiftUI
import WebKit
import WitSpreadsheet

@MainActor final class EmbeddedTests: XCTestCase {
    func testFlushWaitsForDependentChangesAndCarriesSelectionMembership() async throws {
        let view = WKWebView(frame:CGRect(x:0,y:0,width:390,height:360))
        let loaded = expectation(description:"Host page loaded")
        let delegate = Loading(loaded)
        view.navigationDelegate = delegate
        view.loadHTMLString("""
        <main id='table' style='position:relative;height:260px'></main>
        <script>
        document.addEventListener('witspreadsheetready', event => { window.grid=event.detail.engine })
        </script>
        """,baseURL:nil)
        await fulfillment(of:[loaded],timeout:8)
        var commands: [SpreadsheetCommand] = []
        var release: CheckedContinuation<Void,Never>?
        let started = expectation(description:"First change waiting for permission")
        let controller = SpreadsheetController { cmd,_ in
            if commands.isEmpty {
                await withCheckedContinuation { continuation in
                    release = continuation
                    started.fulfill()
                }
            }
            commands.append(cmd)
        }
        var selection: SpreadsheetSelection?
        controller.onSelectionChange = { if $0?.ranges != nil { selection = $0 } }
        let document = SpreadsheetSnapshot(columns:[.init(id:"a",title:"A"),.init(id:"b",title:"B")],
            rows:[.init(id:"first",cells:["2","x"]),.init(id:"second",cells:["1","y"])])
        try await controller.mount(in:view,slotID:"table",snapshot:document,editable:true)
        let script = """
        window.grid.getSelectionManager().selectRow(0);
        window.grid.sortBy([{col:0,direction:'asc'}]);
        window.grid.setColumnFilter(1,[{col:1,operator:'contains',value:'x'}]);
        """
        try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void,Error>) in
            view.evaluateJavaScript(script) { _,error in
                if let error { reply.resume(throwing:error) } else { reply.resume() }
            }
        }
        await fulfillment(of:[started],timeout:8)
        async let draft = controller.flush()
        await Task.yield()
        release?.resume()
        let remaining = try await draft
        XCTAssertNil(remaining)
        XCTAssertEqual(commands.count,2)
        XCTAssertEqual(selection?.ranges,[.init(rowIds:["first"],columnIds:["a","b"])])
        await controller.unmount()
        withExtendedLifetime(delegate) {}
    }

    func testCombinedSnapshotRestoresInputAndAllowsNextCommit() async throws {
        let view = WKWebView(frame:CGRect(x:0,y:0,width:390,height:360))
        let loaded = expectation(description:"Host page loaded")
        let delegate = Loading(loaded)
        view.navigationDelegate = delegate
        view.loadHTMLString("""
        <main id='table' style='position:relative;height:260px'></main>
        <script>
        document.addEventListener('witspreadsheetready', event => { window.sheet=event.detail.hosted })
        </script>
        """,baseURL:nil)
        await fulfillment(of:[loaded],timeout:8)
        var commands: [SpreadsheetCommand] = []
        let controller = SpreadsheetController { cmd,_ in commands.append(cmd) }
        let address = SpreadsheetAddress(rowId:"r",columnId:"a")
        var document = SpreadsheetSnapshot(columns:[.init(id:"a",title:"A"),.init(id:"b",title:"B")],
            rows:[.init(id:"r",cells:["2","=A1*2"])])
        try await controller.mount(in:view,slotID:"table",snapshot:document,editable:true)
        for value in ["9","7","5"] {
            let opened = try await controller.editCell(address,value:value)
            XCTAssertTrue(opened)
            let input = try await controller.flush()
            XCTAssertEqual(input?.originalValue,"2")
            let committed = try await controller.commitEditing()
            XCTAssertTrue(committed)
            _ = try await controller.flush()
            XCTAssertEqual(commands.last,.setCells([.init(rowId:"r",columnId:"a",value:value)]))
            // The writer can coalesce a newer remote edit with the local confirmation.
            if value == "7" { document.rows[0].cells[1] = "=A1*3" }
            try await controller.update(snapshot:document,editable:true)
            let total: Int = try await withCheckedThrowingContinuation { reply in
                view.evaluateJavaScript("window.sheet.engine.getCell(0,1).value") { result,error in
                    if let error { reply.resume(throwing:error) } else { reply.resume(returning:result as? Int ?? -1) }
                }
            }
            XCTAssertEqual(total,value == "9" ? 4 : 6)
        }
        await controller.unmount()
        withExtendedLifetime(delegate) {}
    }

    func testRejectedUpdatesPreserveTheMountedDraftPermissionsAndDocument() async throws {
        let view = WKWebView(frame:CGRect(x:0,y:0,width:390,height:360))
        let loaded = expectation(description:"Host page loaded")
        let delegate = Loading(loaded)
        view.navigationDelegate = delegate
        view.loadHTMLString("""
        <main id='table' style='position:relative;height:260px'></main>
        <script>
        document.addEventListener('witspreadsheetready', event => { window.sheet=event.detail.hosted })
        </script>
        """,baseURL:nil)
        await fulfillment(of:[loaded],timeout:8)
        var commands: [SpreadsheetCommand] = []
        let controller = SpreadsheetController { cmd,_ in commands.append(cmd) }
        let address = SpreadsheetAddress(rowId:"r",columnId:"a")
        let initial = SpreadsheetSnapshot(columns:[.init(id:"a",title:"A")],rows:[.init(id:"r",cells:["2"])])
        try await controller.mount(in:view,slotID:"table",snapshot:initial,editable:true)
        let opened = try await controller.editCell(address,value:"007")
        XCTAssertTrue(opened)
        func inspect(_ script: String) async throws -> Bool {
            try await withCheckedThrowingContinuation { reply in
                view.evaluateJavaScript(script) { result,error in
                    if let error { reply.resume(throwing:error) } else { reply.resume(returning:result as? Bool == true) }
                }
            }
        }
        let captured = try await inspect("""
        window.acceptedEditor=document.querySelector('textarea');
        window.acceptedWidth=window.acceptedEditor.getBoundingClientRect().width;
        !!window.acceptedEditor;
        """)
        XCTAssertTrue(captured)
        let draft = try await controller.flush()
        var duplicate = initial
        duplicate.rows.append(initial.rows[0])
        var valid = initial
        valid.rows[0].cells[0] = "11"
        var invalidLimits = valid
        invalidLimits.calculation = ["limits":.object(["maxDepth":.number(-1)])]
        var invalidView = valid
        invalidView.view = ["filters":.string("invalid")]
        var invalidFilter = valid
        invalidFilter.view = ["filters":.array([.object([
            "columnId":.string("a"), "operator":.string("contains"), "value":.object(["toString":.string("text")])
        ])])]
        var invalidPolicy = valid
        invalidPolicy.calculation = ["numericReferences":.string("off")]
        var invalidBudget = valid
        invalidBudget.calculation = ["limits":.number(-1)]
        let updates: [(SpreadsheetSnapshot,Double,Bool)] = [
            (duplicate,80,false),(initial,-1,false),(valid,-1,false),(invalidLimits,80,false),(invalidView,80,false),
            (invalidFilter,80,true),(invalidFilter,80,false),(invalidPolicy,80,true),(invalidBudget,80,false)
        ]
        for (proposed,width,editable) in updates {
            for _ in 0..<2 {
                do {
                    try await controller.update(snapshot:proposed,editable:editable,
                        configuration:.init(appearance:.dark,defaultColumnWidth:width,editOnTap:false))
                    XCTFail("An invalid projection was acknowledged")
                } catch { }
                let unchanged = try await inspect("""
                window.sheet.engine.getCell(0,0).value===2 && window.sheet.engine.getConfig().editable &&
                  document.querySelector('textarea')===window.acceptedEditor &&
                  window.acceptedEditor.getBoundingClientRect().width===window.acceptedWidth
                """)
                XCTAssertTrue(unchanged)
            }
            try await controller.update(snapshot:initial,editable:true)
            let stillEditing = try await controller.flush()
            XCTAssertEqual(stillEditing,draft)
            XCTAssertTrue(commands.isEmpty)
        }
        let accepted = try await controller.commitEditing()
        XCTAssertTrue(accepted)
        _ = try await controller.flush()
        XCTAssertEqual(commands,[.setCells([.init(rowId:"r",columnId:"a",value:"007")])])
        try await controller.update(snapshot:valid,editable:true)
        let reopened = try await controller.editCell(address)
        XCTAssertTrue(reopened)
        let applied = try await controller.flush()
        XCTAssertEqual(applied?.originalValue,"11")
        XCTAssertEqual(applied?.value,"11")
        await controller.unmount()
        withExtendedLifetime(delegate) {}
    }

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
            rows:[.init(id:"r",cells:["2","=IF(TRUE,A1,#REF!)"]),.init(id:"other",cells:["4","=A3+1"]),
                  .init(id:"empty",cells:["",""])])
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
        var addresses = [String?]()
        var neighbor: SpreadsheetSelection?
        first.onSelectionChange = { addresses.append($0?.rowId) }
        second.onSelectionChange = { neighbor = $0 }
        try await first.selectCell(a)
        try await second.selectCell(.init(rowId:"other",columnId:"b"))
        _ = try await first.flush()
        _ = try await second.flush()
        XCTAssertEqual(addresses.last ?? nil,"r")
        let count = addresses.count
        await first.unmount(from:view)
        await first.unmount()
        XCTAssertEqual(addresses.count,count+1)
        XCTAssertNil(addresses.last ?? nil)
        XCTAssertEqual(neighbor?.rowId,"other")
        try await first.mount(in:view,slotID:"first",snapshot:source,editable:true)
        try await first.selectCell(.init(rowId:"other",columnId:"a"))
        _ = try await first.flush()
        await first.unmount(from:WKWebView())
        XCTAssertEqual(addresses.last ?? nil,"other")
        await first.unmount()
        XCTAssertNil(addresses.last ?? nil)
        let secondData = try await second.exportExcel()
        XCTAssertGreaterThan(secondData.count,100)
        await second.unmount()
        XCTAssertNil(neighbor)
        withExtendedLifetime(delegate) {}
    }
}
