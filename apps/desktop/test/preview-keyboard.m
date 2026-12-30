#import "../src-tauri/src/preview.m"
#import <assert.h>

@interface ChatHost : NSView
@property NSUInteger keys;
@property(copy) NSString *clicked;
@end
@implementation ChatHost
- (void)callAsyncJavaScript:(NSString *)script arguments:(NSDictionary *)args inFrame:(WKFrameInfo *)frame
    inContentWorld:(WKContentWorld *)world completionHandler:(void (^)(id,NSError *))completion {
    assert([script containsString:@"uuli-preview-activate"]);
    self.clicked = args[@"previewId"];
}
- (BOOL)acceptsFirstResponder { return YES; }
- (void)keyDown:(NSEvent *)event { self.keys++; }
- (void)keyUp:(NSEvent *)event { self.keys++; }
@end

@interface PreviewControl : NSView
@property NSUInteger presses;
@end
@implementation PreviewControl
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)mouseDown:(NSEvent *)event { self.presses++; }
@end

static void checkClicks(NSWindow *window, ChatHost *host) {
    // Use real AppKit event routing, with a control inside the child surface.
    double box[] = {300,0,0,300,200,0,0,300,200,0,0,0};
    artifact_place_source((__bridge void *)host,"live","<p>Test</p>",NULL,box,NULL);
    Artifact *preview = views[@"live"];
    preview.ready = YES;
    preview.hidden = NO;
    PreviewControl *control = [[PreviewControl alloc] initWithFrame:preview.bounds];
    [preview addSubview:control];
    NSEvent *press = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:NSMakePoint(100,80)
        modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
        context:nil eventNumber:1 clickCount:1 pressure:1];
    [window setFrameOrigin:NSMakePoint(-30000,-30000)];
    [window orderBack:nil];
    [NSApp sendEvent:press];
    [window orderOut:nil];
    assert([host.clicked isEqual:@"live"]);
    assert(control.presses == 1);
    host.clicked = nil;
    // The view is flipped. This press lies 120 points below its top edge.
    double menu[] = {80,100,80,50};
    WKWebView *page = preview.page;
    artifact_place_source((__bridge void *)host,"live",NULL,NULL,box,menu);
    CAShapeLayer *mask = (CAShapeLayer *)preview.layer.mask;
    assert(mask && !CGPathContainsPoint(mask.path,NULL,CGPointMake(100,120),true));
    assert(CGPathContainsPoint(mask.path,NULL,CGPointMake(100,80),true));
    assert(previewClick(press) == press && !host.clicked);
    assert([host hitTest:NSMakePoint(100,80)] == host);
    assert([host hitTest:NSMakePoint(100,120)] == control);
    artifact_place_source((__bridge void *)host,"live",NULL,NULL,box,NULL);
    assert(!preview.layer.mask && preview.page == page && !preview.hidden);
    assert(previewClick(press) == press && [host.clicked isEqual:@"live"]);
    host.clicked = nil;
    preview.hidden = YES;
    assert(previewClick(press) == press && !host.clicked);
    artifact_place_source((__bridge void *)host,"live",NULL,NULL,NULL,NULL);
    assert(previewClick(press) == press && !host.clicked);
}

static NSEvent *key(NSWindow *window, NSEventType type, BOOL repeat) {
    return [NSEvent keyEventWithType:type location:NSZeroPoint modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
        context:nil characters:@"a" charactersIgnoringModifiers:@"a" isARepeat:repeat keyCode:0];
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,300,200)
            styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        ChatHost *host = [ChatHost new];
        window.contentView = host;
        checkClicks(window, host);
        Artifact *panel = [[Artifact alloc] initWithFrame:host.bounds];
        [host addSubview:panel];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        panel.page = [[ArtifactWebView alloc] initWithFrame:panel.bounds configuration:config];
        [panel addSubview:panel.page];

        assert([window makeFirstResponder:panel.page]);
        NSEvent *tap = key(window, NSEventTypeKeyDown, NO);
        NSEvent *held = key(window, NSEventTypeKeyDown, YES);
        assert(filterPreviewReplay(tap) == tap);
        [window sendEvent:tap];
        [window sendEvent:held];
        // An unhandled key can also walk up the native responder chain.
        [panel keyDown:held];
        [panel keyUp:key(window, NSEventTypeKeyUp, NO)];
        assert(host.keys == 0);

        // Simulate WebKit redispatching both events after the focus switch.
        assert([window makeFirstResponder:host]);
        assert(!filterPreviewReplay(tap));
        assert(!filterPreviewReplay(held));
        for (int repeat = 0; repeat <= 1; repeat++) {
            NSEvent *fresh = key(window, NSEventTypeKeyDown, repeat);
            assert(filterPreviewReplay(fresh) == fresh);
            [window sendEvent:fresh];
        }
        assert(host.keys == 2);
    }
}
