// SPDX-License-Identifier: BUSL-1.1
import XCTest
import SwiftUI
import WebKit
import WitSpreadsheet
@testable import SpreadsheetExample

@MainActor final class PluginTests: XCTestCase {
    func testWriterKeepsInvalidSourcesAndMovesAFormulaAtTheConfiguredLengthLimit() async throws {
        let doc = Document()
        for limit in [8192,8200] {
            let atLimit = "=" + String(repeating:" ",count:limit-2) + "A1"
            let overLimit = atLimit + " "
            let policy: [String:SpreadsheetValue]? = limit == 8192 ? nil :
                ["limits":.object(["maxLength":.number(Double(limit))])]
            doc.snapshot = SpreadsheetSnapshot(columns:["a","b","c","d","e"].map { .init(id:$0,title:$0) },
                rows:[.init(id:"old",cells:["7","=A0",atLimit,overLimit,"=A1"])],calculation:policy)
            try await doc.controller.onCommand(.insertRow(rowId:"old",position:.before),UUID())
            XCTAssertEqual(doc.snapshot.rows.count,2)
            XCTAssertEqual(doc.snapshot.rows[1].cells,["7","=A0",String(atLimit.dropLast()) + "2",overLimit,"=A2"])
        }
        var damaged = doc.snapshot
        damaged.rows.append(damaged.rows[1])
        XCTAssertThrowsError(try damaged.rebaseFormulaReferences(from:doc.snapshot))
    }

    func testWriterMovesOperandsAcrossInsertAndDelete() async throws {
        let doc = Document()
        doc.snapshot = SpreadsheetSnapshot(columns:[.init(id:"a",title:"Price"),.init(id:"b",title:"Total")],
            rows:[.init(id:"r1",cells:["1500","=IF(\"A1\"=\"A1\",$A1*2,0)"]),.init(id:"r2",cells:["25","=A2*2"])])
        let first = UUID()
        try await doc.controller.onCommand(.insertRow(rowId:"r1",position:.before),first)
        XCTAssertEqual(doc.snapshot.rows[1].cells[1],"=IF(\"A1\"=\"A1\",$A2*2,0)")
        XCTAssertEqual(doc.snapshot.rows[2].cells[1],"=A3*2")
        let col = UUID()
        try await doc.controller.onCommand(.insertColumn(columnId:"a",position:.before),col)
        XCTAssertEqual(doc.snapshot.rows[1].cells[2],"=IF(\"A1\"=\"A1\",$B2*2,0)")
        try await doc.controller.onCommand(.deleteRow(rowId:first.uuidString),UUID())
        XCTAssertEqual(doc.snapshot.rows[1].cells[2],"=B2*2")
        try await doc.controller.onCommand(.deleteColumn(columnId:"a"),UUID())
        XCTAssertEqual(doc.snapshot.rows[1].cells[1],"=#REF!*2")
    }

    private func evaluate(_ script: String, in view: WKWebView) async throws -> Any? {
        try await withCheckedThrowingContinuation { reply in
            view.evaluateJavaScript(script) { result, error in
                if let error { reply.resume(throwing:error) } else { reply.resume(returning:result) }
            }
        }
    }

    func testNativeProjectionPaintsTheReorderedRangeAndProgressBar() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let host = UIViewController()
        let window = UIWindow(windowScene:scene)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        let view = WKWebView(frame:CGRect(x:0,y:0,width:390,height:400))
        host.view.addSubview(view)
        let pageLoaded = expectation(description:"Host page loaded")
        let delegate = EmbeddedTests.Loading(pageLoaded)
        view.navigationDelegate = delegate
        view.loadHTMLString("""
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <main id="slot" style="position:relative;width:375px;height:340px"></main>
        """,baseURL:nil)
        await fulfillment(of:[pageLoaded],timeout:8)
        _ = try await evaluate("""
        window.progressSeen=false;
        new MutationObserver(()=>{
          if(document.querySelector('.wit-progress-overlay') && document.querySelector('[role=grid]')?.inert)
            window.progressSeen=true;
        }).observe(document.body,{childList:true,subtree:true});
        """,in:view)
        let cols = [SpreadsheetColumn(id:"b",title:"Total"),SpreadsheetColumn(id:"a",title:"Price")]
        var rows = [SpreadsheetRow(id:"r2",cells:["50","25"]), SpreadsheetRow(id:"r1",cells:["3000","1500"])]
        rows += (2..<1002).map { SpreadsheetRow(id:String($0),cells:["0","0"]) }
        let rule: SpreadsheetValue = .object(["id":.string("high"),"priority":.number(0),
            "range":.object(["startRowId":.string("r1"),"endRowId":.string("r2"),"startColumnId":.string("a"),"endColumnId":.string("b")]),
            "condition":.object(["type":.string("value"),"operator":.string("greaterThan"),"value":.number(0)]),
            "style":.object(["bgColor":.string("#50b090")])])
        let decoration: SpreadsheetValue = .object(["rowId":.string("r2"),"columnId":.string("b"),"progress":.number(0.5)])
        let snapshot = SpreadsheetSnapshot(columns:cols,rows:rows,view:["conditionalFormatting":.array([rule]),"decorators":.array([decoration])])
        let initialReady = expectation(description:"Original layout ready")
        let controller = SpreadsheetController { _,_ in XCTFail("Applying a snapshot triggered a write") }
        controller.onReady = { initialReady.fulfill() }
        let initial = SpreadsheetSnapshot(columns:Array(cols.reversed()),rows:[
            .init(id:"r1",cells:["1500","3000"]),.init(id:"r2",cells:["25","50"])],view:snapshot.view)
        try await controller.mount(in:view,slotID:"slot",snapshot:initial,editable:true,configuration:.init(defaultColumnWidth:128))
        await fulfillment(of:[initialReady],timeout:8)
        let ready = expectation(description:"All 1002 reordered rows are ready")
        controller.onReady = { ready.fulfill() }
        try await controller.update(snapshot:snapshot,editable:true,configuration:.init(defaultColumnWidth:128))
        await fulfillment(of:[ready],timeout:8)
        let observed = try await evaluate("window.progressSeen && document.querySelector('[role=grid]').getAttribute('aria-rowcount')==='1002'",in:view)
        XCTAssertEqual(observed as? Bool,true)
        // Sample the painted endpoints and both sides of the half-width progress bar in A1.
        let rendered = expectation(description:"Both stable-ID endpoints and the decorator were painted")
        let script = """
        (()=>{const c=document.querySelector('canvas'),s=c.width/c.getBoundingClientRect().width,ctx=c.getContext('2d');
        const rgb=(x,y)=>Array.from(ctx.getImageData(Math.floor(x*s),Math.floor(y*s),1,1).data).slice(0,3).join(',');
        const background='80,176,144';
        return !document.querySelector('.wit-progress-overlay') &&
          rgb(75,38)===background && rgb(190,66)===background && rgb(145,56)===background &&
          rgb(75,56)!==background && rgb(75,56)===rgb(95,56);
        })();
        """
        for _ in 0..<90 {
            if try await evaluate(script,in:view) as? Bool == true { rendered.fulfill(); break }
            try await Task.sleep(nanoseconds:16_000_000)
        }
        await fulfillment(of:[rendered],timeout:1)
        let picture = try await view.takeSnapshot(configuration:nil)
        let attachment = XCTAttachment(image:picture)
        attachment.name = "Reordered range and progress bar"
        attachment.lifetime = .keepAlways
        add(attachment)
        await controller.unmount()
        withExtendedLifetime(delegate) {}
    }
}
