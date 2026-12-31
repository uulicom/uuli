import AppKit
import WebKit

struct Request: Decodable {
  let url: URL
  let proof: String?
  let allowedPorts: [Int]
  let output: String
  let width, height, waitMs: Int
  let overlap: Int
  let fullPage: Bool
  let colorScheme: String
  let actions: [Step]
  struct Step: Codable {
    let type: String
    let selector, text, value: String?
    let x, y, ms: Int?
  }
}

let request = try JSONDecoder().decode(
  Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
let ports = request.allowedPorts
guard ports.count == 1, ports.first == request.url.port,
  ports.allSatisfy({ (1024...65535).contains($0) && ![4600, 4610, 4611].contains($0) }),
  (320...1920).contains(request.width), (320...1600).contains(request.height),
  (0...65536).contains(request.overlap),
  (0...5000).contains(request.waitMs), request.actions.count <= 5,
  request.actions.allSatisfy({ (0...5000).contains($0.ms ?? 0) }),
  request.actions.reduce(request.waitMs, { $0 + ($1.ms ?? 0) }) <= 8000
else { exit(1) }

func local(_ url: URL?) -> Bool {
  guard let u = url, u.scheme == "http", u.host == "127.0.0.1",
    let port = u.port, ports.contains(port), u.user == nil, u.password == nil
  else { return false }
  return u.absoluteString.hasPrefix("http://127.0.0.1:\(port)/")
}
guard local(request.url) else { exit(1) }

let lockdown = #"""
  try {
    const disable = (target, names, value) => {
      for (const name of names.split(' ')) {
        Object.defineProperty(target,name,{value,writable:false,configurable:false});
        if(target[name]!==value) throw Error();
      }
    };
    // Apply the policy before the parser sees any page script. Removing the
    // temporary head leaves the policy in force and the page's own head intact.
    if (window === top) {
      const head=document.createElement('head'), policy=document.createElement('meta');
      policy.httpEquiv='Content-Security-Policy';
      policy.content="frame-src 'none'; object-src 'none'; worker-src 'none'; "+
        "connect-src http://127.0.0.1:\#(ports[0]) ws://127.0.0.1:\#(ports[0]) data: blob: about:";
      document.documentElement.prepend(head);
      head.append(policy);
      head.remove();
      // Check the native getters before hiding them. A blank child can also
      // be reached through window[0] if WebKit creates a browsing context.
      const probe=document.createElement('iframe');
      document.documentElement.append(probe);
      for(const child of [probe.contentWindow, probe.contentDocument?.defaultView, window[0]]) {
        if(child && (child.RTCPeerConnection || child.webkitRTCPeerConnection ||
          child.AudioContext || child.webkitAudioContext || child.WebTransport ||
          child.navigator.clipboard || !child.__previewReport)) throw Error();
      }
      probe.remove();
    }
    for(const proto of [HTMLIFrameElement.prototype,HTMLFrameElement.prototype,HTMLObjectElement.prototype]){
      disable(proto,'contentWindow contentDocument',null);
      disable(proto,'getSVGDocument',()=>null);
    }
    disable(window,'RTCPeerConnection webkitRTCPeerConnection RTCIceGatherer WebTransport Worker SharedWorker AudioContext webkitAudioContext speechSynthesis Notification PaymentRequest');
    disable(Navigator.prototype,'clipboard share canShare mediaDevices geolocation credentials serviceWorker getUserMedia webkitGetUserMedia');
    disable(Document.prototype,'execCommand',()=>false);
    if(document.execCommand !== Document.prototype.execCommand ||
       navigator.clipboard || navigator.share || navigator.canShare) throw Error();
    for(const event of ['copy','cut','paste','dragstart','drop'])
      addEventListener(event,e=>{e.preventDefault();e.stopImmediatePropagation()},true);
    disable(Navigator.prototype,'sendBeacon',()=>false);
    disable(window,'open alert confirm prompt print',()=>null);
    disable(HTMLMediaElement.prototype,'play',()=>Promise.resolve());
    disable(HTMLInputElement.prototype,'showPicker',()=>{});
    addEventListener('click',e=>{
      const t=e.target.closest?.('input, a');
      if(t && (t.download || ['file','color','date','time','datetime-local'].includes(t.type))) e.preventDefault()
    },true);
    let events=[], blocked=0;
    // Count script requests separately from resource load failures.
    const allowed = raw => {
      const url = new URL(raw,document.baseURI);
      if (['blob:', 'data:', 'about:'].includes(url.protocol) ||
          (['http:', 'ws:'].includes(url.protocol) && url.host === '127.0.0.1:\#(ports[0])' && !url.username && !url.password)) return;
      blocked++;
      throw new TypeError('Blocked preview request');
    };
    for (const key of ['WebSocket','EventSource']) {
      if(window[key]) disable(window,key,new Proxy(window[key],{
        construct(target,args){allowed(args[0]);return Reflect.construct(target,args)}
      }));
    }
    const fetch=window.fetch, open=XMLHttpRequest.prototype.open;
    disable(window,'fetch',async function(url,...rest){
      allowed(url instanceof Request ? url.url : url);
      return fetch.call(window,url,...rest)
    });
    disable(XMLHttpRequest.prototype,'open',function(method,url,...rest){
      allowed(url);return open.call(this,method,url,...rest)
    });
    const limit=240+\#(request.overlap);
    const log=(kind,args)=>{
      if(events.length<20) events.push([kind,args.map(x=>typeof x==='string'?x.slice(0,limit):typeof x).join(' ').slice(0,limit)])
    };
    for(const key of ['warn','error']) {
      const original=console[key];
      console[key]=(...args)=>{log(key,args);original.apply(console,args)}
    }
    addEventListener('error',e=>{
      if(e.message) log('page',[e.message]);
      else if(e.target?.src || e.target?.href) {try {allowed(e.target.src || e.target.href)} catch {}}
    },true);
    addEventListener('unhandledrejection',e=>log('rejection',[e.reason?.message??e.reason]));
    disable(window,'__previewReport',()=>({events,blocked}));
  } catch {
    window.stop();
    window.webkit.messageHandlers.lockdownFailed.postMessage(true);
  }
  """#

let timing = #"""
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const paint=()=>Promise.race([new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))),pause(250)]);
  """#

// Use arguments, never page or model text interpolated into code.
let inspectScript = timing + #"""
  const results=[];
  for (const a of steps) {
    try {
      if(a.type==='wait') await pause(a.ms);
      else if(a.type==='scroll') window.scrollBy({left:a.x||0,top:a.y,behavior:'instant'});
      else {
        const node=a.selector?document.querySelector(a.selector):
          [...document.querySelectorAll('button,a,input,[role=button],label,summary,span,div')]
            .reverse().find(n=>n.innerText?.trim()===a.text && n.getClientRects().length && getComputedStyle(n).visibility==='visible');
        if(!node || node.disabled) throw Error();
        if(a.type==='click') node.click();
        else if(a.type==='fill' && node.matches('textarea,input:not([type=file]):not([type=password])')) {
          const proto=node instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;
          Object.getOwnPropertyDescriptor(proto,'value').set.call(node,a.value);
          for(const event of ['input','change']) node.dispatchEvent(new Event(event,{bubbles:true}));
        } else throw Error();
      }
      results.push({type:a.type,ok:true});
    } catch {results.push({type:a.type,ok:false});break}
  }
  await document.fonts.ready;
  await paint();
  const root=document.documentElement;
  const report = {...window.__previewReport(),title:document.title.slice(0,256+\#(request.overlap)),scrollX,scrollY,
    scrollWidth:root.scrollWidth,scrollHeight:root.scrollHeight,overflow:root.scrollWidth>innerWidth,
    width:innerWidth,height:innerHeight,actions:results};
  if(fullPage && (last || results[0]?.ok===false) && (scrollX || scrollY)){
    window.scrollTo({left:0,top:0,behavior:'instant'});
    await paint();
  }
  return report;
  """#

final class Inspector: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    exit(1)
  }
  var waited = false
  var window: NSWindow!
  var page: WKWebView!
  var blocked = 0, status = 0
  var generation = 0
  var nextAction = 0
  var results: [[String: Any]] = []
  func start(_ list: WKContentRuleList) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.mediaTypesRequiringUserActionForPlayback = .all
    config.allowsAirPlayForMediaPlayback = false
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    config.userContentController.add(self, name: "lockdownFailed")
    config.userContentController.add(list)
    config.userContentController.addUserScript(
      WKUserScript(source: lockdown, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    let rect = NSRect(x: 0, y: 0, width: request.width, height: request.height)
    window = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: true)
    window.setFrameOrigin(NSPoint(x: -20000, y: -20000))
    window.appearance = NSAppearance(named: request.colorScheme == "dark" ? .darkAqua : .aqua)
    page = WKWebView(frame: rect, configuration: config)
    window.contentView = page
    page.uiDelegate = self
    page.navigationDelegate = self
    page.setAllMediaPlaybackSuspended(true)
    var initial = URLRequest(url: request.url)
    if let proof = request.proof {
      initial.setValue(proof, forHTTPHeaderField: "X-Uuli-Preview")
    }
    page.load(initial)
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard action.targetFrame?.isMainFrame == true, !action.shouldPerformDownload, local(action.request.url) else {
      blocked += 1
      return decisionHandler(.cancel)
    }
    decisionHandler(.allow)
  }
  func webView(
    _ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    guard response.isForMainFrame, local(response.response.url), response.canShowMIMEType,
      let http = response.response as? HTTPURLResponse,
      http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().contains("attachment")
        != true
    else {
      blocked += 1
      return decisionHandler(.cancel)
    }
    if response.isForMainFrame { status = http.statusCode }
    decisionHandler(.allow)
  }
  func webView(
    _ view: WKWebView, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    completionHandler(.cancelAuthenticationChallenge, nil)
  }
  func webView(
    _ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? { nil }
  func webView(
    _ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) { completionHandler(nil) }
  func webView(
    _ view: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) { decisionHandler(.deny) }
  func webView(
    _ view: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) { completionHandler() }
  func webView(
    _ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) { completionHandler(false) }
  func webView(
    _ view: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?, initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (String?) -> Void
  ) { completionHandler(nil) }
  func webViewWebContentProcessDidTerminate(_ view: WKWebView) { exit(1) }
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    if (error as NSError).code != NSURLErrorCancelled { exit(1) }
  }
  func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    generation += 1
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    guard local(view.url), status > 0 else { exit(1) }
    let current = generation
    // A redirect during the first wait must not consume the first action.
    let delay = waited ? 0 : request.waitMs
    waited = true
    view.callAsyncJavaScript(
      timing + "await document.fonts.ready; await paint(); if(delay) await pause(delay); return true;",
      arguments: ["delay": delay], in: nil, in: .page
    ) { result in
      guard current == self.generation else { return }
      guard case .success = result, local(view.url) else { exit(1) }
      self.advance(view, generation: current)
    }
  }
  func advance(_ view: WKWebView, generation current: Int) {
    let action = nextAction < request.actions.count ? request.actions[nextAction] : nil
    guard
      let steps = try? JSONSerialization.jsonObject(
        with: JSONEncoder().encode([action].compactMap { $0 }))
    else { exit(1) }
    if let action = action {
      // If a click loads a new document, continue there without replaying it.
      nextAction += 1
      results.append(["type": action.type, "navigation": true, "ok": true])
    }
    view.callAsyncJavaScript(
      inspectScript, arguments: ["steps": steps, "last": nextAction == request.actions.count,
        "fullPage": request.fullPage],
      in: nil, in: .page
    ) { result in
      guard current == self.generation else { return }
      guard case .success(let value) = result, var report = value as? [String: Any],
        let url = view.url, local(url), !view.isLoading
      else { exit(1) }
      if let action = action {
        guard let response = (report["actions"] as? [[String: Any]])?.first,
          let ok = response["ok"] as? Bool
        else { exit(1) }
        self.results[self.nextAction - 1] = ["type": action.type, "ok": ok]
        if ok && self.nextAction < request.actions.count {
          return self.advance(view, generation: current)
        }
      }
      report["actions"] = self.results
      guard NSApplication.shared.activationPolicy() == .prohibited, !self.window.isVisible else { exit(1) }
      report["activationPolicy"] = "prohibited"
      report["status"] = self.status
      report["path"] = String(url.path.prefix(512 + request.overlap))
      report["blockedNavigations"] = self.blocked
      self.capture(view, url: url, report: report)
    }
  }

  private func capture(_ view: WKWebView, url: URL, report: [String: Any]) {
    let current = generation
    let viewport = view.bounds
    var rect = viewport
    if request.fullPage {
      rect.size.height = CGFloat(
        min(3200, max(request.height, report["scrollHeight"] as? Int ?? 0)))
    }
    let scale = min(1, (request.fullPage ? 2048.0 : 1568.0) / max(rect.width, rect.height))
    let w = Int(rect.width * scale)
    let h = Int(rect.height * scale)
    guard JSONSerialization.isValidJSONObject(report),
      let json = try? JSONSerialization.data(withJSONObject: report), json.count <= 65536,
      let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap)
    else { exit(1) }
    let target = NSRect(x: 0, y: 0, width: w, height: h)
    func finish() {
      guard current == self.generation, view.url == url, !view.isLoading,
        view.bounds == viewport
      else { exit(1) }
      context.flushGraphics()
      guard let data = bitmap.representation(using: .png, properties: [:]),
        FileManager.default.createFile(
          atPath: request.output, contents: data, attributes: [.posixPermissions: 0o600])
      else { exit(1) }
      FileHandle.standardOutput.write(json)
      exit(0)
    }
    if rect.height > viewport.height {
      // Page coordinates keep the viewport intact and paint fixed and sticky
      // layers once. Rasterize in memory so only pixels reach the PNG.
      let config = WKPDFConfiguration()
      config.rect = rect
      view.createPDF(configuration: config) { result in
        guard case .success(let data) = result,
          let provider = CGDataProvider(data: data as CFData),
          let document = CGPDFDocument(provider), document.numberOfPages == 1,
          let page = document.page(at: 1), page.getBoxRect(.mediaBox).size == rect.size
        else { exit(1) }
        let cg = context.cgContext
        cg.concatenate(
          page.getDrawingTransform(.mediaBox, rect: target, rotate: 0, preserveAspectRatio: false))
        cg.drawPDFPage(page)
        finish()
      }
    } else {
      let snapshot = WKSnapshotConfiguration()
      snapshot.rect = rect
      snapshot.snapshotWidth = NSNumber(value: Double(rect.width * scale))
      view.takeSnapshot(with: snapshot) { image, error in
        guard let image = image, error == nil else { exit(1) }
        NSGraphicsContext.current = context
        image.draw(in: target)
        finish()
      }
    }
  }
}

DispatchQueue.global().asyncAfter(deadline: .now() + 18) { exit(1) }
let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(1) }
let inspector = Inspector()
let directory = URL(fileURLWithPath: request.output).deletingLastPathComponent()
  .appendingPathComponent("rules", isDirectory: true)
try FileManager.default.createDirectory(
  at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
let filters =
  ["^data:", "^blob:", "^about:"]
  + ports.flatMap { port in
    ["http", "ws"].map { "^\($0)://127[.]0[.]0[.]1:\(port)/" }
  }
let rules = ([".*"] + filters).map { pattern in
  [
    "trigger": ["url-filter": pattern],
    "action": ["type": pattern == ".*" ? "block" : "ignore-previous-rules"],
  ]
}
let encoded = String(data: try JSONSerialization.data(withJSONObject: rules), encoding: .utf8)!
guard let store = WKContentRuleListStore(url: directory) else { exit(1) }
store.compileContentRuleList(forIdentifier: "preview", encodedContentRuleList: encoded) {
  list, error in
  guard let list = list, error == nil else { exit(1) }
  inspector.start(list)
}
app.run()
