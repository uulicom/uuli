#import <Foundation/Foundation.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <IOKit/ps/IOPowerSources.h>
#import <IOKit/ps/IOPSKeys.h>

int uuli_awake_create(bool allow_display_sleep, uint32_t *out) {
    CFStringRef type = allow_display_sleep ? kIOPMAssertionTypePreventUserIdleSystemSleep
                                           : kIOPMAssertionTypePreventUserIdleDisplaySleep;
    return IOPMAssertionCreateWithName(type, kIOPMAssertionLevelOn,
                                       CFSTR("Uuli Keep Mac Awake"), out);
}

int uuli_awake_release(uint32_t assertion) {
    return IOPMAssertionRelease(assertion);
}

bool uuli_awake_battery(int *percent, bool *unplugged) {
    @autoreleasepool {
        id info = CFBridgingRelease(IOPSCopyPowerSourcesInfo());
        if (!info) return false;
        NSArray *sources = CFBridgingRelease(IOPSCopyPowerSourcesList((__bridge CFTypeRef)info));
        for (id source in sources) {
            NSDictionary *desc = (__bridge NSDictionary *)IOPSGetPowerSourceDescription(
                (__bridge CFTypeRef)info, (__bridge CFTypeRef)source);
            if (![desc[@kIOPSTypeKey] isEqual:@kIOPSInternalBatteryType]) continue;
            NSNumber *capacity = desc[@kIOPSCurrentCapacityKey];
            int max = [desc[@kIOPSMaxCapacityKey] intValue];
            if (!capacity || max <= 0) continue;
            *percent = MAX(0, MIN(100, capacity.doubleValue * 100 / max));
            *unplugged = [desc[@kIOPSPowerSourceStateKey] isEqual:@kIOPSBatteryPowerValue];
            return true;
        }
        return false;
    }
}

#import <AppKit/NSWorkspace.h>

void uuli_watch_phone_power(void (*callback)(bool)) {
    NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
    [center addObserverForName:NSWorkspaceWillSleepNotification object:nil queue:nil
                    usingBlock:^(__unused NSNotification *event) { callback(true); }];
    [center addObserverForName:NSWorkspaceDidWakeNotification object:nil queue:nil
                    usingBlock:^(__unused NSNotification *event) { callback(false); }];
}
