//! Use the compositor's per-window buffer. Never read a root window or
//! substitute a desktop crop. XRes supplies the PID independently of WM_CLASS.
use super::{allowed, valid_size, Target};
use x11rb::{
    connection::Connection,
    protocol::{
        composite, res,
        xproto::{AtomEnum, ConnectionExt, ImageFormat, ImageOrder, MapState},
    },
    rust_connection::RustConnection,
};

type ResultX<T> = Result<T, Box<dyn std::error::Error>>;
fn property(c: &RustConnection, window: u32, name: &[u8], kind: u32) -> ResultX<Vec<u8>> {
    let atom = c.intern_atom(true, name)?.reply()?.atom;
    let reply = c
        .get_property(false, window, atom, kind, 0, 4096)?
        .reply()?;
    if reply.type_ != kind || reply.bytes_after != 0 {
        return Err("invalid property".into());
    }
    Ok(reply.value)
}
fn identify(c: &RustConnection, id: u32) -> ResultX<Target> {
    if c.get_window_attributes(id)?.reply()?.map_state != MapState::VIEWABLE {
        return Err("hidden".into());
    }
    let ids = res::query_client_ids(
        c,
        &[res::ClientIdSpec {
            client: id,
            mask: res::ClientIdMask::LOCAL_CLIENT_PID,
        }],
    )?
    .reply()?;
    let pid = *ids
        .ids
        .first()
        .and_then(|v| v.value.first())
        .ok_or("no pid")?;
    let exe = std::fs::read_link(format!("/proc/{pid}/exe"))?;
    let program = exe
        .file_name()
        .ok_or("no executable")?
        .to_str()
        .ok_or("unknown executable")?
        .to_owned();
    let utf = c.intern_atom(true, b"UTF8_STRING")?.reply()?.atom;
    let title = String::from_utf8(property(c, id, b"_NET_WM_NAME", utf)?)?;
    let t = Target {
        handle: id as usize,
        pid,
        program,
        title,
    };
    if !allowed(&t) {
        return Err("excluded".into());
    }
    Ok(t)
}
fn connect() -> ResultX<(RustConnection, u32)> {
    let (c, index) = x11rb::connect(None)?;
    let root = c.setup().roots[index].root;
    res::query_version(&c, 1, 2)?.reply()?;
    composite::query_version(&c, 0, 4)?.reply()?;
    Ok((c, root))
}
pub(super) fn list() -> Result<Vec<Target>, ()> {
    let (c, root) = connect().map_err(|_| ())?;
    let windows = property(
        &c,
        root,
        b"_NET_CLIENT_LIST_STACKING",
        AtomEnum::WINDOW.into(),
    )
    .map_err(|_| ())?;
    Ok(windows
        .chunks_exact(4)
        .rev()
        .take(128)
        .filter_map(|v| {
            let id = u32::from_ne_bytes(v.try_into().ok()?);
            if id == root {
                return None;
            }
            identify(&c, id).ok()
        })
        .collect())
}
fn read(t: &Target) -> ResultX<(usize, usize, Vec<u8>)> {
    let (c, root) = connect()?;
    let id = t.handle as u32;
    if id == root || c.setup().image_byte_order != ImageOrder::LSB_FIRST || identify(&c, id)? != *t
    {
        return Err("changed".into());
    }
    let pix = c.generate_id()?;
    composite::name_window_pixmap(&c, id, pix)?.check()?;
    let geo = c.get_geometry(pix)?.reply()?;
    let (w, h) = (geo.width as usize, geo.height as usize);
    if !valid_size(w, h)
        || !matches!(geo.depth, 24 | 32)
        || !c
            .setup()
            .pixmap_formats
            .iter()
            .any(|f| f.depth == geo.depth && f.bits_per_pixel == 32)
        || identify(&c, id)? != *t
    {
        return Err("unsupported".into());
    }
    let pixels = c
        .get_image(
            ImageFormat::Z_PIXMAP,
            pix,
            0,
            0,
            geo.width,
            geo.height,
            u32::MAX,
        )?
        .reply()?;
    if identify(&c, id)? != *t {
        return Err("changed".into());
    }
    Ok((w, h, pixels.data))
}
pub(super) fn capture(t: &Target) -> Result<(usize, usize, Vec<u8>), ()> {
    read(t).map_err(|_| ())
}

// The optional GNOME extension owns the grab, hit testing, window
// identities and answer lifetime. This endpoint cannot request arbitrary
// windows. The foreground token holds no pixels. Never guess the front
// window from XWayland metadata, which omits native Wayland windows.
use base64::{engine::general_purpose::STANDARD, Engine};
use gio::{
    glib::{variant::ToVariant, Variant, VariantTy},
    BusType, Cancellable, DBusCallFlags,
};
use serde_json::{json, Value};

fn ink_call(action: &str, args: Option<&Variant>, reply: &str) -> Result<Variant, ()> {
    let path = if cfg!(debug_assertions) {
        "/ai/uuli/WindowInk"
    } else {
        "/ai/uuli/WindowInkRelease"
    };
    let bus = gio::bus_get_sync(BusType::Session, Cancellable::NONE).map_err(|_| ())?;
    bus.call_sync(
        Some("org.gnome.Shell"),
        path,
        "ai.uuli.WindowInk",
        action,
        args,
        Some(VariantTy::new(reply).map_err(|_| ())?),
        DBusCallFlags::NO_AUTO_START,
        match action {
            "Mark" => 100_000,
            "IncludeFront" => 12_000,
            _ => 2_000,
        },
        Cancellable::NONE,
    )
    .map_err(|_| ())
}

fn valid_pin(token: &str) -> bool {
    token.strip_prefix("screen:").unwrap_or(token).len() == 36
}

pub(super) fn front() -> Result<Value, ()> {
    let result = ink_call("Front", None, "(s)")?;
    let key = result.child_value(0);
    let token = key.str().filter(|s| valid_pin(s)).ok_or(())?;
    Ok(Value::String(token.to_owned()))
}

pub(super) fn include_front(token: &str) -> Result<Value, ()> {
    if !valid_pin(token) {
        return Err(());
    }
    let args = (token,).to_variant();
    let group = decode_group(ink_call("IncludeFront", Some(&args), "(saay)")?)?;
    if group.as_array().ok_or(())?.len() != 1 || !group[0]["marks"].as_array().ok_or(())?.is_empty()
    {
        return Err(());
    }
    Ok(group)
}

pub(super) fn mark() -> Result<Value, ()> {
    decode_group(ink_call("Mark", None, "(saay)")?)
}

fn decode_group(result: Variant) -> Result<Value, ()> {
    let rows = result.child_value(0);
    let raw = rows.str().ok_or(())?;
    if raw.len() > 8_000_000 {
        return Err(());
    }
    let metadata: Vec<Value> = serde_json::from_str(raw).map_err(|_| ())?;
    let frames = result.child_value(1);
    if !(1..=6).contains(&metadata.len()) || metadata.len() != frames.n_children() {
        return Err(());
    }
    let mut pictures = Vec::new();
    for (index, row) in metadata.iter().enumerate() {
        let width = usize::try_from(row["width"].as_u64().ok_or(())?).map_err(|_| ())?;
        let height = usize::try_from(row["height"].as_u64().ok_or(())?).map_err(|_| ())?;
        let pid = u32::try_from(row["pid"].as_u64().ok_or(())?).map_err(|_| ())?;
        let app = row["app"].as_str().ok_or(())?;
        let exe = std::fs::read_link(format!("/proc/{pid}/exe")).map_err(|_| ())?;
        let target = Target {
            pid,
            handle: 0,
            program: app.to_owned(),
            title: app.to_owned(),
        };
        let key = row["key"].as_str().ok_or(())?;
        if !allowed(&target)
            || exe.file_name().and_then(|s| s.to_str()) != Some(app)
            || key.len() != 36
            || !valid_size(width, height)
            || width.max(height) > 1152
        {
            return Err(());
        }
        let frame = frames.child_value(index);
        let mut bytes = frame.fixed_array::<u8>().map_err(|_| ())?.to_vec();
        if bytes.len() != width * height * 4 {
            return Err(());
        }
        // Clear invisible pixels and flatten translucent borders over white.
        for pixel in bytes.chunks_exact_mut(4) {
            let alpha = u16::from(pixel[3]);
            for channel in &mut pixel[..3] {
                *channel = 255 - (((255 - u16::from(*channel)) * alpha) / 255) as u8;
            }
            pixel[3] = 255;
        }
        if bytes.chunks_exact(4).all(|pixel| pixel == &bytes[..4]) {
            return Err(());
        }
        pictures.push(json!({"picture":{"width":width,"height":height,"rgba":STANDARD.encode(bytes)},"app":app,"key":key,"marks":row["marks"]}));
    }
    Ok(Value::Array(pictures))
}
pub(super) fn replay(key: &str, shapes: &Value) -> Result<(), ()> {
    if key.len() != 36 || shapes.as_array().ok_or(())?.len() > 64 {
        return Err(());
    }
    let args = (key, shapes.to_string()).to_variant();
    ink_call("Replay", Some(&args), "()").map(|_| ())
}
pub(super) fn clear() -> Result<(), ()> {
    ink_call("Clear", None, "()").map(|_| ())
}
