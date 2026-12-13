use std::ffi::OsStr;
use std::num::NonZeroU32;

use bytes::Bytes;
use fuse3::path::prelude::*;
use fuse3::path::reply::{DirectoryEntry, DirectoryEntryPlus, ReplyDirectory, ReplyDirectoryPlus};
use fuse3::{Errno, Result as FuseResult, SetAttr, Timestamp};
use futures_util::stream;

use crate::attr::{AttrMsg, DirEntryMsg, StatfsMsg};
use crate::bridge::{wait, Bridge, Ctx, OpResult, Req, SetAttrMsg};

pub struct VirtualFs {
    bridge: std::sync::Arc<Bridge>,
}

fn ctx(req: &Request) -> Ctx {
    Ctx {
        uid: req.uid,
        gid: req.gid,
        pid: req.pid,
    }
}

fn path_string(path: &OsStr) -> String {
    path.to_string_lossy().into_owned()
}

fn join(parent: &OsStr, name: &OsStr) -> String {
    let parent = parent.to_string_lossy();
    let name = name.to_string_lossy();
    if parent == "/" {
        format!("/{name}")
    } else {
        format!("{parent}/{name}")
    }
}

fn timestamp_ms(time: Timestamp) -> f64 {
    time.sec as f64 * 1000.0 + time.nsec as f64 / 1_000_000.0
}

fn unexpected() -> Errno {
    Errno::from(libc::EIO)
}

fn expect_empty(result: OpResult) -> FuseResult<()> {
    match result {
        OpResult::Empty => Ok(()),
        OpResult::Error(errno) => Err(Errno::from(errno)),
        _ => Err(unexpected()),
    }
}

fn expect_attr(result: OpResult) -> FuseResult<AttrMsg> {
    match result {
        OpResult::Attr(attr) => Ok(attr),
        OpResult::Error(errno) => Err(Errno::from(errno)),
        _ => Err(unexpected()),
    }
}

fn expect_data(result: OpResult) -> FuseResult<Vec<u8>> {
    match result {
        OpResult::Data(data) => Ok(data),
        OpResult::Error(errno) => Err(Errno::from(errno)),
        _ => Err(unexpected()),
    }
}

fn expect_write(result: OpResult) -> FuseResult<u32> {
    match result {
        OpResult::Write(size) => Ok(size),
        OpResult::Error(errno) => Err(Errno::from(errno)),
        _ => Err(unexpected()),
    }
}

fn expect_open(result: OpResult) -> FuseResult<(u64, u32)> {
    match result {
        OpResult::Open { fh, flags } => Ok((fh, flags)),
        OpResult::Error(errno) => Err(Errno::from(errno)),
        _ => Err(unexpected()),
    }
}

fn expect_statfs(result: OpResult) -> FuseResult<StatfsMsg> {
    match result {
        OpResult::Statfs(statfs) => Ok(statfs),
        OpResult::Error(errno) => Err(Errno::from(errno)),
        _ => Err(unexpected()),
    }
}

fn expect_dir(result: OpResult) -> FuseResult<Vec<DirEntryMsg>> {
    match result {
        OpResult::Dir(entries) => Ok(entries),
        OpResult::Error(errno) => Err(Errno::from(errno)),
        _ => Err(unexpected()),
    }
}

impl VirtualFs {
    pub fn new(bridge: std::sync::Arc<Bridge>) -> Self {
        Self { bridge }
    }

    async fn call(&self, req: Req) -> OpResult {
        let rx = self.bridge.submit(req);
        wait(rx).await
    }
}

impl PathFilesystem for VirtualFs {
    async fn init(&self, _req: Request) -> FuseResult<ReplyInit> {
        let max_write =
            NonZeroU32::new(self.bridge.max_write).unwrap_or(NonZeroU32::new(128 * 1024).unwrap());
        Ok(ReplyInit::new(max_write))
    }

    async fn destroy(&self, _req: Request) {}

    async fn lookup(&self, req: Request, parent: &OsStr, name: &OsStr) -> FuseResult<ReplyEntry> {
        let mut msg = Req::new("lookup", ctx(&req));
        msg.path = Some(join(parent, name));
        let attr = expect_attr(self.call(msg).await)?;
        Ok(ReplyEntry {
            ttl: self.bridge.entry_ttl,
            attr: attr.to_file_attr(),
        })
    }

    async fn getattr(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: Option<u64>,
        flags: u32,
    ) -> FuseResult<ReplyAttr> {
        let mut msg = Req::new("getattr", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = fh;
        msg.flags = flags;
        let attr = expect_attr(self.call(msg).await)?;
        Ok(ReplyAttr {
            ttl: self.bridge.attr_ttl,
            attr: attr.to_file_attr(),
        })
    }

    async fn setattr(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: Option<u64>,
        set_attr: SetAttr,
    ) -> FuseResult<ReplyAttr> {
        let mut msg = Req::new("setattr", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = fh;
        msg.setattr = Some(SetAttrMsg {
            mode: set_attr.mode.map(|mode| mode as u32),
            uid: set_attr.uid,
            gid: set_attr.gid,
            size: set_attr.size,
            lock_owner: set_attr.lock_owner,
            atime: set_attr.atime.map(timestamp_ms),
            mtime: set_attr.mtime.map(timestamp_ms),
            ctime: set_attr.ctime.map(timestamp_ms),
        });
        let attr = expect_attr(self.call(msg).await)?;
        Ok(ReplyAttr {
            ttl: self.bridge.attr_ttl,
            attr: attr.to_file_attr(),
        })
    }

    async fn readlink(&self, req: Request, path: &OsStr) -> FuseResult<ReplyData> {
        let mut msg = Req::new("readlink", ctx(&req));
        msg.path = Some(path_string(path));
        let data = expect_data(self.call(msg).await)?;
        Ok(ReplyData {
            data: Bytes::from(data),
        })
    }

    async fn symlink(
        &self,
        req: Request,
        parent: &OsStr,
        name: &OsStr,
        link_path: &OsStr,
    ) -> FuseResult<ReplyEntry> {
        let mut msg = Req::new("symlink", ctx(&req));
        msg.path = Some(join(parent, name));
        msg.target = Some(path_string(link_path));
        let attr = expect_attr(self.call(msg).await)?;
        Ok(ReplyEntry {
            ttl: self.bridge.entry_ttl,
            attr: attr.to_file_attr(),
        })
    }

    async fn mknod(
        &self,
        req: Request,
        parent: &OsStr,
        name: &OsStr,
        mode: u32,
        rdev: u32,
    ) -> FuseResult<ReplyEntry> {
        let mut msg = Req::new("mknod", ctx(&req));
        msg.path = Some(join(parent, name));
        msg.mode = mode;
        msg.rdev = rdev;
        let attr = expect_attr(self.call(msg).await)?;
        Ok(ReplyEntry {
            ttl: self.bridge.entry_ttl,
            attr: attr.to_file_attr(),
        })
    }

    async fn mkdir(
        &self,
        req: Request,
        parent: &OsStr,
        name: &OsStr,
        mode: u32,
        umask: u32,
    ) -> FuseResult<ReplyEntry> {
        let mut msg = Req::new("mkdir", ctx(&req));
        msg.path = Some(join(parent, name));
        msg.mode = mode;
        msg.umask = umask;
        let attr = expect_attr(self.call(msg).await)?;
        Ok(ReplyEntry {
            ttl: self.bridge.entry_ttl,
            attr: attr.to_file_attr(),
        })
    }

    async fn unlink(&self, req: Request, parent: &OsStr, name: &OsStr) -> FuseResult<()> {
        let mut msg = Req::new("unlink", ctx(&req));
        msg.path = Some(join(parent, name));
        expect_empty(self.call(msg).await)
    }

    async fn rmdir(&self, req: Request, parent: &OsStr, name: &OsStr) -> FuseResult<()> {
        let mut msg = Req::new("rmdir", ctx(&req));
        msg.path = Some(join(parent, name));
        expect_empty(self.call(msg).await)
    }

    async fn rename(
        &self,
        req: Request,
        origin_parent: &OsStr,
        origin_name: &OsStr,
        parent: &OsStr,
        name: &OsStr,
    ) -> FuseResult<()> {
        let mut msg = Req::new("rename", ctx(&req));
        msg.path = Some(join(origin_parent, origin_name));
        msg.new_path = Some(join(parent, name));
        expect_empty(self.call(msg).await)
    }

    async fn rename2(
        &self,
        req: Request,
        origin_parent: &OsStr,
        origin_name: &OsStr,
        parent: &OsStr,
        name: &OsStr,
        flags: u32,
    ) -> FuseResult<()> {
        let mut msg = Req::new("rename", ctx(&req));
        msg.path = Some(join(origin_parent, origin_name));
        msg.new_path = Some(join(parent, name));
        msg.flags = flags;
        expect_empty(self.call(msg).await)
    }

    async fn link(
        &self,
        req: Request,
        path: &OsStr,
        new_parent: &OsStr,
        new_name: &OsStr,
    ) -> FuseResult<ReplyEntry> {
        let mut msg = Req::new("link", ctx(&req));
        msg.path = Some(path_string(path));
        msg.new_path = Some(join(new_parent, new_name));
        let attr = expect_attr(self.call(msg).await)?;
        Ok(ReplyEntry {
            ttl: self.bridge.entry_ttl,
            attr: attr.to_file_attr(),
        })
    }

    async fn open(&self, req: Request, path: &OsStr, flags: u32) -> FuseResult<ReplyOpen> {
        let mut msg = Req::new("open", ctx(&req));
        msg.path = Some(path_string(path));
        msg.flags = flags;
        let (fh, flags) = expect_open(self.call(msg).await)?;
        Ok(ReplyOpen { fh, flags })
    }

    async fn read(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: u64,
        offset: u64,
        size: u32,
    ) -> FuseResult<ReplyData> {
        let mut msg = Req::new("read", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = Some(fh);
        msg.offset = offset;
        msg.size = size;
        let data = expect_data(self.call(msg).await)?;
        Ok(ReplyData {
            data: Bytes::from(data),
        })
    }

    async fn write(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: u64,
        offset: u64,
        data: &[u8],
        write_flags: u32,
        flags: u32,
    ) -> FuseResult<ReplyWrite> {
        let mut msg = Req::new("write", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = Some(fh);
        msg.offset = offset;
        msg.size = data.len() as u32;
        msg.write_flags = write_flags;
        msg.flags = flags;
        msg.data = Some(data.to_vec());
        let written = expect_write(self.call(msg).await)?;
        Ok(ReplyWrite { written })
    }

    async fn statfs(&self, req: Request, path: &OsStr) -> FuseResult<ReplyStatFs> {
        let mut msg = Req::new("statfs", ctx(&req));
        msg.path = Some(path_string(path));
        let statfs = expect_statfs(self.call(msg).await)?;
        Ok(ReplyStatFs {
            blocks: statfs.blocks,
            bfree: statfs.bfree,
            bavail: statfs.bavail,
            files: statfs.files,
            ffree: statfs.ffree,
            bsize: statfs.bsize,
            namelen: statfs.namelen,
            frsize: statfs.frsize,
        })
    }

    async fn release(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: u64,
        flags: u32,
        lock_owner: u64,
        flush: bool,
    ) -> FuseResult<()> {
        let mut msg = Req::new("release", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = Some(fh);
        msg.flags = flags;
        msg.offset = lock_owner;
        msg.write_flags = if flush { 1 } else { 0 };
        expect_empty(self.call(msg).await)
    }

    async fn fsync(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: u64,
        datasync: bool,
    ) -> FuseResult<()> {
        let mut msg = Req::new("fsync", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = Some(fh);
        msg.write_flags = if datasync { 1 } else { 0 };
        expect_empty(self.call(msg).await)
    }

    async fn flush(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: u64,
        lock_owner: u64,
    ) -> FuseResult<()> {
        let mut msg = Req::new("flush", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = Some(fh);
        msg.offset = lock_owner;
        expect_empty(self.call(msg).await)
    }

    async fn opendir(&self, req: Request, path: &OsStr, flags: u32) -> FuseResult<ReplyOpen> {
        let mut msg = Req::new("opendir", ctx(&req));
        msg.path = Some(path_string(path));
        msg.flags = flags;
        let (fh, flags) = expect_open(self.call(msg).await)?;
        Ok(ReplyOpen { fh, flags })
    }

    async fn readdir<'a>(
        &'a self,
        req: Request,
        path: &'a OsStr,
        fh: u64,
        offset: i64,
    ) -> FuseResult<
        ReplyDirectory<impl stream::Stream<Item = FuseResult<DirectoryEntry>> + Send + 'a>,
    > {
        let mut msg = Req::new("readdir", ctx(&req));
        msg.path = Some(path_string(path));
        msg.fh = Some(fh);
        msg.offset = offset.max(0) as u64;
        let entries = expect_dir(self.call(msg).await)?;
        let start = offset.max(0) as usize;
        let list: Vec<FuseResult<DirectoryEntry>> = entries
            .iter()
            .skip(start)
            .enumerate()
            .map(|(index, entry)| Ok(entry.to_entry((start + index + 1) as i64)))
            .collect();
        Ok(ReplyDirectory {
            entries: stream::iter(list),
        })
    }

    async fn readdirplus<'a>(
        &'a self,
        req: Request,
        path: &'a OsStr,
        fh: u64,
        offset: u64,
        _lock_owner: u64,
    ) -> FuseResult<
        ReplyDirectoryPlus<impl stream::Stream<Item = FuseResult<DirectoryEntryPlus>> + Send + 'a>,
    > {
        let mut msg = Req::new("readdirplus", ctx(&req));
        msg.path = Some(path_string(path));
        msg.fh = Some(fh);
        msg.offset = offset;
        let entries = expect_dir(self.call(msg).await)?;
        let start = offset as usize;
        let ttl = self.bridge.entry_ttl;
        let list: Vec<FuseResult<DirectoryEntryPlus>> = entries
            .iter()
            .skip(start)
            .enumerate()
            .map(|(index, entry)| Ok(entry.to_entry_plus((start + index + 1) as i64, ttl)))
            .collect();
        Ok(ReplyDirectoryPlus {
            entries: stream::iter(list),
        })
    }

    async fn releasedir(&self, req: Request, path: &OsStr, fh: u64, flags: u32) -> FuseResult<()> {
        let mut msg = Req::new("releasedir", ctx(&req));
        msg.path = Some(path_string(path));
        msg.fh = Some(fh);
        msg.flags = flags;
        expect_empty(self.call(msg).await)
    }

    async fn fsyncdir(
        &self,
        req: Request,
        path: &OsStr,
        fh: u64,
        datasync: bool,
    ) -> FuseResult<()> {
        let mut msg = Req::new("fsyncdir", ctx(&req));
        msg.path = Some(path_string(path));
        msg.fh = Some(fh);
        msg.write_flags = if datasync { 1 } else { 0 };
        expect_empty(self.call(msg).await)
    }

    async fn access(&self, req: Request, path: &OsStr, mask: u32) -> FuseResult<()> {
        let mut msg = Req::new("access", ctx(&req));
        msg.path = Some(path_string(path));
        msg.mask = mask;
        expect_empty(self.call(msg).await)
    }

    async fn create(
        &self,
        req: Request,
        parent: &OsStr,
        name: &OsStr,
        mode: u32,
        flags: u32,
    ) -> FuseResult<ReplyCreated> {
        let mut msg = Req::new("create", ctx(&req));
        msg.path = Some(join(parent, name));
        msg.mode = mode;
        msg.flags = flags;
        match self.call(msg).await {
            OpResult::Created { attr, fh, flags } => Ok(ReplyCreated {
                ttl: self.bridge.entry_ttl,
                attr: attr.to_file_attr(),
                generation: 0,
                fh,
                flags,
            }),
            OpResult::Error(errno) => Err(Errno::from(errno)),
            _ => Err(unexpected()),
        }
    }

    async fn fallocate(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: u64,
        offset: u64,
        length: u64,
        mode: u32,
    ) -> FuseResult<()> {
        let mut msg = Req::new("fallocate", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = Some(fh);
        msg.mode = mode;
        msg.offset = offset;
        msg.length = length;
        expect_empty(self.call(msg).await)
    }

    async fn lseek(
        &self,
        req: Request,
        path: Option<&OsStr>,
        fh: u64,
        offset: u64,
        whence: u32,
    ) -> FuseResult<ReplyLSeek> {
        let mut msg = Req::new("lseek", ctx(&req));
        msg.path = path.map(path_string);
        msg.fh = Some(fh);
        msg.offset = offset;
        msg.mode = whence;
        match self.call(msg).await {
            OpResult::Offset(offset) => Ok(ReplyLSeek { offset }),
            OpResult::Error(errno) => Err(Errno::from(errno)),
            _ => Err(unexpected()),
        }
    }
}
