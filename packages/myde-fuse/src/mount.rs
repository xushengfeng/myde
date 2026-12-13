use std::collections::HashMap;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use fuse3::MountOptions;
use neon::event::Channel;
use neon::prelude::*;
use neon::types::buffer::TypedArray;

use crate::attr::{attr_from_js, dir_entries_from_js, opt_number, opt_string, statfs_from_js};
use crate::bridge::{Bridge, OpResult};
use crate::filesystem::VirtualFs;

static MOUNTS: LazyLock<Mutex<HashMap<u64, MountEntry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_MOUNT_ID: AtomicU64 = AtomicU64::new(1);

struct MountEntry {
    bridge: Arc<Bridge>,
    mountpoint: String,
}

struct MountConfig {
    fs_name: Option<String>,
    allow_other: bool,
    allow_root: bool,
    default_permissions: bool,
    read_only: bool,
    uid: Option<u32>,
    gid: Option<u32>,
    custom_options: Option<String>,
    auto_unmount: bool,
    max_write: u32,
    attr_ttl_ms: f64,
    entry_ttl_ms: f64,
}

impl MountConfig {
    fn parse<'a, C: Context<'a>>(cx: &mut C, obj: Handle<'a, JsObject>) -> NeonResult<Self> {
        let allow_other = opt_bool(cx, obj, "allowOther")?.unwrap_or(false);
        let allow_root = opt_bool(cx, obj, "allowRoot")?.unwrap_or(false);
        let default_permissions = opt_bool(cx, obj, "defaultPermissions")?.unwrap_or(false);
        let read_only = opt_bool(cx, obj, "readOnly")?.unwrap_or(false);
        let auto_unmount = opt_bool(cx, obj, "autoUnmount")?.unwrap_or(false);
        let uid = opt_number(cx, obj, "uid")?.map(|v| v.max(0.0) as u32);
        let gid = opt_number(cx, obj, "gid")?.map(|v| v.max(0.0) as u32);
        let max_write = opt_number(cx, obj, "maxWrite")?
            .map(|v| v.clamp(4096.0, 1024.0 * 1024.0) as u32)
            .unwrap_or(128 * 1024);
        let attr_ttl_ms = opt_number(cx, obj, "attrTimeoutMs")?
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(1000.0);
        let entry_ttl_ms = opt_number(cx, obj, "entryTimeoutMs")?
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(1000.0);
        Ok(Self {
            fs_name: opt_string(cx, obj, "fsName")?,
            allow_other,
            allow_root,
            default_permissions,
            read_only,
            uid,
            gid,
            custom_options: opt_string(cx, obj, "customOptions")?,
            auto_unmount,
            max_write,
            attr_ttl_ms,
            entry_ttl_ms,
        })
    }

    fn options(&self) -> MountOptions {
        let mut options = MountOptions::default();
        if let Some(name) = &self.fs_name {
            options.fs_name(name);
        }
        if let Some(uid) = self.uid {
            options.uid(uid);
        }
        if let Some(gid) = self.gid {
            options.gid(gid);
        }
        let custom_options = match (&self.custom_options, self.auto_unmount) {
            (Some(custom), true) => Some(format!("{custom},auto_unmount")),
            (Some(custom), false) => Some(custom.clone()),
            (None, true) => Some("auto_unmount".to_string()),
            (None, false) => None,
        };
        if let Some(custom) = custom_options {
            options.custom_options(custom);
        }
        options
            .allow_other(self.allow_other)
            .allow_root(self.allow_root)
            .default_permissions(self.default_permissions)
            .read_only(self.read_only);
        options
    }
}

fn opt_bool<'a, C: Context<'a>>(
    cx: &mut C,
    obj: Handle<'a, JsObject>,
    key: &str,
) -> NeonResult<Option<bool>> {
    let value: Handle<'a, JsValue> = obj.get(cx, key)?;
    if value.is_a::<JsUndefined, _>(cx) || value.is_a::<JsNull, _>(cx) {
        return Ok(None);
    }
    let boolean = value.downcast_or_throw::<JsBoolean, _>(cx)?;
    Ok(Some(boolean.value(cx)))
}

fn bridge_for(mount_id: u64) -> Option<Arc<Bridge>> {
    MOUNTS
        .lock()
        .unwrap()
        .get(&mount_id)
        .map(|entry| entry.bridge.clone())
}

fn notify(channel: &Channel, callback: Root<JsFunction>, error: Option<String>) {
    let _ = channel.try_send(move |mut cx| {
        let callback = callback.into_inner(&mut cx);
        let arg: Handle<JsValue> = match error {
            Some(error) => cx.string(error).upcast(),
            None => cx.null().upcast(),
        };
        let this = cx.undefined();
        callback.exec(&mut cx, this, vec![arg])
    });
}

fn run_session(
    mount_id: u64,
    mountpoint: String,
    config: MountConfig,
    bridge: Arc<Bridge>,
    on_ready: Root<JsFunction>,
    on_exit: Root<JsFunction>,
) {
    let channel = bridge.channel();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();

    let outcome = match runtime {
        Ok(runtime) => runtime.block_on(async {
            let fs = VirtualFs::new(bridge.clone());
            let session = fuse3::path::Session::new(config.options());
            match session.mount_with_unprivileged(fs, &mountpoint).await {
                Ok(handle) => {
                    notify(&channel, on_ready, None);
                    match handle.await {
                        Ok(()) => Ok(()),
                        Err(error) => Err(error.to_string()),
                    }
                }
                Err(error) => {
                    let message = error.to_string();
                    notify(&channel, on_ready, Some(message.clone()));
                    Err(message)
                }
            }
        }),
        Err(error) => {
            let message = format!("建立 tokio 运行时失败: {error}");
            notify(&channel, on_ready, Some(message.clone()));
            Err(message)
        }
    };

    bridge.fail_all();
    MOUNTS.lock().unwrap().remove(&mount_id);
    notify(&channel, on_exit, outcome.err());
}

pub fn mount(mut cx: FunctionContext) -> JsResult<JsNumber> {
    let mountpoint = cx.argument::<JsString>(0)?.value(&mut cx);
    let options = cx.argument::<JsObject>(1)?;
    let callbacks = cx.argument::<JsObject>(2)?;

    let on_request = callbacks
        .get::<JsFunction, _, _>(&mut cx, "onRequest")?
        .root(&mut cx);
    let on_ready = callbacks
        .get::<JsFunction, _, _>(&mut cx, "onReady")?
        .root(&mut cx);
    let on_exit = callbacks
        .get::<JsFunction, _, _>(&mut cx, "onExit")?
        .root(&mut cx);

    let config = MountConfig::parse(&mut cx, options)?;
    let max_write = config.max_write;
    let bridge = Bridge::new(
        cx.channel(),
        Arc::new(on_request),
        Duration::from_millis(config.attr_ttl_ms as u64),
        Duration::from_millis(config.entry_ttl_ms as u64),
        max_write,
    );
    let mount_id = NEXT_MOUNT_ID.fetch_add(1, Ordering::SeqCst);

    MOUNTS.lock().unwrap().insert(
        mount_id,
        MountEntry {
            bridge: bridge.clone(),
            mountpoint: mountpoint.clone(),
        },
    );

    let spawn = std::thread::Builder::new()
        .name(format!("myde-fuse-{mount_id}"))
        .spawn(move || run_session(mount_id, mountpoint, config, bridge, on_ready, on_exit));

    if let Err(error) = spawn {
        MOUNTS.lock().unwrap().remove(&mount_id);
        return cx.throw_error(format!("启动 FUSE 线程失败: {error}"));
    }

    Ok(cx.number(mount_id as f64))
}

pub fn unmount(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    let mount_id = cx.argument::<JsNumber>(0)?.value(&mut cx) as u64;
    let force = cx
        .argument::<JsBoolean>(1)
        .map(|value| value.value(&mut cx))
        .unwrap_or(false);
    let mountpoint = MOUNTS
        .lock()
        .unwrap()
        .get(&mount_id)
        .map(|entry| entry.mountpoint.clone());

    if let Some(mountpoint) = mountpoint {
        std::thread::spawn(move || {
            let mut command = Command::new("fusermount3");
            if force {
                command.arg("-uz");
            } else {
                command.arg("-u");
            }
            let status = command.arg(&mountpoint).status();
            let success = status.map(|status| status.success()).unwrap_or(false);
            if !success && !force {
                let _ = Command::new("fusermount3")
                    .arg("-uz")
                    .arg(&mountpoint)
                    .status();
            }
        });
    }

    Ok(cx.undefined())
}

fn mount_and_request<'a>(cx: &mut FunctionContext<'a>) -> NeonResult<(Arc<Bridge>, u64)> {
    let mount_id = cx.argument::<JsNumber>(0)?.value(cx) as u64;
    let request_id = cx.argument::<JsNumber>(1)?.value(cx) as u64;
    let bridge = bridge_for(mount_id);
    match bridge {
        Some(bridge) => Ok((bridge, request_id)),
        None => cx.throw_error("FUSE mount 已结束"),
    }
}

pub fn respond_empty(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        bridge.reply(id, OpResult::Empty);
    }
    Ok(cx.undefined())
}

pub fn respond_error(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let errno = cx
            .argument::<JsNumber>(2)
            .map(|value| value.value(&mut cx) as i32)
            .unwrap_or(libc::EIO);
        bridge.reply(id, OpResult::Error(errno));
    }
    Ok(cx.undefined())
}

pub fn respond_attr(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let obj = cx.argument::<JsObject>(2)?;
        let attr = attr_from_js(&mut cx, obj)?;
        bridge.reply(id, OpResult::Attr(attr));
    }
    Ok(cx.undefined())
}

pub fn respond_data(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let buffer = cx.argument::<JsBuffer>(2)?;
        let data = buffer.as_slice(&cx).to_vec();
        bridge.reply(id, OpResult::Data(data));
    }
    Ok(cx.undefined())
}

pub fn respond_write(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let written = cx
            .argument::<JsNumber>(2)
            .map(|value| value.value(&mut cx))
            .unwrap_or(0.0);
        bridge.reply(id, OpResult::Write(written.max(0.0) as u32));
    }
    Ok(cx.undefined())
}

pub fn respond_open(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let fh = cx
            .argument::<JsNumber>(2)
            .map(|value| value.value(&mut cx) as u64)
            .unwrap_or(0);
        let flags = cx
            .argument::<JsNumber>(3)
            .map(|value| value.value(&mut cx) as u32)
            .unwrap_or(0);
        bridge.reply(id, OpResult::Open { fh, flags });
    }
    Ok(cx.undefined())
}

pub fn respond_create(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let obj = cx.argument::<JsObject>(2)?;
        let attr = attr_from_js(&mut cx, obj)?;
        let fh = cx
            .argument::<JsNumber>(3)
            .map(|value| value.value(&mut cx) as u64)
            .unwrap_or(0);
        let flags = cx
            .argument::<JsNumber>(4)
            .map(|value| value.value(&mut cx) as u32)
            .unwrap_or(0);
        bridge.reply(id, OpResult::Created { attr, fh, flags });
    }
    Ok(cx.undefined())
}

pub fn respond_statfs(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let obj = cx.argument::<JsObject>(2)?;
        let statfs = statfs_from_js(&mut cx, obj)?;
        bridge.reply(id, OpResult::Statfs(statfs));
    }
    Ok(cx.undefined())
}

pub fn respond_dir(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let array = cx.argument::<JsArray>(2)?;
        let entries = dir_entries_from_js(&mut cx, array)?;
        bridge.reply(id, OpResult::Dir(entries));
    }
    Ok(cx.undefined())
}

pub fn respond_offset(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    if let Ok((bridge, id)) = mount_and_request(&mut cx) {
        let offset = cx
            .argument::<JsNumber>(2)
            .map(|value| value.value(&mut cx))
            .unwrap_or(0.0);
        bridge.reply(id, OpResult::Offset(offset.max(0.0) as u64));
    }
    Ok(cx.undefined())
}
