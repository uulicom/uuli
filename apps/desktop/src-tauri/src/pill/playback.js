// Fixed macOS Automation script. Player and item identifiers stay here for one hold.
function duringDictation(player) {
  var before = player.snapshot();
  if (!before || before.state !== 1 || !player.held()) return;
  function same(item, state) {
    var current = player.snapshot();
    return (
      current &&
      current.session === before.session &&
      current.item === item &&
      current.state === state
    );
  }
  // Some players issue a new item identifier when the pause takes effect.
  if (!same(before.item, 1) || !player.send(1)) return;
  for (var i = 0; i < 24; ++i) {
    var current = player.snapshot();
    if (current && current.session !== before.session) return;
    if (current && current.state === 2) {
      player.wait();
      if (same(current.item, 2)) player.send(0);
      return;
    }
    if (current && current.state === 1 && current.item !== before.item) return;
    player.delay();
  }
}

function run() {
  ObjC.import('Foundation');
  $.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/MediaRemote.framework').load;
  ObjC.bindFunction('MRMediaRemoteSendCommand', ['bool', ['int', 'id']]);
  var request = $.NSClassFromString('MRNowPlayingRequest');
  var input = $.NSFileHandle.fileHandleWithStandardInput;
  duringDictation({
    snapshot: function () {
      var path = request.localNowPlayingPlayerPath;
      if (!path || path.isNil()) return null;
      var pid = path.client.processIdentifier;
      var app = ObjC.unwrap(path.client.bundleIdentifier);
      var session = ObjC.unwrap(path.player.identifier);
      var item = request.localNowPlayingItem;
      var key = item && !item.isNil() && ObjC.unwrap(item.identifier);
      if (!(pid > 0 && app && session && key)) return null;
      return {
        session: JSON.stringify([pid, app, session]),
        item: key,
        state: request.localPlaybackState
      };
    },
    held: function () {
      $.NSFileHandle.fileHandleWithStandardOutput.writeData($('R').dataUsingEncoding(4));
      return Number(input.readDataOfLength(1).length) === 1;
    },
    send: function (command) {
      return $.MRMediaRemoteSendCommand(command, $.NSDictionary.dictionary);
    },
    wait: function () {
      input.readDataOfLength(1);
    },
    delay: function () {
      $.NSThread.sleepForTimeInterval(0.04);
    }
  });
}
