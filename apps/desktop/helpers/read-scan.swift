// uuli-read-scan: reads the words in a scan or a photo of paper with macOS's own text recognition
// (Vision, accurate mode), on this Mac. Nothing goes online and nothing is opened, played or
// changed: it reads one file and prints its words. The core runs it for a PDF page with no text
// in it and for an image the user asks about (`packages/funnel/src/scanners/scan-text.ts`).
// docs/decisions/2026-12-08_uuli-reads-scans-on-the-mac.md
//
// One JSON request on stdin, one JSON answer on stdout:
//   { "path": "/Users/x/Downloads/lease.pdf", "pages": [1, 2], "maxPages": 20, "seconds": 30,
//     "languages": ["en-GB", "fr-FR"] }
// `pages` (1 first) picks a PDF's pages; without it, the first `maxPages`. Without `languages`,
// Vision picks the language itself.
// Answers: { ok: true, kind: "pdf" | "image", pageCount, pages: [{ page, text }], stopped? }
// with `stopped` "time" or "pages" when a cap ended the read, or { ok: false, why, detail? }.
import CoreGraphics
import Foundation
import ImageIO
import Vision

func out(_ value: [String: Any]) -> Never {
  let data =
    (try? JSONSerialization.data(withJSONObject: value))
    ?? Data("{\"ok\":false,\"why\":\"failed\"}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
  exit(0)
}

func fail(_ why: String, _ detail: String? = nil) -> Never {
  var v: [String: Any] = ["ok": false, "why": why]
  if let d = detail { v["detail"] = d }
  out(v)
}

/// The longest side a page or photo is read at: enough for small print, bounded for memory.
let longSide: CGFloat = 3200

/// A text request in accurate mode, in the asked languages when Vision knows them, else its own pick.
func recognizer(_ languages: [String]?, correct: Bool = true) -> VNRecognizeTextRequest {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = correct
  if let langs = languages, !langs.isEmpty,
    let supported = try? request.supportedRecognitionLanguages()
  {
    let picked = langs.filter { l in supported.contains(l) }
      + langs.compactMap { l in
        supported.first { $0.hasPrefix(String(l.prefix(2))) && !langs.contains($0) }
      }
    if !picked.isEmpty { request.recognitionLanguages = picked } else {
      request.automaticallyDetectsLanguage = true
    }
  } else {
    request.automaticallyDetectsLanguage = true
  }
  return request
}

/// The most small pieces read again on their own per page, so a busy page stays within its time.
let maxSecondLooks = 150

struct Piece {
  let text: String
  let box: CGRect
}

/// Pieces of text put on lines. Left to right, each piece joins the line whose last piece sits at
/// about its height, so a row that drifts on a tilted page still holds together: neighbours differ
/// little even when the two ends of the row do. Top of the page first (Vision's boxes start at the
/// bottom left).
func lines(_ pieces: [Piece]) -> [[Piece]] {
  var lines: [[Piece]] = []
  for p in pieces.sorted(by: { $0.box.minX < $1.box.minX }) {
    let near = lines.indices.filter { i in
      let last = lines[i][lines[i].count - 1]
      return last.box.maxX <= p.box.minX + p.box.height
        && abs(last.box.midY - p.box.midY) < min(last.box.height, p.box.height) * 0.6
    }.min { a, b in
      abs(lines[a].last!.box.midY - p.box.midY) < abs(lines[b].last!.box.midY - p.box.midY)
    }
    if let i = near { lines[i].append(p) } else { lines.append([p]) }
  }
  return lines.sorted { $0[0].box.midY > $1[0].box.midY }
}

/// How far the page leans, in radians: the middle slope between pieces on one line that stand well
/// apart, such as a table's columns. Nil when no line has two such pieces (a plain letter).
func lean(_ lines: [[Piece]], _ w: CGFloat, _ h: CGFloat) -> CGFloat? {
  var slopes: [CGFloat] = []
  for line in lines where line.count > 1 {
    for (a, b) in zip(line, line.dropFirst()) {
      let dx = (b.box.midX - a.box.midX) * w
      if dx > w * 0.12 { slopes.append(atan2((b.box.midY - a.box.midY) * h, dx)) }
    }
  }
  return slopes.isEmpty ? nil : slopes.sorted()[slopes.count / 2]
}

/// The image turned by `angle` radians about its middle, on white.
func turned(_ image: CGImage, by angle: CGFloat) -> CGImage? {
  let w = image.width
  let h = image.height
  guard
    let ctx = CGContext(
      data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { return nil }
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.interpolationQuality = .high
  ctx.translateBy(x: CGFloat(w) / 2, y: CGFloat(h) / 2)
  ctx.rotate(by: angle)
  ctx.draw(image, in: CGRect(x: -CGFloat(w) / 2, y: -CGFloat(h) / 2, width: CGFloat(w), height: CGFloat(h)))
  return ctx.makeImage()
}

/// The pieces of text Vision reads on one image. The whole-image read leaves out short pieces
/// standing alone, such as a table's numbers, so the places Vision sees text are found too, and
/// each one the first read left out is read again on its own, cut out with a margin.
func pieces(_ image: CGImage, _ languages: [String]?) -> [Piece] {
  let request = recognizer(languages)
  let boxes = VNDetectTextRectanglesRequest()
  let handler = VNImageRequestHandler(cgImage: image, options: [:])
  do { try handler.perform([request, boxes]) } catch { return [] }
  var found: [Piece] = (request.results ?? []).compactMap { o in
    guard let best = o.topCandidates(1).first else { return nil }
    let t = best.string.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : Piece(text: t, box: o.boundingBox)
  }
  let read = found.map { $0.box.insetBy(dx: -0.004, dy: -0.004) }
  let w = CGFloat(image.width)
  let h = CGFloat(image.height)
  let missed = (boxes.results ?? []).map { $0.boundingBox }.filter { b in
    !read.contains { $0.contains(CGPoint(x: b.midX, y: b.midY)) }
  }
  for b in missed.prefix(maxSecondLooks) {
    let margin = b.height * h * 0.8
    let cut = CGRect(
      x: b.minX * w - margin, y: (1 - b.maxY) * h - margin,
      width: b.width * w + 2 * margin, height: b.height * h + 2 * margin
    ).integral.intersection(CGRect(x: 0, y: 0, width: w, height: h))
    guard !cut.isEmpty, let part = image.cropping(to: cut) else { continue }
    // Alone, a short piece is often a number or a code: no language correction to "fix" it.
    let again = recognizer(languages, correct: false)
    try? VNImageRequestHandler(cgImage: part, options: [:]).perform([again])
    let text = (again.results ?? []).compactMap { $0.topCandidates(1).first?.string }
      .joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    if !text.isEmpty { found.append(Piece(text: text, box: b)) }
  }
  return found
}

/// The words on one image, line by line, pieces on one line joined with " | ", so a row of a table
/// ("14 | Gary Holt | 12 lb 4 oz") stays together. A page that leans (a scan fed in crooked, a
/// photo of paper) is turned straight and read again, since Vision misses more on a lean.
func words(_ image: CGImage, _ languages: [String]?) -> String {
  var found = lines(pieces(image, languages))
  let w = CGFloat(image.width)
  let h = CGFloat(image.height)
  if let angle = lean(found, w, h), abs(angle) > 0.002, abs(angle) < 0.2,
    let straight = turned(image, by: -angle)
  {
    found = lines(pieces(straight, languages))
  }
  return found.map { line in line.map { $0.text }.joined(separator: " | ") }
    .joined(separator: "\n")
}

/// One PDF page drawn on white at a size Vision reads well, turned the way the page says.
func render(_ page: CGPDFPage) -> CGImage? {
  let box = page.getBoxRect(.mediaBox)
  let turned = page.rotationAngle % 180 != 0
  let w0 = turned ? box.height : box.width
  let h0 = turned ? box.width : box.height
  guard w0 > 0, h0 > 0 else { return nil }
  let scale = min(longSide / max(w0, h0), 4)
  let w = Int(w0 * scale)
  let h = Int(h0 * scale)
  guard
    let ctx = CGContext(
      data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { return nil }
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.scaleBy(x: scale, y: scale)
  let rect = CGRect(x: 0, y: 0, width: w0, height: h0)
  ctx.concatenate(page.getDrawingTransform(.mediaBox, rect: rect, rotate: 0, preserveAspectRatio: true))
  ctx.drawPDFPage(page)
  return ctx.makeImage()
}

/// A photo or image, turned upright (its EXIF orientation applied), no larger than `longSide`, on
/// white: a clear background (a screenshot, a cut-out scan) would otherwise read as black.
func photo(_ url: URL) -> CGImage? {
  guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
  let opts: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: Int(longSide),
  ]
  guard let image = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else {
    return nil
  }
  guard
    let ctx = CGContext(
      data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { return image }
  let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(rect)
  ctx.draw(image, in: rect)
  return ctx.makeImage() ?? image
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let req = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any],
  let path = req["path"] as? String, !path.isEmpty
else { fail("bad-input", "path") }
let maxPages = max(1, min((req["maxPages"] as? Int) ?? 20, 200))
let seconds = max(1, min((req["seconds"] as? Double) ?? 30, 600))
let languages = req["languages"] as? [String]
let deadline = Date().addingTimeInterval(seconds)
let url = URL(fileURLWithPath: path)
guard FileManager.default.isReadableFile(atPath: path) else { fail("not-found") }

if url.pathExtension.lowercased() == "pdf" {
  guard let doc = CGPDFDocument(url as CFURL) else { fail("unreadable", "not a PDF") }
  if doc.isEncrypted && !doc.isUnlocked { fail("unreadable", "locked") }
  let count = doc.numberOfPages
  let asked = (req["pages"] as? [Int]) ?? Array(1...max(count, 1))
  let wanted = asked.filter { $0 >= 1 && $0 <= count }
  var pages: [[String: Any]] = []
  var stopped: String? = nil
  for n in wanted {
    if pages.count >= maxPages { stopped = "pages"; break }
    if Date() > deadline { stopped = "time"; break }
    guard let page = doc.page(at: n), let image = render(page) else { continue }
    pages.append(["page": n, "text": words(image, languages)])
  }
  var v: [String: Any] = ["ok": true, "kind": "pdf", "pageCount": count, "pages": pages]
  if let s = stopped { v["stopped"] = s }
  out(v)
}

guard let image = photo(url) else { fail("unreadable", "not an image macOS can open") }
out(["ok": true, "kind": "image", "pageCount": 1, "pages": [["page": 1, "text": words(image, languages)]]])
