use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use neon::event::Channel;
use neon::prelude::*;
use tokio::sync::oneshot;

use crate::attr::{AttrMsg, DirEntryMsg, StatfsMsg};

#[derive(Clone, Copy, Debug)]
pub struct Ctx {
    pub uid: u32,
    pub gid: u32,
    pub pid: u32,
}

#[derive(Clone, Debug, Default)]
pub struct SetAttrMsg {
    pub mode: Option<u32>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub size: Option<u64>,
    pub lock_owner: Option<u64>,
    pub atime: Option<f64>,
    pub mtime: Option<f64>,
    pub ctime: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct Req {
    pub id: u64,
    pub op: &'static str,
    pub ctx: Ctx,
    pub path: Option<String>,
    pub new_path: Option<String>,
    pub target: Option<String>,
    pub fh: Option<u64>,
    pub offset: u64,
    pub size: u32,
    pub length: u64,
    pub flags: u32,
    pub write_flags: u32,
    pub mode: u32,
    pub umask: u32,
    pub rdev: u32,
    pub mask: u32,
    pub data: Option<Vec<u8>>,
    pub setattr: Option<SetAttrMsg>,
}

impl Req {
    pub fn new(op: &'static str, ctx: Ctx) -> Self {
        Self {
            id: 0,
            op,
            ctx,
            path: None,
            new_path: None,
            target: None,
            fh: None,
            offset: 0,
            size: 0,
            length: 0,
            flags: 0,
            write_flags: 0,
            mode: 0,
            umask: 0,
            rdev: 0,
            mask: 0,
            data: None,
            setattr: None,
        }
    }

    fn to_js<'a, C: Context<'a>>(&self, cx: &mut C) -> NeonResult<Handle<'a, JsValue>> {
        let obj = cx.empty_object();

        let id = cx.number(self.id as f64);
        obj.set(cx, "id", id)?;
        let op = cx.string(self.op);
        obj.set(cx, "op", op)?;

        let ctx = cx.empty_object();
        let uid = cx.number(self.ctx.uid);
        ctx.set(cx, "uid", uid)?;
        let gid = cx.number(self.ctx.gid);
        ctx.set(cx, "gid", gid)?;
        let pid = cx.number(self.ctx.pid);
        ctx.set(cx, "pid", pid)?;
        obj.set(cx, "ctx", ctx)?;

        if let Some(path) = &self.path {
            let value = cx.string(path);
            obj.set(cx, "path", value)?;
        }
        if let Some(path) = &self.new_path {
            let value = cx.string(path);
            obj.set(cx, "newPath", value)?;
        }
        if let Some(target) = &self.target {
            let value = cx.string(target);
            obj.set(cx, "target", value)?;
        }
        if let Some(fh) = self.fh {
            let value = cx.number(fh as f64);
            obj.set(cx, "fh", value)?;
        }
        if self.offset != 0 {
            let value = cx.number(self.offset as f64);
            obj.set(cx, "offset", value)?;
        }
        if self.size != 0 {
            let value = cx.number(self.size as f64);
            obj.set(cx, "size", value)?;
        }
        if self.length != 0 {
            let value = cx.number(self.length as f64);
            obj.set(cx, "length", value)?;
        }
        if self.flags != 0 {
            let value = cx.number(self.flags as f64);
            obj.set(cx, "flags", value)?;
        }
        if self.write_flags != 0 {
            let value = cx.number(self.write_flags as f64);
            obj.set(cx, "writeFlags", value)?;
        }
        if self.mode != 0 {
            let value = cx.number(self.mode as f64);
            obj.set(cx, "mode", value)?;
        }
        if self.umask != 0 {
            let value = cx.number(self.umask as f64);
            obj.set(cx, "umask", value)?;
        }
        if self.rdev != 0 {
            let value = cx.number(self.rdev as f64);
            obj.set(cx, "rdev", value)?;
        }
        if self.mask != 0 {
            let value = cx.number(self.mask as f64);
            obj.set(cx, "mask", value)?;
        }
        if let Some(data) = &self.data {
            let value = JsBuffer::from_slice(cx, data)?;
            obj.set(cx, "data", value)?;
        }
        if let Some(setattr) = &self.setattr {
            let value = setattr_to_js(cx, setattr)?;
            obj.set(cx, "setattr", value)?;
        }

        Ok(obj.upcast())
    }
}

fn setattr_to_js<'a, C: Context<'a>>(
    cx: &mut C,
    setattr: &SetAttrMsg,
) -> NeonResult<Handle<'a, JsObject>> {
    let obj = cx.empty_object();
    if let Some(mode) = setattr.mode {
        let value = cx.number(mode as f64);
        obj.set(cx, "mode", value)?;
    }
    if let Some(uid) = setattr.uid {
        let value = cx.number(uid as f64);
        obj.set(cx, "uid", value)?;
    }
    if let Some(gid) = setattr.gid {
        let value = cx.number(gid as f64);
        obj.set(cx, "gid", value)?;
    }
    if let Some(size) = setattr.size {
        let value = cx.number(size as f64);
        obj.set(cx, "size", value)?;
    }
    if let Some(lock_owner) = setattr.lock_owner {
        let value = cx.number(lock_owner as f64);
        obj.set(cx, "lockOwner", value)?;
    }
    if let Some(atime) = setattr.atime {
        let value = cx.number(atime);
        obj.set(cx, "atime", value)?;
    }
    if let Some(mtime) = setattr.mtime {
        let value = cx.number(mtime);
        obj.set(cx, "mtime", value)?;
    }
    if let Some(ctime) = setattr.ctime {
        let value = cx.number(ctime);
        obj.set(cx, "ctime", value)?;
    }
    Ok(obj)
}

pub enum OpResult {
    Empty,
    Error(i32),
    Attr(AttrMsg),
    Data(Vec<u8>),
    Write(u32),
    Offset(u64),
    Open { fh: u64, flags: u32 },
    Created { attr: AttrMsg, fh: u64, flags: u32 },
    Statfs(StatfsMsg),
    Dir(Vec<DirEntryMsg>),
}

#[derive(Clone, Copy)]
enum PendingKind {
    Normal,
    Read { size: usize },
    Dir,
}

struct Pending {
    kind: PendingKind,
    tx: oneshot::Sender<OpResult>,
}

pub struct Bridge {
    channel: Channel,
    callback: Arc<Root<JsFunction>>,
    pending: Arc<Mutex<HashMap<u64, Pending>>>,
    next_id: AtomicU64,
    pub attr_ttl: Duration,
    pub entry_ttl: Duration,
    pub max_write: u32,
}

impl Bridge {
    pub fn new(
        channel: Channel,
        callback: Arc<Root<JsFunction>>,
        attr_ttl: Duration,
        entry_ttl: Duration,
        max_write: u32,
    ) -> Arc<Self> {
        Arc::new(Self {
            channel,
            callback,
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
            attr_ttl,
            entry_ttl,
            max_write,
        })
    }

    pub fn channel(&self) -> Channel {
        self.channel.clone()
    }

    fn pending_kind(req: &Req) -> PendingKind {
        match req.op {
            "read" => PendingKind::Read {
                size: req.size as usize,
            },
            "readdir" | "readdirplus" => PendingKind::Dir,
            _ => PendingKind::Normal,
        }
    }

    pub fn submit(self: &Arc<Self>, mut req: Req) -> oneshot::Receiver<OpResult> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        req.id = id;

        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(
            id,
            Pending {
                kind: Self::pending_kind(&req),
                tx,
            },
        );

        let channel = self.channel.clone();
        let callback = self.callback.clone();
        let pending = self.pending.clone();
        let send = channel.try_send(move |mut cx| {
            let result = (|| -> NeonResult<()> {
                let arg = req.to_js(&mut cx)?;
                let callback = callback.to_inner(&mut cx);
                let this = cx.undefined();
                callback.exec(&mut cx, this, vec![arg])
            })();
            if result.is_err() {
                if let Some(entry) = pending.lock().unwrap().remove(&id) {
                    let _ = entry.tx.send(OpResult::Error(libc::EIO));
                }
            }
            result
        });

        if send.is_err() {
            if let Some(entry) = self.pending.lock().unwrap().remove(&id) {
                let _ = entry.tx.send(OpResult::Error(libc::EIO));
            }
        }

        rx
    }

    pub fn reply(&self, id: u64, result: OpResult) {
        let Some(pending) = self.pending.lock().unwrap().remove(&id) else {
            return;
        };
        let result = match (pending.kind, result) {
            (PendingKind::Read { size }, OpResult::Data(mut data)) => {
                data.truncate(size);
                OpResult::Data(data)
            }
            (_, result) => result,
        };
        let _ = pending.tx.send(result);
    }

    pub fn fail_all(&self) {
        let mut pending = self.pending.lock().unwrap();
        for (_, entry) in pending.drain() {
            let _ = entry.tx.send(OpResult::Error(libc::EIO));
        }
    }
}

pub async fn wait(rx: oneshot::Receiver<OpResult>) -> OpResult {
    rx.await.unwrap_or(OpResult::Error(libc::EIO))
}
