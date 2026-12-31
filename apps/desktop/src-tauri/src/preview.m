#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>

// WebKit resends unhandled keys through NSApp after focus may have moved
// to chat. Mark only the original event, without keeping any key data.
static char previewKey;
static NSEvent *filterPreviewReplay(NSEvent *event) {
    return objc_getAssociatedObject(event, &previewKey) ? nil : event;
}

// A plain WebKit view, never a Tauri window. No injected app code, URL
// handlers, message handlers, file base URL, shared storage or window opener.
@interface ArtifactWebView : WKWebView
@end
@implementation ArtifactWebView
- (void)keyDown:(NSEvent *)event {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *key) {
            return filterPreviewReplay(key);
        }];
    });
    objc_setAssociatedObject(event, &previewKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [super keyDown:event];
}
- (NSMenu *)menuForEvent:(NSEvent *)event { return nil; }
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender { return NSDragOperationNone; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender { return NO; }
- (void)paste:(id)sender {}
- (void)copy:(id)sender {}
- (void)cut:(id)sender {}
@end

@interface Artifact : NSView <WKNavigationDelegate,WKUIDelegate>
@property(strong) ArtifactWebView *page;
@property(copy) NSString *localRoot;
@property(copy) NSString *previewProof;
@property NSInteger desktopWidth;
@property NSInteger viewportHeight;
@property BOOL failed;
@property BOOL ready;
@property BOOL loading;
@property BOOL capturing;
@property NSRect cutout;
@property(copy) NSString *still;
@property double lastSeen;
@property double lastResponse;
@end

@implementation Artifact
// Keep the native responder chain inside the preview, too. Its superview
// is the host web view, which can otherwise process the same key as input.
- (void)keyDown:(NSEvent *)event {}
- (void)keyUp:(NSEvent *)event {}
- (BOOL)isFlipped { return YES; }
// The host draws its menu below this native child. Yield both the pixels
// and pointer events in that rectangle without moving or pausing WebKit.
- (NSView *)hitTest:(NSPoint)point {
    if (NSPointInRect([self convertPoint:point fromView:self.superview],self.cutout)) return nil;
    return [super hitTest:point];
}
- (void)applyCutout:(NSRect)rect {
    if (NSEqualRects(self.cutout,rect) &&
        (NSIsEmptyRect(rect) || NSEqualRects(self.layer.mask.frame,self.bounds))) return;
    self.cutout = rect;
    CAShapeLayer *mask = nil;
    if (!NSIsEmptyRect(rect)) {
        CGMutablePathRef path = CGPathCreateMutable();
        CGPathAddRect(path,NULL,self.bounds);
        CGPathAddRect(path,NULL,rect);
        mask = [CAShapeLayer layer];
        mask.frame = self.bounds;
        mask.fillRule = kCAFillRuleEvenOdd;
        mask.path = path;
        CGPathRelease(path);
    }
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    self.layer.mask = mask;
    [CATransaction commit];
}
- (void)stop {
    self.page.navigationDelegate = nil;
    self.page.UIDelegate = nil;
    [self.page stopLoading];
    [self.page removeFromSuperview];
    self.page = nil;
    [self removeFromSuperview];
    self.failed = YES;
}
- (void)webView:(WKWebView *)page decidePolicyForNavigationAction:(WKNavigationAction *)action
 decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    NSString *url = action.request.URL.absoluteString;
    BOOL local = [url isEqualToString:@"about:blank"] || [url isEqualToString:@"about:srcdoc"];
    if (self.localRoot) {
        local = action.targetFrame.mainFrame && [url hasPrefix:self.localRoot];
    }
    decision(local && action.targetFrame && !action.shouldPerformDownload ?
        WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)page decidePolicyForNavigationResponse:(WKNavigationResponse *)response
 decisionHandler:(void (^)(WKNavigationResponsePolicy))decision {
    BOOL local = !self.localRoot || (response.isForMainFrame && response.canShowMIMEType &&
        [response.response.URL.absoluteString hasPrefix:self.localRoot]);
    decision(local ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}
- (void)webView:(WKWebView *)page didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
 completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))done {
    done(NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}
- (void)webView:(WKWebView *)page didFailNavigation:(WKNavigation *)nav withError:(NSError *)err { [self stop]; }
- (void)webView:(WKWebView *)page didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)err { [self stop]; }
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)page { [self stop]; }
- (void)webView:(WKWebView *)page runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
 initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))done { done(nil); }
- (void)webView:(WKWebView *)page requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
 initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
 decisionHandler:(void (^)(WKPermissionDecision))decision { decision(WKPermissionDecisionDeny); }
- (void)webView:(WKWebView *)page didFinishNavigation:(WKNavigation *)nav {
    self.ready = YES;
}
- (void)load:(NSString *)html {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.preferences.elementFullscreenEnabled = NO;
    config.allowsAirPlayForMediaPlayback = NO;
    config.userContentController = [WKUserContentController new];
    // Disable peer connections before any author code. Subframes and workers
    // cannot provide another realm. The inner frame gets an opaque origin.
    NSString *guard = @"for(const key of ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceGatherer','WebTransport','WebSocket','Worker','SharedWorker','open','showOpenFilePicker','showSaveFilePicker'])Object.defineProperty(window,key,{value:undefined,configurable:false,writable:false});"
        "for(const key of ['clipboard','mediaDevices','geolocation','share','credentials','sendBeacon','serviceWorker'])Object.defineProperty(navigator,key,{value:undefined,configurable:false,writable:false});"
        "for(const key of ['copy','paste','cut','dragstart','drop'])addEventListener(key,e=>{e.preventDefault();e.stopImmediatePropagation()},true);";
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:guard
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:NO]];
    self.page = [[ArtifactWebView alloc] initWithFrame:self.bounds configuration:config];
    self.page.navigationDelegate = self;
    self.page.UIDelegate = self;
    [self addSubview:self.page];
    // A live app has its own ephemeral view and may fetch its own assets.
    // Load it directly, never as content of the signed-in WebView or via
    // the offline file exchange. Deny other ports, including the dashboard.
    if (self.localRoot) {
        NSURL *url = [NSURL URLWithString:html];
        NSString *pattern = [NSString stringWithFormat:@"^http://127[.]0[.]0[.]1:%@/", url.port];
        NSMutableArray *filters = [NSMutableArray new];
        for (NSString *filter in @[@".*", @"^data:", @"^blob:", pattern]) {
            NSString *action = filters.count ? @"ignore-previous-rules" : @"block";
            [filters addObject:@{@"trigger": @{@"url-filter": filter}, @"action": @{@"type": action}}];
        }
        NSData *encoded = [NSJSONSerialization dataWithJSONObject:filters options:0 error:nil];
        if (!encoded) { [self stop]; return; }
        __weak Artifact *weak = self;
        [[WKContentRuleListStore defaultStore] compileContentRuleListForIdentifier:@"uuli-local-app-v1"
            encodedContentRuleList:[[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding]
            completionHandler:^(WKContentRuleList *list, NSError *error){
                Artifact *view = weak;
                if (!view || view.failed) return;
                if (!list || error) { [view stop]; return; }
                [view.page.configuration.userContentController addContentRuleList:list];
                NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:15];
                if (view.previewProof) {
                    [request setValue:view.previewProof forHTTPHeaderField:@"X-Uuli-Preview"];
                    view.previewProof = nil;
                }
                [view.page loadRequest:request];
            }];
        return;
    }
    NSString *prefix = @"<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer>"
      "<meta http-equiv=Content-Security-Policy content=\"default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:\">";
    NSString *source = [prefix stringByAppendingString:html];
    for (NSArray *pair in @[@[@"&",@"&amp;"], @[@"<",@"&lt;"], @[@"\"", @"&quot;"]])
        source = [source stringByReplacingOccurrencesOfString:pair[0] withString:pair[1]];
    // The phone preset hints at scrolling. Hide the fade at the end
    // of the document. Only the host sends the display mode into the frame.
    NSString *scroll = @"if(self!==top){"
        "const bars=document.createElement('style');"
        "bars.textContent='*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}';"
        "document.head.append(bars);"
        "addEventListener('message',e=>{if(e.source!==parent)return;"
        "if(e.data==='uuli:expanded')bars.remove();"
        "if(e.data==='uuli:inline'&&!bars.isConnected)document.head.append(bars)});"
        "const style=document.createElement('style');"
        "style.textContent='html::-webkit-scrollbar{width:4px!important;height:4px!important}html::-webkit-scrollbar-thumb{background:color-mix(in srgb,CanvasText 32%,transparent);border-radius:5px}';"
        "const update=()=>{const d=document.scrollingElement;if(!d)return;"
        "const phone=innerWidth===390&&innerHeight===844;"
        "if(phone&&!style.isConnected)document.head.append(style);else if(!phone)style.remove();"
        "const more=phone&&d.scrollHeight-d.scrollTop-d.clientHeight>1;"
        "if(d.hasAttribute('data-uuli-more')!==more)d.toggleAttribute('data-uuli-more',more)};"
        "style.textContent+='html[data-uuli-more]::after{content:\"\";position:fixed;inset-inline:0;inset-block-end:0;block-size:32px;pointer-events:none;z-index:2147483647;background:linear-gradient(transparent,color-mix(in srgb,Canvas 86%,transparent))}';"
        "addEventListener('resize',update);addEventListener('scroll',update,{passive:true});"
        "if(document.body)new ResizeObserver(update).observe(document.body);update()}";
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:scroll
        injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:NO]];
    NSString *host = [NSString stringWithFormat:@"<!doctype html><style>*{margin:0;border:0}iframe{display:block;transform-origin:0 0}html,body{overflow:hidden}"
        "html.phone{color-scheme:light dark;background:color-mix(in srgb,CanvasText 5%%,Canvas)}"
        ".phone iframe{background:white;border-radius:14px;box-shadow:0 0 0 1px color-mix(in srgb,CanvasText 20%%,transparent),0 4px 18px color-mix(in srgb,CanvasText 10%%,transparent)}"
        "</style><iframe title=\"Interactive file\" sandbox=\"allow-scripts\" referrerpolicy=\"no-referrer\" srcdoc=\"%@\"></iframe>"
        "<script>const f=document.querySelector('iframe');let target=1280,h=0;"
        "function fit(width,height){if(typeof width==='number'){target=width;h=height>0?height:0;"
        "f.contentWindow.postMessage(height<0?'uuli:inline':'uuli:expanded','*')}"
        "if(!innerWidth||!innerHeight)return;"
        "document.documentElement.classList.toggle('phone',target===390&&h===844);"
        "const w=target||innerWidth;"
        "const s=Math.min(1,innerWidth/w,h?innerHeight/h:1);"
        "f.style.marginInlineStart=Math.max(0,(innerWidth-w*s)/2)+'px';"
        "f.style.marginBlockStart=(h?(innerHeight-h*s)/2:0)+'px';"
        "f.style.width=w+'px';f.style.height=(h||innerHeight/s)+'px';f.style.transform='scale('+s+')'}"
        "addEventListener('resize',fit);fit()</script>", source];
    __weak Artifact *weak = self;
    // Compile ahead of the first navigation. Never load on a rule error.
    NSString *rules = @"[{\"trigger\": {\"url-filter\": \".*\"}, \"action\": {\"type\": \"block\"}}, {\"trigger\": {\"url-filter\": \"^data:\"}, \"action\": {\"type\": \"ignore-previous-rules\"}}, {\"trigger\": {\"url-filter\": \"^blob:\"}, \"action\": {\"type\": \"ignore-previous-rules\"}}, {\"trigger\": {\"url-filter\": \"^about:\"}, \"action\": {\"type\": \"ignore-previous-rules\"}}]";
    [[WKContentRuleListStore defaultStore] compileContentRuleListForIdentifier:@"uuli-offline-v1"
        encodedContentRuleList:rules completionHandler:^(WKContentRuleList *list, NSError *error){
            Artifact *view = weak;
            if (!view || view.failed) return;
            if (!list || error) { [view stop]; return; }
            [view.page.configuration.userContentController addContentRuleList:list];
            [view.page loadHTMLString:host baseURL:nil];
        }];
}
@end

// Only the main view places a preview. Drop it if the UI goes away, and
// fail closed if the renderer stops responding or the page fails to load.
static NSMutableDictionary<NSString *, Artifact *> *views;
// AppKit sends the click to a child WebKit view, outside the host DOM.
// Notify only the host with its own placement ID. Don't move first responder
// or let a page script signal user interaction.
static id previewClicks;
static NSEvent *previewClick(NSEvent *event) {
    NSWindow *window = event.window;
    if (!window) return event;
    for (NSString *key in views) {
        Artifact *view = views[key];
        if (view.window != window || !view.ready || view.hidden || view.alphaValue <= 0) continue;
        if (!NSPointInRect([view convertPoint:event.locationInWindow fromView:nil], view.bounds)) continue;
        NSView *root = window.contentView;
        NSView *hit = [root hitTest:[root.superview convertPoint:event.locationInWindow fromView:nil]];
        if (![hit isDescendantOf:view]) continue;
        WKWebView *host = (WKWebView *)view.superview;
        [host callAsyncJavaScript:@"window.dispatchEvent(new CustomEvent('uuli-preview-activate',{detail:previewId}))"
            arguments:@{@"previewId":key} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
        break;
    }
    return event;
}

static void checkViews(void) {
    double now = NSProcessInfo.processInfo.systemUptime;
    for (NSString *key in views.allKeys) {
        Artifact *view = views[key];
        if (now - view.lastSeen > 4) {
            [view stop];
            [views removeObjectForKey:key];
        } else if (now - view.lastResponse > 10) {
            [view stop];
        } else if (!view.failed && view.ready && !view.loading) {
            view.loading = YES;
            __weak Artifact *weak = view;
            [view.page evaluateJavaScript:@"1" completionHandler:^(id value, NSError *error){
                weak.loading = NO;
                if (value && !error) weak.lastResponse = NSProcessInfo.processInfo.systemUptime;
            }];
        }
    }
    if (views.count) dispatch_after(dispatch_time(DISPATCH_TIME_NOW,NSEC_PER_SEC),dispatch_get_main_queue(),^{checkViews();});
    else {
        if (previewClicks) [NSEvent removeMonitor:previewClicks];
        previewClicks = nil;
        views = nil;
    }
}

int artifact_place_preview(void *parent, const char *identifier, const char *source, const char *live, const char *proof, const double *box, const double *cutout) {
    WKWebView *main = (__bridge WKWebView *)parent;
    NSString *key = @(identifier);
    Artifact *view = views[key];
    if (!box || source || live) {
        [view stop];
        [views removeObjectForKey:key];
        if (!box) return 0;
        if (!views) {
            views = [NSMutableDictionary new];
            previewClicks = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown
                handler:^NSEvent *(NSEvent *event) { return previewClick(event); }];
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW,NSEC_PER_SEC),dispatch_get_main_queue(),^{checkViews();});
        }
        if (views.count >= 6) return -1;
        views[key] = view = [[Artifact alloc] initWithFrame:NSZeroRect];
        view.desktopWidth = -1;
        view.wantsLayer = YES;
        view.layer.masksToBounds = YES;
        view.lastResponse = NSProcessInfo.processInfo.systemUptime;
        if (live) {
            NSURL *url = [NSURL URLWithString:@(live)];
            if (proof) view.previewProof = @(proof);
            view.localRoot = [NSString stringWithFormat:@"http://127.0.0.1:%@/", url.port];
            if (!url.port || ![@(live) hasPrefix:view.localRoot]) { [view stop]; return -1; }
        }
        [view load:@(live ?: source)];
        [main addSubview:view];
    }
    if (!view) return 0;
    if (view.failed) { [views removeObjectForKey:key]; return -1; }
    view.lastSeen = NSProcessInfo.processInfo.systemUptime;
    if (box[11] == 2) {
        // Every visible card will move together. If one is in use, leave
        // all of them live, including siblings asked to yield first.
        NSWindow *window = view.window;
        if (window.isKeyWindow) {
            for (Artifact *other in views.allValues) {
                if (other.window != window || other.hidden || other.alphaValue <= 0) continue;
                NSPoint point = [other convertPoint:window.mouseLocationOutsideOfEventStream fromView:nil];
                NSResponder *focus = window.firstResponder;
                if (NSPointInRect(point,other.bounds) ||
                    ([focus isKindOfClass:NSView.class] && [(NSView *)focus isDescendantOf:other])) return 3;
            }
        }
        view.alphaValue = 0;
        return 4;
    }
    CGFloat scale = main.bounds.size.width / box[0];
    NSRect rect = NSMakeRect(box[1]*scale,box[2]*scale,box[3]*scale,box[4]*scale);
    NSRect clip = NSIntersectionRect(rect,NSMakeRect(box[5]*scale,box[6]*scale,box[7]*scale,box[8]*scale));
    clip = NSIntersectionRect(clip,main.bounds);
    BOOL hidden = NSIsEmptyRect(clip) || !view.ready;
    if (!NSIsEmptyRect(clip)) {
        NSRect frame = clip;
        if (!main.flipped) frame.origin.y = NSMaxY(main.bounds) - NSMaxY(clip);
        NSRect pageFrame = NSOffsetRect(rect,-clip.origin.x,-clip.origin.y);
        if (!NSEqualRects(view.frame,frame)) view.frame = frame;
        if (!NSEqualRects(view.page.frame,pageFrame)) view.page.frame = pageFrame;
    }
    NSRect hole = NSZeroRect;
    if (cutout && !hidden) {
        NSRect menu = NSMakeRect(cutout[0]*scale,cutout[1]*scale,cutout[2]*scale,cutout[3]*scale);
        hole = NSIntersectionRect(view.bounds,NSOffsetRect(menu,-clip.origin.x,-clip.origin.y));
    }
    [view applyCutout:hole];
    // Match the CSS viewport of a preset without injecting code into a live app.
    BOOL preset = (box[9] == 390 && box[10] == 844) ||
        (box[9] == 820 && box[10] == 1180) || (box[9] == 1280 && box[10] == 800);
    NSInteger height = box[10] == -1 ? -1 : (preset ? (NSInteger)box[10] : 0);
    if (view.localRoot && !NSIsEmptyRect(clip)) {
        CGFloat zoom = preset ? MAX(0.1, MIN(4, rect.size.width / box[9])) : 1;
        if (view.page.pageZoom != zoom) view.page.pageZoom = zoom;
    }
    if (!view.localRoot && view.ready && !hidden && (view.desktopWidth != (NSInteger)box[9] || view.viewportHeight != height)) {
        view.viewportHeight = height;
        view.desktopWidth = box[9] == 0 ? 0 : MAX(320, MIN(8192, (NSInteger)box[9]));
        [view.page evaluateJavaScript:[NSString stringWithFormat:@"fit(%ld,%ld)",(long)view.desktopWidth,(long)height] completionHandler:nil];
    }
    // A page that is still preparing a scroll frame must not cover buttons.
    CGFloat opacity = box[11] ? 0 : 1;
    if (view.alphaValue != opacity) view.alphaValue = opacity;
    if (view.hidden != hidden) {
        view.hidden = hidden;
        if (hidden) [view.page pauseAllMediaPlaybackWithCompletionHandler:nil];
    }
    return view.ready ? 2 : 1;
}

// Return only whether navigation is possible. The view's original policy still
// checks every request and response, including a trip through history.
int artifact_history(const char *identifier, int direction) {
    Artifact *view = views[@(identifier)];
    if (!view.localRoot || !view.ready || view.hidden) return 0;
    WKWebView *page = view.page;
    if (direction == -1 && page.canGoBack) [page goBack];
    if (direction == 1 && page.canGoForward) [page goForward];
    return (page.canGoBack ? 1 : 0) | (page.canGoForward ? 2 : 0);
}

// A bounded still of the isolated page itself can travel with the DOM during
// scrolling. It is never a screenshot of the app or the desktop.
char *artifact_frame(const char *identifier, int capture) {
    Artifact *view = views[@(identifier)];
    if (!view || view.localRoot || !view.ready || view.failed) return NULL;
    if (view.still) {
        char *copy = strdup(view.still.UTF8String);
        view.still = nil;
        return copy;
    }
    if (capture && !view.hidden && !view.capturing && view.page.bounds.size.width >= 4 &&
        view.page.bounds.size.height >= 4 && view.page.bounds.size.height <= view.page.bounds.size.width) {
        view.capturing = YES;
        WKSnapshotConfiguration *config = [WKSnapshotConfiguration new];
        config.snapshotWidth = @(MIN(900.0,view.page.bounds.size.width));
        config.afterScreenUpdates = YES;
        __weak Artifact *weak = view;
        [view.page takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image,NSError *error) {
            Artifact *current = weak;
            current.capturing = NO;
            if (!current || current.failed || error || !image) return;
            CGImageRef pixels = [image CGImageForProposedRect:NULL context:nil hints:nil];
            if (!pixels) return;
            NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:pixels];
            NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (png.length > 0 && png.length <= 2*1024*1024)
                current.still = [png base64EncodedStringWithOptions:0];
        }];
    }
    return NULL;
}
void artifact_frame_free(char *frame) { free(frame); }

// A fixed host-side exchange. Never evaluate a script supplied by the page.
void artifact_exchange(const char *identifier, const char *script, void *context,
                       void (*finish)(void *, const char *)) {
    Artifact *view = views[@(identifier)];
    if (!view || view.localRoot || !view.ready) { finish(context, NULL); return; }
    [view.page evaluateJavaScript:@(script) completionHandler:^(id value, NSError *error) {
        finish(context, !error && [value isKindOfClass:NSString.class] ? [value UTF8String] : NULL);
    }];
}

int artifact_place_source(void *parent, const char *identifier, const char *source, const char *live, const double *box, const double *cutout) {
    return artifact_place_preview(parent, identifier, source, live, NULL, box, cutout);
}
