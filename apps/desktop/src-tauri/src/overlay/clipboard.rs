//! The clipboard on Windows: a copy of everything on it, a draft put on it, and the person's own
//! contents put back.
//!
//! What Uuli writes (the draft, and the person's contents when they go back) is marked to stay
//! out of clipboard history and off the cloud clipboard, so a draft never leaves this PC that way
//! and a restore never adds a second history entry.

use std::time::Duration;

use windows_sys::Win32::Foundation::{GlobalFree, HANDLE};
use windows_sys::Win32::Graphics::Gdi::{
    DeleteEnhMetaFile, GetEnhMetaFileBits, SetEnhMetaFileBits,
};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData,
    GetClipboardSequenceNumber, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows_sys::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
};
use windows_sys::Win32::System::Ole::{
    CF_BITMAP, CF_DSPBITMAP, CF_DSPENHMETAFILE, CF_DSPMETAFILEPICT, CF_ENHMETAFILE,
    CF_METAFILEPICT, CF_OWNERDISPLAY, CF_PALETTE, CF_UNICODETEXT,
};

/// How one clipboard format can be copied out and put back.
#[derive(Debug, PartialEq)]
enum Kind {
    /// Bytes in global memory: text, pictures as DIBs, file lists, every registered format.
    Memory,
    /// An enhanced metafile, copied as its bits.
    Metafile,
    /// Windows makes it again from another format that is saved (a bitmap and its palette from
    /// the DIB, the old metafile from the enhanced one).
    Derived,
    /// A handle Uuli cannot copy (drawn by its owner, private to it, or a GDI object).
    Unsaved,
}

fn kind(format: u32) -> Kind {
    let format16 = u16::try_from(format).unwrap_or(u16::MAX);
    match format16 {
        CF_ENHMETAFILE => Kind::Metafile,
        CF_BITMAP | CF_PALETTE | CF_METAFILEPICT => Kind::Derived,
        CF_OWNERDISPLAY | CF_DSPBITMAP | CF_DSPMETAFILEPICT | CF_DSPENHMETAFILE => Kind::Unsaved,
        // CF_PRIVATEFIRST to CF_PRIVATELAST, then CF_GDIOBJFIRST to CF_GDIOBJLAST.
        0x0200..=0x03FF => Kind::Unsaved,
        _ => Kind::Memory,
    }
}

enum Item {
    Memory(u32, Vec<u8>),
    Metafile(Vec<u8>),
}

/// The clipboard, open until dropped. Another program may hold it for a moment, so opening tries
/// for up to half a second.
struct Open;

fn open() -> Option<Open> {
    for _ in 0..50 {
        // SAFETY: no preconditions. A null owner is what clipboard libraries pass; the data put
        // on it is never rendered late, so no window has to answer for it.
        if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
            return Some(Open);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    None
}

impl Drop for Open {
    fn drop(&mut self) {
        // SAFETY: this process opened the clipboard in `open`.
        unsafe { CloseClipboard() };
    }
}

/// Changes each time anything writes to the clipboard.
pub fn sequence() -> u32 {
    // SAFETY: no preconditions.
    unsafe { GetClipboardSequenceNumber() }
}

/// What was on the clipboard, to put back later.
pub struct Snapshot {
    items: Vec<Item>,
    /// False when a format could not be copied, so putting the snapshot back would lose it.
    pub complete: bool,
}

impl Snapshot {
    /// Copies every format on the clipboard. None when the clipboard cannot be opened.
    pub fn take() -> Option<Snapshot> {
        let _open = open()?;
        let mut items = Vec::new();
        let mut complete = true;
        let mut format = 0;
        loop {
            // SAFETY: the clipboard is open; 0 starts the list and ends it.
            format = unsafe { EnumClipboardFormats(format) };
            if format == 0 {
                break;
            }
            let item = match kind(format) {
                Kind::Memory => memory(format).map(|bytes| Item::Memory(format, bytes)),
                Kind::Metafile => metafile().map(Item::Metafile),
                Kind::Derived => continue,
                Kind::Unsaved => None,
            };
            match item {
                Some(item) => items.push(item),
                None => complete = false,
            }
        }
        Some(Snapshot { items, complete })
    }

    /// Puts the saved contents back, unless something wrote to the clipboard after `since`:
    /// then the person copied something new, and that stays.
    pub fn restore_unless_changed(&self, since: u32) {
        if sequence() != since {
            return;
        }
        let Some(_open) = open() else {
            eprintln!("uuli: the clipboard was busy; the panel could not put it back");
            return;
        };
        if sequence() == since {
            self.restore_open(&_open);
        }
    }

    /// Write only if the saved clipboard is still current. On failure put it back
    /// before releasing the lock, so a later user copy can never be overwritten.
    pub fn put_dictation(&self, text: &str, since: u32) -> Option<u32> {
        let units: Vec<u8> = text
            .encode_utf16()
            .chain([0])
            .flat_map(u16::to_ne_bytes)
            .collect();
        let clipboard = open()?;
        // SAFETY: this thread holds the open clipboard.
        if !self.complete || since == 0 || sequence() != since || unsafe { EmptyClipboard() } == 0 {
            return None;
        }
        if !keep_private() || !set_memory(u32::from(CF_UNICODETEXT), &units) {
            self.restore_open(&clipboard);
            return None;
        }
        Some(sequence())
    }

    fn restore_open(&self, _clipboard: &Open) {
        // SAFETY: the clipboard is open.
        unsafe { EmptyClipboard() };
        if self.items.is_empty() {
            return;
        }
        for item in &self.items {
            match item {
                Item::Memory(format, bytes) => {
                    set_memory(*format, bytes);
                }
                Item::Metafile(bits) => {
                    let len = u32::try_from(bits.len()).unwrap_or(0);
                    // SAFETY: `bits` holds `len` bytes that came from GetEnhMetaFileBits.
                    let picture = unsafe { SetEnhMetaFileBits(len, bits.as_ptr()) };
                    // SAFETY: the clipboard is open; on success it owns the handle, else it is
                    // ours to delete.
                    if !picture.is_null()
                        && unsafe { SetClipboardData(u32::from(CF_ENHMETAFILE), picture) }.is_null()
                    {
                        unsafe { DeleteEnhMetaFile(picture) };
                    }
                }
            }
        }
        keep_private();
    }
}

/// Puts `text` on the clipboard, in place of everything there. Answers the clipboard's sequence
/// number once it holds the text, or None when it could not be written.
pub fn put_text(text: &str) -> Option<u32> {
    let open = open()?;
    let mut units: Vec<u16> = text.encode_utf16().collect();
    units.push(0);
    let bytes: Vec<u8> = units.iter().flat_map(|u| u.to_ne_bytes()).collect();
    // SAFETY: the clipboard is open.
    unsafe { EmptyClipboard() };
    let written = set_memory(u32::from(CF_UNICODETEXT), &bytes);
    if written {
        keep_private();
    }
    drop(open);
    written.then(sequence)
}

/// The clipboard's text, when it has any.
pub fn text() -> Option<String> {
    let _open = open()?;
    // SAFETY: the clipboard is open; the handle stays the clipboard's.
    let handle = unsafe { GetClipboardData(u32::from(CF_UNICODETEXT)) };
    let bytes = read_global(handle)?;
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&pair| u16::from_ne_bytes(pair))
        .take_while(|&u| u != 0)
        .collect();
    Some(String::from_utf16_lossy(&units))
}

fn memory(format: u32) -> Option<Vec<u8>> {
    // SAFETY: the clipboard is open (the callers hold `Open`); the handle stays the clipboard's.
    read_global(unsafe { GetClipboardData(format) })
}

/// Copies a global memory block. None for a null handle or one that is not global memory.
fn read_global(handle: HANDLE) -> Option<Vec<u8>> {
    if handle.is_null() {
        return None;
    }
    // SAFETY: GlobalSize answers 0 for a handle that is not global memory.
    let size = unsafe { GlobalSize(handle) };
    if size == 0 {
        return None;
    }
    // SAFETY: a global memory block of `size` bytes, locked while it is read.
    let data = unsafe { GlobalLock(handle) };
    if data.is_null() {
        return None;
    }
    // SAFETY: locked above, `size` bytes long, unlocked straight after the copy.
    let bytes = unsafe { std::slice::from_raw_parts(data.cast::<u8>(), size) }.to_vec();
    unsafe { GlobalUnlock(handle) };
    Some(bytes)
}

fn metafile() -> Option<Vec<u8>> {
    // SAFETY: the clipboard is open (`Snapshot::take`); the handle stays the clipboard's.
    let picture = unsafe { GetClipboardData(u32::from(CF_ENHMETAFILE)) };
    if picture.is_null() {
        return None;
    }
    // SAFETY: a null buffer asks for the size.
    let len = unsafe { GetEnhMetaFileBits(picture, 0, std::ptr::null_mut()) };
    if len == 0 {
        return None;
    }
    let mut bits = vec![0u8; len as usize];
    // SAFETY: `bits` holds `len` bytes.
    let got = unsafe { GetEnhMetaFileBits(picture, len, bits.as_mut_ptr()) };
    (got == len).then_some(bits)
}

/// Puts `bytes` on the open clipboard as `format`. False when Windows refused it.
fn set_memory(format: u32, bytes: &[u8]) -> bool {
    // SAFETY: a fresh block of at least one byte, filled while locked, then handed to the
    // clipboard, which owns it from then on; freed here only when the clipboard refused it.
    unsafe {
        let block = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1));
        if block.is_null() {
            return false;
        }
        let data = GlobalLock(block);
        if data.is_null() {
            GlobalFree(block);
            return false;
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), data.cast::<u8>(), bytes.len());
        GlobalUnlock(block);
        if SetClipboardData(format, block).is_null() {
            GlobalFree(block);
            return false;
        }
    }
    true
}

/// Marks what is on the open clipboard to stay out of clipboard history and off the cloud
/// clipboard (Windows reads a DWORD 0 under each of these two names).
fn keep_private() -> bool {
    let mut private = true;
    for name in ["CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"] {
        let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
        // SAFETY: a NUL-terminated name.
        let format = unsafe { RegisterClipboardFormatW(wide.as_ptr()) };
        private &= format != 0 && set_memory(format, &0u32.to_ne_bytes());
    }
    private
}

#[cfg(test)]
mod tests {
    use super::{kind, Kind};

    #[test]
    fn text_files_and_registered_formats_are_copied_as_memory() {
        // CF_TEXT, CF_DIB, CF_UNICODETEXT, CF_HDROP, CF_DIBV5, and a registered format.
        for format in [1, 8, 13, 15, 17, 0xC0F0] {
            assert_eq!(kind(format), Kind::Memory, "{format}");
        }
    }

    #[test]
    fn formats_windows_rebuilds_are_skipped_and_handles_it_cannot_copy_are_named() {
        assert_eq!(kind(14), Kind::Metafile);
        for format in [2, 3, 9] {
            assert_eq!(kind(format), Kind::Derived, "{format}");
        }
        for format in [0x80, 0x82, 0x83, 0x8E, 0x200, 0x2FF, 0x300, 0x3FF] {
            assert_eq!(kind(format), Kind::Unsaved, "{format}");
        }
    }
}
