// Exercise layout without opening a window or requesting Accessibility.
#import <assert.h>
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

static NSApplication *testApp;
@interface TestWorkspace : NSWorkspace
@property(class, readonly) TestWorkspace *sharedWorkspace;
@end
@implementation TestWorkspace
+ (TestWorkspace *)sharedWorkspace { return (id)testApp; }
@end
#define NSWorkspace TestWorkspace
#define NSApp testApp
#define IsSecureEventInputEnabled() false
#define CGEventSourceCounterForEventType(source, type) 0
#import "../src-tauri/src/pill/window.m"
BOOL uuli_matches_front(NSString *name, NSRunningApplication *app) { return NO; }
NSRunningApplication *uuli_open_application(NSURL *url) { return nil; }

// Stand in for the dashboard, its screen and the key window without a GUI session.
@interface TestDesktop : NSObject
@property CGRect frame;
@property BOOL focused;
@property BOOL sheet;
@property BOOL minimized;
@property BOOL activated;
@property BOOL closed;
@property BOOL hidden;
@property BOOL disabled;
@property BOOL secondWindow;
@end
@implementation TestDesktop
- (id)keyWindow { return self.focused ? self : nil; }
- (id)modalWindow { return nil; }
- (id)attachedSheet { return self.sheet ? self : nil; }
- (id)sheetParent { return nil; }
- (BOOL)isVisible { return YES; }
- (BOOL)isMiniaturized { return self.minimized; }
- (id)frontmostApplication { return self; }
- (pid_t)processIdentifier { return getpid(); }
- (BOOL)isHidden { return self.hidden; }
- (BOOL)canBecomeMainWindow { return YES; }
- (NSArray *)windows { return self.secondWindow ? @[self, [TestDesktop new]] : @[self]; }
- (id)standardWindowButton:(NSWindowButton)button { return self; }
- (BOOL)isEnabled { return !self.disabled; }
- (void)miniaturize:(id)sender { self.minimized = YES; }
- (void)performClose:(id)sender { self.closed = YES; }
- (void)hide:(id)sender { self.hidden = YES; }
- (void)deminiaturize:(id)sender { self.minimized = NO; }
- (void)makeKeyAndOrderFront:(id)sender { self.focused = YES; }
- (void)activate { self.activated = YES; }
- (void)activateIgnoringOtherApps:(BOOL)ignore { self.activated = YES; }
- (NSWindowStyleMask)styleMask { return NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskClosable; }
- (id)screen { return self; }
- (CGRect)visibleFrame { return CGRectMake(0, 25, 1512, 900); }
- (CGSize)contentMinSize { return CGSizeMake(860, 620); }
- (CGSize)minSize { return CGSizeZero; }
- (CGRect)frameRectForContentRect:(CGRect)rect { return rect; }
- (void)setFrame:(CGRect)rect display:(BOOL)display { self.frame = rect; }
@end

static bool current(unsigned int token) { return token == 42; }

// Go through the same target selection as a spoken command.
static int apply(const char *verb) {
    dispatch_sync(queue(), ^{
        held = 42;
        owner = getpid();
        pressed = 0;
    });
    return uuli_window_apply(verb, "", 42, current, current);
}

int main(void) {
    @autoreleasepool {
        CGRect screen = CGRectMake(-1920, 120, 1920, 1000);
        CGRect space = flipped(screen);
        assert(CGRectEqualToRect(flipped(space), screen));
        assert(CGRectEqualToRect(flipped(tile(space, @"right")), CGRectMake(-960, 120, 960, 1000)));
        assert(CGRectEqualToRect(flipped(tile(space, @"top-left")), CGRectMake(-1920, 620, 960, 500)));
        assert(CGRectEqualToRect(flipped(tile(space, @"bottom-right")), CGRectMake(-960, 120, 960, 500)));
        assert(CGRectEqualToRect(flipped(tile(space, @"maximize")), screen));
        CGRect small = CGRectMake(0, 25, 1512, 900);
        CGSize min = CGSizeMake(860, 620);
        CGRect goal = fitFrame(small, tile(small, @"bottom-right"), min);
        assert(CGRectEqualToRect(goal, CGRectMake(652, 305, 860, 620)));
        assert(CGRectIsEmpty(fitFrame(small, tile(small, @"right"), CGSizeMake(1600, 620))));
        assert(CGRectEqualToRect(placementFrame(small, goal, @"here"), goal));
        assert(!dashboardAvailable(nil));
        TestDesktop *window = [TestDesktop new];
        testApp = (id)window;
        window.focused = YES;
        uuli_voice_dashboard((__bridge void *)window);
        dashboardHold = 42;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
            @autoreleasepool {
                BOOL (^yes)(void) = ^BOOL{ return YES; };
                assert(controlDashboard(@"right", 41, YES, NO, 0, yes) == 0);
                assert(controlDashboard(@"right", 42, YES, NO, 0, ^BOOL{ return NO; }) == 0);
                assert(CGRectIsEmpty(window.frame));
                assert(controlDashboard(@"right", 42, YES, NO, 0, yes) == 1);
                CGRect right = CGRectMake(652, 25, 860, 900);
                assert(CGRectEqualToRect(window.frame, right));
                window.focused = NO;
                assert(controlDashboard(@"left", 42, YES, NO, 0, yes) == 0);
                window.sheet = YES;
                assert(controlDashboard(@"left", 42, NO, NO, 0, yes) == 3);
                assert(CGRectEqualToRect(window.frame, right));
                window.sheet = NO;
                window.focused = YES;
                window.disabled = YES;
                assert(apply("minimize") == 3 && !window.minimized);
                assert(apply("close") == 3 && !window.closed);
                window.disabled = NO;
                assert(apply("minimize") == 1 && window.minimized);
                assert(uuli_window_apply("minimize", "", 42, current, current) == 0);
                assert(controlDashboard(@"", 43, NO, YES, 0, yes) == 1);
                assert(window.activated && window.focused && !window.minimized);
                assert(CGRectEqualToRect(window.frame, right));
                window.focused = NO;
                assert(apply("quit") == 0);
                assert(controlDashboard(@"hide", 42, NO, NO, 0, yes) == 0 && !window.hidden);
                window.secondWindow = YES;
                assert(controlDashboard(@"close", 42, NO, NO, 0, yes) == 7 && !window.closed);
                window.secondWindow = NO;
                assert(controlDashboard(@"minimize", 42, NO, NO, 0, yes) == 1 && window.minimized);
                window.minimized = NO;
                window.focused = YES;
                assert(apply("quit") == 9);
                assert(apply("close") == 1 && window.closed);
                assert(apply("hide") == 1 && window.hidden);
                exit(0);
            }
        });
        dispatch_main();
    }
}
