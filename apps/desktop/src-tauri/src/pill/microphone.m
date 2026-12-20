// The global shortcut works while WebKit is in the background. Capture in the
// app that owns that shortcut, with no audio files and no microphone at rest.
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#import <math.h>
#import <stdatomic.h>
#import <os/log.h>

typedef enum { Opening, Permission, Live, Denied, Unavailable, Silent, Disconnected, Interrupted } MicState;
enum { StartupRetries = 2, StartupChecks = 7, HoldSeconds = 600 };

// Only inspect device metadata. Listing inputs must never open a recording stream.
static NSString *deviceString(AudioDeviceID device, AudioObjectPropertySelector selector) {
    AudioObjectPropertyAddress address = {selector, kAudioObjectPropertyScopeGlobal, 0};
    CFStringRef string = NULL;
    UInt32 size = sizeof(string);
    if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &string) != noErr)
        return nil;
    return CFBridgingRelease(string);
}

static BOOL hasInput(AudioDeviceID device) {
    AudioObjectPropertyAddress streams = {kAudioDevicePropertyStreams,
                                          kAudioDevicePropertyScopeInput, 0};
    UInt32 size = 0;
    return AudioObjectGetPropertyDataSize(device, &streams, 0, NULL, &size) == noErr && size > 0;
}

static AudioDeviceID inputDevice(NSString *uid) {
    AudioObjectPropertyAddress lookup = {kAudioHardwarePropertyTranslateUIDToDevice,
                                         kAudioObjectPropertyScopeGlobal, 0};
    AudioDeviceID device = kAudioObjectUnknown;
    UInt32 size = sizeof(device);
    CFStringRef key = (__bridge CFStringRef)uid;
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &lookup, sizeof(key), &key, &size,
                                   &device) != noErr ||
        device == kAudioObjectUnknown || !hasInput(device))
        return kAudioObjectUnknown;
    return device;
}

void uuli_mic_inputs(void *out, void (*copy)(void *, const void *, size_t)) {
    @autoreleasepool {
        AudioObjectPropertyAddress address = {kAudioHardwarePropertyDefaultInputDevice,
                                              kAudioObjectPropertyScopeGlobal, 0};
        AudioDeviceID system = kAudioObjectUnknown;
        UInt32 size = sizeof(system);
        AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size, &system);
        address.mSelector = kAudioHardwarePropertyDevices;
        if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &address, 0, NULL, &size))
            return;
        NSMutableData *storage = [NSMutableData dataWithLength:size];
        AudioDeviceID *devices = storage.mutableBytes;
        if (size &&
            AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size, devices))
            return;
        NSMutableArray *inputs = [NSMutableArray array];
        for (UInt32 i = 0; i < size / sizeof(AudioDeviceID); i++) {
            AudioDeviceID device = devices[i];
            if (!hasInput(device))
                continue;
            NSString *uid = deviceString(device, kAudioDevicePropertyDeviceUID);
            NSString *name = deviceString(device, kAudioObjectPropertyName);
            if (uid.length && name.length)
                [inputs addObject:@{
                    @"uid" : uid,
                    @"name" : name,
                    @"system" : @((BOOL)(device == system))
                }];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:inputs options:0 error:nil];
        if (json)
            copy(out, json.bytes, json.length);
    }
}

// Set only this engine's input unit. Never change the system's default device.
static BOOL usesInput(AudioUnit unit, AudioDeviceID device) {
    if (!unit)
        return NO;
    AudioDeviceID actual = kAudioObjectUnknown;
    UInt32 size = sizeof(actual);
    return !AudioUnitGetProperty(unit, kAudioOutputUnitProperty_CurrentDevice,
                                 kAudioUnitScope_Global, 0, &actual, &size) &&
           actual == device;
}

static BOOL routeInput(AudioUnit unit, AudioDeviceID device) {
    return unit &&
           !AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice,
                                 kAudioUnitScope_Global, 0, &device, sizeof(device)) &&
           usesInput(unit, device);
}

@interface UuliRecording : NSObject
@property(nonatomic) uint32_t token;
@property(nonatomic, copy) NSString *uid;
@property(atomic) MicState state;
@property(nonatomic) BOOL nonzero;
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) NSMutableData *audio;
@end
@implementation UuliRecording
@end

// Engine operations are serialized. A physical release closes the input gate
// synchronously, even during startup or a permission sheet.
static _Atomic(uint32_t) held;
static UuliRecording *clip;
static dispatch_queue_t work(void) {
    static dispatch_once_t once;
    static dispatch_queue_t queue;
    dispatch_once(&once, ^{
      queue = dispatch_queue_create("ai.uuli.voice", DISPATCH_QUEUE_SERIAL);
    });
    return queue;
}

// Same two notes and envelope as the pill button. A background WebView may
// suspend Web Audio, so the hotkey plays its cues through AVFoundation.
static void cue(uint32_t token, BOOL ready, double delay) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
                     if (atomic_load(&held) != token)
                         return;
                     static AVAudioPlayer *players[2];
                     enum { n = 3840 };
                     int16_t samples[n];
                     double hz = ready ? 783.99 : 523.25;
                     for (int i = 0; i < n; i++) {
                         double t = i / 16000.0;
                         double gain = t < .012 ? .075 * t / .012
                                                : .075 * pow(.0001 / .075, (t - .012) / .218);
                         samples[i] = (int16_t)(32767 * gain * sin(2 * M_PI * hz * t));
                     }
                     uint32_t header[] = {0x46464952,
                                          36 + sizeof(samples),
                                          0x45564157,
                                          0x20746d66,
                                          16,
                                          0x10001,
                                          16000,
                                          32000,
                                          0x100002,
                                          0x61746164,
                                          sizeof(samples)};
                     NSMutableData *wave = [NSMutableData dataWithBytes:header
                                                                 length:sizeof(header)];
                     [wave appendBytes:samples length:sizeof(samples)];
                     AVAudioPlayer *player = [[AVAudioPlayer alloc] initWithData:wave error:nil];
                     players[ready ? 1 : 0] = player;
                     [player play];
                   });
}

static void stopEngine(UuliRecording *take) {
    if (take.engine) {
        [take.engine.inputNode removeTapOnBus:0];
        [take.engine stop];
        take.engine = nil;
    }
}

static void startEngine(UuliRecording *take, double pressTime) {
    const uint32_t token = take.token;
    if (atomic_load(&held) != token || take != clip)
        return;
    take.state = Opening;
    AudioDeviceID device = take.uid ? inputDevice(take.uid) : kAudioObjectUnknown;
    if (take.uid && device == kAudioObjectUnknown) {
        take.state = Disconnected;
        return;
    }
    AVAudioEngine *engine = [[AVAudioEngine alloc] init];
    AVAudioInputNode *input = engine.inputNode;
    if (take.uid && !routeInput(input.audioUnit, device)) {
        take.state = Unavailable;
        return;
    }
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (!format.channelCount || format.sampleRate < 8000 || format.sampleRate > 192000 ||
        format.commonFormat != AVAudioPCMFormatFloat32 || format.interleaved) {
        take.state = Unavailable;
        return;
    }
    // One sample-rate word followed by mono Float32 samples, for the local resampler.
    float rate = format.sampleRate;
    take.audio = [NSMutableData dataWithBytes:&rate length:sizeof(rate)];
    __weak UuliRecording *weakTake = take;
    AVAudioNodeTapBlock tap = ^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
      (void)when;
      UuliRecording *active = weakTake;
      if (!active || atomic_load(&held) != token || !buffer.floatChannelData)
          return;
      const float *samples = buffer.floatChannelData[0];
      @synchronized(active) {
          if (atomic_load(&held) != token || active.state == Interrupted ||
              active.audio.length >= rate * HoldSeconds * sizeof(float))
              return;
          [active.audio appendBytes:samples length:buffer.frameLength * sizeof(float)];
          if (active.state != Opening)
              return;
          BOOL nonzero = active.nonzero;
          for (AVAudioFrameCount i = 0; i < buffer.frameLength; i++) {
              nonzero |= samples[i] != 0;
              if (fabsf(samples[i]) > 0.000001f) {
                  active.state = Live;
                  cue(token, YES,
                      fmax(0, pressTime + .14 - NSProcessInfo.processInfo.systemUptime));
                  break;
              }
          }
          active.nonzero = nonzero;
      }
    };
    if (atomic_load(&held) != token)
        return;
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 270000
    if (@available(macOS 27, *)) {
        if (![input installTapOnBus:0 bufferSize:1024 format:nil error:nil block:tap]) {
            take.state = Unavailable;
            return;
        }
    } else
#endif
    {
        [input installTapOnBus:0 bufferSize:1024 format:nil block:tap];
    }
    take.engine = engine;
    if (atomic_load(&held) != token || ![engine startAndReturnError:nil] ||
        (take.uid && !usesInput(input.audioUnit, device))) {
        take.state = Unavailable;
        stopEngine(take);
    }
}

static void record(UuliRecording *take, double pressTime, unsigned retries);

// A route change can stop the engine just after a successful start. Healthy starts
// also get change notifications, so check the engine itself on the recorder queue.
static void watchStartup(UuliRecording *take, double pressTime, unsigned retries, unsigned checks) {
    __weak UuliRecording *pending = take;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 160 * NSEC_PER_MSEC), work(), ^{
      UuliRecording *current = pending;
      if (!current || current != clip || atomic_load(&held) != current.token ||
          current.state != Opening || !current.engine)
          return;
      const BOOL running = current.engine.isRunning;
      if (running && checks != StartupChecks) {
          watchStartup(current, pressTime, retries, checks + 1);
          return;
      }
      // A last tap may have delivered audio while we checked the engine. Retire
      // the old tap under the same lock, then stop outside it to avoid a deadlock.
      BOOL frames, nonzero, retry;
      @synchronized(current) {
          if (current.state != Opening || atomic_load(&held) != current.token)
              return;
          frames = current.audio.length > sizeof(float);
          nonzero = current.nonzero;
          // Some inputs start with digital silence. Give them over a second and
          // reopen only once. Never discard a quiet, nonzero recording.
          retry = !running || (!nonzero && retries == StartupRetries);
          if (retry)
              current.state = Interrupted;
      }
      if ([NSBundle.mainBundle.bundleIdentifier isEqualToString:@"ai.uuli.desktop.dev"])
          os_log(OS_LOG_DEFAULT,
                 "Uuli Dev mic startup: running=%d frames=%d nonzero=%d retriesLeft=%u",
                 running, frames, nonzero, retries);
      if (!retry) {
          watchStartup(current, pressTime, retries, checks + 1);
          return;
      }
      stopEngine(current);
      if (atomic_load(&held) != current.token)
          return;
      if (!retries)
          return;

      // Keep the same physical hold and device. Each attempt owns its own buffer.
      clip = [UuliRecording new];
      clip.token = current.token;
      clip.uid = current.uid;
      record(clip, pressTime, retries - 1);
    });
}

// A device can disappear between format validation and tap installation.
// AVAudioEngine can raise an Objective-C exception in that case.
static void record(UuliRecording *take, double pressTime, unsigned retries) {
    @try {
        startEngine(take, pressTime);
        if (take.state == Opening && take.engine)
            watchStartup(take, pressTime, retries, 1);
    } @catch (NSException *exception) {
        take.state = Unavailable;
        stopEngine(take);
    }
}

static void expireRecording(uint32_t token) {
    uint32_t expected = token;
    if (atomic_compare_exchange_strong(&held, &expected, 0) && clip.token == token) {
        stopEngine(clip);
        // Allow a delayed webview to collect the final buffer, then discard it.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC), work(), ^{
            if (clip.token == token) clip = nil;
        });
    }
}

void uuli_mic_start(uint32_t token, const char *uid) {
    NSString *selected = uid ? [[NSString alloc] initWithUTF8String:uid] : nil;
    atomic_store(&held, token);
    double pressTime = NSProcessInfo.processInfo.systemUptime;
    cue(token, NO, 0);
    dispatch_async(work(), ^{
      stopEngine(clip);
      clip = [UuliRecording new];
      clip.token = token;
      clip.uid = selected;
      if (atomic_load(&held) != token)
          return;
      AVAuthorizationStatus permission =
          [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
      if (permission == AVAuthorizationStatusAuthorized) {
          record(clip, pressTime, StartupRetries);
      } else if (permission == AVAuthorizationStatusNotDetermined) {
          clip.state = Permission;
          [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio
                                   completionHandler:^(BOOL allowed) {
                                     dispatch_async(work(), ^{
                                       if (clip.token != token || atomic_load(&held) != token)
                                           return;
                                       if (allowed)
                                           record(clip, pressTime, StartupRetries);
                                       else
                                           clip.state = Denied;
                                     });
                                   }];
      } else {
          clip.state = Denied;
      }
    });
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)HoldSeconds * NSEC_PER_SEC), work(), ^{
      expireRecording(token);
    });
}

void uuli_mic_end(uint32_t token, bool discard) {
    uint32_t expected = token;
    atomic_compare_exchange_strong(&held, &expected, 0);
    dispatch_async(work(), ^{
      if (clip.token != token)
          return;
      stopEngine(clip);
      if (discard)
          clip = nil;
    });
    // If the page went away, drop the samples even without a read.
    if (!discard)
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), work(), ^{
          if (clip.token == token)
              clip = nil;
        });
}

int uuli_mic_read(uint32_t token, void *out, void (*copy)(void *, const void *, size_t)) {
    __block int status = Unavailable;
    dispatch_sync(work(), ^{
      if (clip.token != token)
          return;
      status = clip.state;
      if (out && atomic_load(&held) != token) {
          @synchronized(clip) {
              status = clip.state;
              if (status == Live)
                  copy(out, clip.audio.bytes, clip.audio.length);
              else if (status == Opening && clip.audio.length > sizeof(float))
                  status = Silent;
          }
          clip = nil;
      }
    });
    return status;
}
