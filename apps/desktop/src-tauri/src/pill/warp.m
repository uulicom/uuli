// Warp's prompt has no readable caret range. Retain only the focused controls,
// never their contents. The caller owns one snapshot for a Dictation hold.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>

@interface UuliWarpField : NSObject
@property(nonatomic) pid_t pid;
@property(nonatomic, strong) id window;
@property(nonatomic, strong) id field;
@property(nonatomic) uint32_t clicks;
@end
@implementation UuliWarpField
@end

static id attribute(AXUIElementRef element, CFStringRef name) {
    CFTypeRef result = NULL;
    if (AXUIElementCopyAttributeValue(element, name, &result) != kAXErrorSuccess)
        return nil;
    return CFBridgingRelease(result);
}

static BOOL isWarp(pid_t pid) {
    NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
    return app.processIdentifier == pid &&
           [app.bundleIdentifier isEqualToString:@"dev.warp.Warp-Stable"];
}

static uint32_t clicks(void) {
    return CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState,
                                            kCGEventLeftMouseDown);
}

static UuliWarpField *focusedPrompt(pid_t pid) {
    if (!isWarp(pid) || IsSecureEventInputEnabled() || !AXIsProcessTrusted())
        return nil;
    AXUIElementRef app = AXUIElementCreateApplication(pid);
    AXUIElementSetMessagingTimeout(app, 0.12);
    id window = attribute(app, kAXFocusedWindowAttribute);
    id field = attribute(app, kAXFocusedUIElementAttribute);
    CFRelease(app);
    if (!window || !field || CFGetTypeID((__bridge CFTypeRef)field) != AXUIElementGetTypeID())
        return nil;
    AXUIElementRef control = (__bridge AXUIElementRef)field;
    AXUIElementSetMessagingTimeout(control, 0.12);
    if (![attribute(control, kAXRoleAttribute) isEqual:@"AXTextArea"] ||
        ![attribute(control, kAXFocusedAttribute) boolValue] ||
        [attribute(control, kAXSubroleAttribute) isEqual:@"AXSecureTextField"] ||
        [attribute(control, CFSTR("AXProtectedContent")) boolValue] ||
        [attribute(control, kAXEnabledAttribute) isEqual:@NO])
        return nil;
    UuliWarpField *target = [UuliWarpField new];
    target.pid = pid;
    target.window = window;
    target.field = field;
    target.clicks = clicks();
    return target;
}

void *uuli_warp_capture(pid_t pid) { return (__bridge_retained void *)focusedPrompt(pid); }

void uuli_warp_release(void *handle) { CFRelease(handle); }

// A targeted Unicode event, with no clipboard or Return. Delivery cannot be
// confirmed from Warp, so never retry or report a verified edit.
bool uuli_warp_insert(void *handle, const UniChar *units, size_t length) {
    UuliWarpField *held = (__bridge UuliWarpField *)handle;
    UuliWarpField *now = focusedPrompt(held.pid);
    if (!now || held.clicks != now.clicks ||
        !CFEqual((__bridge CFTypeRef)held.window, (__bridge CFTypeRef)now.window) ||
        !CFEqual((__bridge CFTypeRef)held.field, (__bridge CFTypeRef)now.field))
        return false;
    CGEventRef down = CGEventCreateKeyboardEvent(NULL, 0, true);
    CGEventRef up = CGEventCreateKeyboardEvent(NULL, 0, false);
    bool ready =
        down && up && isWarp(held.pid) && clicks() == held.clicks && !IsSecureEventInputEnabled();
    if (ready) {
        CGEventSetFlags(down, 0);
        CGEventSetFlags(up, 0);
        CGEventKeyboardSetUnicodeString(down, length, units);
        CGEventKeyboardSetUnicodeString(up, length, units);
        CGEventPostToPid(held.pid, down);
        CGEventPostToPid(held.pid, up);
    }
    if (down)
        CFRelease(down);
    if (up)
        CFRelease(up);
    return ready;
}
