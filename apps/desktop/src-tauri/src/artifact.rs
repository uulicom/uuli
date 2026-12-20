//! Keep untrusted files out of Tauri's own browsing context.
use std::ffi::{c_char, c_void, CStr, CString};
use tauri::WebviewWindow;

extern "C" {
    fn artifact_frame(id: *const c_char, capture: i32) -> *mut c_char;
    fn artifact_frame_free(frame: *mut c_char);
    fn artifact_place(
        parent: *mut c_void,
        id: *const c_char,
        html: *const c_char,
        bounds: *const f64,
    ) -> i32;
}

#[tauri::command]
pub async fn artifact(
    window: WebviewWindow,
    id: String,
    html: Option<String>,
    capture: Option<bool>,
    bounds: Option<[f64; 12]>,
) -> Result<(i32, Option<String>), ()> {
    if window.label() != super::MAIN
        || id.len() != 36
        || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
        || bounds
            .is_some_and(|b| b[0] < 1.0 || b.iter().any(|v| !v.is_finite() || v.abs() > 65536.0))
        || html.as_ref().is_some_and(|s| s.len() > 2 * 1024 * 1024)
    {
        return Err(());
    }
    let key = CString::new(id).map_err(|_| ())?;
    let source = html.map(CString::new).transpose().map_err(|_| ())?;
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |host| {
            // SAFETY: all pointers live for the duration of this main-thread call.
            let status = unsafe {
                artifact_place(
                    host.inner().cast(),
                    key.as_ptr(),
                    source.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                    bounds.as_ref().map_or(std::ptr::null(), |b| b.as_ptr()),
                )
            };
            let mut still = None;
            if status == 2 {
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
