use std::time::{Duration, SystemTime, UNIX_EPOCH};

use fuse3::path::reply::{DirectoryEntry, DirectoryEntryPlus, FileAttr};
use fuse3::FileType;
use neon::prelude::*;

/// 文件属性在 JS 与 Rust 之间的传输格式。
#[derive(Clone, Debug)]
pub struct AttrMsg {
    pub mode: u32,
    pub size: u64,
    pub uid: u32,
    pub gid: u32,
    pub nlink: u32,
    pub rdev: u32,
    pub blksize: u32,
    pub blocks: u64,
    pub atime: f64,
    pub mtime: f64,
    pub ctime: f64,
}

fn ms_to_time(ms: f64) -> SystemTime {
    if !ms.is_finite() || ms <= 0.0 {
        return UNIX_EPOCH;
    }
    UNIX_EPOCH + Duration::from_millis(ms as u64)
}

impl AttrMsg {
    pub fn kind(&self) -> FileType {
        match self.mode & libc::S_IFMT {
            libc::S_IFDIR => FileType::Directory,
            libc::S_IFLNK => FileType::Symlink,
            libc::S_IFIFO => FileType::NamedPipe,
            libc::S_IFSOCK => FileType::Socket,
            libc::S_IFCHR => FileType::CharDevice,
            libc::S_IFBLK => FileType::BlockDevice,
            _ => FileType::RegularFile,
        }
    }

    pub fn to_file_attr(&self) -> FileAttr {
        FileAttr {
            size: self.size,
            blocks: self.blocks,
            atime: ms_to_time(self.atime),
            mtime: ms_to_time(self.mtime),
            ctime: ms_to_time(self.ctime),
            kind: self.kind(),
            perm: (self.mode & 0o7777) as u16,
            nlink: self.nlink,
            uid: self.uid,
            gid: self.gid,
            rdev: self.rdev,
            blksize: self.blksize,
        }
    }
}

#[derive(Clone, Debug)]
pub struct DirEntryMsg {
    pub name: String,
    pub kind: FileType,
    pub attr: Option<AttrMsg>,
}

impl DirEntryMsg {
    pub fn to_entry(&self, offset: i64) -> DirectoryEntry {
        DirectoryEntry {
            kind: self.kind,
            name: self.name.clone().into(),
            offset,
        }
    }

    pub fn to_entry_plus(&self, offset: i64, ttl: Duration) -> DirectoryEntryPlus {
        let attr = self
            .attr
            .clone()
            .unwrap_or_else(|| fallback_attr(self.kind));
        DirectoryEntryPlus {
            kind: self.kind,
            name: self.name.clone().into(),
            offset,
            attr: attr.to_file_attr(),
            entry_ttl: ttl,
            attr_ttl: ttl,
        }
    }
}

fn fallback_attr(kind: FileType) -> AttrMsg {
    let now = now_ms();
    AttrMsg {
        mode: kind.const_into_mode_t() | 0o755,
        size: 0,
        uid: unsafe { libc::getuid() },
        gid: unsafe { libc::getgid() },
        nlink: if kind == FileType::Directory { 2 } else { 1 },
        rdev: 0,
        blksize: 4096,
        blocks: 0,
        atime: now,
        mtime: now,
        ctime: now,
    }
}

#[derive(Clone, Debug)]
pub struct StatfsMsg {
    pub blocks: u64,
    pub bfree: u64,
    pub bavail: u64,
    pub files: u64,
    pub ffree: u64,
    pub bsize: u32,
    pub namelen: u32,
    pub frsize: u32,
}

impl Default for StatfsMsg {
    fn default() -> Self {
        Self {
            blocks: 0,
            bfree: 0,
            bavail: 0,
            files: 0,
            ffree: 0,
            bsize: 4096,
            namelen: 255,
            frsize: 4096,
        }
    }
}

pub fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn is_nullish<'a, C: Context<'a>>(cx: &mut C, value: &Handle<'a, JsValue>) -> bool {
    value.is_a::<JsNull, _>(cx) || value.is_a::<JsUndefined, _>(cx)
}

pub fn opt_number<'a, C: Context<'a>>(
    cx: &mut C,
    obj: Handle<'a, JsObject>,
    key: &str,
) -> NeonResult<Option<f64>> {
    let value: Handle<'a, JsValue> = obj.get(cx, key)?;
    if is_nullish(cx, &value) {
        return Ok(None);
    }
    let number = value.downcast_or_throw::<JsNumber, _>(cx)?;
    Ok(Some(number.value(cx)))
}

pub fn opt_string<'a, C: Context<'a>>(
    cx: &mut C,
    obj: Handle<'a, JsObject>,
    key: &str,
) -> NeonResult<Option<String>> {
    let value: Handle<'a, JsValue> = obj.get(cx, key)?;
    if is_nullish(cx, &value) {
        return Ok(None);
    }
    let string = value.downcast_or_throw::<JsString, _>(cx)?;
    Ok(Some(string.value(cx)))
}

fn uint(value: Option<f64>, fallback: u64) -> u64 {
    value
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v as u64)
        .unwrap_or(fallback)
}

fn uint32(value: Option<f64>, fallback: u32) -> u32 {
    uint(value, fallback as u64).min(u32::MAX as u64) as u32
}

pub fn attr_from_js<'a, C: Context<'a>>(
    cx: &mut C,
    obj: Handle<'a, JsObject>,
) -> NeonResult<AttrMsg> {
    let mode = uint32(opt_number(cx, obj, "mode")?, 0);
    let kind = match mode & libc::S_IFMT {
        libc::S_IFDIR => FileType::Directory,
        libc::S_IFLNK => FileType::Symlink,
        libc::S_IFIFO => FileType::NamedPipe,
        libc::S_IFSOCK => FileType::Socket,
        libc::S_IFCHR => FileType::CharDevice,
        libc::S_IFBLK => FileType::BlockDevice,
        libc::S_IFREG => FileType::RegularFile,
        _ => FileType::RegularFile,
    };
    let size = uint(opt_number(cx, obj, "size")?, 0);
    let default_nlink = if kind == FileType::Directory { 2 } else { 1 };
    let now = now_ms();
    Ok(AttrMsg {
        mode: if mode & libc::S_IFMT == 0 {
            kind.const_into_mode_t() | (mode & 0o7777)
        } else {
            mode
        },
        size,
        uid: uint32(opt_number(cx, obj, "uid")?, unsafe { libc::getuid() }),
        gid: uint32(opt_number(cx, obj, "gid")?, unsafe { libc::getgid() }),
        nlink: uint32(opt_number(cx, obj, "nlink")?, default_nlink),
        rdev: uint32(opt_number(cx, obj, "rdev")?, 0),
        blksize: uint32(opt_number(cx, obj, "blksize")?, 4096),
        blocks: uint(opt_number(cx, obj, "blocks")?, size.div_ceil(512)),
        atime: opt_number(cx, obj, "atime")?.unwrap_or(now),
        mtime: opt_number(cx, obj, "mtime")?.unwrap_or(now),
        ctime: opt_number(cx, obj, "ctime")?.unwrap_or(now),
    })
}

pub fn statfs_from_js<'a, C: Context<'a>>(
    cx: &mut C,
    obj: Handle<'a, JsObject>,
) -> NeonResult<StatfsMsg> {
    let default = StatfsMsg::default();
    Ok(StatfsMsg {
        blocks: uint(opt_number(cx, obj, "blocks")?, default.blocks),
        bfree: uint(opt_number(cx, obj, "bfree")?, default.bfree),
        bavail: uint(opt_number(cx, obj, "bavail")?, default.bavail),
        files: uint(opt_number(cx, obj, "files")?, default.files),
        ffree: uint(opt_number(cx, obj, "ffree")?, default.ffree),
        bsize: uint32(opt_number(cx, obj, "bsize")?, default.bsize),
        namelen: uint32(opt_number(cx, obj, "namelen")?, default.namelen),
        frsize: uint32(opt_number(cx, obj, "frsize")?, default.frsize),
    })
}

fn kind_from_name(name: &str) -> FileType {
    match name {
        "dir" | "directory" => FileType::Directory,
        "symlink" => FileType::Symlink,
        "fifo" | "pipe" => FileType::NamedPipe,
        "socket" => FileType::Socket,
        "char" | "character" => FileType::CharDevice,
        "block" => FileType::BlockDevice,
        _ => FileType::RegularFile,
    }
}

pub fn dir_entries_from_js<'a, C: Context<'a>>(
    cx: &mut C,
    array: Handle<'a, JsArray>,
) -> NeonResult<Vec<DirEntryMsg>> {
    let values = array.to_vec(cx)?;
    let mut entries = Vec::with_capacity(values.len());
    for value in values {
        let obj = value.downcast_or_throw::<JsObject, _>(cx)?;
        let name = opt_string(cx, obj, "name")?.unwrap_or_default();
        let kind = opt_string(cx, obj, "kind")?
            .map(|k| kind_from_name(&k))
            .unwrap_or(FileType::RegularFile);
        let attr_value: Handle<'a, JsValue> = obj.get(cx, "attr")?;
        let attr = if is_nullish(cx, &attr_value) {
            None
        } else {
            let attr_obj = attr_value.downcast_or_throw::<JsObject, _>(cx)?;
            Some(attr_from_js(cx, attr_obj)?)
        };
        entries.push(DirEntryMsg { name, kind, attr });
    }
    Ok(entries)
}
