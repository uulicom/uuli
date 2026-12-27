//! A separate ephemeral WebKitGTK context per preview. No Wry scripts,
//! application protocols, message handlers, file base URL or shared cookies.
use gtk::{glib, prelude::*};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use webkit2gtk::{SettingsExt, WebView, WebViewExt, *};

const CSP: &str = r#"<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:">"#;

fn document(html: &str) -> String {
    let source = format!("{CSP}{html}")
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('"', "&quot;");
    include_str!("artifact_linux.html").replace("SOURCE", &source)
}

const GUARD: &str = r#"
for (const key of ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceGatherer','WebTransport','WebSocket','Worker','SharedWorker','open','showOpenFilePicker','showSaveFilePicker'])
  Object.defineProperty(window,key,{value:undefined,configurable:false,writable:false});
for (const key of ['clipboard','mediaDevices','geolocation','share','credentials','sendBeacon','serviceWorker'])
  Object.defineProperty(navigator,key,{value:undefined,configurable:false,writable:false});
for (const key of ['copy','paste','cut','dragstart','drop'])
  addEventListener(key,e=>{e.preventDefault();e.stopImmediatePropagation()},true);
"#;

// The Rust bindings omit the filter store. WebKit needs a writable directory
// for the compiled rules only. No page content enters this directory.
mod offline {
    use super::*;
    use glib::translate::ToGlibPtr;
    use std::{ffi::CString, os::unix::fs::DirBuilderExt, path::PathBuf, ptr};

    const RULES: &[u8] = br#"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}},{"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}},{"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},{"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}}]"#;

    struct Pending {
        page: glib::WeakRef<WebView>,
        directory: PathBuf,
        document: String,
        state: Rc<Cell<i32>>,
    }

    unsafe extern "C" fn installed(
        store: *mut glib::gobject_ffi::GObject,
        result: *mut gio::ffi::GAsyncResult,
        data: glib::ffi::gpointer,
    ) {
        // SAFETY: save invokes us once on the GTK thread with its source
        // object and the Pending allocation transferred below.
        let pending = unsafe { Box::from_raw(data.cast::<Pending>()) };
        let filter = unsafe {
            ffi::webkit_user_content_filter_store_save_finish(store.cast(), result, ptr::null_mut())
        };
        let _ = std::fs::remove_dir_all(&pending.directory);
        if filter.is_null() {
            pending.state.set(-1);
            return;
        }
        if let Some(page) = pending.page.upgrade() {
            if let Some(manager) = page.user_content_manager() {
                // SAFETY: WebKit takes a reference before the save result is released.
                unsafe {
                    ffi::webkit_user_content_manager_add_filter(manager.to_glib_none().0, filter)
                };
                page.load_html(&pending.document, None);
            }
        }
        unsafe { ffi::webkit_user_content_filter_unref(filter) };
    }

    pub fn load(page: &WebView, html: &str, state: Rc<Cell<i32>>) -> Option<()> {
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).ok()?;
        let directory =
            std::env::temp_dir().join(format!("uuli-rules-{:032x}", u128::from_ne_bytes(bytes)));
        let path = CString::new(directory.as_os_str().as_encoded_bytes()).ok()?;
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .ok()?;
        let pending = Box::new(Pending {
            page: page.downgrade(),
            directory,
            document: document(html),
            state,
        });
        let rules = glib::Bytes::from_static(RULES);
        // SAFETY: the asynchronous operation retains the store and input
        // bytes until installed runs, even if the UI releases its view.
        unsafe {
            let store = ffi::webkit_user_content_filter_store_new(path.as_ptr());
            if store.is_null() {
                let _ = std::fs::remove_dir(&pending.directory);
                return None;
            }
            ffi::webkit_user_content_filter_store_save(
                store,
                c"offline".as_ptr(),
                rules.to_glib_none().0,
                ptr::null_mut(),
                Some(installed),
                Box::into_raw(pending).cast(),
            );
            glib::gobject_ffi::g_object_unref(store.cast());
        }
        Some(())
    }
}

fn isolated_page(html: &str, state: Rc<Cell<i32>>) -> Option<WebView> {
    let context = WebContext::new_ephemeral();
    // Respect the system's process sandbox policy. Forcing bubblewrap
    // aborts the entire app on Ubuntu with restricted user namespaces.
    // The opaque iframe and network filters are required on every host.
    context.connect_download_started(|_, download| download.cancel());
    let manager = UserContentManager::new();
    manager.add_script(&UserScript::new(
        GUARD,
        UserContentInjectedFrames::AllFrames,
        UserScriptInjectionTime::Start,
        &[],
        &[],
    ));
    let page = WebView::builder()
        .web_context(&context)
        .user_content_manager(&manager)
        .build();
    let settings = WebViewExt::settings(&page)?;
    settings.set_enable_webrtc(false);
    settings.set_enable_dns_prefetching(false);
    settings.set_enable_media_stream(false);
    settings.set_enable_fullscreen(false);
    settings.set_enable_html5_local_storage(false);
    settings.set_allow_file_access_from_file_urls(false);
    settings.set_allow_universal_access_from_file_urls(false);
    settings.set_javascript_can_access_clipboard(false);
    settings.set_javascript_can_open_windows_automatically(false);
    settings.set_media_playback_requires_user_gesture(true);
    page.drag_dest_unset();
    page.connect_context_menu(|_, _, _, _| true);
    page.connect_print(|_, _| true);
    page.connect_script_dialog(|_, _| true);
    page.connect_permission_request(|_, request| {
        request.deny();
        true
    });
    page.connect_run_file_chooser(|_, request| {
        request.cancel();
        true
    });
    page.connect_decide_policy(|_, decision, kind| {
        let uri = match kind {
            PolicyDecisionType::NavigationAction => decision
                .downcast_ref::<NavigationPolicyDecision>()
                .and_then(|d| d.navigation_action())
                .and_then(|action| action.request()),
            PolicyDecisionType::Response => decision
                .downcast_ref::<ResponsePolicyDecision>()
                .and_then(|d| d.request()),
            _ => None,
        }
        .and_then(|request| request.uri());
        if matches!(uri.as_deref(), Some("about:blank" | "about:srcdoc")) {
            decision.use_();
        } else {
            decision.ignore();
        }
        true
    });
    let ready = state.clone();
    page.connect_load_changed(move |_, event| {
        if event == LoadEvent::Finished && ready.get() == 1 {
            ready.set(2);
        }
    });
    let failed = state.clone();
    page.connect_load_failed(move |_, _, _, _| {
        failed.set(-1);
        true
    });
    let terminated = state.clone();
    page.connect_web_process_terminated(move |_, _| terminated.set(-1));
    offline::load(&page, html, state)?;
    Some(page)
}

struct Preview {
    clip: gtk::Layout,
    page: WebView,
    state: Rc<Cell<i32>>,
    last_seen: Instant,
    started: Instant,
    viewport: (i32, i32),
    still: Rc<RefCell<Option<String>>>,
    capturing: Rc<Cell<bool>>,
}

impl Drop for Preview {
    fn drop(&mut self) {
        self.page.stop_loading();
        if let Some(parent) = self.clip.parent().and_downcast::<gtk::Overlay>() {
            parent.remove(&self.clip);
        }
    }
}

impl Preview {
    fn new(host: &WebView, html: &str) -> Option<Self> {
        let state = Rc::new(Cell::new(1));
        let page = isolated_page(html, state.clone())?;
        let parent = host.parent()?;
        let overlay = if let Some(existing) = parent.downcast_ref::<gtk::Overlay>() {
            existing.clone()
        } else {
            // Wry packs its view into the main window's vertical box.
            let container = parent.downcast::<gtk::Box>().ok()?;
            let overlay = gtk::Overlay::new();
            container.remove(host);
            container.pack_start(&overlay, true, true, 0);
            overlay.add(host);
            overlay.show();
            overlay
        };
        let clip = gtk::Layout::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
        clip.set_halign(gtk::Align::Start);
        clip.set_valign(gtk::Align::Start);
        clip.set_no_show_all(true);
        clip.put(&page, 0, 0);
        overlay.add_overlay(&clip);
        page.show();
        Some(Self {
            clip,
            page,
            state,
            started: Instant::now(),
            last_seen: Instant::now(),
            viewport: (-1, -1),
            still: Default::default(),
            capturing: Default::default(),
        })
    }

    fn position(&mut self, host: &WebView, b: [f64; 12]) {
        let scale = host.allocated_width() as f64 / b[0];
        let px = |n: f64| (n * scale).round() as i32;
        let x = px(b[1].max(b[5])).max(0);
        let y = px(b[2].max(b[6])).max(0);
        let right = px((b[1] + b[3]).min(b[5] + b[7])).min(host.allocated_width());
        let bottom = px((b[2] + b[4]).min(b[6] + b[8])).min(host.allocated_height());
        if b[11] != 0.
            || self.state.get() != 2
            || right <= x
            || bottom <= y
            || px(b[3]) > 8192
            || px(b[4]) > 8192
        {
            self.clip.hide();
            return;
        }
        self.clip.set_margin_start(x);
        self.clip.set_margin_top(y);
        self.clip.set_size_request(right - x, bottom - y);
        self.page.set_size_request(px(b[3]), px(b[4]));
        self.clip.move_(&self.page, px(b[1]) - x, px(b[2]) - y);
        let width = if b[9] == 0. {
            0
        } else {
            (b[9] as i32).clamp(320, 8192)
        };
        let height = if width == 390 && b[10] == 844. {
            844
        } else {
            0
        };
        if (width, height) != self.viewport {
            self.viewport = (width, height);
            self.page.evaluate_javascript(
                &format!("fit({width},{height})"),
                None,
                None,
                gio::Cancellable::NONE,
                |_| {},
            );
        }
        self.clip.show();
    }

    fn capture(&self) {
        let w = self.page.allocated_width();
        let h = self.page.allocated_height();
        if !self.clip.is_visible()
            || !(4..=4096).contains(&w)
            || h < 4
            || h > w
            || self.capturing.replace(true)
        {
            return;
        }
        let still = self.still.clone();
        let capturing = self.capturing.clone();
        self.page.snapshot(
            SnapshotRegion::Visible,
            SnapshotOptions::empty(),
            gio::Cancellable::NONE,
            move |result| {
                capturing.set(false);
                let Ok(surface) = result else { return };
                let Some(pixels) = gtk::gdk::pixbuf_get_from_surface(&surface, 0, 0, w, h) else {
                    return;
                };
                let Some(small) = pixels.scale_simple(
                    w.min(900),
                    (h * w.min(900) / w).max(1),
                    gtk::gdk_pixbuf::InterpType::Bilinear,
                ) else {
                    return;
                };
                if let Ok(bytes) = small.save_to_bufferv("png", &[]) {
                    *still.borrow_mut() = Some(glib::base64_encode(&bytes).to_string());
                }
            },
        );
    }
}

thread_local! {
    static WATCHING: Cell<bool> = const {Cell::new(false)};
    static VIEWS: RefCell<HashMap<String, Preview>> = RefCell::new(HashMap::new());
}

fn place(
    host: &WebView,
    id: String,
    html: Option<String>,
    capture: bool,
    bounds: Option<[f64; 12]>,
) -> (i32, Option<String>) {
    VIEWS.with_borrow_mut(|views| {
        let Some(b) = bounds else {
            views.remove(&id);
            return (0, None);
        };
        if let Some(html) = html {
            if views.len() >= 6 {
                return (-1, None);
            }
            let Some(view) = Preview::new(host, &html) else {
                return (-1, None);
            };
            if !WATCHING.with(|timer| timer.replace(true)) {
                glib::timeout_add_local(Duration::from_secs(1), || {
                    VIEWS.with_borrow_mut(|views| {
                        views.retain(|_, v| v.last_seen.elapsed().as_secs() < 4);
                        if views.is_empty() {
                            WATCHING.set(false);
                            glib::ControlFlow::Break
                        } else {
                            glib::ControlFlow::Continue
                        }
                    })
                });
            }
            views.insert(id.clone(), view);
        }
        if b[11] == 2. {
            if views.values().any(|v| {
                v.clip.is_visible()
                    && (v.page.has_focus()
                        || v.page.state_flags().contains(gtk::StateFlags::PRELIGHT))
            }) {
                return (3, None);
            }
            if let Some(v) = views.get(&id) {
                v.clip.hide()
            }
            return (4, None);
        }
        let Some(v) = views.get_mut(&id) else {
            return (0, None);
        };
        let status = v.state.get();
        if status < 0
            || !v.page.is_web_process_responsive()
            || (status == 1 && v.started.elapsed().as_secs() > 10)
        {
            views.remove(&id);
            return (-1, None);
        }
        v.last_seen = Instant::now();
        v.position(host, b);
        if capture {
            v.capture()
        }
        (status, v.still.take())
    })
}

#[tauri::command]
pub async fn artifact(
    window: WebviewWindow,
    id: String,
    html: Option<String>,
    packet: Option<String>,
    capture: Option<bool>,
    bounds: Option<[f64; 12]>,
) -> Result<(i32, Option<String>), ()> {
    if window.label() != super::MAIN
        || id.len() != 36
        || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
        || bounds
            .is_some_and(|b| b[0] < 1.0 || b.iter().any(|v| !v.is_finite() || v.abs() > 65536.0))
        || html
            .as_ref()
            .is_some_and(|s| s.len() > 2 * 1024 * 1024 || s.contains('\0'))
    {
        return Err(());
    }
    let script = packet
        .as_deref()
        .map(super::artifact_store::exchange)
        .transpose()?;
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |host| {
            if let Some(script) = script {
                use javascriptcore::ValueExt;
                VIEWS.with_borrow(|views| {
                    if let Some(view) = views.get(&id) {
                        view.page.evaluate_javascript(
                            &script,
                            None,
                            None,
                            gio::Cancellable::NONE,
                            move |r| {
                                let _ = tx.try_send((2, r.ok().map(|s| s.to_str().to_string())));
                            },
                        );
                    }
                });
                return;
            }
            let _ = tx.try_send(place(
                &host.inner(),
                id,
                html,
                capture.unwrap_or(false),
                bounds,
            ));
        })
        .map_err(|_| ())?;
    rx.recv().await.ok_or(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_cannot_close_sandbox() {
        let output = document(r#""></iframe><img src="test">&quot;"#);
        assert!(output.contains(r#"sandbox="allow-scripts""#));
        assert_eq!(output.matches("</iframe>").count(), 1);
        assert!(output.contains("&quot;>&lt;/iframe>&lt;img src=&quot;test&quot;>&amp;quot;"));
        assert!(output.contains("connect-src 'none'"));
    }

    fn pump() {
        while gtk::events_pending() {
            gtk::main_iteration_do(false);
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    #[test]
    #[ignore = "requires a Linux desktop with WebKitGTK"]
    fn live_isolated_preview() {
        gtk::init().unwrap();
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
        let host = WebView::new();
        window.set_default_size(600, 400);
        window.add(&container);
        container.pack_start(&host, true, true, 0);
        window.show_all();
        pump();
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        server.set_nonblocking(true).unwrap();
        let address = server.local_addr().unwrap();
        let html = format!(
            r#"<button onclick="parent.postMessage('clicked','*')">Test</button>
        <img src="http://{address}/image">
        <script>
        fetch('http://{address}/fetch').catch(()=>{{}});
        let isolated=false;
        try {{ parent.document.title='bad' }} catch {{ isolated = true }}
        if (isolated && !window.__TAURI_INTERNALS__ && !window.webkit?.messageHandlers?.ipc && !window.RTCPeerConnection && !window.open)
            setInterval(()=>document.querySelector('button').click(),50)
        </script>"#
        );
        let bounds = [600., 25., 20., 500., 250., 25., 20., 500., 250., 0., 0., 0.];
        let send = |source, capture| place(&host, "card".into(), source, capture, Some(bounds));
        assert_eq!(send(Some(html), false).0, 1);
        let start = Instant::now();
        while send(None, false).0 == 1 && start.elapsed().as_secs() < 10 {
            pump()
        }
        assert_eq!(send(None, false).0, 2);
        let (page, clip) = VIEWS.with_borrow(|views| {
            let v = &views["card"];
            (v.page.clone(), v.clip.clone())
        });
        assert!(page.is_ephemeral());
        page.evaluate_javascript(
            "onmessage=e=>{if(e.origin==='null' && e.data==='clicked')document.title='ok'};void 0",
            None,
            None,
            gio::Cancellable::NONE,
            |_| {},
        );
        for _ in 0..100 {
            pump()
        }
        assert_eq!(page.title().as_deref(), Some("ok"));
        assert_eq!(page.allocated_width(), 500);
        assert!(clip.is_visible());
        assert_eq!(clip.allocated_width(), 500);
        assert_eq!(clip.allocated_height(), 250);
        send(None, true);
        for _ in 0..100 {
            pump()
        }
        assert!(send(None, false).1.unwrap().starts_with("iVBOR"));
        assert!(matches!(server.accept(),Err(e) if e.kind()==std::io::ErrorKind::WouldBlock));
        assert_eq!(place(&host, "card".into(), None, false, None).0, 0);
        assert!(clip.parent().is_none());
        window.close();
    }
}
