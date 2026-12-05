// SPDX-License-Identifier: BUSL-1.1
#import <WebKit/WebKit.h>

NS_ASSUME_NONNULL_BEGIN
/// Invoke the public WebKit API on runtimes that predate the Swift WebKit overlay.
FOUNDATION_EXPORT void WITInvokeSpreadsheet(WKWebView *view, NSDictionary<NSString *, id> *arguments,
                                            void (^completion)(id _Nullable, NSError * _Nullable));
NS_ASSUME_NONNULL_END
