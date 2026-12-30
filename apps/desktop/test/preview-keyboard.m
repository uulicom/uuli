#import "../src-tauri/src/preview.m"
#import <assert.h>

@interface ChatHost : NSView
@property NSUInteger keys;
@end
@implementation ChatHost
- (BOOL)acceptsFirstResponder { return YES; }
- (void)keyDown:(NSEvent *)event { self.keys++; }
- (void)keyUp:(NSEvent *)event { self.keys++; }
@end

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
