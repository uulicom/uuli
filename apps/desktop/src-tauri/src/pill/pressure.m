#import <dispatch/dispatch.h>
#import <stdint.h>

void uuli_watch_pressure(void (*changed)(uint8_t)) {
    static dispatch_source_t pressure;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      pressure = dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
                                        DISPATCH_MEMORYPRESSURE_NORMAL | DISPATCH_MEMORYPRESSURE_WARN |
                                            DISPATCH_MEMORYPRESSURE_CRITICAL,
                                        dispatch_get_main_queue());
      dispatch_source_set_event_handler(pressure, ^{
        unsigned long flags = dispatch_source_get_data(pressure);
        changed((flags & DISPATCH_MEMORYPRESSURE_CRITICAL) ? 2 : (flags & DISPATCH_MEMORYPRESSURE_WARN) ? 1 : 0);
      });
      dispatch_resume(pressure);
    });
}
