// Synthetic targets only. Never inspect actual windows or pages.
#import "../src-tauri/src/pill/title.m"
#include <assert.h>
int main(void){ @autoreleasepool {
    NSDictionary *start = @{@"pid":@10,@"id":@41,@"frame":[NSValue valueWithRect:NSMakeRect(12,14,1200,800)],@"page":@1,@"document":fingerprint(@"file:///fake"),@"title":@"ABC 11"};
    NSMutableDictionary *next = [start mutableCopy];
    for (int i=0;i<100;i++) {
        next[@"title"]=[NSString stringWithFormat:@"ABC %d",200+i];
        assert(compareDrawing(start,next)==0);
    }
    next[@"page"]=@2;assert(compareDrawing(start,next)==-4);
    next=[start mutableCopy];next[@"document"]=fingerprint(@"file:///different");assert(compareDrawing(start,next)==-4);
    next=[start mutableCopy];next[@"frame"]=[NSValue valueWithRect:NSMakeRect(12,14,1150,800)];assert(compareDrawing(start,next)==-3);
    next=[start mutableCopy];next[@"frame"]=[NSValue valueWithRect:NSMakeRect(-500,14,1200,800)];double frame[4] = {};
    assert(checkFrame(start,next,NULL)==-3);
    assert(checkFrame(start,next,frame)==0);
    assert(frame[0]==-500 && frame[1]==14 && frame[2]==1200 && frame[3]==800);
    next[@"page"]=@2;assert(checkFrame(start,next,frame)==-4);
    next=[start mutableCopy];next[@"id"]=@42;assert(compareDrawing(start,next)==-2);
    next=[start mutableCopy];next[@"pid"]=@22;assert(compareDrawing(start,next)==-2);
    next=[start mutableCopy];[next removeObjectForKey:@"page"];assert(compareDrawing(start,next)==-1);
    puts("Passed: 100 title changes, different tabs, navigation, moved, resized, window, PID, unavailable");
}}
