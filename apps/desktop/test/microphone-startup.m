// Exercise the recorder's startup and release paths with manual timers and a fake
// engine. No real audio device, permission prompt or playback is involved.
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#import <assert.h>

static unsigned starts, stops, readyNotes;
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
          assert(starts == 2 && stops == 1 && clip.token == 1 && clip != first);
          AVAudioTime *when = [AVAudioTime timeWithSampleTime:0 atRate:48000];
          stale(buffer, when);
          assert(!readyNotes && clip.state == Opening && first.audio.length == sizeof(float));
          clip.engine.tap(buffer, when);
          assert(readyNotes == 1 && clip.state == Live && clip.audio.length == 2 * sizeof(float));
          clip.engine.running = NO;
          tick();
          assert(!timer && starts == 2 && clip.state == Live);

          begin(2);
          clip.engine.running = NO;
          uuli_mic_end(2, true);
          tick();
          assert(!timer && starts == 1);

          begin(3);
          clip.engine.running = NO;
          atomic_store(&held, 4);
          tick();
          assert(!timer && starts == 1);

          begin(5);
          for (int i = 0; i < 3; i++) {
              clip.engine.running = NO;
              tick();
          }
          assert(!timer && starts == 3 && stops == 3 && !readyNotes);
          assert(clip.state == Interrupted && Interrupted == 7 && !clip.engine);

          // An engine that never calls the tap and one that delivers only zeros
          // each get one fresh start. A noise gate can still open on later speech.
          for (int frames = 0; frames <= 1; frames++) {
              begin(6 + frames);
              buffer.floatChannelData[0][0] = 0;
              if (frames)
                  clip.engine.tap(buffer, when);
              for (int i = 0; i < StartupChecks - 1; i++)
                  tick();
              assert(starts == 1);
              tick();
              assert(starts == 2 && stops == 1 && !readyNotes);
              for (int i = 0; i < 2 * StartupChecks; i++)
                  tick();
              assert(starts == 2 && clip.state == Opening);
              buffer.floatChannelData[0][0] = 0.25f;
              clip.engine.tap(buffer, when);
              tick();
              assert(readyNotes == 1 && clip.state == Live && !timer);
          }

          begin(8);
          buffer.floatChannelData[0][0] = 0.0000001f;
          clip.engine.tap(buffer, when);
          for (int i = 0; i < 2 * StartupChecks; i++)
              tick();
          assert(starts == 1 && clip.state == Opening && !readyNotes);
          atomic_store(&held, 0);
          tick();
          assert(!timer);
        });
    }
    return 0;
}
