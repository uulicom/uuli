// Local label for the open pill. Never inspect the focused field or request access.
#import <ApplicationServices/ApplicationServices.h>
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <CommonCrypto/CommonDigest.h>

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


// The window list uses exactly the same front-to-back selection as screen.swift.
static NSDictionary *frontWindow(pid_t pid) {
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        if ([window[(id)kCGWindowOwnerPID] intValue] != pid ||
            [window[(id)kCGWindowLayer] intValue] != 0 ||
            [window[(id)kCGWindowAlpha] doubleValue] <= 0) continue;
        CGRect rect;
        if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(id)kCGWindowBounds], &rect) ||
            rect.size.width < 40 || rect.size.height < 40) continue;
        NSNumber *number = window[(id)kCGWindowNumber];
        if (number.unsignedIntValue)
            return @{@"id":number, @"frame":[NSValue valueWithRect:rect]};
    }
    return nil;
}

bool uuli_front_bounds(pid_t pid, double *bounds) {
    @autoreleasepool {
        NSDictionary *window = frontWindow(pid);
        if (!window) return false;
        CGRect rect = [window[@"frame"] rectValue];
        bounds[0] = rect.origin.x;
        bounds[1] = rect.origin.y;
        bounds[2] = rect.size.width;
        bounds[3] = rect.size.height;
        return true;
    }
}

static id attribute(id item, CFStringRef name) {
    if (!item || CFGetTypeID((__bridge CFTypeRef)item) != AXUIElementGetTypeID()) return nil;
    CFTypeRef value = NULL;
    AXUIElementRef element = (__bridge AXUIElementRef)item;
    AXUIElementSetMessagingTimeout(element, 0.06);
    if (AXUIElementCopyAttributeValue(element, name, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

// Stop at the page boundary. Never walk page content or inspect focused fields.
// Comparing AX objects distinguishes two tabs even when they show the same page.
static id pageElement(id window) {
    NSMutableArray *queue = [NSMutableArray arrayWithObject:window];
    double end = NSProcessInfo.processInfo.systemUptime + 0.15;
    for (NSUInteger i = 0; i < queue.count && i < 96; i++) {
        if (NSProcessInfo.processInfo.systemUptime >= end) break;
        id item = queue[i];
        NSString *role = attribute(item, kAXRoleAttribute);
        if ([role isEqual:@"AXWebArea"]) return item;
        if (i && ![role isEqual:@"AXGroup"] && ![role isEqual:@"AXScrollArea"] &&
            ![role isEqual:@"AXSplitGroup"] && ![role isEqual:@"AXTabGroup"] &&
            ![role isEqual:@"AXLayoutArea"] && ![role isEqual:@"AXUnknown"]) continue;
        NSArray *children = attribute(item, kAXChildrenAttribute);
        if (![children isKindOfClass:NSArray.class]) continue;
        for (id child in children) {
            if (queue.count >= 96) break;
            [queue addObject:child];
        }
    }
    return nil;
}

// Keep a digest only in native memory. Neither address nor title goes to diagnostics.
static NSData *fingerprint(id value) {
    NSString *string = [value isKindOfClass:NSURL.class] ? [value absoluteString] : value;
    if (![string isKindOfClass:NSString.class] || !string.length) return nil;
    NSData *data = [string dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    return [NSData dataWithBytes:digest length:sizeof(digest)];
}

static BOOL browser(NSRunningApplication *app) {
    NSArray *types = [NSBundle bundleWithURL:app.bundleURL].infoDictionary[@"CFBundleURLTypes"];
    for (NSDictionary *type in types)
        for (NSString *scheme in type[@"CFBundleURLSchemes"])
            if ([scheme.lowercaseString isEqual:@"https"] || [scheme.lowercaseString isEqual:@"http"]) return YES;
    return NO;
}

static NSDictionary *drawingTarget(pid_t pid) {
    NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (app.processIdentifier != pid || IsSecureEventInputEnabled()) return nil;
    NSDictionary *window = frontWindow(pid);
    if (!window) return nil;
    NSMutableDictionary *target = [window mutableCopy];
    target[@"pid"] = @(pid);
    id focused = nil;
    if (AXIsProcessTrusted()) {
        id application = CFBridgingRelease(AXUIElementCreateApplication(pid));
        focused = attribute(application, kAXFocusedWindowAttribute);
    }
    id page = focused ? pageElement(focused) : nil;
    NSData *document = fingerprint(attribute(page, kAXURLAttribute)) ?:
        fingerprint(attribute(focused, kAXDocumentAttribute));
    if (page) target[@"page"] = page;
    if (document) target[@"document"] = document;
    // Some browsers expose neither the page nor its document to Accessibility.
    // In that case retain the old conservative title check, never trust a PID alone.
    if (!page && !document && browser(app)) {
        NSData *label = fingerprint(attribute(focused, kAXTitleAttribute));
        if (!label) return nil;
        target[@"fallback"] = label;
    }
    if (NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != pid ||
        ![window isEqual:frontWindow(pid)]) return nil;
    return target;
}

static int compareDrawing(NSDictionary *before, NSDictionary *now) {
    if (!before || !now) return -1;
    if (![before[@"pid"] isEqual:now[@"pid"]] || ![before[@"id"] isEqual:now[@"id"]]) return -2;
    if (!before[@"frame"] || !now[@"frame"] ||
        !NSEqualSizes([before[@"frame"] rectValue].size, [now[@"frame"] rectValue].size)) return -3;
    for (NSString *key in @[@"page", @"document", @"fallback"]) {
        if (!before[key] && !now[key]) continue;
        if (!before[key] || !now[key]) return -1;
        if (![before[key] isEqual:now[key]]) return -4;
    }
    return 0;
}

// Only a verified single-window drawing may move. No identity or page data crosses the bridge.
static int checkFrame(NSDictionary *before, NSDictionary *now, double *frame) {
    int mismatch = compareDrawing(before, now);
    if (mismatch) return mismatch;
    if (!frame) return [before[@"frame"] isEqual:now[@"frame"]] ? 0 : -3;
    NSRect rect = [now[@"frame"] rectValue];
    frame[0] = rect.origin.x;
    frame[1] = rect.origin.y;
    frame[2] = rect.size.width;
    frame[3] = rect.size.height;
    return 0;
}

int uuli_drawing_target(pid_t pid, int expected, double *frame) {
    @autoreleasepool {
        static NSDictionary *pictured;
        static int generation;
        static double until;
        NSDictionary *now = drawingTarget(pid);
        if (!now) return -1;
        @synchronized ([NSWorkspace class]) {
            double time = NSProcessInfo.processInfo.systemUptime;
            if (time >= until) pictured = nil;
            if (expected) {
                if (expected != generation || !pictured) return -1;
                int mismatch = checkFrame(pictured, now, frame);
                if (!mismatch) until = time + 600;
                return mismatch ?: generation;
            }
            generation = generation == INT_MAX ? 1 : generation + 1;
            pictured = now;
            until = time + 600;
            return generation;
        }
    }
}

// Only the current display, only when there's no external window target.
// Return bounds and a layout stamp, never a list of apps or their titles.
uint32_t uuli_monitor_target(pid_t pid, uint32_t display, double *bounds) {
    @autoreleasepool {
        NSRunningApplication *active = NSWorkspace.sharedWorkspace.frontmostApplication;
        if (IsSecureEventInputEnabled() || active.processIdentifier != pid) return 0;
        if (!display || !CGDisplayIsActive(display)) display = CGMainDisplayID();
        CGRect frame = CGDisplayBounds(display);
        if (CGRectIsEmpty(frame)) return 0;
        NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        if (!list) return 0;
        NSMutableString *signature = [NSMutableString stringWithFormat:@"%u:%@", display, NSStringFromRect(frame)];
        for (NSDictionary *w in list) {
            if ([w[(id)kCGWindowLayer] intValue] != 0 || [w[(id)kCGWindowAlpha] doubleValue] <= 0) continue;
            // A visible external window, even one too small to capture, has priority.
            // Do not broaden the request if its individual capture subsequently fails.
            if (pid && pid != getpid() && [w[(id)kCGWindowOwnerPID] intValue] == pid) return 0;
            CGRect r;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(id)kCGWindowBounds], &r)) return 0;
            if (CGRectIntersectsRect(frame, r))
                [signature appendFormat:@"|%@:%@:%@:%@", w[(id)kCGWindowOwnerPID],
                    w[(id)kCGWindowNumber], NSStringFromRect(r), w[(id)kCGWindowName] ?: @""];
        }
        bounds[0] = frame.origin.x; bounds[1] = frame.origin.y;
        bounds[2] = frame.size.width; bounds[3] = frame.size.height;
        uint32_t stamp = 0;
        [fingerprint(signature) getBytes:&stamp length:sizeof(stamp)];
        return stamp ?: 1;
    }
}
