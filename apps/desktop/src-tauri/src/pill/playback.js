// Fixed macOS Automation script. Player and item identifiers stay here for one hold.
// Spotify rotates the Now Playing identifier while pausing the same track.
// Compare a track signature only within this hold. No listening data reaches Rust.
function playbackItem(app, item) {
  var key = ObjC.unwrap(item.identifier);
  if (app !== 'com.spotify.client') return key;
  var m = item.metadata;
  if (!m || m.isNil()) return null;
  var title = ObjC.unwrap(m.title);
  var artist = ObjC.unwrap(m.trackArtistName);
  return title && artist && m.duration > 0 ? JSON.stringify([title, artist, m.duration]) : null;
}

function duringDictation(player) {
  var before = player.snapshot();
  if (!before || before.state !== 1 || !player.held()) return;
  var ready = player.snapshot();
  if (!ready || ready.session !== before.session || ready.item !== before.item || ready.state !== 1)
    return 'before-changed';
  if (!player.send(1)) return 'pause-rejected';

  // The player can publish its paused item and state in separate updates.
  // Allow one replacement as the pause settles, never one during the hold.
  var key = before.item;
  var paused = false;
  var replacement;
  for (var i = 0; i < 24; ++i) {
    var current = player.snapshot();
    if (current && current.session !== before.session) return 'player-changed';
    if (current && current.item !== key) {
      if (before.stable || key !== before.item) return 'item-changed';
      key = current.item;
      replacement = i;
      paused = false;
    }
    if (!paused && replacement !== undefined && i - replacement > 2) return 'item-changed';
    if (current && current.state === 2) {
      if (paused) break;
      paused = true;
    } else if (current && paused) {
      return 'state-changed';
    }
    player.delay();
  }
  if (i === 24) return 'pause-unconfirmed';
  player.wait();

  // A missing snapshot can be transient. Only Play a confirmed match.
  for (var attempt = 0; attempt < 6; ++attempt) {
    current = player.snapshot();
    if (current) {
      if (current.session !== before.session) return 'player-changed';
      if (current.item !== key) return 'item-changed';
      if (current.state !== 2) return 'state-changed';
      if (!player.send(0)) return 'play-rejected';
      // Keep the helper alive while macOS delivers the asynchronous command.
      for (var tick = 0; tick < 10; ++tick) {
        player.delay();
        current = player.snapshot();
        if (!current) continue;
        if (current.session !== before.session) return 'player-changed';
        if (current.state === 1) return 'resumed';
        if (current.item !== key || current.state !== 2) break;
      }
      return 'play-unconfirmed';
    }
    player.delay();
  }
  return 'unavailable';
}

// A paused browser can still own the media keys. In that case only, pin
// commands to the already running Spotify process for the whole hold.
function choosePlayer(primary, spotify) {
  var current = primary.snapshot();
  if (current && current.state === 1) return primary;
  if ((current && current.spotify) || primary.playing()) return null;
  var music = spotify();
  if (!music) return null;
  return {
    snapshot: function () {
      if (primary.playing()) {
        var active = primary.snapshot();
        if (!active || !active.spotify) return null;
      }
      return music.snapshot();
    },
    send: music.send,
    held: primary.held,
    wait: primary.wait,
    delay: primary.delay
  };
}

function runningSpotify() {
  ObjC.import('AppKit');
  var apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.spotify.client');
  if (Number(apps.count) !== 1) return null;
  var app = apps.firstObject;
  var pid = Number(app.processIdentifier);
  if (!(pid > 0) || app.terminated) return null;
  // A PID target cannot launch Spotify or follow it across a restart.
  var spotify = Application(pid);
  return {
    snapshot: function () {
      if (app.terminated || !spotify.running()) return null;
      var state = spotify.playerState();
      if (state !== 'playing' && state !== 'paused') return null;
      var track = spotify.currentTrack.id();
      if (!track) return null;
      return { session: pid, item: track, stable: true, state: state === 'playing' ? 1 : 2 };
    },
    send: function (command) {
      if (app.terminated || !spotify.running()) return false;
      if (command === 1) spotify.pause();
      else spotify.play();
      return true;
    }
  };
}

function run() {
  ObjC.import('Foundation');
  $.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/MediaRemote.framework').load;
  ObjC.bindFunction('MRMediaRemoteSendCommand', ['bool', ['int', 'id']]);
  var request = $.NSClassFromString('MRNowPlayingRequest');
  var input = $.NSFileHandle.fileHandleWithStandardInput;
  var primary = {
    playing: function () {
      return request.localPlaybackState === 1;
    },
    snapshot: function () {
      var path = request.localNowPlayingPlayerPath;
      if (!path || path.isNil()) return null;
      var pid = path.client.processIdentifier;
      var app = ObjC.unwrap(path.client.bundleIdentifier);
      var session = ObjC.unwrap(path.player.identifier);
      var item = request.localNowPlayingItem;
      var key = item && !item.isNil() && playbackItem(app, item);
      if (!(pid > 0 && app && session && key)) return null;
      return {
        session: JSON.stringify([pid, app, session]),
        item: key,
        stable: app === 'com.spotify.client',
        spotify: app === 'com.spotify.client',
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
  };
  try {
    var player = choosePlayer(primary, runningSpotify);
    return player ? duringDictation(player) : 'unavailable';
  } catch (_) {
    // Automation can be denied or the player can quit between two reads.
    return 'unavailable';
  }
}
