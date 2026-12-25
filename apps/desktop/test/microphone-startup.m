// Exercise the recorder's startup and release paths with manual timers and a fake
// engine. No real audio device, permission prompt or playback is involved.
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#import <assert.h>

static unsigned starts, stops, readyNotes;
static BOOL failStart;
static dispatch_block_t timer;
static void schedule(dispatch_time_t when, dispatch_queue_t queue, dispatch_block_t block) {
    if (queue == dispatch_get_main_queue()) {
        readyNotes++;
        return;
    }
    assert(!timer);
    timer = [block copy];
}

@interface TestEngine : NSObject
@property(nonatomic, getter=isRunning) BOOL running;
@property(nonatomic, copy) AVAudioNodeTapBlock tap;
@end

@implementation TestEngine
- (AVAudioInputNode *)inputNode {
    return (AVAudioInputNode *)self;
}
- (AVAudioFormat *)outputFormatForBus:(AVAudioNodeBus)bus {
    return [[AVAudioFormat alloc] initStandardFormatWithSampleRate:48000 channels:1];
}
- (void)installTapOnBus:(AVAudioNodeBus)bus bufferSize:(AVAudioFrameCount)size
                 format:(AVAudioFormat *)format block:(AVAudioNodeTapBlock)tap {
    self.tap = tap;
}
- (BOOL)installTapOnBus:(AVAudioNodeBus)bus bufferSize:(AVAudioFrameCount)size
                 format:(AVAudioFormat *)format error:(NSError **)error block:(AVAudioNodeTapBlock)tap {
    self.tap = tap;
    return YES;
}
- (void)removeTapOnBus:(AVAudioNodeBus)bus {
    self.tap = nil;
}
- (BOOL)startAndReturnError:(NSError **)error {
    starts++;
    if (failStart) return NO;
    self.running = YES;
    return YES;
}
- (void)stop {
    self.running = NO;
    stops++;
}
@end

#define AVAudioEngine TestEngine
#define dispatch_after schedule
#import "../src-tauri/src/pill/microphone.m"
#undef dispatch_after
#undef AVAudioEngine

static void begin(uint32_t token) {
    starts = stops = readyNotes = 0;
    atomic_store(&held, token);
    clip = [UuliRecording new];
    clip.token = token;
    record(clip, NSProcessInfo.processInfo.systemUptime, StartupRetries);
    assert(starts == 1 && timer);
}

static void tick(void) {
    dispatch_block_t pending = timer;
    timer = nil;
    assert(pending);
    pending();
}

static void copied(void *out, const void *bytes, size_t length) {
    *(size_t *)out = length;
    assert(((const float *)bytes)[length / sizeof(float) - 1] == .25f);
}

int main(void) {
    @autoreleasepool {
        dispatch_sync(work(), ^{
          begin(1);
          // A slow or quiet, running input must keep its tap.
          tick();
          assert(starts == 1 && stops == 0 && timer);
          UuliRecording *first = clip;
          AVAudioNodeTapBlock stale = first.engine.tap;
          AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc]
              initWithPCMFormat:[first.engine outputFormatForBus:0] frameCapacity:1];
          buffer.frameLength = 1;
          buffer.floatChannelData[0][0] = 0.25f;
          first.engine.running = NO;
          tick();
          assert(starts == 1 && clip.state == Retrying);
          tick();
          assert(starts == 2 && stops == 1 && clip.token == 1 && clip != first);
          AVAudioTime *when = [AVAudioTime timeWithSampleTime:0 atRate:48000];
          stale(buffer, when);
          assert(!readyNotes && clip.state == Opening && first.audio.length == sizeof(float));
          clip.engine.tap(buffer, when);
          assert(readyNotes == 1 && clip.state == Live && clip.audio.length == 2 * sizeof(float));
          clip.engine.running = NO;
          tick();
          assert(timer && starts == 2 && clip.state == Retrying && clip.partial);
          tick();
          assert(clip.state == Opening && clip.partial && starts == 3);
          clip.engine.tap(buffer, when);
          assert(clip.state == Live && clip.audio.length == 3 * sizeof(float));
          atomic_store(&held, 0);
          tick();
          assert(!timer);
        });
        size_t partial = 0;
        assert(uuli_mic_read(1, &partial, copied) == Partial && partial == 3 * sizeof(float));
        assert(uuli_mic_read(1, &partial, copied) == Unavailable);
        dispatch_sync(work(), ^{
          AVAudioTime *when = [AVAudioTime timeWithSampleTime:0 atRate:48000];

          begin(2);
          AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc]
              initWithPCMFormat:[clip.engine outputFormatForBus:0] frameCapacity:1];
          buffer.frameLength = 1;
          clip.engine.running = NO;
          uuli_mic_end(2, true);
          tick();
          assert(!timer && starts == 1);

          begin(3);
          clip.engine.running = NO;
          atomic_store(&held, 4);
          tick();
          assert(!timer && starts == 1);

          failStart = YES;
          begin(4);
          tick();
          assert(clip.state == Retrying);
          failStart = NO;
          tick();
          assert(starts == 2 && clip.engine.running);
          atomic_store(&held, 0);
          tick();
          assert(!timer);

          begin(5);
          for (int i = 0; i <= StartupRetries; i++) {
              clip.engine.running = NO;
              tick();
              if (i < StartupRetries) tick();
          }
          assert(!timer && starts == StartupRetries + 1 && stops == starts && !readyNotes);
          assert(clip.state == Interrupted && Interrupted == 7 && !clip.engine);

          // A running engine with no callbacks is bounded, even after reopening.
          begin(6);
          while (timer && starts <= StartupRetries + 1) tick();
          assert(!timer && starts == StartupRetries + 1 && clip.state == Stalled);

          // Continuous zero frames can be a noise gate. Allow late speech.
          begin(7);
          buffer.floatChannelData[0][0] = 0;
          for (int i = 0; i < StartupChecks; i++) {
              clip.engine.tap(buffer, when);
              tick();
          }
          assert(clip.state == Retrying && clip.cause == 3);
          tick();
          for (int i = 0; i < 2 * StartupChecks; i++) {
              clip.engine.tap(buffer, when);
              tick();
          }
          assert(starts == 2 && clip.state == Opening);
          buffer.floatChannelData[0][0] = 0.25f;
          clip.engine.tap(buffer, when);
          tick();
          assert(readyNotes == 1 && clip.state == Live && timer);
          for (int i = 0; i < StartupChecks; i++) tick();
          assert(clip.partial && clip.state == Retrying && clip.cause == 2);
          atomic_store(&held, 0);
          tick();
          assert(starts == 2 && !timer);

          begin(8);
          buffer.floatChannelData[0][0] = 0.0000001f;
          for (int i = 0; i < 2 * StartupChecks; i++) {
              clip.engine.tap(buffer, when);
              tick();
          }
          assert(starts == 1 && clip.state == Opening && !readyNotes);
          atomic_store(&held, 0);
          tick();
          assert(!timer);

          // Advance a synthetic recording past the old two-minute cutoff.
          begin(9);
          assert(HoldSeconds == 600);
          clip.audio.length = 121 * 48000 * sizeof(float);
          buffer.floatChannelData[0][0] = .25f;
          clip.engine.tap(buffer, when);
          tick();
          assert(clip.state == Live && timer);
          dispatch_block_t pending = timer;
          timer = nil;
          expireRecording(9);
          pending();
          assert(!atomic_load(&held) && !clip.engine && timer);
        });
        size_t length = 0;
        assert(uuli_mic_read(9, &length, copied) == Live);
        assert(length == (121 * 48000 + 1) * sizeof(float));
        assert(uuli_mic_read(9, &length, copied) == Unavailable);
        dispatch_sync(work(), ^{
          tick();
          begin(10);
          expireRecording(9);
          assert(atomic_load(&held) == 10);
        });
    }
    return 0;
}
