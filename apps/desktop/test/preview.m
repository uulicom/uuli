#import "../src-tauri/src/preview.m"
// Exercise the same placement path without moving the user's pointer or focus.
@interface PreviewWindow : NSWindow
@property NSPoint testPoint;
@property(weak) NSResponder *testFocus;
@end
@implementation PreviewWindow
- (BOOL)isKeyWindow { return YES; }
- (NSPoint)mouseLocationOutsideOfEventStream { return self.testPoint; }
- (NSResponder *)firstResponder { return self.testFocus ?: [super firstResponder]; }
@end

static void checkScroll(void) {
    PreviewWindow *window = [[PreviewWindow alloc] initWithContentRect:NSMakeRect(0,0,640,480)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    Artifact *first = [[Artifact alloc] initWithFrame:NSMakeRect(0,0,200,120)];
    Artifact *next = [[Artifact alloc] initWithFrame:NSMakeRect(0,180,200,120)];
    NSView *control = [NSView new];
    [next addSubview:control];
    [window.contentView addSubview:first];
    [window.contentView addSubview:next];
    views = [@{@"first":first,@"next":next} mutableCopy];
    double yield[12] = { [0]=640, [11]=2 };
    window.testPoint = NSMakePoint(90,230);
    if (artifact_place_source(NULL,"first",NULL,NULL,yield,NULL)!=3 || first.alphaValue!=1) exit(5);
    window.testPoint = NSMakePoint(400,400);
    window.testFocus = control;
    if (artifact_place_source(NULL,"first",NULL,NULL,yield,NULL)!=3 || artifact_place_source(NULL,"next",NULL,NULL,yield,NULL)!=3) exit(6);
    window.testFocus = nil;
    if (artifact_place_source(NULL,"first",NULL,NULL,yield,NULL)!=4 || first.alphaValue!=0) exit(7);
    views = nil;
}

static Artifact *view;
static int attempts;
static int phase;
static void check(void){
    [view.page evaluateJavaScript:@"globalThis.report||'waiting'" completionHandler:^(id result,NSError *err){
        if ([result isKindOfClass:NSString.class] && [result hasPrefix:@"pass:"]) {
            if ([result isEqual:@"pass:true"] && phase < 3) {
                NSString *script = @"globalThis.report=null;fit(390,844)";
                if (phase == 1) script = @"globalThis.report=null;fit(0,0)";
                if (phase == 2) {
                    script = @"globalThis.report=null";
                    [view.page evaluateJavaScript:script completionHandler:^(id value,NSError *error){
                        [view.page setFrameSize:NSMakeSize(1094,620)];
                    }];
                } else [view.page evaluateJavaScript:script completionHandler:nil];
                phase++;
                return;
            }
            if ([result isEqual:@"pass:true"]) {
                if (phase == 3) {
                    views = [@{@"probe":view} mutableCopy];
                    double yield[12] = { [0]=1094, [11]=2 };
                    if (artifact_place_source(NULL,"probe",NULL,NULL,yield,NULL)!=4 || view.alphaValue!=0) exit(8);
                    artifact_frame("probe",1);
                    phase++;
                    return;
                }
                if (phase == 4) {
                    char *png = artifact_frame("probe",0);
                    if (!png) return;
                    BOOL imageOK = strncmp(png,"iVBOR",5) == 0 && strlen(png) > 2000;
                    artifact_frame_free(png);
                    if (!imageOK || artifact_frame("probe",0)) exit(4);
                    [view.page evaluateJavaScript:@"globalThis.report=null" completionHandler:nil];
                    NSView *main = [[NSView alloc] initWithFrame:NSMakeRect(0,0,1094,800)];
                    double rect[] = {1094,0,30,1094,620,0,30,1094,620,820,-1,0};
                    WKWebView *page = view.page;
                    if (artifact_place_source((__bridge void *)main,"probe",NULL,NULL,rect,NULL)!=2 ||
                        page!=view.page || view.alphaValue!=1 || view.hidden) exit(9);
                    phase++;
                    return;
                }
            }
            NSLog(@"%@",result);
            exit([result isEqual:@"pass:true"] ? 0 : 1);
        }
    }];
    if(view.failed || ++attempts>45){NSLog(@"preview unavailable");exit(2);}
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,200*NSEC_PER_MSEC),dispatch_get_main_queue(),^{check();});
}
int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        checkScroll();
        view = [[Artifact alloc] initWithFrame:NSMakeRect(0,0,680,400)];
        [view load:@"<div style=\"height:1900px\"></div><button id=b>Run</button><input type=checkbox id=point><script>let fitValue=0;point.onchange=()=>fitValue=point.checked?9.531:9.628;const barsHidden=()=>getComputedStyle(document.documentElement).scrollbarWidth==='none';let isolated=false;try{void parent.document}catch{isolated=true};b.onclick=async()=>{let ok=fitValue===9.531 && innerWidth===1280 && isolated && !window.__TAURI_INTERNALS__ && !window.RTCPeerConnection && !navigator.clipboard && !window.Worker && !window.open && !window.webkit?.messageHandlers?.ipc;try{localStorage.setItem('verify','1');ok=false}catch{}try{await fetch('data:text/plain,unit');ok=false}catch{}setTimeout(()=>{scrollTo(0,100);parent.postMessage('pass:'+(ok&&barsHidden()&&scrollY>0),'*')},80)};point.click();b.click();addEventListener('resize',()=>{if(innerWidth===820){setTimeout(()=>parent.postMessage('pass:'+(point.checked && fitValue===9.531&&barsHidden()),'*'),80);return}if(innerWidth===680||innerWidth===1094){setTimeout(()=>parent.postMessage('pass:'+(!barsHidden()&&!document.documentElement.hasAttribute('data-uuli-more')&&innerHeight===(innerWidth===680?400:620)),'*'),80);return}if(innerWidth!==390)return;setTimeout(()=>{const d=document.documentElement;let ok=!barsHidden()&&innerHeight===844&&d.hasAttribute('data-uuli-more');scrollTo(0,2000);setTimeout(()=>parent.postMessage('pass:'+(ok&&!d.hasAttribute('data-uuli-more')),'*'),120)},120)})</script>"];
        [view.page.configuration.userContentController addUserScript:[[WKUserScript alloc] initWithSource:@"addEventListener('message',e=>globalThis.report=e.data)" injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
        check();
        [NSApp run];
    }
    return 3;
}
