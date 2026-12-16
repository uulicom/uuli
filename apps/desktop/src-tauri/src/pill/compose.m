// Only a locally matched Messages conversation can receive a draft directly.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>

static id readAttribute(AXUIElementRef element, CFStringRef key) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element, key, &value) != kAXErrorSuccess)
        return nil;
    return CFBridgingRelease(value);
}

// Only the empty editor chosen by the user. Never search for another text box,
// replace a draft, press a key or retry an unverified edit.
static bool placeDraft(NSString *bundle, int pid, NSString *text) {
    NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (pid <= 0 || front.processIdentifier != pid || ![front.bundleIdentifier isEqual:bundle]
        || !AXIsProcessTrusted() || IsSecureEventInputEnabled())
        return false;
    id app = CFBridgingRelease(AXUIElementCreateApplication(pid));
    AXUIElementRef application = (__bridge AXUIElementRef)app;
    AXUIElementSetMessagingTimeout(application, 0.25);
    id target = readAttribute(application, kAXFocusedUIElementAttribute);
    if (!target || CFGetTypeID((__bridge CFTypeRef)target) != AXUIElementGetTypeID())
        return false;
    AXUIElementRef field = (__bridge AXUIElementRef)target;
    AXUIElementSetMessagingTimeout(field, 0.25);
    pid_t owner = 0;
    if (AXUIElementGetPid(field, &owner) != kAXErrorSuccess || owner != pid)
        return false;
    NSString *role = readAttribute(field, kAXRoleAttribute);
    NSString *sub = readAttribute(field, kAXSubroleAttribute);
    if (!([role isEqual:@"AXTextArea"] || [role isEqual:@"AXTextField"])
        || [sub isEqual:@"AXSecureTextField"] || [sub isEqual:@"AXSearchField"]
        || [readAttribute(field, CFSTR("AXProtectedContent")) boolValue]
        || ![readAttribute(field, kAXEnabledAttribute) boolValue])
        return false;
    // Chat editors are near the bottom. Exclude search and navigation fields.
    id window = readAttribute(application, kAXFocusedWindowAttribute);
    if (!window || ![readAttribute(field, kAXWindowAttribute) isEqual:window])
        return false;
    AXUIElementRef win = (__bridge AXUIElementRef)window;
    id wp = readAttribute(win, kAXPositionAttribute);
    id ws = readAttribute(win, kAXSizeAttribute);
    id fp = readAttribute(field, kAXPositionAttribute);
    CGPoint origin, point;
    CGSize size;
    if (!wp || !ws || !fp ||
        !AXValueGetValue((__bridge AXValueRef)wp, kAXValueCGPointType, &origin) ||
        !AXValueGetValue((__bridge AXValueRef)ws, kAXValueCGSizeType, &size) ||
        !AXValueGetValue((__bridge AXValueRef)fp, kAXValueCGPointType, &point) ||
        point.y < origin.y + size.height * .55)
        return false;
    Boolean allowed = false;
    if (AXUIElementIsAttributeSettable(field, kAXSelectedTextAttribute, &allowed) != kAXErrorSuccess
        || !allowed || ![readAttribute(field, kAXValueAttribute) isEqual:@""]
        || NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != pid
        || ![readAttribute(application, kAXFocusedUIElementAttribute) isEqual:target])
        return false;
    if (AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute, (__bridge CFStringRef)text) != kAXErrorSuccess)
        return false;
    return [readAttribute(field, kAXValueAttribute) isEqual:text];
}

// Accept only a bounded, single PNG. No paths, URLs or recipient fields.
static NSImage *draftImage(NSData *bytes) {
    if (bytes.length < 24 || bytes.length > 6 * 1024 * 1024 ||
        memcmp(bytes.bytes, "\x89PNG\r\n\x1a\n", 8) != 0) return nil;
    uint32_t dims[2];
    memcpy(dims, (const uint8_t *)bytes.bytes + 16, sizeof(dims));
    for (int i = 0; i < 2; i++)
        if (ntohl(dims[i]) < 8 || ntohl(dims[i]) > 1568) return nil;
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithData:bytes];
    if (!bitmap || bitmap.pixelsWide != ntohl(dims[0]) || bitmap.pixelsHigh != ntohl(dims[1])) return nil;
    NSImage *image = [[NSImage alloc] initWithSize:bitmap.size];
    [image addRepresentation:bitmap];
    return image;
}

// Messages understands its own group identifier. Keep addresses and the image
// out of the link, and never use the default handler for a custom URL scheme.
static NSURL *conversationURL(NSString *thread, NSArray<NSString *> *handles) {
    if (handles.count < 1 || handles.count > 12 || thread.length > 254) return nil;
    for (NSString *address in handles) {
        if (![address isKindOfClass:NSString.class] || !address.length || address.length > 254 ||
            [address rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound ||
            [address rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@",;&?#/"]].location != NSNotFound)
            return nil;
    }
    if (handles.count > 1) {
        bool hex = thread.length == 32 && [thread rangeOfCharacterFromSet:
            [NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdefABCDEF"].invertedSet].location == NSNotFound;
        bool numeric = [thread hasPrefix:@"chat"] && thread.length > 4 && thread.length <= 68 &&
            [[thread substringFromIndex:4] rangeOfCharacterFromSet:
                [NSCharacterSet characterSetWithCharactersInString:@"0123456789"].invertedSet].location == NSNotFound;
        if (!hex && !numeric) return nil;
    } else if ([thread caseInsensitiveCompare:handles.firstObject] != NSOrderedSame) return nil;
    NSURLComponents *url = [NSURLComponents componentsWithString:@"messages://open"];
    url.queryItems = @[[NSURLQueryItem queryItemWithName:handles.count > 1 ? @"groupid" : @"addresses" value:thread]];
    url.percentEncodedQuery = [url.percentEncodedQuery stringByReplacingOccurrencesOfString:@"+" withString:@"%2B"];
    return url.URL;
}

static bool selectedThread(AXUIElementRef window, NSString *thread) {
    // No titles, message bodies, fuzzy names, or unselected sidebar rows.
    for (NSString *key in @[@"AXDocument", @"AXIdentifier", @"AXURL"]) {
        id raw = readAttribute(window, (__bridge CFStringRef)key);
        NSString *value = [raw isKindOfClass:NSURL.class] ? [raw absoluteString] : raw;
        if (![value isKindOfClass:NSString.class]) continue;
        if ([value isEqual:thread] || [[value componentsSeparatedByString:@";"].lastObject isEqual:thread]) return true;
        NSURLComponents *url = [NSURLComponents componentsWithString:value];
        for (NSURLQueryItem *item in url.queryItems)
            if (([item.name isEqual:@"groupid"] || [item.name isEqual:@"addresses"]) &&
                [item.value isEqual:thread]) return true;
    }
    return false;
}

static bool conversationSelected(AXUIElementRef element, NSString *thread, int depth, int *budget) {
    if (!element || depth > 8 || --*budget < 0) return false;
    if (depth == 0 && selectedThread(element,thread)) return true;
    NSString *identifier = readAttribute(element,kAXIdentifierAttribute);
    if ([identifier isEqual:@"TranscriptCollectionView"] || [identifier isEqual:@"MessageEntryView"]) return false;
    NSString *role = readAttribute(element,kAXRoleAttribute);
    if ([role isEqual:@"AXTable"] || [role isEqual:@"AXOutline"] || [role isEqual:@"AXList"]) {
        NSArray *rows = readAttribute(element,kAXSelectedRowsAttribute);
        if (rows.count != 1) return false;
        AXUIElementRef row = (__bridge AXUIElementRef)rows.firstObject;
        if (selectedThread(row,thread)) return true;
        for (id cell in readAttribute(row,kAXChildrenAttribute))
            if (selectedThread((__bridge AXUIElementRef)cell,thread)) return true;
        return false;
    }
    if (![role isEqual:@"AXWindow"] && ![role isEqual:@"AXSplitGroup"] &&
        ![role isEqual:@"AXGroup"] && ![role isEqual:@"AXScrollArea"]) return false;
    for (id child in readAttribute(element,kAXChildrenAttribute))
        if (conversationSelected((__bridge AXUIElementRef)child,thread,depth+1,budget)) return true;
    return false;
}

// Some macOS releases expose only the participant buttons and window title.
// For an unnamed two-person group require both, in addition to opening its exact id.
static bool pairHeader(AXUIElementRef element, NSArray<NSString *> *names, NSString *title,
                       int depth, int *budget) {
    if (depth > 10 || --*budget < 0) return false;
    NSString *role = readAttribute(element,kAXRoleAttribute);
    if (![role isEqual:@"AXWindow"] && ![role isEqual:@"AXGroup"] && ![role isEqual:@"AXToolbar"]) return false;
    NSString *identifier = readAttribute(element,kAXIdentifierAttribute);
    if (identifier && [@[@"TranscriptCollectionView",@"CKConversationListCollectionView",@"MessageEntryView"] containsObject:identifier]) return false;
    NSArray *children = readAttribute(element,kAXChildrenAttribute);
    if (children.count == 3) {
        // Two participant buttons and the conversation info button.
        NSMutableArray *members = [NSMutableArray array];
        for (id child in children) {
            AXUIElementRef button = (__bridge AXUIElementRef)child;
            if (![readAttribute(button,kAXRoleAttribute) isEqual:@"AXButton"]) break;
            if (members.count == 2) {
                if ([readAttribute(button,kAXIdentifierAttribute) length]) return false;
                break;
            }
            NSString *name = readAttribute(button,kAXDescriptionAttribute);
            if (!name.length || ![readAttribute(button,kAXIdentifierAttribute) length]) break;
            [members addObject:name.lowercaseString];
        }
        if (members.count == 2 && ![members[0] isEqual:members[1]] &&
            ([title isEqual:[members componentsJoinedByString:@" & "]] ||
             [title isEqual:[members componentsJoinedByString:@", "]] ||
             [title isEqual:[members componentsJoinedByString:@" and "]])) {
            NSMutableSet *matched = [NSMutableSet set];
            for (NSString *name in names) {
                NSString *full = name.lowercaseString;
                NSString *first = [full componentsSeparatedByString:@" "].firstObject;
                if ([members containsObject:full]) [matched addObject:full];
                else if ([members containsObject:first]) [matched addObject:first];
            }
            if (matched.count == 2) return true;
        }
    }
    for (id child in children)
        if (pairHeader((__bridge AXUIElementRef)child,names,title,depth+1,budget)) return true;
    return false;
}

static bool matchesConversation(AXUIElementRef window, NSString *thread, NSArray *names) {
    int budget = 36;
    if (conversationSelected(window,thread,0,&budget)) return true;
    if (names.count != 2) return false;
    NSString *title = readAttribute(window,kAXTitleAttribute);
    if (!title.length) return false;
    budget = 60;
    return pairHeader(window,names,title.lowercaseString,0,&budget);
}

static id messageField(id target, AXUIElementRef window) {
    if (!target || CFGetTypeID((__bridge CFTypeRef)target) != AXUIElementGetTypeID()) return nil;
    AXUIElementRef field = (__bridge AXUIElementRef)target;
    NSString *identifier = [readAttribute(field,kAXIdentifierAttribute) lowercaseString];
    id parent = readAttribute(field,kAXParentAttribute);
    if (!parent || ![identifier containsString:@"message"] || ![identifier containsString:@"field"] ||
        ![readAttribute(field,kAXRoleAttribute) isEqual:@"AXTextField"] ||
        ![readAttribute(field,kAXWindowAttribute) isEqual:(__bridge id)window] ||
        ![readAttribute(field,kAXEnabledAttribute) boolValue] ||
        ![[readAttribute((__bridge AXUIElementRef)parent,kAXIdentifierAttribute) lowercaseString] isEqual:@"messageentryview"]) return nil;
    return target;
}

static id entry(AXUIElementRef app, AXUIElementRef window) {
    return messageField(readAttribute(app,kAXFocusedUIElementAttribute),window);
}

// Opening a chat can leave focus on the sidebar. Only follow layout groups
// to the message entry view, skipping the conversation list and transcript.
static id findEntry(AXUIElementRef element, AXUIElementRef window, int depth, int *budget) {
    if (depth > 9 || --*budget < 0) return nil;
    NSString *role = readAttribute(element,kAXRoleAttribute);
    if (![role isEqual:@"AXGroup"] && ![role isEqual:@"AXWindow"] && ![role isEqual:@"AXSplitGroup"]) return nil;
    NSString *identifier = readAttribute(element,kAXIdentifierAttribute);
    if ([identifier isEqual:@"TranscriptCollectionView"] || [identifier isEqual:@"CKConversationListCollectionView"]) return nil;
    NSArray *children = readAttribute(element,kAXChildrenAttribute);
    if ([identifier isEqual:@"MessageEntryView"]) {
        for (id child in children)
            if (messageField(child,window)) return child;
        return nil;
    }
    for (id child in children) {
        id found = findEntry((__bridge AXUIElementRef)child,window,depth+1,budget);
        if (found) return found;
    }
    return nil;
}

// Messages returns no AXValue for an empty entry. Require positive evidence of
// emptiness, and reject conflicting signals or a pending attachment.
static bool emptyMessageValue(id count, id value) {
    if (count && ![count isEqual:@0]) return false;
    if ([value isKindOfClass:NSAttributedString.class]) value = [value string];
    return value ? [value isEqual:@""] : [count isEqual:@0];
}

// A failed inspection is neither proof of emptiness nor evidence of a paste.
typedef enum { Unknown, NoAttachment, Attached } AttachmentState;

static AttachmentState attachmentState(AXUIElementRef field) {
    id parent = readAttribute(field,kAXParentAttribute);
    if (!parent) return Unknown;
    NSArray *children = readAttribute((__bridge AXUIElementRef)parent,kAXChildrenAttribute);
    if (![children containsObject:(__bridge id)field]) return Unknown;
    for (id child in children) {
        AXUIElementRef control = (__bridge AXUIElementRef)child;
        NSString *role = readAttribute(control,kAXRoleAttribute);
        NSString *identifier = [readAttribute(control,kAXIdentifierAttribute) lowercaseString];
        if (!role) return Unknown;
        if ([role isEqual:@"AXImage"] || [identifier containsString:@"attachment"]) return Attached;
    }
    return NoAttachment;
}

static bool emptyMessageEntry(AXUIElementRef field) {
    return emptyMessageValue(readAttribute(field,kAXNumberOfCharactersAttribute),
                             readAttribute(field,kAXValueAttribute)) &&
           attachmentState(field) == NoAttachment;
}

static bool picturePresent(AXUIElementRef field) {
    return [readAttribute(field,kAXNumberOfCharactersAttribute) integerValue] > 0 ||
           attachmentState(field) == Attached;
}

// Invoke just Messages' Paste menu item. Never synthesize Return or type into a different app.
static id pasteItem(AXUIElementRef app) {
    id bar = readAttribute(app,kAXMenuBarAttribute);
    if (!bar) return nil;
    for (id group in readAttribute((__bridge AXUIElementRef)bar,kAXChildrenAttribute)) {
        for (id menu in readAttribute((__bridge AXUIElementRef)group,kAXChildrenAttribute)) {
            for (id item in readAttribute((__bridge AXUIElementRef)menu,kAXChildrenAttribute)) {
                AXUIElementRef it = (__bridge AXUIElementRef)item;
                if ([[readAttribute(it,kAXMenuItemCmdCharAttribute) lowercaseString] isEqual:@"v"] &&
                    [readAttribute(it,kAXMenuItemCmdModifiersAttribute) isEqual:@0] &&
                    [readAttribute(it,kAXEnabledAttribute) boolValue]) return item;
            }
        }
    }
    return nil;
}

// Messages exposes AXSelectedText as read-only. Wait for its caret to
// settle after the picture before appending plain text with the Paste menu.
static CFIndex insertionPoint(AXUIElementRef field) {
    id range = readAttribute(field,kAXSelectedTextRangeAttribute);
    CFRange caret;
    if (!range || CFGetTypeID((__bridge CFTypeRef)range) != AXValueGetTypeID() ||
        !AXValueGetValue((__bridge AXValueRef)range,kAXValueCFRangeType,&caret) ||
        caret.length) return kCFNotFound;
    return caret.location;
}

static NSNumber *captionPosition(AXUIElementRef field) {
    NSNumber *count = readAttribute(field,kAXNumberOfCharactersAttribute);
    if (!count || count.integerValue < 0 || insertionPoint(field) != count.integerValue ||
        (!count.integerValue && attachmentState(field) != Attached)) return nil;
    return count;
}

// Some versions leave the caret before the single attachment. Move just
// the caret, never a selection. The caller rechecks its position before Paste.
static bool movePastPicture(AXUIElementRef field) {
    if (![readAttribute(field,kAXNumberOfCharactersAttribute) isEqual:@1] ||
        insertionPoint(field) != 0) return false;
    CFRange end = CFRangeMake(1,0);
    AXValueRef range = AXValueCreate(kAXValueCFRangeType,&end);
    if (!range) return false;
    AXError status = AXUIElementSetAttributeValue(field,kAXSelectedTextRangeAttribute,range);
    CFRelease(range);
    return status == kAXErrorSuccess;
}

static bool captionPresent(AXUIElementRef field, NSNumber *before, NSString *text) {
    id value = readAttribute(field,kAXValueAttribute);
    if ([value isKindOfClass:NSAttributedString.class]) value = [value string];
    if (![value isKindOfClass:NSString.class] || ![value hasSuffix:text]) return false;
    NSNumber *after = readAttribute(field,kAXNumberOfCharactersAttribute);
    if (!after || after.integerValue != before.integerValue + (NSInteger)text.length) return false;
    // Messages may expose spacing alongside the attachment character.
    NSString *prefix = [value substringToIndex:[value length] - text.length];
    return [prefix containsString:@"\uFFFC"] || attachmentState(field) == Attached;
}

static bool appendCaption(AXUIElementRef app, AXUIElementRef field, NSString *text,
                          NSPasteboard *pb, NSInteger change, bool (^stillHere)(void)) {
    NSNumber *previous = nil, *position = nil;
    for (int i=0; i<16; ++i) {
        [NSThread sleepForTimeInterval:0.05];
        if (pb.changeCount != change || !stillHere()) return false;
        NSNumber *current = captionPosition(field);
        if ([current isEqual:previous]) {
            position = current;
            break;
        }
        if (i == 3 && !current) movePastPicture(field);
        previous = current;
    }
    if (!position) return false;
    // Keep the caption on this Mac and ask clipboard managers to skip it.
    NSPasteboardItem *item = [NSPasteboardItem new];
    if (![item setString:text forType:NSPasteboardTypeString] ||
        ![item setData:[NSData data] forType:@"org.nspasteboard.TransientType"] ||
        ![item setData:[NSData data] forType:@"org.nspasteboard.ConcealedType"] ||
        !stillHere() || pb.changeCount != change) return false;
    [pb prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
    if (![pb writeObjects:@[item]]) return false;
    NSInteger revision = pb.changeCount;
    id paste = pasteItem(app);
    if (!paste || !stillHere() || ![captionPosition(field) isEqual:position] ||
        pb.changeCount != revision) return false;
    AXError status = AXUIElementPerformAction((__bridge AXUIElementRef)paste,kAXPressAction);
    if (status != kAXErrorSuccess && status != kAXErrorCannotComplete) return false;
    for (int i=0; i<25; ++i) {
        [NSThread sleepForTimeInterval:0.06];
        if (!stillHere()) return false;
        if (captionPresent(field,position,text)) return true;
    }
    return false;
}

static bool composeItems(NSArray *items, bool email) {
    NSSharingService *compose = [NSSharingService sharingServiceNamed:
        email ? NSSharingServiceNameComposeEmail : NSSharingServiceNameComposeMessage];
    if (![compose canPerformWithItems:items]) return false;
    // Sharing services can be reused. Never carry a previous thread into a manual draft.
    compose.recipients = nil;
    [compose performWithItems:items];
    return true;
}

// Background thread only. Stop on a change of focus, any user input, or a
// nonempty field. Never retry after a write, even when verification is slow.
enum { DraftOccupied = -1, DraftCopied = -2, DraftUnconfirmed = -3,
       DraftAccess = -4, DraftThread = -5, DraftFocus = -6, DraftCaption = -7 };

static int openConversation(NSString *thread, NSArray *handles, NSArray *names, NSString *text, NSData *picture) {
    NSURL *url = conversationURL(thread, handles);
    NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
    NSURL *messages = [workspace URLForApplicationWithBundleIdentifier:@"com.apple.MobileSMS"];
    if (!url || !messages || IsSecureEventInputEnabled()) return false;
    uint32_t keys = CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState,kCGEventKeyDown);
    uint32_t clicks = CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState,kCGEventLeftMouseDown);
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block NSRunningApplication *running;
    [workspace openURLs:@[url] withApplicationAtURL:messages configuration:NSWorkspaceOpenConfiguration.configuration
        completionHandler:^(NSRunningApplication *app, NSError *error){
          if (!error) running = app;
          dispatch_semaphore_signal(done);
        }];
    if (dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,4*NSEC_PER_SEC)) ||
        ![running.bundleIdentifier isEqual:@"com.apple.MobileSMS"]) return false;
    bool (^unchanged)(void) = ^bool{
        return !running.terminated && running.active && !IsSecureEventInputEnabled() &&
            keys == CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState,kCGEventKeyDown) &&
            clicks == CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState,kCGEventLeftMouseDown);
    };
    id ax = CFBridgingRelease(AXUIElementCreateApplication(running.processIdentifier));
    AXUIElementRef app = (__bridge AXUIElementRef)ax;
    AXUIElementSetMessagingTimeout(app,0.15);
    if (!AXIsProcessTrusted()) return DraftAccess;
    int failure = DraftThread;
    bool activated = false;
    bool requestedFocus = false;
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 3.5;
    while (NSProcessInfo.processInfo.systemUptime < deadline) {
        [NSThread sleepForTimeInterval:0.095];
        if (!activated && !running.active) continue;
        activated = true;
        if (!unchanged()) return false;
        id win = readAttribute(app,kAXFocusedWindowAttribute);
        AXUIElementRef window = (__bridge AXUIElementRef)win;
        if (!win || !matchesConversation(window,thread,names)) {
            if (failure == DraftFocus) return DraftThread;
            continue;
        }
        failure = DraftFocus;
        id target = entry(app,window);
        if (!target) {
            if (requestedFocus) continue;
            int budget = 60;
            id candidate = findEntry(window,window,0,&budget);
            if (!candidate) continue;
            AXUIElementRef editor = (__bridge AXUIElementRef)candidate;
            if (!emptyMessageEntry(editor)) return DraftOccupied;
            if (!matchesConversation(window,thread,names) ||
                ![readAttribute(app,kAXFocusedWindowAttribute) isEqual:win] || !unchanged()) return false;
            requestedFocus = true;
            AXUIElementSetAttributeValue(editor,kAXFocusedAttribute,kCFBooleanTrue);
            continue;
        }
        AXUIElementRef field = (__bridge AXUIElementRef)target;
        if (!emptyMessageEntry(field)) return DraftOccupied;
        if (![entry(app,window) isEqual:target] || !matchesConversation(window,thread,names) ||
            !unchanged()) return false;
        if (!picture) {
            if (!text.length || AXUIElementSetAttributeValue(field,kAXValueAttribute,(__bridge CFStringRef)text)!=kAXErrorSuccess)
                return false;
            return [readAttribute(field,kAXValueAttribute) isEqual:text];
        }

        // Supply the already validated PNG directly. NSImage can advertise only
        // a lazily encoded TIFF. Give Messages time to enable Paste after copying.
        NSPasteboard *pb = NSPasteboard.generalPasteboard;
        [pb prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
        if (![pb setData:picture forType:NSPasteboardTypePNG]) return false;
        NSInteger change = pb.changeCount;
        id paste = nil;
        for (int attempt = 0; attempt < 6 && !paste; ++attempt) {
            if (attempt) [NSThread sleepForTimeInterval:0.06];
            if (!unchanged() || pb.changeCount != change) return false;
            paste = pasteItem(app);
        }
        if (!paste) return pb.changeCount == change ? DraftCopied : false;
        if (!matchesConversation(window,thread,names) ||
            ![entry(app,window) isEqual:target] || !emptyMessageEntry(field) ||
            !unchanged() || pb.changeCount != change) return false;

        // A successful menu action doesn't establish that the attachment arrived.
        // Observe the same empty-to-populated transition. Never issue a second paste.
        AXError result = AXUIElementPerformAction((__bridge AXUIElementRef)paste,kAXPressAction);
        if (result != kAXErrorSuccess && result != kAXErrorCannotComplete)
            return pb.changeCount == change ? DraftCopied : false;
        for (int attempt = 0; attempt < 25; ++attempt) {
            [NSThread sleepForTimeInterval:0.06];
            if (!unchanged() || pb.changeCount != change || ![entry(app,window) isEqual:target]) break;
            if (!picturePresent(field) || !matchesConversation(window,thread,names)) continue;
            if (!text.length) return true;

            bool (^stillHere)(void) = ^bool{
                return [readAttribute(app,kAXFocusedWindowAttribute) isEqual:win] &&
                       matchesConversation(window,thread,names) &&
                       [entry(app,window) isEqual:target] && unchanged();
            };
            return appendCaption(app,field,text,pb,change,stillHere) ? true : DraftCaption;
        }
        return pb.changeCount == change ? DraftUnconfirmed : false;
    }
    // A new composer is never an acceptable substitute for an existing chat.
    return failure;
}

int uuli_compose(int destination, int pid, const char *body, const char *png, const char *target) {
    @autoreleasepool {
        NSString *text = [NSString stringWithUTF8String:body];
        if (!text || (!text.length && !png)) return false;
        if (destination == 0 || destination == 1) {
            if (pid != 0) return false;

            NSMutableArray *items = [NSMutableArray array];
            if (text.length) [items addObject:text];
            NSData *picture = nil;
            if (png) {
                picture = [[NSData alloc] initWithBase64EncodedString:[NSString stringWithUTF8String:png] options:0];
                NSImage *image = draftImage(picture);
                if (!image) return false;
                [items addObject:image];
            }
            if (target) {
                if (destination != 1 || NSThread.isMainThread) return false;
                NSData *json = [NSData dataWithBytes:target length:strlen(target)];
                NSDictionary *to = [NSJSONSerialization JSONObjectWithData:json options:0 error:nil];
                if (![to isKindOfClass:NSDictionary.class] || ![to[@"thread"] isKindOfClass:NSString.class] ||
                    ![to[@"handles"] isKindOfClass:NSArray.class]) return false;
                return openConversation(to[@"thread"],to[@"handles"],to[@"names"],text,picture);
            }
            return composeItems(items,destination == 0);
        }
        if (png || (destination != 2 && destination != 3)) return false;
        NSString *bundle = destination == 2 ? @"com.tinyspeck.slackmacgap" : @"net.whatsapp.WhatsApp";
        if (pid) return placeDraft(bundle, pid, text);
        NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
        NSURL *app = [workspace URLForApplicationWithBundleIdentifier:bundle];
        if (!app) return false;
        [workspace openApplicationAtURL:app configuration:NSWorkspaceOpenConfiguration.configuration
                     completionHandler:nil];
        return true;
    }
}
