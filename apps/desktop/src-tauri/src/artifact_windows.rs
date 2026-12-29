//! Separate WebView2 controller, profile and browser process. Never load a
//! document in the app's own WebView, even briefly or on setup failure.
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    path::PathBuf,
    ptr::null_mut,
    rc::Rc,
    time::{Duration, Instant},
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    core::{w, Error, Interface, Result as WinResult, BOOL, HSTRING, PCWSTR, PWSTR},
    Win32::Foundation::{E_FAIL, HWND, RECT},
};
use windows_sys::Win32::{
    Foundation::POINT,
    UI::{Input::KeyboardAndMouse::GetFocus, WindowsAndMessaging::*},
};

thread_local! {
    static VIEWS: RefCell<HashMap<String,Rc<View>>> = RefCell::new(HashMap::new());
}

// The ticket names the initial document. Native request URLs can also
// contain query strings, fragments and escaped asset names.
fn at_origin(origin: &str, uri: &str) -> bool {
    uri.strip_prefix(origin)
        .is_some_and(|path| path.starts_with('/'))
}

enum Source {
    Document(String),
    App(String),
}

// All COM objects and HWNDs live and die on Tauri's UI thread. Callbacks
// keep only weak references, so a late completion cannot revive a card.
struct View {
    app: Option<String>,
    clip: HWND,
    profile: PathBuf,
    controller: RefCell<Option<ICoreWebView2Controller>>,
    state: Cell<i32>,
    seen: Cell<Instant>,
    started: Instant,
    size: Cell<Option<(i32, i32)>>,
}

// Web content can be reloaded without sending release. Expire the old
// overlay if the owning Tauri page stops sending its 1 s heartbeat.
unsafe extern "system" fn expire(
    clip: windows_sys::Win32::Foundation::HWND,
    _: u32,
    _: usize,
    _: u32,
) {
    let _ = VIEWS.try_with(|registry| {
        if let Ok(mut views) = registry.try_borrow_mut() {
            views.retain(|_, v| {
                v.clip.0 != clip || v.seen.get().elapsed() < Duration::from_secs(10)
            });
        }
    });
}

impl Drop for View {
    fn drop(&mut self) {
        unsafe {
            if let Some(controller) = self.controller.get_mut().take() {
                let _ = controller.Close();
            }
            KillTimer(self.clip.0, 1);
            DestroyWindow(self.clip.0);
        }
        // The private renderer exits asynchronously and may still hold
        // cache locks. Never reuse the directory even if cleanup fails.
        let path = self.profile.clone();
        let _ = std::thread::Builder::new().spawn(move || {
            for _ in 0..12 {
                std::thread::sleep(Duration::from_secs(1));
                if std::fs::remove_dir_all(&path).is_ok() || !path.exists() {
                    break;
                }
            }
        });
    }
}

fn required<T>(value: Option<T>) -> WinResult<T> {
    value.ok_or_else(|| Error::from(E_FAIL))
}

impl View {
    unsafe fn create(parent: HWND, source: Source) -> WinResult<Rc<Self>> {
        let (app, html) = match source {
            Source::Document(html) => (None, Some(html)),
            Source::App(url) => (Some(url), None),
        };
        let origin = app
            .as_deref()
            .map(|url| required(crate::app_preview::origin(url)))
            .transpose()?;
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).map_err(|_| Error::from(E_FAIL))?;
        let profile =
            std::env::temp_dir().join(format!("uuli-preview-{:032x}", u128::from_le_bytes(nonce)));
        std::fs::create_dir(&profile).map_err(|_| Error::from_thread())?;
        // A clipping parent lets the document keep its viewport when the
        // user scrolls only part of a card into view.
        let clip = HWND(CreateWindowExW(
            0,
            w!("STATIC").as_ptr(),
            null_mut(),
            WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            0,
            0,
            1,
            1,
            parent.0,
            null_mut(),
            null_mut(),
            null_mut(),
        ));
        if clip.0.is_null() {
            return Err(Error::from_thread());
        }
        let view = Rc::new(Self {
            app,
            clip,
            profile,
            controller: RefCell::default(),
            state: Cell::new(1),
            seen: Cell::new(Instant::now()),
            started: Instant::now(),
            size: Cell::default(),
        });
        if SetTimer(clip.0, 1, 2000, Some(expire)) == 0 {
            return Err(Error::from_thread());
        }
        let options: ICoreWebView2EnvironmentOptions =
            CoreWebView2EnvironmentOptions::default().into();
        if let Some(origin) = origin {
            // Also fence requests below the WebView callbacks, including
            // redirected subresources. Even other loopback ports hit the
            // unresolvable proxy. Only this HTTP origin gets a direct route.
            options.SetAdditionalBrowserArguments(&HSTRING::from(format!(
                r#"--disable-background-networking --disable-quic --dns-prefetch-disable --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1" --proxy-server="http://blocked.invalid:9" --proxy-bypass-list="<-loopback>;{origin}" --force-webrtc-ip-handling-policy=disable_non_proxied_udp"#
            )))?;
        } else {
            options.SetAdditionalBrowserArguments(w!("--disable-background-networking --dns-prefetch-disable --host-resolver-rules=\"MAP * ~NOTFOUND\" --force-webrtc-ip-handling-policy=disable_non_proxied_udp"))?;
        }
        let weak = Rc::downgrade(&view);
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(view.profile.as_path()),
            &options,
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |hr, env| {
                if let Some(view) = weak.upgrade() {
                    if hr.and_then(|_| view.attach(required(env)?, html)).is_err() {
                        view.state.set(-1);
                    }
                }
                Ok(())
            })),
        )?;
        Ok(view)
    }

    unsafe fn attach(
        self: &Rc<Self>,
        env: ICoreWebView2Environment,
        source: Option<String>,
    ) -> WinResult<()> {
        let factory = env.cast::<ICoreWebView2Environment10>()?;
        let options = factory.CreateCoreWebView2ControllerOptions()?;
        options.SetIsInPrivateModeEnabled(true)?;
        let weak = Rc::downgrade(self);
        factory.CreateCoreWebView2ControllerWithOptions(
            self.clip,
            &options,
            &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |hr, c| {
                if let Some(view) = weak.upgrade() {
                    if hr
                        .and_then(|_| view.configure(required(c)?, env, source))
                        .is_err()
                    {
                        view.state.set(-1);
                    }
                } else if let Some(c) = c {
                    let _ = c.Close();
                }
                Ok(())
            })),
        )
    }

    unsafe fn configure(
        self: &Rc<Self>,
        c: ICoreWebView2Controller,
        env: ICoreWebView2Environment,
        source: Option<String>,
    ) -> WinResult<()> {
        self.controller.replace(Some(c.clone()));
        c.SetIsVisible(false)?;
        c.cast::<ICoreWebView2Controller4>()?
            .SetAllowExternalDrop(false)?;
        let page = c.CoreWebView2()?;
        #[cfg(test)]
        page.AddScriptToExecuteOnDocumentCreated(w!("addEventListener('message',e=>{if(e.source===document.querySelector('iframe')?.contentWindow && e.origin==='null')window.verified=e.data})"), None)?;

        let settings = page.Settings()?.cast::<ICoreWebView2Settings4>()?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        settings.SetIsZoomControlEnabled(false)?;
        settings.SetIsPasswordAutosaveEnabled(false)?;
        settings.SetIsGeneralAutofillEnabled(false)?;
        let mut token = 0;
        page.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                required(args)?.SetHandled(true)
            })),
            &mut token,
        )?;
        page.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                required(args)?.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)
            })),
            &mut token,
        )?;
        let web = page.cast::<ICoreWebView2_22>()?;
        web.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                let args = required(args)?;
                args.SetCancel(true)?;
                args.SetHandled(true)
            })),
            &mut token,
        )?;
        web.add_LaunchingExternalUriScheme(
            &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                required(args)?.SetCancel(true)
            })),
            &mut token,
        )?;
        let origin = self
            .app
            .as_deref()
            .map(|url| required(crate::app_preview::origin(url)))
            .transpose()?;
        if origin.is_some() {
            web.add_BasicAuthenticationRequested(
                &BasicAuthenticationRequestedEventHandler::create(Box::new(|_, args| {
                    required(args)?.SetCancel(true)
                })),
                &mut token,
            )?;
            web.add_ClientCertificateRequested(
                &ClientCertificateRequestedEventHandler::create(Box::new(|_, args| {
                    required(args)?.SetCancel(true)
                })),
                &mut token,
            )?;
        }
        let allowed = origin.clone();
        web.AddWebResourceRequestedFilterWithRequestSourceKinds(
            w!("*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
        )?;
        web.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let args = required(args)?;
                if let Some(origin) = allowed.as_deref() {
                    let mut uri = PWSTR::null();
                    if args
                        .Request()
                        .and_then(|request| request.Uri(&mut uri))
                        .is_ok()
                        && at_origin(origin, &take_pwstr(uri))
                    {
                        return Ok(());
                    }
                }
                args.SetResponse(&env.CreateWebResourceResponse(
                    None,
                    403,
                    w!("Offline"),
                    w!("Cache-Control: no-store"),
                )?)
            })),
            &mut token,
        )?;
        for frame in [false, true] {
            let mut initial = !frame;
            let allowed = origin.clone();
            let navigation = NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let args = required(args)?;
                let mut uri = PWSTR::null();
                if let Some(origin) = allowed.as_deref() {
                    let mut redirected = BOOL::default();
                    let ok = args.IsRedirected(&mut redirected).is_ok()
                        && !redirected.as_bool()
                        && args.Uri(&mut uri).is_ok()
                        && at_origin(origin, &take_pwstr(uri));
                    return args.SetCancel(!ok);
                }
                let allowed = args.Uri(&mut uri).is_ok()
                    && (match take_pwstr(uri).as_str() {
                        "about:blank" | "about:srcdoc" => frame,
                        // WebView2 reports NavigateToString(HOST) as a data URL.
                        // Admit exactly that first document before show() runs.
                        url if initial && url.starts_with("data:text/html;") => {
                            initial = false;
                            true
                        }
                        _ => false,
                    });
                args.SetCancel(!allowed)
            }));
            if frame {
                page.add_FrameNavigationStarting(&navigation, &mut token)?;
            } else {
                page.add_NavigationStarting(&navigation, &mut token)?;
            }
        }
        let weak = Rc::downgrade(self);
        page.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, _| {
                if let Some(view) = weak.upgrade() {
                    view.state.set(-1);
                }
                Ok(())
            })),
            &mut token,
        )?;
        let weak = Rc::downgrade(self);
        let mut source = source;
        page.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |page, args| {
                let Some(view) = weak.upgrade() else {
                    return Ok(());
                };
                if view.app.is_some() {
                    if view.state.get() == 1 {
                        let mut success = BOOL::default();
                        view.state.set(-1);
                        required(args)?.IsSuccess(&mut success)?;
                        if success.as_bool() {
                            view.state.set(2);
                        }
                    }
                    return Ok(());
                }
                let Some(html) = source.take() else {
                    return Ok(());
                };
                let mut success = BOOL::default();
                view.state.set(-1);
                required(args)?.IsSuccess(&mut success)?;
                if success.as_bool() {
                    let script = format!("show({})", serde_json::to_string(&html).unwrap());
                    let weak = Rc::downgrade(&view);
                    required(page)?.ExecuteScript(
                        &HSTRING::from(script),
                        &ExecuteScriptCompletedHandler::create(Box::new(move |hr, result| {
                            if let Some(view) = weak.upgrade() {
                                view.state.set(if hr.is_ok() && result == "true" {
                                    2
                                } else {
                                    -1
                                });
                            }
                            Ok(())
                        })),
                    )?;
                    view.state.set(1);
                }
                Ok(())
            })),
            &mut token,
        )?;
        self.protect(0)
    }

    // Do not navigate until the rendering process acknowledges each rule.
    // CSP alone does not prevent native file choosers or speculative loads.
    unsafe fn protect(self: &Rc<Self>, index: usize) -> WinResult<()> {
        let rules = [
            (w!("Page.enable"), w!("{}")),
            (
                w!("Page.setInterceptFileChooserDialog"),
                w!(r#"{"enabled":true,"cancel":true}"#),
            ),
            if self.app.is_some() {
                (
                    w!("Page.addScriptToEvaluateOnNewDocument"),
                    w!(
                        r#"{"source":"for(const k of ['open','RTCPeerConnection','webkitRTCPeerConnection','RTCIceGatherer','WebTransport','WebSocket','Worker','SharedWorker','showOpenFilePicker','showSaveFilePicker','showDirectoryPicker'])Object.defineProperty(window,k,{value:undefined});for(const k of ['clipboard','mediaDevices','geolocation','share','credentials','sendBeacon','serviceWorker'])Object.defineProperty(navigator,k,{value:undefined});for(const k of ['copy','paste','cut','dragstart','drop'])addEventListener(k,e=>{e.preventDefault();e.stopImmediatePropagation()},true)"}"#
                    ),
                )
            } else {
                (
                    w!("Network.emulateNetworkConditions"),
                    w!(
                        r#"{"offline":true,"latency":0,"downloadThroughput":0,"uploadThroughput":0}"#
                    ),
                )
            },
        ];
        let page = required(self.controller.borrow().as_ref())?.CoreWebView2()?;
        let Some(&(method, args)) = rules.get(index) else {
            if let Some(url) = &self.app {
                return page.Navigate(&HSTRING::from(url.as_str()));
            }
            return page.NavigateToString(&HSTRING::from(HOST));
        };
        let weak = Rc::downgrade(self);
        page.CallDevToolsProtocolMethod(
            method,
            args,
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, _| {
                if let Some(view) = weak.upgrade() {
                    if hr.and_then(|_| view.protect(index + 1)).is_err() {
                        view.state.set(-1);
                    }
                }
                Ok(())
            })),
        )
    }
}

// Only this constant goes through NavigateToString. Assigning srcdoc as a
// property avoids both HTML interpolation and the 2 MB navigation limit.
const HOST: &str = r#"<!doctype html><meta charset="utf-8">
<style>*{border:0;margin:0}body{overflow:hidden}iframe{display:block;transform-origin:0 0;background:white}
.phone{background:#8881}.phone iframe{border-radius:14px;box-shadow:0 0 0 1px #8885}</style>
<iframe sandbox="allow-scripts" title="Interactive file" referrerpolicy="no-referrer"></iframe>
<script>
const frame=document.querySelector('iframe');
function show(source){
frame.srcdoc=`<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer>
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:">`+source;
return true;
}
let target=1280,h=0;
function fit(width,height){
 if(typeof width==='number'){target=width;h=Math.max(0,height)}
 if(!innerWidth||!innerHeight)return;
 document.body.classList.toggle('phone',!!h);
 const w=target||innerWidth,pad=h?Math.min(32,innerWidth/4,innerHeight/4):0;
 const s=Math.min(1,(innerWidth-pad)/w,h?(innerHeight-pad)/h:1);
 frame.style.marginInlineStart=Math.max(0,(innerWidth-w*s)/2)+'px';
 frame.style.marginBlockStart=(h?(innerHeight-h*s)/2:0)+'px';
 frame.style.width=w+'px';frame.style.height=(h||innerHeight/s)+'px';frame.style.transform='scale('+s+')'
}
addEventListener('resize',fit);fit()
</script>"#;

impl View {
    unsafe fn in_use(&self) -> bool {
        if IsWindowVisible(self.clip.0) == 0 {
            return false;
        }
        let focus = GetFocus();
        let mut p = POINT::default();
        GetCursorPos(&mut p);
        let hit = WindowFromPoint(p);
        [focus, hit]
            .iter()
            .any(|&w| w == self.clip.0 || IsChild(self.clip.0, w) != 0)
    }

    unsafe fn position(&self, host: &ICoreWebView2Controller, b: [f64; 12]) -> WinResult<i32> {
        if b[11] != 0. || self.state.get() != 2 {
            ShowWindow(self.clip.0, SW_HIDE);
            if let Some(c) = self.controller.borrow().as_ref() {
                c.SetIsVisible(false)?;
            }
            return Ok(if b[11] == 2. { 4 } else { self.state.get() });
        }
        let mut host_rect = RECT::default();
        host.Bounds(&mut host_rect)?;
        let scale = f64::from(host_rect.right - host_rect.left) / b[0];
        let pixel = |n: f64| (n * scale).round().clamp(-65536., 65536.) as i32;
        let x = pixel(b[5]).max(0);
        let y = pixel(b[6]).max(0);
        let w = pixel(b[5] + b[7]).min(host_rect.right - host_rect.left) - x;
        let h = pixel(b[6] + b[8]).min(host_rect.bottom - host_rect.top) - y;
        if w <= 0 || h <= 0 {
            ShowWindow(self.clip.0, SW_HIDE);
            return Ok(2);
        }
        let guard = self.controller.borrow();
        let c = required(guard.as_ref())?;
        c.SetBounds(RECT {
            left: pixel(b[1]) - x,
            top: pixel(b[2]) - y,
            right: pixel(b[1] + b[3]) - x,
            bottom: pixel(b[2] + b[4]) - y,
        })?;
        let width = if b[9] == 0. {
            0
        } else {
            (b[9] as i32).clamp(320, 8192)
        };
        let height = if b[9] == 390. && b[10] == 844. {
            844
        } else {
            0
        };
        if self.app.is_none() && self.size.get() != Some((width, height)) {
            c.CoreWebView2()?
                .ExecuteScript(&HSTRING::from(format!("fit({width},{height})")), None)?;
            self.size.set(Some((width, height)));
        }
        if SetWindowPos(
            self.clip.0,
            HWND_TOP,
            host_rect.left + x,
            host_rect.top + y,
            w,
            h,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        ) == 0
        {
            return Err(Error::from_thread());
        }
        c.SetIsVisible(true)?;
        Ok(2)
    }
}

unsafe fn place(
    host: ICoreWebView2Controller,
    id: String,
    source: Option<Source>,
    bounds: Option<[f64; 12]>,
) -> WinResult<i32> {
    VIEWS.with_borrow_mut(|views| {
        if let (Some(new), Some(existing)) = (&source, views.get(&id)) {
            if matches!(new, Source::App(_)) || existing.app.is_some() {
                return Ok(-1);
            }
        }
        if source.is_some() || bounds.is_none() {
            views.remove(&id);
        }
        let Some(b) = bounds else {
            return Ok(0);
        };
        if let Some(source) = source {
            if views.len() >= 6 {
                return Ok(-1);
            }
            let mut parent = HWND::default();
            host.ParentWindow(&mut parent)?;
            views.insert(id.clone(), View::create(parent, source)?);
        }
        let Some(view) = views.get(&id) else {
            return Ok(0);
        };
        view.seen.set(Instant::now());
        if view.state.get() < 0
            || (view.state.get() == 1 && view.started.elapsed() > Duration::from_secs(20))
        {
            views.remove(&id);
            return Ok(-1);
        }
        if b[11] == 2. && views.values().any(|v| v.in_use()) {
            return Ok(3);
        }
        view.position(&host, b)
    })
}

#[tauri::command]
pub async fn artifact(
    window: tauri::WebviewWindow,
    id: String,
    html: Option<String>,
    ticket: Option<String>,
    packet: Option<String>,
    capture: Option<bool>,
    bounds: Option<[f64; 12]>,
) -> std::result::Result<(i32, Option<String>), ()> {
    if window.label() != super::MAIN
        || id.len() != 36
        || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
        || bounds.is_some_and(|b| b[0] < 1. || b.iter().any(|v| !v.is_finite() || v.abs() > 65536.))
        || html.as_ref().is_some_and(|s| s.len() > 2 * 1024 * 1024)
    {
        return Err(());
    }
    let source = match ticket {
        Some(_)
            if html.is_some()
                || packet.is_some()
                || capture.unwrap_or(false)
                || bounds.is_none() =>
        {
            return Err(())
        }
        Some(ticket) => Some(Source::App(crate::app_preview::redeem(&window, ticket)?)),
        None => html.map(Source::Document),
    };
    let script = packet
        .as_deref()
        .map(super::artifact_store::exchange)
        .transpose()?;
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |host| {
            if let Some(script) = script {
                // SAFETY: this runs on the controller's STA and the handler owns tx.
                VIEWS.with_borrow(|views| unsafe {
                    let Some(view) = views.get(&id).filter(|view| view.app.is_none()) else {
                        return;
                    };
                    let controller = view.controller.borrow();
                    let Some(c) = controller.as_ref() else { return };
                    if let Ok(page) = c.CoreWebView2() {
                        let _ = page.ExecuteScript(
                            &HSTRING::from(script),
                            &ExecuteScriptCompletedHandler::create(Box::new(move |hr, value| {
                                if hr.is_ok() {
                                    let _ = tx
                                        .try_send((2, serde_json::from_str::<String>(&value).ok()));
                                }
                                Ok(())
                            })),
                        );
                    }
                });
                return;
            }
            // SAFETY: Tauri invokes this on the controller's STA.
            let result = unsafe { place(host.controller().clone(), id, source, bounds) };
            let _ = tx.try_send((result.unwrap_or(-1), None));
        })
        .map_err(|_| ())?;
    rx.recv().await.ok_or(())
}

pub fn inspect(input: &crate::preview_inspect::Request) -> Option<(serde_json::Value, Vec<u8>)> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::{json, Value};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    // The parent HWND stays hidden. Only the isolated child controller paints.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
        let parent = HWND(CreateWindowExW(
            0,
            w!("STATIC").as_ptr(),
            null_mut(),
            WS_POPUP,
            0,
            0,
            input.width,
            input.height,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
        ));
        if parent.0.is_null() {
            return None;
        }
        let view = View::create(parent, Source::App(input.url.clone())).ok()?;
        let until = Instant::now() + Duration::from_secs(18);
        let pump = || {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            std::thread::sleep(Duration::from_millis(5));
            (Instant::now() < until && view.state.get() > 0).then_some(())
        };
        while view.state.get() == 1 {
            pump()?
        }
        let controller = view.controller.borrow().clone()?;
        controller
            .SetBounds(RECT {
                left: 0,
                top: 0,
                right: input.width,
                bottom: input.height,
            })
            .ok()?;
        controller.SetIsVisible(true).ok()?;
        let page = controller.CoreWebView2().ok()?;
        let call = |method: &str, params: Value| -> Option<Value> {
            let result = Rc::new(RefCell::new(None));
            let output = result.clone();
            page.CallDevToolsProtocolMethod(
                &HSTRING::from(method),
                &HSTRING::from(params.to_string()),
                &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, value| {
                    output.replace(Some(
                        hr.ok()
                            .and_then(|_| serde_json::from_str::<Value>(&value).ok()),
                    ));
                    Ok(())
                })),
            )
            .ok()?;
            while result.borrow().is_none() {
                pump()?
            }
            let value = result.take()?;
            value
        };
        call(
            "Emulation.setDeviceMetricsOverride",
            json!({"width":input.width,"height":input.height,"deviceScaleFactor":1,"mobile":false}),
        )?;
        call(
            "Emulation.setEmulatedMedia",
            json!({"features":[{"name":"prefers-color-scheme","value":input.color_scheme}]}),
        )?;
        let report = input.report(
            |script| {
                let reply = call(
                    "Runtime.evaluate",
                    json!({"expression":script,"returnByValue":true}),
                )?;
                let value = &reply["result"]["value"];
                Some(
                    value
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| value.to_string()),
                )
            },
            pump,
        )?;
        let (height, scale) = input.size(&report);
        let shot = call(
            "Page.captureScreenshot",
            json!({"format":"png","captureBeyondViewport":true,"clip":{
            "x":report["scrollX"],"y":report["scrollY"],"width":input.width,"height":height,"scale":scale}}),
        )?;
        Some((report, STANDARD.decode(shot["data"].as_str()?).ok()?))
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_requests_keep_the_verified_http_origin() {
        let app = "http://127.0.0.1:3100";
        assert!(at_origin(app, "http://127.0.0.1:3100/src/a%20b.js?v=1"));
        for uri in [
            "http://127.0.0.1:31001/module.js",
            "http://127.0.0.1:3100@example.org/",
            "http://localhost:3100/",
            "https://127.0.0.1:3100/",
            "http://127.0.0.1:4610/",
            "file:///tmp/page.html",
            "data:text/html,foo",
            "javascript:alert(1)",
        ] {
            assert!(!at_origin(app, uri), "{uri}");
        }
    }
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};

    // Requires an interactive Windows session and the Evergreen runtime.
    #[test]
    #[ignore]
    fn offline_preview() {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
            let parent = HWND(CreateWindowExW(
                0,
                w!("STATIC").as_ptr(),
                null_mut(),
                WS_POPUP,
                0,
                0,
                800,
                600,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
            ));
            assert!(!parent.0.is_null());
            let source = r#"<script>
            const isolated = self.origin === "null" && !self.__TAURI_INTERNALS__;
            let blocked=false;
            addEventListener('securitypolicyviolation',e=>{
                if(e.effectiveDirective==='connect-src')parent.postMessage(isolated && blocked,'*')
            });
            try{parent.document.body}catch(e){blocked=e.name==='SecurityError'}
            fetch('https://test.invalid/').catch(()=>{})
            </script>"#;
            let view = View::create(parent, Source::Document(source.into())).unwrap();
            let until = Instant::now() + Duration::from_secs(18);
            let pump = || {
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                assert!(Instant::now() < until, "Preview did not respond");
                std::thread::sleep(Duration::from_millis(10));
            };
            while view.state.get() == 1 {
                pump();
            }
            assert_eq!(view.state.get(), 2);
            let controller = view.controller.borrow().clone().unwrap();
            controller
                .SetBounds(RECT {
                    left: 0,
                    top: 0,
                    right: 800,
                    bottom: 600,
                })
                .unwrap();
            let bounds = [
                800., 0., -20., 600., 400., 0., 0., 600., 380., 390., 844., 0.,
            ];
            assert_eq!(view.position(&controller, bounds).unwrap(), 2);
            let page = controller.CoreWebView2().unwrap();
            let mut actual = RECT::default();
            controller.Bounds(&mut actual).unwrap();
            assert_eq!((actual.top, actual.bottom), (-20, 380));
            let mut dropped = BOOL::default();
            controller
                .cast::<ICoreWebView2Controller4>()
                .unwrap()
                .AllowExternalDrop(&mut dropped)
                .unwrap();
            assert!(!dropped.as_bool());
            let mut bridge = BOOL::default();
            page.Settings()
                .unwrap()
                .IsWebMessageEnabled(&mut bridge)
                .unwrap();
            assert!(!bridge.as_bool());
            let success = Rc::new(Cell::new(false));
            while !success.get() {
                let done = success.clone();
                page.ExecuteScript(
                    w!("window.verified===true"),
                    &ExecuteScriptCompletedHandler::create(Box::new(move |hr, value| {
                        done.set(hr.is_ok() && value == "true");
                        Ok(())
                    })),
                )
                .unwrap();
                for _ in 0..10 {
                    pump();
                }
            }
            let path = view.profile.clone();
            drop(page);
            drop(controller);
            drop(view);
            while path.exists() {
                pump();
            }
            DestroyWindow(parent.0);
            CoUninitialize();
        }
    }
}
