// SPDX-License-Identifier: BUSL-1.1
#import "WitSpreadsheetWebKit.h"

void WITInvokeSpreadsheet(WKWebView *view, NSDictionary<NSString *, id> *arguments,
                          void (^completion)(id, NSError *)) {
    [view callAsyncJavaScript:@"return await globalThis.WitSpreadsheetRuntime.invoke(token,action,args);"
                   arguments:arguments inFrame:nil inContentWorld:WKContentWorld.pageWorld
           completionHandler:completion];
}
