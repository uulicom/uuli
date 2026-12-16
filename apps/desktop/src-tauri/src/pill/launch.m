// Resolve only local, installed app bundles. No URLs, arguments, shell or user paths.
#import <AppKit/AppKit.h>

static NSString *key(NSString *name) {
    NSString *lower = name.lowercaseString;
    return [lower stringByReplacingOccurrencesOfString:@" " withString:@""];
}

static NSSet<NSString *> *aliases(NSString *request) {
    NSDictionary *known = @{
        @"vscode" : @"com.microsoft.vscode",
        @"code" : @"com.microsoft.vscode",
        @"chrome" : @"com.google.chrome",
        @"edge" : @"com.microsoft.edgemac",
        @"settings" : @"com.apple.systempreferences",
        @"imessage" : @"com.apple.ichat",
        @"imessages" : @"com.apple.ichat",
        @"applemusic" : @"com.apple.music",
        @"applemail" : @"com.apple.mail",
        @"spotifymusic" : @"com.spotify.client",
        @"zoom" : @"us.zoom.xos",
        @"word" : @"com.microsoft.word",
        @"excel" : @"com.microsoft.excel",
        @"outlook" : @"com.microsoft.outlook",
        @"powerpoint" : @"com.microsoft.powerpoint"
    };
    NSString *id = known[request];
    return id ? [NSSet setWithObject:id] : [NSSet set];
}

// Creative apps often live in a versioned folder. Only accept a year when
// the folder actually names this bundle, never an unrelated sibling or helper.
static BOOL matchesName(NSString *wanted, NSURL *url, NSBundle *bundle) {
    NSString *base = key(url.URLByDeletingPathExtension.lastPathComponent);
    NSString *shortName = key([bundle objectForInfoDictionaryKey:@"CFBundleName"]);
    NSString *display = key([bundle objectForInfoDictionaryKey:@"CFBundleDisplayName"]);
    // A localized label can add the vendor to the app's original display name.
    if ([wanted isEqual:base] || [wanted isEqual:shortName] || [wanted isEqual:display] ||
        [wanted isEqual:key(bundle.infoDictionary[@"CFBundleDisplayName"])])
        return YES;
    NSString *folder = key(url.URLByDeletingLastPathComponent.lastPathComponent);
    if (folder.length <= 4)
        return NO;
    NSString *year = [folder substringFromIndex:folder.length - 4];
    if (![year hasPrefix:@"20"] || [year rangeOfCharacterFromSet:
        NSCharacterSet.decimalDigitCharacterSet.invertedSet].location != NSNotFound)
        return NO;
    NSString *product = [folder substringToIndex:folder.length - 4];
    if (![product isEqual:base] && ![product isEqual:display] && ![product isEqual:shortName])
        return NO;
    return [wanted isEqual:folder] ||
           (shortName.length && [wanted isEqual:[shortName stringByAppendingString:year]]);
}

BOOL uuli_matches_front(NSString *spoken, NSRunningApplication *app) {
    NSString *wanted = key(spoken);
    return wanted.length && ([key(app.localizedName) isEqual:wanted] ||
        [aliases(wanted) containsObject:app.bundleIdentifier.lowercaseString] ||
        (app.bundleURL && matchesName(wanted, app.bundleURL, [NSBundle bundleWithURL:app.bundleURL])));
}

// Weighted edit distance in half steps. Vowel substitutions and similar
// consonants cost less, but never turn a suggestion into an exact match.
static NSUInteger substitution(unichar a, unichar b) {
    if (a == b) return 0;
    if (a > 127 || b > 127 || !a || !b) return 2;
    const char *groups[] = {"aeiouy", "ptk", "kg", "fv", "sz", "bp", "dt"};
    for (size_t i = 0; i < sizeof(groups) / sizeof(*groups); ++i)
        if (strchr(groups[i], a) && strchr(groups[i], b)) return 1;
    return 2;
}

// Spelling clues are for a confirmation button only. Do not infer a version,
// choose between installations or open a partial match automatically.
static NSUInteger distance(NSString *heard, NSString *candidate) {
    if (![candidate isKindOfClass:NSString.class] || candidate.length > 64 || heard.length > 64)
        return 255;
    NSString *a = key(heard), *b = key(candidate);
    if (a.length < 4 || b.length < 4 || [a characterAtIndex:0] != [b characterAtIndex:0] ||
        [a rangeOfCharacterFromSet:NSCharacterSet.decimalDigitCharacterSet].location != NSNotFound ||
        [b rangeOfCharacterFromSet:NSCharacterSet.decimalDigitCharacterSet].location != NSNotFound)
        return 255;
    NSUInteger shortest = MIN(a.length, b.length);
    // Short names have too few letters for arbitrary edits or insertions.
    if (shortest == 4) {
        if (a.length != b.length) return 255;
        NSUInteger changes = 0;
        for (NSUInteger i = 1; i < shortest; ++i) {
            NSUInteger cost = substitution([a characterAtIndex:i], [b characterAtIndex:i]);
            if (cost > 1) return 255;
            changes += cost;
        }
        return changes <= 2 ? changes + 1 : 255;
    }
    NSUInteger max = 2 * MIN(shortest / 4, 3);
    if (shortest >= 8 && [[a substringToIndex:5] isEqual:[b substringToIndex:5]])
        max = 6;
    if (a.length > b.length + max / 2 || b.length > a.length + max / 2) return 255;
    NSUInteger row[65];
    for (NSUInteger j=0; j<=b.length; ++j) row[j]=2*j;
    for (NSUInteger i=1; i<=a.length; ++i) {
        NSUInteger prev=row[0];
        row[0]=2*i;
        for (NSUInteger j=1; j<=b.length; ++j) {
            NSUInteger above=row[j];
            NSUInteger cost=substitution([a characterAtIndex:i-1], [b characterAtIndex:j-1]);
            row[j]=MIN(MIN(row[j-1]+2,above+2),prev+cost);
            prev=above;
        }
    }
    return row[b.length] <= max ? row[b.length] + 1 : 255;
}

// Only the native launcher sees paths. The pill can pick an index from
// a short-lived snapshot and each pick is checked against a fresh scan.
static NSArray *catalog(NSString *name) {
    NSFileManager *files = NSFileManager.defaultManager;
    NSString *wanted = key(name);
    NSSet *ids = aliases(wanted);
    BOOL defaultBrowser =
        [wanted isEqualToString:@"browser"] || [wanted isEqualToString:@"defaultbrowser"];
    if (defaultBrowser) {
        NSURL *browser = [NSWorkspace.sharedWorkspace
            URLForApplicationToOpenURL:[NSURL URLWithString:@"https://example.invalid/"]];
        if (!browser.isFileURL || ![browser.pathExtension isEqualToString:@"app"])
            return nil;
        ids = [NSSet
            setWithObject:[NSBundle bundleWithURL:browser].bundleIdentifier.lowercaseString ?: @""];
    }
    NSMutableArray *appsFound = [NSMutableArray array];
    NSArray *folders = @[
        @"/Applications", @"/System/Applications", @"/System/Applications/Utilities",
        [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"]
    ];
    NSMutableArray *apps = [NSMutableArray
        arrayWithObject:[NSURL fileURLWithPath:@"/System/Library/CoreServices/Finder.app"]];
    [apps addObject:[NSURL fileURLWithPath:@"/Applications/Safari.app"]];
    for (NSString *folder in folders) {
        NSURL *dir = [NSURL fileURLWithPath:folder isDirectory:YES];
        if (![dir.URLByResolvingSymlinksInPath.path isEqual:dir.path])
            continue;
        NSArray *keys = @[NSURLIsDirectoryKey, NSURLIsPackageKey, NSURLIsSymbolicLinkKey];
        for (NSURL *entry in [files contentsOfDirectoryAtURL:dir includingPropertiesForKeys:keys
                            options:NSDirectoryEnumerationSkipsHiddenFiles error:nil]) {
            if ([entry.pathExtension isEqual:@"app"]) {
                [apps addObject:entry];
                continue;
            }
            if ([folder hasPrefix:@"/System/"])
                continue;
            NSDictionary *info = [entry resourceValuesForKeys:keys error:nil];
            if (![info[NSURLIsDirectoryKey] boolValue] || [info[NSURLIsPackageKey] boolValue] ||
                [info[NSURLIsSymbolicLinkKey] boolValue] || ![entry.URLByResolvingSymlinksInPath.path isEqual:entry.path])
                continue;
            [apps addObjectsFromArray:[files contentsOfDirectoryAtURL:entry includingPropertiesForKeys:nil
                              options:NSDirectoryEnumerationSkipsHiddenFiles error:nil] ?: @[]];
        }
    }
    for (NSURL *url in [NSOrderedSet orderedSetWithArray:apps]) {
        if (![url.pathExtension isEqualToString:@"app"])
            continue;
        // macOS installs Safari as a link to the sealed system volume.
        NSString *resolved = url.URLByResolvingSymlinksInPath.path;
        BOOL safari =
            [url.path isEqual:@"/Applications/Safari.app"] &&
            [resolved isEqual:@"/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app"];
        if (!safari && ![resolved isEqual:url.path])
            continue;
        NSBundle *bundle = [NSBundle bundleWithURL:url];
        BOOL finder = [url.path isEqual:@"/System/Library/CoreServices/Finder.app"];
        if (!bundle.bundleIdentifier.length || ![bundle.executableURL isFileURL] ||
            (!finder && ![[bundle objectForInfoDictionaryKey:@"CFBundlePackageType"] isEqual:@"APPL"]) ||
            [[bundle objectForInfoDictionaryKey:@"LSBackgroundOnly"] boolValue])
            continue;
        NSString *title = url.URLByDeletingPathExtension.lastPathComponent;
        NSString *identifier = bundle.bundleIdentifier.lowercaseString;
        NSUInteger score = 255;
        if ((!defaultBrowser && matchesName(wanted, url, bundle)) || [ids containsObject:identifier]) {
            score = 0;
        } else if (!defaultBrowser && wanted.length) {
            // An old product name can survive a rename in the bundle ID.
            // It is a clue for a confirmation, never an exact display name.
            if (wanted.length >= 4 && [wanted isEqual:identifier.pathExtension]) score = 1;
            for (NSString *candidate in @[title, bundle.infoDictionary[@"CFBundleDisplayName"] ?: @"",
                [bundle objectForInfoDictionaryKey:@"CFBundleName"] ?: @"",
                [bundle objectForInfoDictionaryKey:@"CFBundleDisplayName"] ?: @""]) {
                NSUInteger cost = distance(name, candidate);
                score = MIN(score, cost);
            }
        }
        [appsFound addObject:@{@"bundle":identifier, @"name":title, @"path":url.path, @"score":@(score)}];
    }
    return appsFound;
}

void uuli_app_catalog(const char *name, void *out, void (*copy)(void *, const unsigned char *, size_t)) {
    @autoreleasepool {
        NSArray *apps = catalog([NSString stringWithUTF8String:name]);
        if (!apps) return;
        NSData *data = [NSJSONSerialization dataWithJSONObject:apps options:0 error:nil];
        if (data.length) copy(out, data.bytes, data.length);
    }
}

extern int uuli_launch_placed(NSURL *, NSString *, unsigned int, bool, bool (*)(unsigned int));

NSRunningApplication *uuli_open_application(NSURL *url) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block NSRunningApplication *opened = nil;
    [NSWorkspace.sharedWorkspace openApplicationAtURL:url
                                        configuration:NSWorkspaceOpenConfiguration.configuration
                                    completionHandler:^(NSRunningApplication *app, NSError *error) {
                                      if (!error) opened = app;
                                      dispatch_semaphore_signal(done);
                                    }];
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)))
        return nil;
    return opened;
}

// The path is from this process's native catalog, never from the caller.
int uuli_open_selected(const char *path, const char *identifier, const char *placement,
                       unsigned int token, bool confirmed, bool (*active)(unsigned int)) {
    @autoreleasepool {
        if (NSThread.isMainThread || !active(token)) return 0;
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path] isDirectory:YES];
        NSBundle *bundle = [NSBundle bundleWithURL:url];
        if (![bundle.bundleIdentifier.lowercaseString isEqual:[NSString stringWithUTF8String:identifier]])
            return 0;
        if (*placement)
            return uuli_launch_placed(url, [NSString stringWithUTF8String:placement], token, confirmed, active);
        NSRunningApplication *app = uuli_open_application(url);
        if (!app || ![app.bundleURL.URLByResolvingSymlinksInPath isEqual:url.URLByResolvingSymlinksInPath])
            return 4;
        return 1;
    }
}

void uuli_watch_pressure(void (*changed)(bool)) {
    static dispatch_source_t pressure;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      pressure = dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
                                        DISPATCH_MEMORYPRESSURE_NORMAL | DISPATCH_MEMORYPRESSURE_WARN |
                                            DISPATCH_MEMORYPRESSURE_CRITICAL,
                                        dispatch_get_main_queue());
      dispatch_source_set_event_handler(pressure, ^{
        changed(dispatch_source_get_data(pressure) != DISPATCH_MEMORYPRESSURE_NORMAL);
      });
      dispatch_resume(pressure);
    });
}
