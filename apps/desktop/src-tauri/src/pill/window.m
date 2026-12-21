// Only an explicit app name can target a background window. Never send a shortcut,
// press a confirmation button, or close a different tab after focus changes.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>

extern BOOL uuli_matches_front(NSString *spoken, NSRunningApplication *app);

static id readAX(AXUIElementRef item, CFStringRef key) {
    CFTypeRef result = NULL;
    if (!item || AXUIElementCopyAttributeValue(item, key, &result) != kAXErrorSuccess)
        return nil;
    return CFBridgingRelease(result);
}

static id element(id value) {
    if (!value || CFGetTypeID((__bridge CFTypeRef)value) != AXUIElementGetTypeID())
        return nil;
    AXUIElementSetMessagingTimeout((__bridge AXUIElementRef)value, 0.25);
    return value;
}

static id focused(pid_t pid) {
    AXUIElementRef app = AXUIElementCreateApplication(pid);
    AXUIElementSetMessagingTimeout(app, 0.25);
    id result = element(readAX(app, kAXFocusedWindowAttribute));
    CFRelease(app);
    return result;
}

static uint32_t clicks(void) {
    return CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventLeftMouseDown);
}

static dispatch_queue_t queue(void) {
    static dispatch_queue_t q;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ q = dispatch_queue_create("ai.uuli.dev.window", DISPATCH_QUEUE_SERIAL); });
    return q;
}

// Main thread only. The HUD, loading screen, preview and panels never register.
static __weak NSWindow *dashboard;
static unsigned int dashboardHold;

void uuli_voice_dashboard(void *window) {
    dashboard = (__bridge NSWindow *)window;
    dashboardHold = 0;
}

static BOOL dashboardAvailable(NSWindow *w) {
    return w && ![w isKindOfClass:NSPanel.class] && !w.attachedSheet && !w.sheetParent &&
        !NSApp.modalWindow;
}

static BOOL dashboardFocused(NSWindow *w) {
    return dashboardAvailable(w) && w.visible && !w.miniaturized && NSApp.keyWindow == w;
}

static unsigned int held;
static id original;
static pid_t owner;
static uint32_t pressed;
static CGDirectDisplayID selectedDisplay;
static CGDirectDisplayID pointerDisplay(void);

static uint32_t keyDowns(void) {
    return CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventKeyDown);
}

// Avoid delaying the start of the microphone on an unresponsive app.
void uuli_window_begin(unsigned int token, pid_t pid) {
    uint32_t count = clicks();
    CGDirectDisplayID display = pointerDisplay();
    if (pid == getpid()) {
        void (^capture)(void) = ^{
            dashboardHold = dashboardFocused(dashboard) && !IsSecureEventInputEnabled() ? token : 0;
        };
        if (NSThread.isMainThread) capture();
        else dispatch_async(dispatch_get_main_queue(), capture);
    }
    dispatch_async(queue(), ^{
      @autoreleasepool {
        held = token;
        owner = pid;
        pressed = count;
        selectedDisplay = display;
        original = nil;
        if (pid > 0 && pid != getpid() && AXIsProcessTrusted() && !IsSecureEventInputEnabled() &&
            NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == pid)
            original = focused(pid);
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 660 * NSEC_PER_SEC), queue(), ^{
          if (held == token) original = nil;
        });
      }
    });
}

static BOOL readFrame(AXUIElementRef w, CGRect *r) {
    id position = readAX(w, kAXPositionAttribute);
    id size = readAX(w, kAXSizeAttribute);
    return position && size && CFGetTypeID((__bridge CFTypeRef)position) == AXValueGetTypeID() &&
        CFGetTypeID((__bridge CFTypeRef)size) == AXValueGetTypeID() &&
        AXValueGetValue((__bridge AXValueRef)position, kAXValueCGPointType, &r->origin) &&
        AXValueGetValue((__bridge AXValueRef)size, kAXValueCGSizeType, &r->size) &&
        !CGRectIsEmpty(*r);
}

// Both the window and the returned frame are in AX points from the primary
// display's upper left. Other displays can have negative origins on either axis.
static CGRect usableFrame(CGRect window) {
    __block CGRect best = CGRectZero;
    dispatch_sync(dispatch_get_main_queue(), ^{
      NSArray<NSScreen *> *screens = NSScreen.screens;
      CGFloat top = NSMaxY(screens.firstObject.frame);
      CGFloat largest = 0;
      for (NSScreen *screen in screens) {
          NSRect frame = screen.frame;
          frame.origin.y = top - NSMaxY(frame);
          CGRect overlap = CGRectIntersection(frame, window);
          CGFloat area = overlap.size.width * overlap.size.height;
          if (area <= largest) continue;
          largest = area;
          best = screen.visibleFrame;
          best.origin.y = top - CGRectGetMaxY(best);
      }
    });
    return best;
}

static CGRect tile(CGRect space, NSString *action) {
    if ([action isEqual:@"maximize"]) return space;
    BOOL right = [action hasSuffix:@"right"];
    BOOL left = [action hasSuffix:@"left"];
    BOOL top = [action hasPrefix:@"top"];
    BOOL bottom = [action hasPrefix:@"bottom"];
    if (!left && !right && !top && !bottom) return CGRectZero;
    CGFloat x = floor(space.size.width / 2), y = floor(space.size.height / 2);
    if (left) space.size.width = x;
    if (right) { space.origin.x += x; space.size.width -= x; }
    if (top) space.size.height = y;
    if (bottom) { space.origin.y += y; space.size.height -= y; }
    return space;
}

static BOOL writable(AXUIElementRef w, CFStringRef key) {
    Boolean ok = false;
    return AXUIElementIsAttributeSettable(w, key, &ok) == kAXErrorSuccess && ok;
}

// Keep the chosen edge when a window cannot shrink to half a screen.
static CGRect fitFrame(CGRect space, CGRect goal, CGSize minimum) {
    if (CGRectIsEmpty(goal) || minimum.width > space.size.width || minimum.height > space.size.height)
        return CGRectZero;
    goal.size.width = MAX(goal.size.width, minimum.width);
    goal.size.height = MAX(goal.size.height, minimum.height);
    goal.origin.x = MIN(goal.origin.x, CGRectGetMaxX(space) - goal.size.width);
    goal.origin.y = MIN(goal.origin.y, CGRectGetMaxY(space) - goal.size.height);
    return goal;
}

static BOOL setFrame(AXUIElementRef w, CGRect r) {
    AXValueRef size = AXValueCreate(kAXValueCGSizeType, &r.size);
    AXValueRef pos = AXValueCreate(kAXValueCGPointType, &r.origin);
    // Shrink before moving right or down. Grow again after crossing a screen edge.
    AXUIElementSetAttributeValue(w, kAXSizeAttribute, size);
    BOOL moved = AXUIElementSetAttributeValue(w, kAXPositionAttribute, pos) == kAXErrorSuccess;
    if (moved) AXUIElementSetAttributeValue(w, kAXSizeAttribute, size);
    CFRelease(pos);
    CFRelease(size);
    return moved;
}

static BOOL nearFrame(CGRect a, CGRect b) {
    return fabs(a.origin.x-b.origin.x) <= 2 && fabs(a.origin.y-b.origin.y) <= 2 &&
        fabs(a.size.width-b.size.width) <= 2 && fabs(a.size.height-b.size.height) <= 2;
}

// Never activate an app to discover its windows. Layout commands may use
// the app's own focused window. Closing always requires one standard window.
static NSRunningApplication *namedApp(NSString *name, BOOL *multiple) {
    NSRunningApplication *match = nil;
    for (NSRunningApplication *candidate in NSWorkspace.sharedWorkspace.runningApplications) {
        if (candidate.terminated ||
            candidate.activationPolicy != NSApplicationActivationPolicyRegular ||
            !uuli_matches_front(name, candidate)) continue;
        if (match) { *multiple = YES; return nil; }
        match = candidate;
    }
    return match;
}

static id backgroundWindow(pid_t pid, BOOL layout, BOOL *multiple) {
    AXUIElementRef app = AXUIElementCreateApplication(pid);
    AXUIElementSetMessagingTimeout(app, 0.25);
    id main = layout ? element(readAX(app, kAXFocusedWindowAttribute)) : nil;
    if (layout && !main) main = element(readAX(app, kAXMainWindowAttribute));
    NSArray *windows = readAX(app, kAXWindowsAttribute);
    CFRelease(app);
    id match = nil;
    for (id value in windows) {
        id window = element(value);
        if (![readAX((__bridge AXUIElementRef)window, kAXSubroleAttribute) isEqual:@"AXStandardWindow"])
            continue;
        if (layout && [readAX((__bridge AXUIElementRef)window, kAXMinimizedAttribute) boolValue])
            continue;
        if (main && CFEqual((__bridge CFTypeRef)window, (__bridge CFTypeRef)main)) {
            *multiple = NO;
            return window;
        }
        if (match) *multiple = YES;
        match = window;
    }
    return match;
}

static BOOL canMinimize(AXUIElementRef w) {
    return [readAX(w, kAXSubroleAttribute) isEqual:@"AXStandardWindow"] &&
        [readAX(w, kAXMinimizedAttribute) isEqual:@NO] &&
        ![readAX(w, CFSTR("AXFullScreen")) boolValue] &&
        ![readAX(w, kAXModalAttribute) boolValue] && ![readAX(w, CFSTR("AXSheets")) count] &&
        writable(w, kAXMinimizedAttribute);
}

// Minimize standard windows only. Keep the foreground app until last so we
// can stop immediately when the person starts working in another app.
static int minimizeAll(NSArray<NSRunningApplication *> *apps, pid_t front, BOOL (^active)(void)) {
    __block BOOL changed = NO;
    BOOL failed = NO;
    NSMutableArray *pending = [NSMutableArray array];
    for (int pass = 0; pass < 2; ++pass) {
        for (NSRunningApplication *app in apps) {
            pid_t pid = app.processIdentifier;
            if ((pid == front) != pass || app.terminated || app.hidden ||
                app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
            if (!active()) return 0;
            if (pid == getpid()) {
                // The dashboard can minimize. Never touch our nonactivating panels.
                dispatch_sync(dispatch_get_main_queue(), ^{
                  for (NSWindow *window in NSApp.windows) {
                      if ([window isKindOfClass:NSPanel.class] || !window.visible ||
                          window.miniaturized || window.attachedSheet || window.sheetParent ||
                          !(window.styleMask & NSWindowStyleMaskMiniaturizable) ||
                          (window.styleMask & NSWindowStyleMaskFullScreen) || !active()) continue;
                      [window miniaturize:nil];
                      changed = YES;
                  }
                });
                continue;
            }
            AXUIElementRef application = AXUIElementCreateApplication(pid);
            AXUIElementSetMessagingTimeout(application, 0.25);
            NSArray *windows = readAX(application, kAXWindowsAttribute);
            CFRelease(application);
            if (!windows && !app.terminated) failed = YES;
            for (id item in windows) {
                if (!active()) return 0;
                id window = element(item);
                AXUIElementRef w = (__bridge AXUIElementRef)window;
                if (!canMinimize(w)) continue;
                if (!active()) return 0;
                AXUIElementSetAttributeValue(w, kAXMinimizedAttribute, kCFBooleanTrue);
                [pending addObject:window];
            }
        }
    }
    // AppKit can acknowledge another minimize during a Dock animation and
    // leave that window open. Recheck the same handles, retry only those left.
    for (int attempt = 0; pending.count && attempt < 4; ++attempt) {
        for (int i = 0; i < 10; ++i) {
            if (!active()) return 0;
            [NSThread sleepForTimeInterval:0.05];
        }
        for (id window in pending.copy) {
            if (!active()) return 0;
            AXUIElementRef w = (__bridge AXUIElementRef)window;
            if ([readAX(w, kAXMinimizedAttribute) boolValue]) {
                changed = YES;
                [pending removeObject:window];
            } else if (attempt < 3 && canMinimize(w) && active()) {
                AXUIElementSetAttributeValue(w, kAXMinimizedAttribute, kCFBooleanTrue);
            }
        }
    }
    if (pending.count) failed = YES;
    if (failed) return changed ? 6 : 5;
    return changed ? 1 : 3;
}

// Keep only a display ID from the press. A changing Dock or menu bar can
// change the usable frame between the start of the hold and the launch.
static CGDirectDisplayID pointerDisplay(void) {
    CGEventRef event = CGEventCreate(NULL);
    if (!event) return kCGNullDirectDisplay;
    CGPoint point = CGEventGetLocation(event);
    CFRelease(event);
    CGDirectDisplayID screen;
    uint32_t count = 0;
    if (CGGetDisplaysWithPoint(point, 1, &screen, &count) || !count) return kCGNullDirectDisplay;
    return screen;
}

static CGRect displayFrame(CGDirectDisplayID display) {
    __block CGRect result = CGRectZero;
    dispatch_sync(dispatch_get_main_queue(), ^{
      NSArray<NSScreen *> *screens = NSScreen.screens;
      for (NSScreen *screen in screens) {
          if ([screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue] != display) continue;
          result = screen.visibleFrame;
          result.origin.y = NSMaxY(screens.firstObject.frame) - NSMaxY(result);
          break;
      }
    });
    return result;
}

static CGRect placementFrame(CGRect space, CGRect before, NSString *placement) {
    if (![placement isEqual:@"here"]) return tile(space, placement);
    if (CGRectContainsRect(space, before)) return before;
    CGFloat width = MIN(before.size.width, space.size.width);
    CGFloat height = MIN(before.size.height, space.size.height);
    return CGRectMake(floor(CGRectGetMidX(space) - width / 2), floor(CGRectGetMidY(space) - height / 2),
                      width, height);
}

// AppKit measures up from the bottom. Reflect both rectangles for the shared layout.
static CGRect flipped(CGRect r) {
    r.origin.y = -CGRectGetMaxY(r);
    return r;
}

// Use the registered dashboard directly. Never ask Accessibility to control our own process.
static int controlDashboard(NSString *action, unsigned int token, BOOL focusedAtStart,
                            BOOL opening, CGDirectDisplayID display, BOOL (^allowed)(void)) {
    __block int result = 0;
    dispatch_sync(dispatch_get_main_queue(), ^{
        NSWindow *w = dashboard;
        if (focusedAtStart && (dashboardHold != token || !dashboardFocused(w))) return;
        if (!dashboardAvailable(w) || (!opening && (!w.visible || w.miniaturized))) {
            result = 3;
            return;
        }
        if (!opening && ([action isEqual:@"hide"] || [action isEqual:@"quit"])) {
            if (!focusedAtStart || !allowed()) return;
            // The shell handles Quit just like its menu item, including runtime cleanup.
            if ([action isEqual:@"quit"]) { result = 9; return; }
            [NSApp hide:nil];
            result = 1;
            return;
        }
        if (!opening && [action isEqual:@"close"]) {
            if (!focusedAtStart) {
                for (NSWindow *other in NSApp.windows) {
                    if (other != w && ![other isKindOfClass:NSPanel.class] &&
                        other.canBecomeMainWindow && (other.visible || other.miniaturized)) {
                        result = 7;
                        return;
                    }
                }
            }
            if (![w standardWindowButton:NSWindowCloseButton].enabled) { result = 3; return; }
            if (!allowed()) return;
            [w performClose:nil];
            result = 1;
            return;
        }
        if (action.length && (w.styleMask & NSWindowStyleMaskFullScreen)) { result = 3; return; }
        if (!opening && [action isEqual:@"minimize"]) {
            if (!(w.styleMask & NSWindowStyleMaskMiniaturizable) ||
                ![w standardWindowButton:NSWindowMiniaturizeButton].enabled) { result = 3; return; }
            if (!allowed()) return;
            [w miniaturize:nil];
            result = 1;
            return;
        }
        CGRect goal = CGRectZero;
        if (action.length) {
            NSScreen *screen = w.screen;
            if (opening) {
                screen = nil;
                for (NSScreen *s in NSScreen.screens)
                    if ([s.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == display) {
                        screen = s;
                        break;
                    }
            }
            if (!screen || !(w.styleMask & NSWindowStyleMaskResizable)) { result = 3; return; }
            NSSize min = [w frameRectForContentRect:(NSRect){NSZeroPoint, w.contentMinSize}].size;
            min.width = MAX(min.width, w.minSize.width);
            min.height = MAX(min.height, w.minSize.height);
            CGRect space = flipped(screen.visibleFrame);
            goal = flipped(fitFrame(space, placementFrame(space, flipped(w.frame), action), min));
            if (CGRectIsEmpty(goal)) { result = 6; return; }
        }
        if (!allowed()) return;
        if (opening) {
            if (NSApp.hidden) [NSApp unhide:nil];
            if (w.miniaturized) [w deminiaturize:nil];
            [w makeKeyAndOrderFront:nil];
            if ([NSApp respondsToSelector:@selector(activate)]) [NSApp performSelector:@selector(activate)];
            else [NSApp activateIgnoringOtherApps:YES];
        }
        if (action.length && !nearFrame(w.frame, goal)) [w setFrame:goal display:YES];
        result = !action.length || nearFrame(w.frame, goal) ? 1 : 6;
    });
    return result;
}

static int placeWindow(pid_t pid, CGDirectDisplayID display, NSString *placement, BOOL (^active)(void)) {
    // An app may have just launched or be restoring its minimized main window.
    NSTimeInterval start = NSProcessInfo.processInfo.systemUptime;
    id restored = nil;
    while (NSProcessInfo.processInfo.systemUptime - start < 4) {
        if (!active()) return 6;
        id window = focused(pid);
        if (!window) {
            AXUIElementRef app = AXUIElementCreateApplication(pid);
            AXUIElementSetMessagingTimeout(app, 0.25);
            NSArray *windows = readAX(app, kAXWindowsAttribute);
            CFRelease(app);
            if (windows.count == 1) window = element(windows.firstObject);
        }
        AXUIElementRef w = (__bridge AXUIElementRef)window;
        if (w && (!restored || CFEqual((__bridge CFTypeRef)restored, w))) {
            if ([readAX(w, kAXModalAttribute) boolValue] || [readAX(w, CFSTR("AXSheets")) count] ||
                [readAX(w, CFSTR("AXFullScreen")) boolValue]) return 6;
            CGRect before;
            NSString *role = readAX(w, kAXSubroleAttribute);
            BOOL standard = [role isEqual:@"AXStandardWindow"];
            if ([readAX(w, kAXMinimizedAttribute) boolValue]) {
                // AppKit may report a minimized standard window as AXDialog.
                // Restore only a minimizable window. Require standard again to move it.
                if (!restored && NSProcessInfo.processInfo.systemUptime - start > 0.35 &&
                    (standard || ([role isEqual:@"AXDialog"] && readAX(w, kAXMinimizeButtonAttribute)))) {
                    if (!active() ||
                        AXUIElementSetAttributeValue(w, kAXMinimizedAttribute, kCFBooleanFalse) != kAXErrorSuccess)
                        return 6;
                    restored = window;
                }
            } else if (standard && readFrame(w, &before)) {
                CGRect space = displayFrame(display);
                if (CGRectIsEmpty(space)) return 6;
                CGRect goal = placementFrame(space, before, placement);
                if (CGRectIsEmpty(goal) || !active()) return 6;
                if (nearFrame(before, goal)) return 1;
                if (!writable(w, kAXPositionAttribute)) return 6;
                // The Dock may still be restoring the previous frame even after
                // AXMinimized becomes false. Verify the final frame after settling.
                for (int attempt = 0; attempt < 3; ++attempt) {
                    id now = focused(pid);
                    if ((now && !CFEqual((__bridge CFTypeRef)now, w)) ||
                        ![readAX(w, kAXSubroleAttribute) isEqual:@"AXStandardWindow"] ||
                        [readAX(w, CFSTR("AXSheets")) count] || !active()) return 6;
                    if (!setFrame(w, goal)) return 6;
                    [NSThread sleepForTimeInterval:0.15];
                    CGRect actual;
                    if (readFrame(w, &actual) && nearFrame(actual, goal)) return 1;
                }
                return 8;
            }
        }
        [NSThread sleepForTimeInterval:0.06];
    }
    return 6;
}

extern NSRunningApplication *uuli_open_application(NSURL *url);

// A window in the Dock still has a frame. Set it before asking the app
// to open, so the Dock can animate straight to the requested display.
static void prepareMinimized(NSRunningApplication *app, CGRect space, NSString *placement,
                             BOOL (^active)(void)) {
    AXUIElementRef application = AXUIElementCreateApplication(app.processIdentifier);
    AXUIElementSetMessagingTimeout(application, 0.25);
    NSArray *windows = readAX(application, kAXWindowsAttribute);
    CFRelease(application);
    if (windows.count != 1 || app.terminated || CGRectIsEmpty(space)) return;
    id window = element(windows.firstObject);
    AXUIElementRef w = (__bridge AXUIElementRef)window;
    NSString *role = readAX(w, kAXSubroleAttribute);
    CGRect before;
    if (!([role isEqual:@"AXStandardWindow"] ||
          ([role isEqual:@"AXDialog"] && readAX(w, kAXMinimizeButtonAttribute))) ||
        [readAX(w, kAXModalAttribute) boolValue] || [readAX(w, CFSTR("AXSheets")) count] ||
        [readAX(w, CFSTR("AXFullScreen")) boolValue] ||
        !readFrame(w, &before) || !writable(w, kAXPositionAttribute)) return;
    CGRect goal = placementFrame(space, before, placement);
    if (CGRectIsEmpty(goal) || nearFrame(before, goal) ||
        ![readAX(w, kAXMinimizedAttribute) boolValue] || !active()) return;
    setFrame(w, goal);
}

int uuli_launch_placed(NSURL *url, NSString *placement, unsigned int token,
                       bool confirmed, bool (*active)(unsigned int)) {
    __block CGDirectDisplayID display = kCGNullDirectDisplay;
    __block pid_t initial = 0;
    __block uint32_t count = 0;
    dispatch_sync(queue(), ^{
      if (held != token) return;
      display = selectedDisplay;
      count = pressed;
      initial = owner;
      original = nil;
      held = 0;
    });
    if (!initial || (placement.length && (!display || CGRectIsEmpty(displayFrame(display))))) return 0;
    uint32_t keys = keyDowns();
    BOOL (^uninterrupted)(void) = ^BOOL{
        return active(token) && clicks() == count && keyDowns() == keys && !IsSecureEventInputEnabled();
    };
    if (confirmed) count = clicks();
    if (NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != initial || !uninterrupted())
        return 0;
    if ([url.URLByResolvingSymlinksInPath isEqual:NSBundle.mainBundle.bundleURL.URLByResolvingSymlinksInPath]) {
        int status = controlDashboard(placement, token, NO, YES, display, ^BOOL{
            return uninterrupted() && NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == initial;
        });
        return status == 1 ? 1 : status == 6 ? 8 : 0;
    }
    if (!AXIsProcessTrusted()) return 7;
    NSString *bundle = [NSBundle bundleWithURL:url].bundleIdentifier;
    NSArray *running = bundle ? [NSRunningApplication runningApplicationsWithBundleIdentifier:bundle] : @[];
    NSRunningApplication *existing = running.firstObject;
    if (running.count == 1 && existing.processIdentifier != getpid() &&
        [existing.bundleURL.URLByResolvingSymlinksInPath isEqual:url.URLByResolvingSymlinksInPath]) {
        prepareMinimized(existing, displayFrame(display), placement, ^BOOL{
            return uninterrupted() && NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == initial;
        });
    }
    if (NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != initial || !uninterrupted())
        return 0;
    NSRunningApplication *app = uuli_open_application(url);
    if (!app) return 4;
    if (![app.bundleURL.URLByResolvingSymlinksInPath isEqual:url.URLByResolvingSymlinksInPath]) return 6;
    pid_t pid = app.processIdentifier;
    NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
    // Only the requested app may take over from the original foreground app.
    for (int i = 0; i < 40; i++) {
        pid_t front = workspace.frontmostApplication.processIdentifier;
        if (!uninterrupted() || app.terminated) return 6;
        if (front == pid)
            return placeWindow(pid, display, placement, ^BOOL{
                return uninterrupted() && !app.terminated && workspace.frontmostApplication.processIdentifier == pid;
            });
        if (front != initial) return 6;
        [NSThread sleepForTimeInterval:0.05];
    }
    return 6;
}

int uuli_window_apply(const char *verb, const char *name, unsigned int token,
                      bool (*current)(unsigned int), bool (*active)(unsigned int)) {
    @autoreleasepool {
        if (NSThread.isMainThread || IsSecureEventInputEnabled()) return 0;
        __block id target;
        __block pid_t pid = 0;
        __block uint32_t count = 0;
        dispatch_sync(queue(), ^{
          if (held != token) return;
          pid = owner;
          count = pressed;
          target = original;
          original = nil;
          held = 0;
        });
        if (pid <= 0 || clicks() != count) return 0;
        NSString *action = [NSString stringWithUTF8String:verb];
        NSString *spoken = [NSString stringWithUTF8String:name];
        NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
        if (app.processIdentifier != pid) return 0;
        if ([action isEqual:@"minimize-all"]) {
            if (!AXIsProcessTrusted()) return 2;
            uint32_t keys = keyDowns();
            if (spoken.length || !current(token)) return 0;
            return minimizeAll(NSWorkspace.sharedWorkspace.runningApplications, pid, ^BOOL{
                return active(token) && clicks() == count && keyDowns() == keys &&
                    !IsSecureEventInputEnabled() &&
                    NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == pid;
            });
        }
        BOOL multiple = NO;
        BOOL background = spoken.length && !uuli_matches_front(spoken, app);
        BOOL layout = ![action isEqual:@"close"] && ![action isEqual:@"quit"] && ![action isEqual:@"hide"];
        if (background) {
            if (!layout && ![action isEqual:@"close"]) return 4;
            app = namedApp(spoken, &multiple);
            if (!app) return multiple ? 7 : 8;
            pid = app.processIdentifier;
        }
        if (pid == getpid()) {
            return controlDashboard(action, token, !background, NO, 0, ^BOOL{
                return clicks() == count && !IsSecureEventInputEnabled() && current(token);
            });
        }
        if (!AXIsProcessTrusted()) return 2;
        if (app.activationPolicy != NSApplicationActivationPolicyRegular) return 0;
        if (background) {
            target = backgroundWindow(pid, layout, &multiple);
            if (multiple) return 7;
        }
        if (!target) return 3;
        AXUIElementRef w = (__bridge AXUIElementRef)target;
        if (![readAX(w, kAXSubroleAttribute) isEqual:@"AXStandardWindow"] ||
            [readAX(w, kAXModalAttribute) boolValue] || [readAX(w, CFSTR("AXSheets")) count])
            return 3;
        BOOL quit = [action isEqual:@"quit"], hide = [action isEqual:@"hide"];
        BOOL close = [action isEqual:@"close"], minimize = [action isEqual:@"minimize"];
        CGRect before = CGRectZero, goal = CGRectZero;
        id button = nil;
        if (close) {
            button = element(readAX(w, kAXCloseButtonAttribute));
            if (!button || ![readAX((__bridge AXUIElementRef)button, kAXEnabledAttribute) boolValue])
                return 3;
        } else if (minimize) {
            if (!writable(w, kAXMinimizedAttribute)) return 3;
        } else if (!quit && !hide) {
            if ([readAX(w, CFSTR("AXFullScreen")) boolValue] || !readFrame(w, &before) ||
                !writable(w, kAXPositionAttribute) || !writable(w, kAXSizeAttribute)) return 3;
            goal = tile(usableFrame(before), action);
            if (CGRectIsEmpty(goal)) return 3;
        }
        id now = background ? backgroundWindow(pid, layout, &multiple) : focused(pid);
        if (multiple) return 7;
        if (app.terminated) return 0;
        if (!now || !CFEqual((__bridge CFTypeRef)target, (__bridge CFTypeRef)now) ||
            clicks() != count || IsSecureEventInputEnabled() || !current(token)) return 0;
        if (quit) return [app terminate] ? 1 : 5;
        if (hide) return [app hide] ? 1 : 5;
        if (close)
            return AXUIElementPerformAction((__bridge AXUIElementRef)button, kAXPressAction) == kAXErrorSuccess ? 1 : 5;
        if (minimize)
            return AXUIElementSetAttributeValue(w, kAXMinimizedAttribute, kCFBooleanTrue) == kAXErrorSuccess ? 1 : 5;
        if (nearFrame(before, goal)) return 1;
        BOOL moved = setFrame(w, goal);
        for (int i = 0; moved && i < 6; ++i) {
            CGRect actual;
            if (readFrame(w, &actual) && nearFrame(actual, goal)) return 1;
            [NSThread sleepForTimeInterval:0.04];
        }
        return 6;
    }
}
