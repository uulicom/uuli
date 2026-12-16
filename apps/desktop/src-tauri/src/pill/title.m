// Local label for the open pill. Never inspect the focused field or request access.
#import <ApplicationServices/ApplicationServices.h>
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

size_t uuli_window_title(pid_t pid, char *buffer, size_t capacity) {
    @autoreleasepool {
        if (!AXIsProcessTrusted() || IsSecureEventInputEnabled() ||
            NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != pid)
            return 0;
        AXUIElementRef app = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(app, 0.12);
        CFTypeRef focused = NULL;
        AXError status = AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute, &focused);
        CFRelease(app);
        if (status != kAXErrorSuccess || !focused)
            return 0;
        id window = CFBridgingRelease(focused);
        if (CFGetTypeID((__bridge CFTypeRef)window) != AXUIElementGetTypeID())
            return 0;
        AXUIElementRef target = (__bridge AXUIElementRef)window;
        AXUIElementSetMessagingTimeout(target, 0.12);
        CFTypeRef value = NULL;
        if (AXUIElementCopyAttributeValue(target, kAXTitleAttribute, &value) != kAXErrorSuccess)
            return 0;
        NSString *title = CFBridgingRelease(value);
        if (![title isKindOfClass:NSString.class] ||
            ![title getCString:buffer maxLength:capacity encoding:NSUTF8StringEncoding])
            return 0;
        return strlen(buffer);
    }
}

// The front app can switch windows or displays without changing process.
// Read bounds only, in the same top-left coordinates as screen capture.
bool uuli_front_bounds(pid_t pid, double *bounds) {
    @autoreleasepool {
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        for (NSDictionary *window in windows) {
            if ([window[(id)kCGWindowOwnerPID] intValue] != pid ||
                [window[(id)kCGWindowLayer] intValue] != 0 ||
                [window[(id)kCGWindowAlpha] doubleValue] <= 0)
                continue;
            CGRect rect;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(id)kCGWindowBounds], &rect) ||
                rect.size.width < 40 || rect.size.height < 40)
                continue;
            bounds[0] = rect.origin.x;
            bounds[1] = rect.origin.y;
            bounds[2] = rect.size.width;
            bounds[3] = rect.size.height;
            return true;
        }
        return false;
    }
}
