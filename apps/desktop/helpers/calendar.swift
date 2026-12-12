// uuli-calendar: the one way Uuli changes the Mac's calendar, through EventKit (macOS's own
// calendar access). It never opens, scripts or brings forward Calendar. The core runs it once per
// change from inside Uuli.app, so macOS asks for, and remembers, access for Uuli itself, with the
// words in the app's Info.plist. One JSON request on stdin, one JSON answer on stdout.
// docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
//
// Requests ("op"):
//   status                         access as macOS holds it now, never a prompt
//   ask                            macOS's prompt for full access, once; then the access
//   calendars                      each calendar's title, whether a new event may go in it, and
//                                  which one is the default for a new event
//   find   { ref }                 one occurrence
//   add    { event }               a new event in the calendar named (its whole title, any case),
//                                  else the default; a name no calendar has adds nothing
//   change { ref, start?, end?, title? }   one occurrence moved or renamed (a repeat: this one only)
//   remove { ref }                 one occurrence taken off (a repeat: this one only)
// A ref is { id?, title, start, calendar? }: the store's id when Uuli has it, else the title and
// start the calendar shows. Dates are ISO 8601. Answers: { ok: true, ... } or { ok: false, why }.
import EventKit
import Foundation

let store = EKEventStore()

func out(_ value: [String: Any]) -> Never {
  let data = (try? JSONSerialization.data(withJSONObject: value)) ?? Data("{\"ok\":false,\"why\":\"failed\"}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
  exit(0)
}

func fail(_ why: String, _ detail: String? = nil) -> Never {
  var v: [String: Any] = ["ok": false, "why": why]
  if let d = detail { v["detail"] = d }
  out(v)
}

let isoFrac: ISO8601DateFormatter = {
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return f
}()
let isoPlain = ISO8601DateFormatter()

func date(_ v: Any?) -> Date? {
  guard let s = v as? String else { return nil }
  return isoFrac.date(from: s) ?? isoPlain.date(from: s)
}

func iso(_ d: Date) -> String { isoFrac.string(from: d) }

/// macOS's word for the access Uuli has, in Uuli's words. Raw values, so one build runs on 13 and later.
func access() -> String {
  switch EKEventStore.authorizationStatus(for: .event).rawValue {
  case 0: return "not-asked"
  case 1: return "restricted"
  case 2: return "denied"
  case 3: return "full"
  case 4: return "write-only"
  default: return "denied"
  }
}

func ask() -> String {
  if access() != "not-asked" { return access() }
  let done = DispatchSemaphore(value: 0)
  if #available(macOS 14.0, *) {
    store.requestFullAccessToEvents { _, _ in done.signal() }
  } else {
    store.requestAccess(to: .event) { _, _ in done.signal() }
  }
  _ = done.wait(timeout: .now() + 120)
  return access()
}

/// Someone else organised it: their event, never Uuli's to change.
func invited(_ e: EKEvent) -> Bool {
  guard let o = e.organizer else { return false }
  return !o.isCurrentUser
}

func image(_ e: EKEvent) -> [String: Any] {
  var v: [String: Any] = [
    "id": e.calendarItemIdentifier,
    "title": e.title ?? "",
    "start": iso(e.startDate),
    "end": iso(e.endDate ?? e.startDate),
    "allDay": e.isAllDay,
    "calendar": e.calendar?.title ?? "",
    "repeats": e.hasRecurrenceRules || e.isDetached,
    "invited": invited(e),
    "writable": e.calendar?.allowsContentModifications ?? false,
  ]
  if let n = e.notes { v["notes"] = n }
  return v
}

/// The one occurrence a ref names: by id at its start, else by its title at its start.
func find(_ ref: [String: Any]) -> EKEvent {
  guard let start = date(ref["start"]) else { fail("bad-input", "ref.start") }
  let title = ((ref["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let calendar = (ref["calendar"] as? String)?.lowercased()
  let id = ref["id"] as? String
  let near = store.predicateForEvents(
    withStart: start.addingTimeInterval(-60), end: start.addingTimeInterval(60), calendars: nil)
  let found = store.events(matching: near).filter { abs($0.startDate.timeIntervalSince(start)) < 60 }
  if let id = id, let e = found.first(where: { $0.calendarItemIdentifier == id }) { return e }
  let named = found.filter {
    ($0.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == title
      && (calendar == nil || calendar == "" || $0.calendar?.title.lowercased() == calendar)
  }
  if named.count == 1 { return named[0] }
  if named.count > 1 { fail("not-found", "more than one event has that title at that time") }
  fail("not-found")
}

/// Only an event of the user's own, in a calendar they can change.
func mayChange(_ e: EKEvent) {
  if invited(e) { fail("invited") }
  if !(e.calendar?.allowsContentModifications ?? false) { fail("read-only") }
}

func needFull() {
  let a = access()
  if a == "write-only" { fail("write-only") }
  if a != "full" { fail(a) }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let req = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any],
  let op = req["op"] as? String
else { fail("bad-input") }

switch op {
case "status":
  out(["ok": true, "access": access()])
case "ask":
  out(["ok": true, "access": ask()])
case "calendars":
  let a = access()
  if a != "full" && a != "write-only" { fail(a) }
  let def = store.defaultCalendarForNewEvents?.calendarIdentifier
  let list: [[String: Any]] = store.calendars(for: .event).map {
    [
      "title": $0.title,
      "writable": $0.allowsContentModifications,
      "default": $0.calendarIdentifier == def,
    ]
  }
  out(["ok": true, "calendars": list])
case "find":
  needFull()
  guard let ref = req["ref"] as? [String: Any] else { fail("bad-input", "ref") }
  out(["ok": true, "event": image(find(ref))])
case "add":
  let a = access()
  if a != "full" && a != "write-only" { fail(a) }
  guard let ev = req["event"] as? [String: Any], let start = date(ev["start"]),
    let title = ev["title"] as? String, !title.isEmpty
  else { fail("bad-input", "event") }
  let end = date(ev["end"]) ?? start.addingTimeInterval(3600)
  let e = EKEvent(eventStore: store)
  e.title = title
  e.isAllDay = (ev["allDay"] as? Bool) ?? false
  e.startDate = start
  e.endDate = end
  if let n = ev["notes"] as? String, !n.isEmpty { e.notes = n }
  let want = (ev["calendar"] as? String)?.lowercased() ?? ""
  let mine = store.calendars(for: .event).filter { $0.allowsContentModifications }
  if !want.isEmpty && !mine.contains(where: { $0.title.lowercased() == want }) {
    fail("no-calendar", "no calendar the user can change is called that")
  }
  let cal = want.isEmpty ? store.defaultCalendarForNewEvents : mine.first(where: { $0.title.lowercased() == want })
  guard let calendar = cal, calendar.allowsContentModifications else { fail("no-calendar") }
  e.calendar = calendar
  do { try store.save(e, span: .thisEvent, commit: true) } catch { fail("failed", error.localizedDescription) }
  out(["ok": true, "event": image(e)])
case "change":
  needFull()
  guard let ref = req["ref"] as? [String: Any] else { fail("bad-input", "ref") }
  let e = find(ref)
  mayChange(e)
  let before = image(e)
  let length = e.endDate.timeIntervalSince(e.startDate)
  if let s = date(req["start"]) {
    e.startDate = s
    e.endDate = date(req["end"]) ?? s.addingTimeInterval(length)
  } else if let end = date(req["end"]) {
    e.endDate = end
  }
  if let t = req["title"] as? String, !t.isEmpty { e.title = t }
  do { try store.save(e, span: .thisEvent, commit: true) } catch { fail("failed", error.localizedDescription) }
  out(["ok": true, "before": before, "event": image(e)])
case "remove":
  needFull()
  guard let ref = req["ref"] as? [String: Any] else { fail("bad-input", "ref") }
  let e = find(ref)
  mayChange(e)
  let before = image(e)
  do { try store.remove(e, span: .thisEvent, commit: true) } catch { fail("failed", error.localizedDescription) }
  out(["ok": true, "before": before])
default:
  fail("bad-input", "op")
}
