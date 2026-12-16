// No live Messages app, clipboard or user data.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <assert.h>

// Fake the AX tree using opaque element identities. No system attributes are read.
static id app, window, sidebar, transcript, group, editor, focused;
static NSString *contents;
static id selection;
static AXError attribute(AXUIElementRef ref, CFStringRef key, CFTypeRef *value) {
    id e = (__bridge id)ref;
    id k = (__bridge id)key;
    id v = nil;
    if (e == app && [k isEqual:@"AXFocusedUIElement"]) v = focused;
    if ([k isEqual:@"AXRole"])
        v = e == window ? @"AXWindow" : e == sidebar ? @"AXList" : e == editor ? @"AXTextField" : @"AXGroup";
    if ([k isEqual:@"AXIdentifier"]) {
        if (e == window) v = @"chat123";
        if (e == transcript) v = @"TranscriptCollectionView";
        if (e == sidebar) v = @"CKConversationListCollectionView";
        if (e == group) v = @"MessageEntryView";
        if (e == editor) v = @"messageBodyField";
    }
    if ([k isEqual:@"AXChildren"]) {
        assert(e != transcript && e != sidebar);
        if (e == window) v = @[sidebar,transcript,group];
        if (e == group) v = @[editor];
    }
    if (e == editor) {
        if ([k isEqual:@"AXWindow"]) v = window;
        if ([k isEqual:@"AXParent"]) v = group;
        if ([k isEqual:@"AXEnabled"]) v = @YES;
        if ([k isEqual:@"AXNumberOfCharacters"]) v = @(contents.length);
        if ([k isEqual:@"AXSelectedTextRange"]) v = selection;
        if ([k isEqual:@"AXValue"]) v = contents;
    }
    if (!v) return kAXErrorNoValue;
    *value = CFBridgingRetain(v);
    return kAXErrorSuccess;
}
static AXError moveCaret(AXUIElementRef element, CFStringRef key, CFTypeRef value) {
    assert((__bridge id)element == editor);
    assert(CFEqual(key,kAXSelectedTextRangeAttribute));
    selection = (__bridge id)value;
    return kAXErrorSuccess;
}
#define AXUIElementSetAttributeValue moveCaret
#define AXUIElementCopyAttributeValue attribute
#import "../src-tauri/src/pill/compose.m"

static id element(void) {
    return CFBridgingRelease(AXUIElementCreateApplication(getpid()));
}

static void checkEditorLookup(void) {
    app = element();
    window = element();
    group = element();
    editor = element();
    focused = sidebar = element();
    transcript = element();
    AXUIElementRef application = (__bridge AXUIElementRef)app;
    AXUIElementRef win = (__bridge AXUIElementRef)window;
    int budget = 60;
    assert(!entry(application,win));
    assert(!matchesConversation(win,@"chat456",@[]));
    assert(matchesConversation(win,@"chat123",@[]));
    assert(findEntry(win,win,0,&budget) == editor);
    assert(emptyMessageEntry((__bridge AXUIElementRef)editor));
    focused = editor;
    assert(entry(application,win) == editor);
}

static id selectedRange(CFIndex at, CFIndex length) {
    CFRange range = CFRangeMake(at,length);
    return CFBridgingRelease(AXValueCreate(kAXValueCFRangeType,&range));
}

static void checkCaption(void) {
    AXUIElementRef field = (__bridge AXUIElementRef)editor;
    selection = selectedRange(0,0);
    assert(!captionPosition(field));
    contents = @"\uFFFC";
    assert(!captionPosition(field));
    selection = selectedRange(0,1);
    assert(!captionPosition(field));
    assert(!movePastPicture(field));
    selection = selectedRange(0,0);
    assert(movePastPicture(field));
    NSNumber *position = captionPosition(field);
    assert([position isEqual:@1]);
    NSString *caption = @"A view 🌲\nfrom camp.";
    assert(!captionPresent(field,position,caption));
    contents = [contents stringByAppendingString:caption];
    assert(captionPresent(field,position,caption));
    assert(!captionPresent(field,position,@"B view 🌲\nfrom camp."));
    contents = [contents stringByAppendingString:caption];
    assert(!captionPresent(field,position,caption));
    contents = caption;
    assert(!captionPresent(field,position,caption));
    contents = [@"x" stringByAppendingString:caption];
    assert(!captionPresent(field,position,caption));
    contents = [@"\uFFFC\n" stringByAppendingString:caption];
    assert(captionPresent(field,@2,caption));
}

int main(void) {
    @autoreleasepool {
        checkEditorLookup();
        checkCaption();
        assert(emptyMessageValue(@0, nil));
        assert(emptyMessageValue(@0, @""));
        assert(emptyMessageValue(nil, @""));
        assert(emptyMessageValue(@0, [[NSAttributedString alloc] initWithString:@""]));
        assert(!emptyMessageValue(nil, nil));
        assert(!emptyMessageValue(@1, nil));
        assert(!emptyMessageValue(@1, @""));
        assert(!emptyMessageValue(@0, @"already typing"));
        assert(!emptyMessageValue(nil, @" "));
        assert(!emptyMessageValue(@0, @"\uFFFC"));
    }
}
