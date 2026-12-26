// uuli-screen: takes one picture of a window or of a region of the screen, on this Mac, when the
// user asks Uuli about what they are looking at, and reads the words in it with macOS's own text
// recognition (Vision). A held editor accepts a second line for dictation or reviewed form values. `box`
// puts the typing focus in a text box of an app, before a draft the user asked for is pasted. The
// core runs it for the pill (`apps/core/src/lib/server/screen/look.ts`), from inside Uuli.app, so
// macOS asks for Screen Recording for Uuli itself.
// docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
//
// One JSON request on stdin, one JSON answer on stdout. Places and sizes are in points from the
// top left of the main screen; boxes are in the picture's own pixels from its top left.
//   { "do": "warm" }                        { ok, skipped? }: synthetic text only, no screen access
//   { "do": "status" }                      { ok, allowed }
//   { "do": "typing-access" }               { ok, allowed }: Accessibility, without touching any app
//   { "do": "ask" }                         { ok, allowed }: macOS shows its own prompt, once
//   { "do": "window", "pid": 412, "out": "/tmp/x/shot.png" }
//   { "do": "region", "rect": { "x": 100, "y": 80, "width": 640, "height": 400 }, "out": "..." }
//       { ok, kind, origin: { x, y }, size: { width, height }, pixels: { width, height },
//         lines: [{ text, box: { x, y, width, height } }], windows: [{ bundle, app }] }
//       `windows`: every app with a window in the picture's place, found just before and just
//       after the picture was taken, so the core can refuse a picture of an app it never pictures
//   { "do": "windows", "pid": 412 } or { "do": "windows", "rect": { ... } }
//       { ok, windows: [{ bundle, app }] }: the same list, with no picture taken. For a region,
//       every app with a window on the screen that touches it, on any layer, covered or not
//   { "do": "finish", "path": "...", "out": "...", "cover": [box, ...], "longSide": 1568 }
//       { ok, pixels: { width, height } }: the picture with each box filled in, no longer than
//       `longSide` on its longer side
//   { "do": "box", "bundle": "com.example.chat" }
//       { ok, box: "already" | "focused" | "none" }: whether the running app has a text box with
//       the typing focus; if not, the lowest text box in its front window is given it
// A refusal: { ok: false, why: "denied" | "no-window" | "failed", detail? }.
import AppKit
import ApplicationServices
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import Security
import UniformTypeIdentifiers
import Vision

func emit(_ value: [String: Any]) {
  let data =
    (try? JSONSerialization.data(withJSONObject: value))
    ?? Data("{\"ok\":false,\"why\":\"failed\"}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

func out(_ value: [String: Any]) -> Never {
  emit(value)
  exit(0)
}

func fail(_ why: String, _ detail: String? = nil) -> Never {
  var v: [String: Any] = ["ok": false, "why": why]
  if let d = detail { v["detail"] = d }
  out(v)
}

/// The most lines read from one picture: a full window of small print fits.
let maxLines = 600

func number(_ v: Any?) -> Double? {
  (v as? NSNumber)?.doubleValue
}

func rectOf(_ v: Any?) -> CGRect? {
  guard let d = v as? [String: Any],
    let x = number(d["x"]), let y = number(d["y"]),
    let w = number(d["width"]), let h = number(d["height"]),
    w > 0, h > 0
  else { return nil }
  return CGRect(x: x, y: y, width: w, height: h)
}

/// The frontmost ordinary window of a process that is on the screen now: its id and its bounds.
func frontWindow(of pid: Int, matching wanted: Int? = nil) -> (id: CGWindowID, bounds: CGRect)? {
  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    return nil
  }
  // The list runs front to back.
  for w in list {
    guard number(w[kCGWindowOwnerPID as String]).map(Int.init) == pid,
      number(w[kCGWindowLayer as String]) == 0,
      (number(w[kCGWindowAlpha as String]) ?? 1) > 0,
      let id = number(w[kCGWindowNumber as String]),
      wanted == nil || wanted == Int(id),
      let b = w[kCGWindowBounds as String] as? NSDictionary,
      let bounds = CGRect(dictionaryRepresentation: b),
      bounds.width >= 40, bounds.height >= 40
    else { continue }
    return (CGWindowID(id), bounds)
  }
  return nil
}

/// One app as the core judges it: its bundle id and its name.
func appOf(pid: Int, name: String?) -> [String: Any] {
  let running = NSRunningApplication(processIdentifier: pid_t(pid))
  return [
    "bundle": running?.bundleIdentifier ?? "",
    "app": name ?? running?.localizedName ?? "",
  ]
}

/// Every app with a window on the screen that touches `rect`: any layer, so a menu bar popover
/// counts, and covered windows too. Window owners and bounds need no Screen Recording.
func apps(in rect: CGRect) -> [[String: Any]] {
  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    return []
  }
  var seen = Set<Int>()
  var found: [[String: Any]] = []
  for w in list {
    guard let pid = number(w[kCGWindowOwnerPID as String]).map(Int.init),
      (number(w[kCGWindowAlpha as String]) ?? 1) > 0,
      let b = w[kCGWindowBounds as String] as? NSDictionary,
      let bounds = CGRect(dictionaryRepresentation: b),
      bounds.intersects(rect),
      seen.insert(pid).inserted
    else { continue }
    found.append(appOf(pid: pid, name: w[kCGWindowOwnerName as String] as? String))
  }
  return found
}

/// The two lists as one, each app once.
func both(_ a: [[String: Any]], _ b: [[String: Any]]) -> [[String: Any]] {
  var seen = Set<String>()
  return (a + b).filter { w in
    seen.insert("\(w["bundle"] as? String ?? "")|\(w["app"] as? String ?? "")").inserted
  }
}

/// Takes the picture with macOS's own tool: no sound, no window shadow, nothing shown.
func capture(_ args: [String], to path: String) -> Bool {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  p.arguments = ["-x", "-o", "-t", "png"] + args + [path]
  p.standardOutput = FileHandle.nullDevice
  p.standardError = FileHandle.nullDevice
  do { try p.run() } catch { return false }
  p.waitUntilExit()
  return p.terminationStatus == 0 && FileManager.default.fileExists(atPath: path)
}

func load(_ path: String) -> CGImage? {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else {
    return nil
  }
  return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

func save(_ image: CGImage, to path: String) -> Bool {
  guard
    let dest = CGImageDestinationCreateWithURL(
      URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil)
  else { return false }
  CGImageDestinationAddImage(dest, image, nil)
  return CGImageDestinationFinalize(dest)
}

/// The words in the picture, a line each, top first, with where each line is.
func read(_ image: CGImage, required: Bool = false) -> [[String: Any]] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  request.automaticallyDetectsLanguage = true
  let handler = VNImageRequestHandler(cgImage: image, options: [:])
  guard (try? handler.perform([request])) != nil, let found = request.results else {
    if required { fail("failed", "text recognition failed") }
    return []
  }
  let w = Double(image.width)
  let h = Double(image.height)
  let lines = found.compactMap { o -> (String, CGRect)? in
    guard let best = o.topCandidates(1).first else { return nil }
    let text = best.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return nil }
    // Vision's boxes are fractions of the picture from its bottom left.
    let b = o.boundingBox
    return (
      text,
      CGRect(x: b.minX * w, y: (1 - b.maxY) * h, width: b.width * w, height: b.height * h)
    )
  }
  .sorted { a, b in
    abs(a.1.midY - b.1.midY) < min(a.1.height, b.1.height) * 0.5
      ? a.1.minX < b.1.minX : a.1.minY < b.1.minY
  }
  return lines.prefix(maxLines).map { text, box in
    [
      "text": text,
      "box": [
        "x": box.minX.rounded(), "y": box.minY.rounded(),
        "width": box.width.rounded(), "height": box.height.rounded(),
      ],
    ]
  }
}

func look(
  kind: String, origin: CGPoint, size: CGSize, args: [String], path: String, windowID: Int = 0,
  skipText: Bool, windows: () -> [[String: Any]]
) -> Never {
  guard CGPreflightScreenCaptureAccess() else {
    // Asks once; macOS shows its prompt and the person turns Uuli on in System Settings.
    CGRequestScreenCaptureAccess()
    fail("denied")
  }
  let before = windows()
  guard capture(args, to: path), let image = load(path) else { fail("failed", "no picture") }
  out([
    "ok": true,
    "windows": both(before, windows()),
    "kind": kind,
    "windowID": windowID,
    "origin": ["x": origin.x, "y": origin.y],
    "size": ["width": size.width, "height": size.height],
    "pixels": ["width": image.width, "height": image.height],
    "lines": skipText ? [] : read(image, required: true),
  ])
}

let input = Data((readLine() ?? "").utf8)
guard let req = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any],
  let what = req["do"] as? String
else { fail("failed", "bad request") }

// The typing focus, through Accessibility. Chat apps keep the box you type in at the bottom of the
// window, so when nothing editable has the focus the lowest text box takes it.
func axValue(_ e: AXUIElement, _ name: String) -> AnyObject? {
  var v: AnyObject?
  return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}

func isTextBox(_ e: AXUIElement) -> Bool {
  guard let role = axValue(e, kAXRoleAttribute) as? String,
    ["AXTextArea", "AXTextField", "AXComboBox"].contains(role)
  else { return false }
  let sub = axValue(e, kAXSubroleAttribute) as? String ?? ""
  if sub == "AXSearchField" || sub == "AXSecureTextField" { return false }
  if let on = axValue(e, kAXEnabledAttribute) as? Bool, !on { return false }
  var settable: DarwinBoolean = false
  AXUIElementIsAttributeSettable(e, kAXValueAttribute as CFString, &settable)
  return settable.boolValue
}

func bottomOf(_ e: AXUIElement) -> CGFloat {
  var at = CGPoint.zero
  var size = CGSize.zero
  if let p = axValue(e, kAXPositionAttribute) { AXValueGetValue(p as! AXValue, .cgPoint, &at) }
  if let s = axValue(e, kAXSizeAttribute) { AXValueGetValue(s as! AXValue, .cgSize, &size) }
  return at.y + size.height
}

func focusTextBox(bundle: String) -> String? {
  guard AXIsProcessTrusted() else { return nil }
  guard let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first
  else { return "none" }
  let app = AXUIElementCreateApplication(running.processIdentifier)
  AXUIElementSetMessagingTimeout(app, 1.0)
  if let f = axValue(app, kAXFocusedUIElementAttribute) {
    let focused = f as! AXUIElement
    // A page's own editor is not always a text area: a place with a caret counts.
    if isTextBox(focused) || axValue(focused, kAXSelectedTextRangeAttribute) != nil {
      return "already"
    }
  }
  let window =
    axValue(app, kAXFocusedWindowAttribute) ?? axValue(app, kAXMainWindowAttribute)
    ?? (axValue(app, kAXWindowsAttribute) as? [AnyObject])?.first
  guard let top = window else { return "none" }
  var queue: [AXUIElement] = [top as! AXUIElement]
  var best: AXUIElement?
  var lowest = -CGFloat.infinity
  var seen = 0
  let until = Date().addingTimeInterval(2)
  while !queue.isEmpty, seen < 4000, Date() < until {
    let e = queue.removeFirst()
    seen += 1
    if isTextBox(e) {
      let y = bottomOf(e)
      if y > lowest {
        lowest = y
        best = e
      }
    }
    if let kids = axValue(e, kAXChildrenAttribute) as? [AnyObject] {
      queue.append(contentsOf: kids.map { $0 as! AXUIElement })
    }
  }
  guard let box = best else { return "none" }
  let done =
    AXUIElementSetAttributeValue(box, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success
  return done ? "focused" : "none"
}

// Hold the original AX objects until the transcript or the approved values arrive.
// Never search for a replacement field or post a shortcut.
func continuation() -> [String: Any] {
  guard let line = readLine(),
    let next = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
  else { fail("cancelled") }
  return next
}

func labelOf(_ field: AXUIElement) -> String? {
  var labels = [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue"].compactMap {
    (axValue(field, $0) as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
  }
  if let title = axValue(field, kAXTitleUIElementAttribute),
    let label = axValue(title as! AXUIElement, kAXValueAttribute) as? String
  {
    labels.append(label)
  }
  let identity = (axValue(field, kAXIdentifierAttribute) as? String) ?? ""
  let blocked =
    "password|passcode|secret|token|otp|pin|security|card|credit|cvv|cvc|expir|social.?security|ssn|account.?number|routing|verification|one.?time|authenticat"
  guard
    (labels + [identity]).joined(separator: " ").range(
      of: blocked, options: [.regularExpression, .caseInsensitive]) == nil
  else { return nil }
  return labels.first { !$0.isEmpty && $0.count <= 120 }
}

func fieldBounds(_ node: AXUIElement) -> CGRect? {
  var point = CGPoint.zero
  var size = CGSize.zero
  guard let pos = axValue(node, kAXPositionAttribute), let dim = axValue(node, kAXSizeAttribute),
    AXValueGetValue(pos as! AXValue, .cgPoint, &point),
    AXValueGetValue(dim as! AXValue, .cgSize, &size)
  else { return nil }
  return CGRect(origin: point, size: size)
}

// WebKit can acknowledge AXSelectedText without updating a textarea or firing input.
// Restrict text events to standard editable controls inside a web document.
func webTextField(_ field: AXUIElement) -> Bool {
  guard let role = axValue(field, kAXRoleAttribute) as? String,
    ["AXTextArea", "AXTextField"].contains(role)
  else { return false }
  var node = field
  for _ in 0..<32 {
    guard let parent = axValue(node, kAXParentAttribute),
      CFGetTypeID(parent) == AXUIElementGetTypeID()
    else { return false }
    node = parent as! AXUIElement
    if axValue(node, kAXRoleAttribute) as? String == "AXWebArea" { return true }
  }
  return false
}

// Read back only the inserted span. No field contents go back to the core.
func inserted(_ text: String, at start: Int, in field: AXUIElement) -> Bool {
  var range = CFRange(location: start, length: text.utf16.count)
  guard let parameter = AXValueCreate(.cfRange, &range) else { return false }
  var result: CFTypeRef?
  let status = AXUIElementCopyParameterizedAttributeValue(
    field, kAXStringForRangeParameterizedAttribute as CFString, parameter, &result)
  return status == .success && (result as? String) == text
}

func sendText(_ text: String, to pid: Int32) -> Bool {
  // One plain text event. Never send Return, a shortcut or a clipboard paste.
  guard
    !text.unicodeScalars.contains(where: {
      $0.properties.generalCategory == .control || CharacterSet.newlines.contains($0)
    }),
    let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
    let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
  else { return false }
  let units = Array(text.utf16)
  for event in [down, up] {
    event.flags = []
    event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    event.postToPid(pid)
  }
  return true
}

func writable(_ field: AXUIElement, _ attribute: String) -> Bool {
  var allowed: DarwinBoolean = false
  return AXUIElementIsAttributeSettable(field, attribute as CFString, &allowed) == .success
    && allowed.boolValue
}

// Messages exposes a writable composer and selection range, but a read-only AXSelectedText.
// Match the entry field and its container, never search, recipients or the message history.
func messagesComposer(_ field: AXUIElement, bundle: String?) -> Bool {
  guard bundle == "com.apple.MobileSMS",
    axValue(field, kAXRoleAttribute) as? String == "AXTextField",
    axValue(field, kAXSubroleAttribute) as? String != "AXSearchField",
    axValue(field, kAXEnabledAttribute) as? Bool == true,
    let id = (axValue(field, kAXIdentifierAttribute) as? String)?.lowercased(),
    id.contains("message"), id.contains("field"),
    let parent = axValue(field, kAXParentAttribute),
    CFGetTypeID(parent) == AXUIElementGetTypeID(),
    let group = (axValue(parent as! AXUIElement, kAXIdentifierAttribute) as? String)?.lowercased(),
    group == "messageentryview"
  else { return false }
  return writable(field, kAXValueAttribute) && writable(field, kAXSelectedTextRangeAttribute)
}

func editor(_ pid: Int32, dictate: Bool) -> Never {
  guard AXIsProcessTrusted() else { fail("denied") }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.6)
  guard let win = axValue(app, kAXFocusedWindowAttribute),
    let running = NSWorkspace.shared.frontmostApplication, running.processIdentifier == pid
  else { fail("moved") }
  let window = win as! AXUIElement
  func sameWindow() -> Bool {
    guard (axValue(app, kAXFrontmostAttribute) as? Bool) == true,
      NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
      let current = axValue(app, kAXFocusedWindowAttribute)
    else { return false }
    return CFEqual(window, current)
  }
  if dictate {
    guard let original = axValue(app, kAXFocusedUIElementAttribute) else { fail("field") }
    let field = original as! AXUIElement
    let messages = messagesComposer(field, bundle: running.bundleIdentifier)
    func editable() -> Bool {
      guard (axValue(field, kAXSubroleAttribute) as? String) != "AXSecureTextField",
        (axValue(field, "AXProtectedContent") as? Bool) != true,
        (axValue(field, kAXEnabledAttribute) as? Bool) != false
      else { return false }
      return messages
        ? messagesComposer(field, bundle: running.bundleIdentifier)
        : writable(field, kAXSelectedTextAttribute)
    }
    func caret() -> NSRange? {
      var range = CFRange()
      guard let value = axValue(field, kAXSelectedTextRangeAttribute),
        CFGetTypeID(value) == AXValueGetTypeID(),
        AXValueGetValue(value as! AXValue, .cfRange, &range)
      else { return nil }
      return NSRange(location: range.location, length: range.length)
    }
    func sameField() -> Bool {
      guard sameWindow(), let current = axValue(app, kAXFocusedUIElementAttribute) else {
        return false
      }
      return CFEqual(current, field) && editable()
    }
    guard editable(), let originalRange = caret(), originalRange.location >= 0,
      originalRange.length >= 0
    else { fail("field") }
    let web = webTextField(field)
    emit(["ok": true])
    guard let text = continuation()["text"] as? String, !text.isEmpty,
      originalRange.location <= Int.max - text.utf16.count,
      sameField(), caret() == originalRange
    else { fail("moved") }
    if web || messages {
      guard sendText(text, to: pid) else { fail("field") }
    } else {
      guard
        AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString)
          == .success
      else { fail("field") }
    }
    // A successful API call alone does not mean the application accepted the edit.
    let expected = NSRange(location: originalRange.location + text.utf16.count, length: 0)
    let deadline = ProcessInfo.processInfo.systemUptime + 0.5
    repeat {
      Thread.sleep(forTimeInterval: 0.04)
      guard sameField() else { fail("moved") }
      if caret() == expected && inserted(text, at: originalRange.location, in: field) {
        out(["ok": true, "verified": true])
      }
    } while ProcessInfo.processInfo.systemUptime < deadline
    fail("unverified")
  }

  guard let bounds = fieldBounds(window) else { fail("field") }
  var fields: [(AXUIElement, String, CGRect)] = []
  var queue = [window]
  let until = Date().addingTimeInterval(3)
  var index = 0
  func empty(_ field: AXUIElement) -> Bool {
    isTextBox(field) && (axValue(field, kAXRoleAttribute) as? String) != "AXComboBox"
      && (axValue(field, kAXValueAttribute) as? String) == ""
  }
  while index < queue.count && index < 3000 && fields.count < 20 && Date() < until {
    let node = queue[index]
    index += 1
    if empty(node), let rect = fieldBounds(node), !rect.isEmpty, bounds.contains(rect),
      let label = labelOf(node)
    {
      fields.append((node, label, rect))
    }
    if let children = axValue(node, kAXChildrenAttribute) as? [AXUIElement] {
      queue.append(contentsOf: children.prefix(3000))
    }
  }
  guard !fields.isEmpty && sameWindow() else { fail("field") }
  fields.sort { $0.2.minY == $1.2.minY ? $0.2.minX < $1.2.minX : $0.2.minY < $1.2.minY }
  emit(["ok": true, "labels": fields.map { $0.1 }])
  guard let values = continuation()["values"] as? [String], values.count == fields.count else {
    fail("invalid")
  }
  var filled = 0
  for ((field, label, rect), value) in zip(fields, values) where !value.isEmpty {
    guard sameWindow(), let owner = axValue(field, kAXWindowAttribute), CFEqual(owner, window),
      empty(field), labelOf(field) == label, fieldBounds(field) == rect
    else { break }
    guard
      AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, value as CFString)
        == .success
    else { break }
    filled += 1
  }
  out(["ok": true, "filled": filled])
}

// Bind remembered approvals to this build of the actual running app.
func chatIdentity(_ pid: Int32) -> String? {
  var guest: SecCode?
  var code: SecStaticCode?
  var info: CFDictionary?
  guard
    SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: pid] as CFDictionary, [], &guest)
      == errSecSuccess,
    let guest, SecCodeCheckValidity(guest, [], nil) == errSecSuccess,
    SecCodeCopyStaticCode(guest, [], &code) == errSecSuccess, let code,
    SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
      == errSecSuccess,
    let hash = (info as NSDictionary?)?[kSecCodeInfoUnique] as? Data, !hash.isEmpty
  else { return nil }
  return SHA256.hash(data: hash).map { String(format: "%02x", $0) }.joined()
}

// Desktop chat. Keep the actual window and controls in this process until one
// approved operation or EOF. Never synthesize clicks, activate an app or send keys.
func chatWindow() -> Never {
  let env = ProcessInfo.processInfo.environment
  let dev = env["VITE_UULI_DESKTOP_DEV"]
  let installed = dev == nil && env["UULI_RESOURCES"]?.isEmpty == false
  guard (installed || dev == "daily"), env["UULI_APP"] == "1",
    env["UULI_SCAN_HOME"] == nil, env["UULI_SANDBOX"] != "1", env["NODE_TEST_CONTEXT"] == nil,
    let pid = req["pid"] as? Int32, pid > 0,
    let bundle = req["bundle"] as? String, !bundle.isEmpty,
    let id = req["windowID"] as? Int,
    let running = NSRunningApplication(processIdentifier: pid),
    running.activationPolicy == .regular, running.bundleIdentifier == bundle
  else { fail("unavailable") }
  if let expected = req["identity"] as? String, chatIdentity(pid) != expected { fail("moved") }
  guard AXIsProcessTrusted() else { fail("denied") }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.4)
  guard let current = axValue(app, kAXMainWindowAttribute),
    CFGetTypeID(current) == AXUIElementGetTypeID()
  else { fail("moved") }
  let window = current as! AXUIElement
  guard let bounds = fieldBounds(window) else { fail("moved") }
  func valid() -> Bool {
    guard !running.isTerminated, !running.isHidden,
      let front = frontWindow(of: Int(pid)), Int(front.id) == id,
      front.bounds.equalTo(bounds), fieldBounds(window) == bounds,
      let main = axValue(app, kAXMainWindowAttribute), CFEqual(main, window),
      axValue(window, kAXSubroleAttribute) as? String == "AXStandardWindow",
      (axValue(window, "AXSheets") as? [AnyObject] ?? []).isEmpty
    else { return false }
    return true
  }
  guard valid() else { fail("moved") }
  func safe(_ node: AXUIElement) -> Bool {
    let sub = axValue(node, kAXSubroleAttribute) as? String ?? ""
    return ![
      "AXSecureTextField", "AXCloseButton", "AXZoomButton", "AXMinimizeButton",
      "AXFullScreenButton",
    ].contains(sub)
      && axValue(node, "AXProtectedContent") as? Bool != true
      && axValue(node, "AXHidden") as? Bool != true
  }
  let lists = ["AXTable", "AXOutline", "AXList"]
  func elements(_ node: AXUIElement, _ attr: String) -> [AXUIElement] {
    let values = axValue(node, attr) as? [AnyObject] ?? []
    return values.filter { CFGetTypeID($0) == AXUIElementGetTypeID() } as! [AXUIElement]
  }
  func parentList(_ node: AXUIElement) -> AXUIElement? {
    guard let p = axValue(node, kAXParentAttribute), CFGetTypeID(p) == AXUIElementGetTypeID() else {
      return nil
    }
    let list = p as! AXUIElement
    guard safe(list), lists.contains(axValue(list, kAXRoleAttribute) as? String ?? "") else {
      return nil
    }
    return list
  }
  func name(_ node: AXUIElement, _ role: String) -> String? {
    if let label = labelOf(node) { return label }
    if lists.contains(role) { return "List" }
    if role == "AXScrollBar" { return "Vertical scroll bar" }
    guard role == "AXRow" else { return nil }
    var children = [node]
    for _ in 0..<4 {
      children = Array(
        children.flatMap { elements($0, kAXChildrenAttribute).prefix(12) }.prefix(32)
      ).filter(safe)
      for child in children where axValue(child, kAXRoleAttribute) as? String == "AXStaticText" {
        if let line = (axValue(child, kAXValueAttribute) as? String)?.split(whereSeparator: {
          $0.isNewline
        }).first {
          return String(line.prefix(160))
        }
      }
    }
    return nil
  }
  func operation(_ node: AXUIElement, _ role: String) -> String? {
    guard axValue(node, kAXEnabledAttribute) as? Bool != false else { return nil }
    if role == "AXRow", let list = parentList(node),
      writable(node, kAXSelectedAttribute) || writable(list, kAXSelectedRowsAttribute)
    {
      return "select"
    }
    if lists.contains(role), writable(node, kAXSelectedRowsAttribute),
      !elements(node, kAXRowsAttribute).isEmpty
    {
      return "navigate"
    }
    if role == "AXScrollBar",
      axValue(node, kAXOrientationAttribute) as? String == "AXVerticalOrientation",
      writable(node, kAXValueAttribute)
    {
      return "scroll"
    }
    if [
      "AXButton", "AXCheckBox", "AXRadioButton", "AXLink", "AXPopUpButton", "AXDisclosureTriangle",
      "AXMenuButton", "AXSwitch", "AXTab",
    ].contains(role) {
      var actions: CFArray?
      if AXUIElementCopyActionNames(node, &actions) == .success,
        (actions as? [String])?.contains(kAXPressAction) == true
      {
        return "press"
      }
    }
    if ["AXTextArea", "AXTextField"].contains(role), writable(node, kAXValueAttribute),
      (axValue(node, kAXValueAttribute) as? String) == ""
    {
      return "fill"
    }
    return nil
  }
  struct Control {
    let node: AXUIElement
    let role, label, action: String
    let rect: CGRect
  }
  var visualAllowed = true
  var held: [Int: Control] = [:]
  var items: [[String: Any]] = []
  var queue = [window]
  var index = 0
  let deadline = Date().addingTimeInterval(5)
  while index < queue.count && items.count < 120 && Date() < deadline {
    let node = queue[index]
    index += 1
    if axValue(node, kAXSubroleAttribute) as? String == "AXSecureTextField"
      || axValue(node, "AXProtectedContent") as? Bool == true
    {
      visualAllowed = false
    }
    guard safe(node), let role = axValue(node, kAXRoleAttribute) as? String,
      !["AXSheet", "AXDialog", "AXMenu", "AXPopover"].contains(role)
    else { continue }
    if let rect = fieldBounds(node), !rect.isEmpty, bounds.intersects(rect) {
      if role == "AXTextArea" {
        let value = axValue(node, kAXValueAttribute)
        var body = (value as? String) ?? (value as? NSAttributedString)?.string ?? ""
        let count = axValue(node, kAXNumberOfCharactersAttribute) as? Int ?? body.utf16.count
        if body.isEmpty && count > 0 {
          var range = CFRange(location: 0, length: min(16000, count))
          var result: CFTypeRef?
          if let parameter = AXValueCreate(.cfRange, &range),
            AXUIElementCopyParameterizedAttributeValue(
              node, kAXStringForRangeParameterizedAttribute as CFString, parameter, &result)
              == .success
          {
            body = result as? String ?? ""
          }
        }
        if !body.isEmpty {
          let part = String(body.prefix(16000))
          items.insert(
            ["body": part, "truncated": part.utf16.count < count || part != body], at: 0)
        }
      }
      if bounds.contains(rect), let action = operation(node, role), let label = name(node, role) {
        held[index] = Control(node: node, role: role, label: label, action: action, rect: rect)
        items.append(["index": index, "action": action, "label": label])
      } else if role == "AXStaticText", let text = axValue(node, kAXValueAttribute) as? String,
        !text.isEmpty && text.utf8.count <= 1024
      {
        items.append(["label": text])
      }
    }
    if ["AXTextField", "AXTextArea", "AXComboBox", "AXStaticText", "AXButton"].contains(role) {
      continue
    }
    let visible = lists.contains(role) ? elements(node, kAXVisibleRowsAttribute) : []
    if !visible.isEmpty {
      queue.append(contentsOf: visible.prefix(1500 - queue.count))
    } else if queue.count < 1500, let kids = axValue(node, kAXChildrenAttribute) as? [AnyObject] {
      for kid in kids.prefix(1500 - queue.count) where CFGetTypeID(kid) == AXUIElementGetTypeID() {
        queue.append(kid as! AXUIElement)
      }
    }
  }
  guard valid() else { fail("moved") }
  if req["visual"] as? Bool == true {
    guard visualAllowed, CGPreflightScreenCaptureAccess(),
      let image = CGWindowListCreateImage(
        .null, .optionIncludingWindow, CGWindowID(id), .boundsIgnoreFraming)
    else { fail("visual-denied") }
    let text = read(image).compactMap { $0["text"] as? String }.joined(separator: "\n")
    guard valid() else { fail("moved") }
    if !text.isEmpty {
      items.insert(
        ["body": String(text.prefix(8000)), "visual": true, "truncated": text.count > 8000], at: 0)
    }
  }
  emit(["ok": true, "items": items])
  let next = continuation()
  guard let key = next["index"] as? Int, let control = held[key],
    control.action == next["action"] as? String, safe(control.node),
    let owner = axValue(control.node, kAXWindowAttribute), CFEqual(owner, window),
    axValue(control.node, kAXRoleAttribute) as? String == control.role,
    fieldBounds(control.node) == control.rect, name(control.node, control.role) == control.label,
    operation(control.node, control.role) == control.action, valid()
  else { fail("moved") }
  let node = control.node
  func step(_ current: Double, _ small: Double, _ page: Double, _ low: Double, _ high: Double)
    -> Double
  {
    let delta: Double
    switch next["key"] as? String {
    case "ArrowDown": delta = small
    case "ArrowUp": delta = -small
    case "PageDown": delta = page
    case "PageUp": delta = -page
    case "Home": return low
    case "End": return high
    default: fail("invalid")
    }
    return max(low, min(high, current + delta))
  }
  if control.action == "navigate" || control.action == "select" {
    let row: AXUIElement
    if control.action == "navigate" {
      let rows = elements(node, kAXRowsAttribute)
      let selected = elements(node, kAXSelectedRowsAttribute)
      guard !rows.isEmpty, selected.count == 1,
        let i = rows.firstIndex(where: { CFEqual($0, selected[0]) })
      else { fail("moved") }
      row =
        rows[
          Int(
            step(
              Double(i), 1, Double(max(1, elements(node, kAXVisibleRowsAttribute).count)), 0,
              Double(rows.count - 1)))]
    } else {
      row = node
    }
    guard safe(row), axValue(row, kAXRoleAttribute) as? String == "AXRow",
      axValue(row, kAXEnabledAttribute) as? Bool != false,
      let list = parentList(row), control.action == "select" || CFEqual(list, node),
      let owner = axValue(row, kAXWindowAttribute), CFEqual(owner, window), valid()
    else { fail("moved") }
    let result =
      writable(list, kAXSelectedRowsAttribute)
      ? AXUIElementSetAttributeValue(list, kAXSelectedRowsAttribute as CFString, [row] as CFArray)
      : AXUIElementSetAttributeValue(row, kAXSelectedAttribute as CFString, kCFBooleanTrue)
    guard result == .success,
      axValue(row, kAXSelectedAttribute) as? Bool == true
        || elements(list, kAXSelectedRowsAttribute).contains(where: { CFEqual($0, row) })
    else { fail("unverified") }
  } else if control.action == "scroll" {
    guard let value = axValue(node, kAXValueAttribute) as? Double, value.isFinite else {
      fail("moved")
    }
    let desired = step(value, 0.05, 0.5, 0, 1)
    guard value != desired,
      AXUIElementSetAttributeValue(node, kAXValueAttribute as CFString, NSNumber(value: desired))
        == .success,
      let actual = axValue(node, kAXValueAttribute) as? Double,
      (desired - value) * (actual - value) > 0
    else { fail("unverified") }
  } else if control.action == "press" {
    guard AXUIElementPerformAction(control.node, kAXPressAction as CFString) == .success
    else { fail("unverified") }
  } else {
    guard let text = next["text"] as? String, !text.isEmpty, text.utf16.count <= 1000,
      text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil,
      AXUIElementSetAttributeValue(control.node, kAXValueAttribute as CFString, text as CFString)
        == .success, (axValue(control.node, kAXValueAttribute) as? String) == text
    else { fail("unverified") }
  }
  out(["ok": true])
}

// Run in a disposable process so the app never has to retain the model or pixels.
// Exercise both recognition and detection. A blank canvas can skip recognition.
func warmVision() -> Never {
  var pressure: Int32 = 0
  var size = MemoryLayout.size(ofValue: pressure)
  let watch = DispatchSource.makeMemoryPressureSource(eventMask: [.warning, .critical], queue: .global())
  watch.setEventHandler { _exit(0) }
  watch.resume()
  guard sysctlbyname("kern.memorystatus_vm_pressure_level", &pressure, &size, nil, 0) == 0,
    pressure == 1
  else { out(["ok": false, "skipped": true]) }
  guard let canvas = CGContext(
    data: nil, width: 640, height: 360, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  else { fail("failed") }
  canvas.setFillColor(CGColor(gray: 1, alpha: 1))
  canvas.fill(CGRect(x: 0, y: 0, width: 640, height: 360))
  NSGraphicsContext.current = NSGraphicsContext(cgContext: canvas, flipped: false)
  ("ORCHARD 42" as NSString).draw(
    at: CGPoint(x: 64, y: 90),
    withAttributes: [.font: NSFont.boldSystemFont(ofSize: 24), .foregroundColor: NSColor.black])
  guard let image = canvas.makeImage() else { fail("failed") }
  let recognized = withExtendedLifetime(watch) { !read(image).isEmpty }
  out(["ok": recognized])
}

switch what {
case "warm":
  warmVision()
case "chat-window":
  chatWindow()
case "dictate", "form":
  guard let pid = req["pid"] as? Int32, pid > 0 else { fail("invalid") }
  editor(pid, dictate: what == "dictate")
case "typing-access":
  out(["ok": true, "allowed": AXIsProcessTrusted()])
case "box":
  guard let bundle = req["bundle"] as? String else { fail("failed", "bad request") }
  guard let box = focusTextBox(bundle: bundle) else { fail("denied") }
  out(["ok": true, "box": box])
case "status":
  out(["ok": true, "allowed": CGPreflightScreenCaptureAccess()])
case "ask":
  out(["ok": true, "allowed": CGRequestScreenCaptureAccess()])
case "targets":
  // Front to back. Only geometry and owner identity, never titles or pixels.
  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    fail("failed")
  }
  var identities: [Int: String] = [:]
  var targets: [[String: Any]] = []
  for w in list {
    guard let pid = number(w[kCGWindowOwnerPID as String]).map(Int.init),
      let id = number(w[kCGWindowNumber as String]),
      let layer = number(w[kCGWindowLayer as String]),
      (number(w[kCGWindowAlpha as String]) ?? 1) > 0,
      let b = w[kCGWindowBounds as String] as? NSDictionary,
      let r = CGRect(dictionaryRepresentation: b), r.width > 0, r.height > 0
    else { continue }
    var target = appOf(pid: pid, name: w[kCGWindowOwnerName as String] as? String)
    target["pid"] = pid
    target["windowID"] = id
    target["ordinary"] = layer == 0 && r.width >= 40 && r.height >= 40
    target["bounds"] = ["x": r.minX, "y": r.minY, "width": r.width, "height": r.height]
    if let wanted = req["chatIdentity"] as? String, target["ordinary"] as? Bool == true,
      (target["app"] as? String)?.lowercased() == wanted.lowercased()
        || target["bundle"] as? String == wanted
    {
      if identities[pid] == nil { identities[pid] = chatIdentity(Int32(pid)) }
      target["identity"] = identities[pid]
    }
    targets.append(target)
  }
  out(["ok": true, "targets": targets])
case "window":
  guard let pid = number(req["pid"]).map(Int.init), let path = req["out"] as? String else {
    fail("failed", "bad request")
  }
  let wanted = number(req["windowID"]).map(Int.init)
  guard let w = frontWindow(of: pid, matching: wanted) else { fail("no-window") }
  if wanted != nil && rectOf(req["bounds"]) != w.bounds { fail("no-window") }
  look(
    kind: "window", origin: w.bounds.origin, size: w.bounds.size, args: ["-l", String(w.id)],
    path: path, windowID: wanted == nil || frontWindow(of: pid)?.id == w.id ? Int(w.id) : 0,
    skipText: req["skipText"] as? Bool == true, windows: {
      if let wanted, frontWindow(of: pid, matching: wanted)?.bounds != w.bounds {
        fail("no-window")
      }
      return [appOf(pid: pid, name: nil)]
    })
case "windows":
  if let pid = number(req["pid"]).map(Int.init) {
    out(["ok": true, "windows": [appOf(pid: pid, name: nil)]])
  }
  guard let r = rectOf(req["rect"]) else { fail("failed", "bad request") }
  out(["ok": true, "windows": apps(in: r.integral)])
case "region":
  guard let r = rectOf(req["rect"]), let path = req["out"] as? String else {
    fail("failed", "bad request")
  }
  let rect = r.integral
  look(
    kind: "region", origin: rect.origin, size: rect.size,
    args: [
      "-R", "\(Int(rect.minX)),\(Int(rect.minY)),\(Int(rect.width)),\(Int(rect.height))",
    ], path: path, skipText: req["skipText"] as? Bool == true, windows: { apps(in: rect) })
case "finish", "crop":
  guard let path = req["path"] as? String, let to = req["out"] as? String,
    let image = load(path)
  else { fail("failed", "bad request") }
  let longSide = max(256, number(req["longSide"]) ?? 1568)
  let scale = min(1, longSide / Double(max(image.width, image.height)))
  let width = max(1, Int((Double(image.width) * scale).rounded()))
  let height = max(1, Int((Double(image.height) * scale).rounded()))
  guard
    let ctx = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  else { fail("failed", "no canvas") }
  ctx.interpolationQuality = .high
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  // Draw on the finished picture, after OCR and underneath all redactions.
  if let strokes = req["strokes"] as? [[[Double]]] {
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    for path in strokes where !path.isEmpty {
      for (width, color) in [
        (6.0, CGColor(gray: 1, alpha: 0.9)),
        (3.5, CGColor(red: 1, green: 0.09, blue: 0.36, alpha: 1)),
      ] {
        ctx.setStrokeColor(color)
        ctx.setLineWidth(width)
        ctx.beginPath()
        for (i, p) in path.enumerated() where p.count == 2 {
          let pt = CGPoint(x: p[0] * scale, y: Double(height) - p[1] * scale)
          if i == 0 {
            ctx.move(to: pt)
            ctx.addLine(to: CGPoint(x: pt.x + 0.1, y: pt.y))
          } else {
            ctx.addLine(to: pt)
          }
        }
        ctx.strokePath()
      }
    }
  }
  // Each covered box, a little larger than the words, filled in. The canvas starts bottom left.
  ctx.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
  for box in (req["cover"] as? [Any] ?? []).compactMap(rectOf) {
    let b = box.insetBy(dx: -4, dy: -4)
    ctx.fill(
      CGRect(
        x: b.minX * scale, y: Double(height) - b.maxY * scale, width: b.width * scale,
        height: b.height * scale))
  }
  guard var made = ctx.makeImage() else { fail("failed", "no image") }
  // Compose uses this same masked canvas, without the user's ink. Crop coordinates
  // are thousandths of the picture from its top left, like the outline on screen.
  if req["do"] as? String == "crop" {
    guard let box = rectOf(req["crop"]),
      CGRect(x: 0, y: 0, width: 1000, height: 1000).contains(box)
    else { fail("failed", "invalid crop") }
    let pixels = box.applying(
      CGAffineTransform(
        scaleX: CGFloat(width) / 1000, y: CGFloat(height) / 1000)
    ).integral
    guard pixels.width >= 8, pixels.height >= 8, let part = made.cropping(to: pixels)
    else { fail("failed", "empty crop") }
    made = part
  }
  guard save(made, to: to) else { fail("failed", "not written") }
  out(["ok": true, "pixels": ["width": made.width, "height": made.height]])
default:
  fail("failed", "unknown request")
}
