//! Keep untrusted files out of Tauri's own browsing context.
use std::ffi::{c_char, c_void, CStr, CString};
use tauri::WebviewWindow;

type Reply = tauri::async_runtime::Sender<(i32, Option<String>)>;
extern "C" fn finish(ctx: *mut c_void, value: *const c_char) {
    // SAFETY: WebKit completes exactly once, on the main thread. Copy
    // the temporary NSString bytes before returning to the caller.
    unsafe {
        let tx = Box::from_raw(ctx.cast::<Reply>());
        let result = if value.is_null() {
            None
        } else {
            Some(CStr::from_ptr(value).to_string_lossy().into_owned())
        };
        let _ = tx.try_send((2, result));
    }
}
extern "C" {
    fn artifact_exchange(
        id: *const c_char,
        script: *const c_char,
        ctx: *mut c_void,
        finish: extern "C" fn(*mut c_void, *const c_char),
    );
    fn artifact_history(id: *const c_char, direction: i32) -> i32;
    fn artifact_frame(id: *const c_char, capture: i32) -> *mut c_char;
    fn artifact_frame_free(frame: *mut c_char);
    fn artifact_place_preview(
        parent: *mut c_void,
        id: *const c_char,
        html: *const c_char,
        live: *const c_char,
        proof: *const c_char,
        bounds: *const f64,
        cutout: *const f64,
    ) -> i32;
}

#[tauri::command]
pub async fn artifact(
    window: WebviewWindow,
    id: String,
    html: Option<String>,
    ticket: Option<String>,
    packet: Option<String>,
    capture: Option<bool>,
    navigation: Option<i8>,
    bounds: Option<[f64; 12]>,
    cutout: Option<[f64; 4]>,
) -> Result<(i32, Option<String>), ()> {
    if window.label() != super::MAIN
        || navigation.is_some_and(|direction| {
            !(-1..=1).contains(&direction)
                || capture.unwrap_or(false)
                || packet.is_some()
                || html.is_some()
                || bounds.is_none()
        })
        || id.len() != 36
        || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
        || bounds
            .is_some_and(|b| b[0] < 1.0 || b.iter().any(|v| !v.is_finite() || v.abs() > 65536.0))
        || cutout.is_some_and(|c| {
            bounds.is_none()
                || c[2] <= 0.0
                || c[3] <= 0.0
                || c.iter().any(|v| !v.is_finite() || v.abs() > 65536.0)
        })
        || html.as_ref().is_some_and(|s| s.len() > 2 * 1024 * 1024)
    {
        return Err(());
    }
    let (live, proof) = match ticket {
        Some(ticket)
            if html.is_none()
                && packet.is_none()
                && !capture.unwrap_or(false)
                && bounds.is_some() =>
        {
            let target = crate::app_preview::redeem_target(&window, ticket)?;
            (
                Some(CString::new(target.url).map_err(|_| ())?),
                target.proof.map(CString::new).transpose().map_err(|_| ())?,
            )
        }
        Some(_) => return Err(()),
        None => (None, None),
    };
    let key = CString::new(id).map_err(|_| ())?;
    let source = html.map(CString::new).transpose().map_err(|_| ())?;
    let script = packet
        .as_deref()
        .map(super::artifact_store::exchange)
        .transpose()?;
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |host| {
            if let Some(script) = script {
                if let Ok(js) = CString::new(script) {
                    // SAFETY: both strings are copied synchronously, finish owns the sender.
                    unsafe {
                        artifact_exchange(
                            key.as_ptr(),
                            js.as_ptr(),
                            Box::into_raw(Box::new(tx)).cast(),
                            finish,
                        )
                    }
                }
                return;
            }
            // SAFETY: all pointers live for the duration of this main-thread call.
            let status = unsafe {
                artifact_place_preview(
                    host.inner().cast(),
                    key.as_ptr(),
                    source.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                    live.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                    proof.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                    bounds.as_ref().map_or(std::ptr::null(), |b| b.as_ptr()),
                    cutout.as_ref().map_or(std::ptr::null(), |c| c.as_ptr()),
                )
            };
            let mut still = None;
            if status == 2 {
                if let Some(direction) = navigation {
                    // SAFETY: the key lives for this entire main-thread call.
                    let history = unsafe { artifact_history(key.as_ptr(), i32::from(direction)) };
                    let _ = tx.try_send((status, Some(history.to_string())));
                    return;
                }
                // SAFETY: WebKit returns a new, null-terminated base64 copy
                // on the main thread. Copy it before releasing it there.
                unsafe {
                    let frame = artifact_frame(key.as_ptr(), i32::from(capture.unwrap_or(false)));
                    if !frame.is_null() {
                        still = Some(CStr::from_ptr(frame).to_string_lossy().into_owned());
                        artifact_frame_free(frame);
                    }
                }
            }
            let _ = tx.try_send((status, still));
        })
        .map_err(|_| ())?;
    rx.recv().await.ok_or(())
}
