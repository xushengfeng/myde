//! PipeWire video source nodes for MyDE screen casting.
//!
//! The native API is intentionally small and procedural: the TypeScript wrapper owns the
//! user-facing `ScreenCastProducer` class and this module owns one background PipeWire
//! thread per producer. Frames are pushed from JS into a shared slot and copied into
//! memfd-backed PipeWire buffers by the stream's `process` callback.

use neon::object::Object as NeonObject;
use neon::prelude::*;
use neon::types::buffer::TypedArray;
use pipewire as pw;
use pw::spa;
use pw::spa::pod::serialize::PodSerializer;
use pw::spa::pod::{ChoiceValue, Object, Property, Value};
use pw::spa::sys as spa_sys;
use pw::spa::utils::{Choice, ChoiceEnum, ChoiceFlags, Fraction, Id, Rectangle, SpaTypes};
use std::collections::HashMap;
use std::ffi::{c_void, CString};
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, LazyLock, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const SPA_ID_INVALID: u32 = 0xffff_ffff;
const DEFAULT_MAX_FPS: u32 = 30;
const CREATE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PixelFormat {
    Rgba,
    Bgra,
}

impl PixelFormat {
    fn parse(value: &str) -> Option<Self> {
        match value.to_ascii_lowercase().as_str() {
            "rgba" => Some(Self::Rgba),
            "bgra" => Some(Self::Bgra),
            _ => None,
        }
    }

    fn video_format(self) -> spa::param::video::VideoFormat {
        match self {
            Self::Rgba => spa::param::video::VideoFormat::RGBA,
            Self::Bgra => spa::param::video::VideoFormat::BGRA,
        }
    }
}

#[derive(Clone, Debug)]
struct StreamOptions {
    width: u32,
    height: u32,
    format: PixelFormat,
    max_fps: u32,
    name: String,
}

struct FrameSlot {
    frame: Option<Arc<Vec<u8>>>,
    stride: usize,
    seq: u64,
}

struct StreamShared {
    id: u32,
    trigger: pw::channel::Sender<Command>,
    slot: Mutex<FrameSlot>,
    node: Mutex<Option<u32>>,
    node_cv: Condvar,
    serial: AtomicU64,
    active: AtomicBool,
    width: u32,
    height: u32,
}

impl StreamShared {
    fn new(opts: &StreamOptions, id: u32, trigger: pw::channel::Sender<Command>) -> Self {
        let stride = opts.width as usize * 4;
        let len = stride * opts.height as usize;
        Self {
            id,
            trigger,
            slot: Mutex::new(FrameSlot {
                // Consumers expect a valid frame as soon as they link; start with black.
                frame: Some(Arc::new(vec![0u8; len])),
                stride,
                seq: 0,
            }),
            node: Mutex::new(None),
            node_cv: Condvar::new(),
            serial: AtomicU64::new(0),
            active: AtomicBool::new(false),
            width: opts.width,
            height: opts.height,
        }
    }

    fn set_node(&self, node_id: u32, serial: u64) {
        let mut guard = self.node.lock().unwrap();
        if guard.is_none() && node_id != SPA_ID_INVALID {
            *guard = Some(node_id);
            self.serial.store(serial, Ordering::Relaxed);
            self.node_cv.notify_all();
        }
    }

    fn push(&self, data: &[u8], stride: usize) -> bool {
        let stride = if stride == 0 {
            self.width as usize * 4
        } else {
            stride
        };
        let needed = stride.saturating_mul(self.height as usize);
        if stride < self.width as usize * 4 || data.len() < needed {
            return false;
        }
        let mut slot = self.slot.lock().unwrap();
        slot.frame = Some(Arc::new(data[..needed].to_vec()));
        slot.stride = stride;
        slot.seq = slot.seq.wrapping_add(1);
        drop(slot);
        if self.active.load(Ordering::Relaxed) {
            let _ = self.trigger.send(Command::Trigger { id: self.id });
        }
        true
    }

    fn wait_node(&self, timeout: Duration) -> Result<(u32, u64), String> {
        let deadline = Instant::now() + timeout;
        let mut guard = self.node.lock().unwrap();
        while guard.is_none() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("PipeWire 视频节点创建超时".to_string());
            }
            let (next, result) = self.node_cv.wait_timeout(guard, remaining).unwrap();
            guard = next;
            if result.timed_out() && guard.is_none() {
                return Err("PipeWire 视频节点创建超时".to_string());
            }
        }
        Ok((guard.unwrap(), self.serial.load(Ordering::Relaxed)))
    }
}

/// One memfd-backed buffer handed to PipeWire.
struct MemFdBuffer {
    fd: i32,
    ptr: *mut u8,
    len: usize,
}

impl MemFdBuffer {
    fn new(len: usize) -> Result<Self, String> {
        if len == 0 {
            return Err("视频缓冲区大小为 0".to_string());
        }
        let name = CString::new("myde-screencast").unwrap();
        let fd = unsafe { libc::memfd_create(name.as_ptr(), libc::MFD_CLOEXEC) };
        if fd < 0 {
            return Err(format!(
                "memfd_create 失败: {}",
                std::io::Error::last_os_error()
            ));
        }
        if unsafe { libc::ftruncate(fd, len as libc::off_t) } != 0 {
            let error = std::io::Error::last_os_error();
            unsafe { libc::close(fd) };
            return Err(format!("ftruncate 失败: {error}"));
        }
        let ptr = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                len,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_SHARED,
                fd,
                0,
            )
        };
        if ptr == libc::MAP_FAILED {
            let error = std::io::Error::last_os_error();
            unsafe { libc::close(fd) };
            return Err(format!("mmap 失败: {error}"));
        }
        Ok(Self {
            fd,
            ptr: ptr.cast::<u8>(),
            len,
        })
    }
}

impl Drop for MemFdBuffer {
    fn drop(&mut self) {
        unsafe {
            libc::munmap(self.ptr.cast::<c_void>(), self.len);
            libc::close(self.fd);
        }
    }
}

struct Negotiated {
    width: u32,
    height: u32,
    stride: usize,
    format: PixelFormat,
}

struct ListenerData {
    shared: Arc<StreamShared>,
    negotiated: Negotiated,
}

enum Command {
    Create {
        id: u32,
        options: StreamOptions,
        shared: Arc<StreamShared>,
        reply: mpsc::Sender<Result<(), String>>,
    },
    Close {
        id: u32,
        reply: mpsc::Sender<()>,
    },
    Trigger {
        id: u32,
    },
    Quit,
}

struct Producer {
    tx: pw::channel::Sender<Command>,
    streams: Arc<Mutex<HashMap<u32, Arc<StreamShared>>>>,
    thread: Option<JoinHandle<()>>,
    next_stream_id: u32,
}

static PRODUCERS: LazyLock<Mutex<HashMap<u32, Producer>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_PRODUCER_ID: AtomicU64 = AtomicU64::new(1);

fn serialize(value: Value) -> Vec<u8> {
    PodSerializer::serialize(Cursor::new(Vec::new()), &value)
        .expect("SPA pod serialization failed")
        .0
        .into_inner()
}

fn format_pod(opts: &StreamOptions) -> Vec<u8> {
    let max_fps = opts.max_fps.max(1);
    let object = Object {
        type_: SpaTypes::ObjectParamFormat.as_raw(),
        id: spa::param::ParamType::EnumFormat.as_raw(),
        properties: vec![
            Property::new(
                spa_sys::SPA_FORMAT_mediaType,
                Value::Id(Id(spa_sys::SPA_MEDIA_TYPE_video)),
            ),
            Property::new(
                spa_sys::SPA_FORMAT_mediaSubtype,
                Value::Id(Id(spa_sys::SPA_MEDIA_SUBTYPE_raw)),
            ),
            Property::new(
                spa_sys::SPA_FORMAT_VIDEO_format,
                Value::Id(Id(opts.format.video_format().as_raw())),
            ),
            Property::new(
                spa_sys::SPA_FORMAT_VIDEO_size,
                Value::Rectangle(Rectangle {
                    width: opts.width,
                    height: opts.height,
                }),
            ),
            Property::new(
                spa_sys::SPA_FORMAT_VIDEO_framerate,
                Value::Fraction(Fraction { num: 0, denom: 1 }),
            ),
            Property::new(
                spa_sys::SPA_FORMAT_VIDEO_maxFramerate,
                Value::Choice(ChoiceValue::Fraction(Choice(
                    ChoiceFlags::empty(),
                    ChoiceEnum::Range {
                        default: Fraction {
                            num: max_fps,
                            denom: 1,
                        },
                        min: Fraction { num: 1, denom: 1 },
                        max: Fraction {
                            num: max_fps,
                            denom: 1,
                        },
                    },
                ))),
            ),
        ],
    };
    serialize(Value::Object(object))
}

fn buffer_pod(width: u32, height: u32) -> Vec<u8> {
    // 源节点必须给出实际帧大小和行跨距；GStreamer 的 pipewiresrc 会按这里分配 buffer，
    // 0 会被当成无效参数（EINVAL），表现为 "error alloc buffers: Invalid argument"。
    let stride = (width.max(1) * 4) as i32;
    let size = (width.max(1) as i64 * height.max(1) as i64 * 4) as i32;
    let memfd = (1i32) << (spa_sys::SPA_DATA_MemFd as i32);
    let object = Object {
        type_: SpaTypes::ObjectParamBuffers.as_raw(),
        id: spa::param::ParamType::Buffers.as_raw(),
        properties: vec![
            Property::new(
                spa_sys::SPA_PARAM_BUFFERS_buffers,
                Value::Choice(ChoiceValue::Int(Choice(
                    ChoiceFlags::empty(),
                    ChoiceEnum::Range {
                        default: 8,
                        min: 2,
                        max: 32,
                    },
                ))),
            ),
            Property::new(spa_sys::SPA_PARAM_BUFFERS_blocks, Value::Int(1)),
            Property::new(spa_sys::SPA_PARAM_BUFFERS_size, Value::Int(size)),
            Property::new(spa_sys::SPA_PARAM_BUFFERS_stride, Value::Int(stride)),
            Property::new(spa_sys::SPA_PARAM_BUFFERS_align, Value::Int(16)),
            Property::new(
                spa_sys::SPA_PARAM_BUFFERS_dataType,
                Value::Choice(ChoiceValue::Int(Choice(
                    ChoiceFlags::empty(),
                    ChoiceEnum::Flags {
                        default: memfd,
                        flags: vec![memfd],
                    },
                ))),
            ),
        ],
    };
    serialize(Value::Object(object))
}

fn header_meta_pod() -> Vec<u8> {
    let object = Object {
        type_: SpaTypes::ObjectParamMeta.as_raw(),
        id: spa::param::ParamType::Meta.as_raw(),
        properties: vec![
            Property::new(
                spa_sys::SPA_PARAM_META_type,
                Value::Id(Id(spa_sys::SPA_META_Header)),
            ),
            Property::new(
                spa_sys::SPA_PARAM_META_size,
                Value::Int(std::mem::size_of::<spa_sys::spa_meta_header>() as i32),
            ),
        ],
    };
    serialize(Value::Object(object))
}

fn now_ns() -> i64 {
    let mut ts = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    unsafe {
        libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts);
    }
    ts.tv_sec as i64 * 1_000_000_000 + ts.tv_nsec as i64
}

fn read_serial(stream: &pw::stream::Stream) -> u64 {
    stream
        .properties()
        .get(*pw::keys::OBJECT_SERIAL)
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0)
}

fn create_stream(
    state: &mut LoopState,
    id: u32,
    options: StreamOptions,
    shared: Arc<StreamShared>,
) -> Result<(), String> {
    let stream = pw::stream::StreamRc::new(
        state.core.clone(),
        &options.name,
        pw::properties::properties! {
            *pw::keys::MEDIA_CLASS => "Video/Source",
            *pw::keys::MEDIA_TYPE => "Video",
            *pw::keys::MEDIA_CATEGORY => "Capture",
            *pw::keys::MEDIA_ROLE => "Screen",
            *pw::keys::NODE_NAME => options.name.as_str(),
        },
    )
    .map_err(|error| format!("创建 PipeWire stream 失败: {error}"))?;

    let data = ListenerData {
        shared: shared.clone(),
        negotiated: Negotiated {
            width: options.width,
            height: options.height,
            stride: options.width as usize * 4,
            format: options.format,
        },
    };

    let listener = stream
        .add_local_listener_with_user_data(data)
        .state_changed(|stream, data, _old, new| {
            if matches!(
                new,
                pw::stream::StreamState::Paused | pw::stream::StreamState::Streaming
            ) {
                let node_id = stream.node_id();
                if node_id != SPA_ID_INVALID {
                    data.shared.set_node(node_id, read_serial(stream));
                }
            }
            let streaming = matches!(new, pw::stream::StreamState::Streaming);
            data.shared.active.store(streaming, Ordering::Relaxed);
            if streaming {
                let _ = stream.trigger_process();
            }
        })
        .param_changed(|stream, data, id, param| {
            if id != spa::param::ParamType::Format.as_raw() {
                return;
            }
            let Some(param) = param else {
                return;
            };
            let Ok((media_type, media_subtype)) = spa::param::format_utils::parse_format(param)
            else {
                return;
            };
            if media_type != spa::param::format::MediaType::Video
                || media_subtype != spa::param::format::MediaSubtype::Raw
            {
                return;
            }
            let mut info = spa::param::video::VideoInfoRaw::new();
            if info.parse(param).is_err() {
                return;
            }
            let size = info.size();
            if size.width == 0 || size.height == 0 {
                return;
            }
            data.negotiated.width = size.width;
            data.negotiated.height = size.height;
            data.negotiated.stride = size.width as usize * 4;
            data.negotiated.format = match info.format() {
                spa::param::video::VideoFormat::BGRA => PixelFormat::Bgra,
                spa::param::video::VideoFormat::RGBA => PixelFormat::Rgba,
                _ => data.negotiated.format,
            };

            let buffer_bytes = buffer_pod(size.width, size.height);
            let meta_bytes = header_meta_pod();
            let Some(buffer_pod) = spa::pod::Pod::from_bytes(&buffer_bytes) else {
                return;
            };
            let Some(meta_pod) = spa::pod::Pod::from_bytes(&meta_bytes) else {
                return;
            };
            let mut params = [buffer_pod, meta_pod];
            if let Err(error) = stream.update_params(&mut params) {
                eprintln!("[myde-screencast] update_params 失败: {error}");
            }
        })
        .add_buffer(|_stream, data, buffer| unsafe {
            if buffer.is_null() {
                return;
            }
            let spacer = (*buffer).buffer;
            if spacer.is_null() {
                return;
            }
            let datas = (*spacer).datas;
            if datas.is_null() {
                return;
            }
            let len = data
                .negotiated
                .stride
                .saturating_mul(data.negotiated.height as usize);
            let Ok(memfd) = MemFdBuffer::new(len) else {
                eprintln!("[myde-screencast] 无法分配视频缓冲区");
                return;
            };
            let first = &mut *datas;
            first.type_ = spa_sys::SPA_DATA_MemFd;
            first.fd = memfd.fd as i64;
            first.maxsize = len as u32;
            first.mapoffset = 0;
            first.flags = spa_sys::SPA_DATA_FLAG_READABLE;
            if !first.chunk.is_null() {
                let chunk = &mut *first.chunk;
                chunk.offset = 0;
                chunk.size = len as u32;
                chunk.stride = data.negotiated.stride as i32;
            }
            (*buffer).user_data = Box::into_raw(Box::new(memfd)).cast::<c_void>();
        })
        .remove_buffer(|_stream, _data, buffer| unsafe {
            if buffer.is_null() {
                return;
            }
            let raw = (*buffer).user_data.cast::<MemFdBuffer>();
            if !raw.is_null() {
                drop(Box::from_raw(raw));
                (*buffer).user_data = std::ptr::null_mut();
            }
        })
        .process(|stream, data| unsafe {
            let buffer = stream.dequeue_raw_buffer();
            if buffer.is_null() {
                return;
            }
            let memfd = (*buffer).user_data.cast::<MemFdBuffer>();
            let spacer = (*buffer).buffer;
            // 只在本线程短暂持有帧槽；大帧复制期间不要卡住 JS 的 pushFrame。
            let (frame_data, src_stride, seq) = {
                let slot = data.shared.slot.lock().unwrap();
                (slot.frame.clone(), slot.stride, slot.seq)
            };
            if !memfd.is_null() && !spacer.is_null() {
                if let Some(frame_data) = &frame_data {
                    let dst_stride = data.negotiated.stride;
                    let rows = data.negotiated.height as usize;
                    let copy_len = dst_stride.min(src_stride);
                    if src_stride == dst_stride {
                        let len = copy_len.saturating_mul(rows).min((*memfd).len);
                        std::ptr::copy_nonoverlapping(frame_data.as_ptr(), (*memfd).ptr, len);
                    } else {
                        for row in 0..rows {
                            let src = frame_data.as_ptr().add(row * src_stride);
                            let dst = (*memfd).ptr.add(row * dst_stride);
                            let len = copy_len.min((*memfd).len.saturating_sub(row * dst_stride));
                            if len == 0 {
                                break;
                            }
                            std::ptr::copy_nonoverlapping(src, dst, len);
                        }
                    }
                }
                let datas = (*spacer).datas;
                if !datas.is_null() {
                    let first = &mut *datas;
                    if !first.chunk.is_null() {
                        let chunk = &mut *first.chunk;
                        let size = data
                            .negotiated
                            .stride
                            .saturating_mul(data.negotiated.height as usize)
                            .min((*memfd).len);
                        chunk.offset = 0;
                        chunk.size = size as u32;
                        chunk.stride = data.negotiated.stride as i32;
                    }
                }
                let meta = spa_sys::spa_buffer_find_meta_data(
                    spacer,
                    spa_sys::SPA_META_Header,
                    std::mem::size_of::<spa_sys::spa_meta_header>(),
                ) as *mut spa_sys::spa_meta_header;
                if !meta.is_null() {
                    (*meta).pts = now_ns() as _;
                    (*meta).seq = seq as _;
                }
            }
            stream.queue_raw_buffer(buffer);
        })
        .register()
        .map_err(|error| format!("注册 PipeWire stream 回调失败: {error}"))?;

    let format_bytes = format_pod(&options);
    let Some(format_pod_ref) = spa::pod::Pod::from_bytes(&format_bytes) else {
        return Err("SPA 格式无法序列化".to_string());
    };
    let mut params = [format_pod_ref];
    stream
        .connect(
            spa::utils::Direction::Output,
            None,
            pw::stream::StreamFlags::DRIVER | pw::stream::StreamFlags::ALLOC_BUFFERS,
            &mut params,
        )
        .map_err(|error| format!("连接 PipeWire stream 失败: {error}"))?;

    state.streams.insert(
        id,
        StreamEntry {
            stream,
            _listener: listener,
        },
    );
    Ok(())
}

struct StreamEntry {
    stream: pw::stream::StreamRc,
    _listener: pw::stream::StreamListener<ListenerData>,
}

struct LoopState {
    core: pw::core::CoreRc,
    streams: HashMap<u32, StreamEntry>,
}

fn handle_command(state: &mut LoopState, mainloop: &pw::main_loop::MainLoop, command: Command) {
    match command {
        Command::Create {
            id,
            options,
            shared,
            reply,
        } => {
            let result = create_stream(state, id, options, shared);
            let _ = reply.send(result);
        }
        Command::Close { id, reply } => {
            if let Some(entry) = state.streams.remove(&id) {
                drop(entry);
            }
            let _ = reply.send(());
        }
        Command::Trigger { id } => {
            if let Some(entry) = state.streams.get(&id) {
                let _ = entry.stream.trigger_process();
            }
        }
        Command::Quit => mainloop.quit(),
    }
}

fn run_producer(receiver: pw::channel::Receiver<Command>, ready: mpsc::Sender<Result<(), String>>) {
    pw::init();

    let mainloop = match pw::main_loop::MainLoopRc::new(None) {
        Ok(mainloop) => mainloop,
        Err(error) => {
            let _ = ready.send(Err(format!("创建 PipeWire main loop 失败: {error}")));
            return;
        }
    };
    let context = match pw::context::ContextRc::new(&mainloop, None) {
        Ok(context) => context,
        Err(error) => {
            let _ = ready.send(Err(format!("创建 PipeWire context 失败: {error}")));
            return;
        }
    };
    let core = match context.connect_rc(None) {
        Ok(core) => core,
        Err(error) => {
            let _ = ready.send(Err(format!("连接 PipeWire 失败: {error}")));
            return;
        }
    };

    let state = std::rc::Rc::new(std::cell::RefCell::new(LoopState {
        core,
        streams: HashMap::new(),
    }));
    let _receiver = receiver.attach(mainloop.loop_(), {
        let state = state.clone();
        let mainloop = mainloop.clone();
        move |command| {
            let mut state = state.borrow_mut();
            handle_command(&mut state, &mainloop, command);
        }
    });

    let _ = ready.send(Ok(()));
    mainloop.run();
}

fn with_producer<T>(
    cx: &mut FunctionContext,
    handle: u32,
    f: impl FnOnce(&mut Producer) -> Result<T, String>,
) -> NeonResult<T> {
    let mut producers = PRODUCERS.lock().unwrap();
    let Some(producer) = producers.get_mut(&handle) else {
        return cx.throw_error("无效的 myde-screencast producer handle");
    };
    match f(producer) {
        Ok(value) => Ok(value),
        Err(error) => cx.throw_error(error),
    }
}

fn js_create_producer(mut cx: FunctionContext) -> JsResult<JsNumber> {
    let (ready_tx, ready_rx) = mpsc::channel();
    let (tx, rx) = pw::channel::channel::<Command>();
    let thread = match thread::Builder::new()
        .name("myde-screencast".into())
        .spawn(move || run_producer(rx, ready_tx))
    {
        Ok(thread) => thread,
        Err(error) => return cx.throw_error(format!("启动 PipeWire 线程失败: {error}")),
    };

    match ready_rx.recv_timeout(CREATE_TIMEOUT) {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            let _ = tx.send(Command::Quit);
            let _ = thread.join();
            return cx.throw_error(error);
        }
        Err(_) => {
            let _ = tx.send(Command::Quit);
            let _ = thread.join();
            return cx.throw_error("PipeWire 线程初始化超时");
        }
    }

    let id = NEXT_PRODUCER_ID.fetch_add(1, Ordering::Relaxed) as u32;
    let producer = Producer {
        tx,
        streams: Arc::new(Mutex::new(HashMap::new())),
        thread: Some(thread),
        next_stream_id: 1,
    };
    PRODUCERS.lock().unwrap().insert(id, producer);
    Ok(cx.number(id as f64))
}

fn js_create_stream(mut cx: FunctionContext) -> JsResult<JsObject> {
    let handle = cx.argument::<JsNumber>(0)?.value(&mut cx) as u32;
    let options = cx.argument::<JsObject>(1)?;
    let width = options.prop(&mut cx, "width").get::<f64>()? as u32;
    let height = options.prop(&mut cx, "height").get::<f64>()? as u32;
    let format = options.prop(&mut cx, "format").get::<String>()?;
    let max_fps = options
        .prop(&mut cx, "maxFps")
        .get::<Option<f64>>()?
        .unwrap_or(DEFAULT_MAX_FPS as f64) as u32;
    let name = options
        .prop(&mut cx, "name")
        .get::<Option<String>>()?
        .unwrap_or_else(|| "myde-screencast".to_string());
    if width == 0 || height == 0 {
        return cx.throw_error("width/height 必须大于 0");
    }
    let Some(format) = PixelFormat::parse(&format) else {
        return cx.throw_error("format 只支持 rgba 或 bgra");
    };

    let opts = StreamOptions {
        width,
        height,
        format,
        max_fps: max_fps.max(1),
        name,
    };
    let (reply_tx, reply_rx) = mpsc::channel();
    let (stream_id, trigger) = with_producer(&mut cx, handle, |producer| {
        let id = producer.next_stream_id;
        producer.next_stream_id += 1;
        Ok((id, producer.tx.clone()))
    })?;
    let shared = Arc::new(StreamShared::new(&opts, stream_id, trigger));
    with_producer(&mut cx, handle, |producer| {
        producer
            .tx
            .send(Command::Create {
                id: stream_id,
                options: opts,
                shared: shared.clone(),
                reply: reply_tx,
            })
            .map_err(|_| "PipeWire 线程已退出".to_string())
    })?;

    match reply_rx.recv_timeout(CREATE_TIMEOUT) {
        Ok(Ok(())) => {}
        Ok(Err(error)) => return cx.throw_error(error),
        Err(_) => return cx.throw_error("创建 PipeWire stream 超时"),
    }

    let (node_id, serial) = shared
        .wait_node(CREATE_TIMEOUT)
        .or_else(|error| cx.throw_error(error))?;
    with_producer(&mut cx, handle, |producer| {
        producer
            .streams
            .lock()
            .unwrap()
            .insert(stream_id, shared.clone());
        Ok(())
    })?;

    let result = cx.empty_object();
    result.prop(&mut cx, "streamId").set(stream_id as f64)?;
    result.prop(&mut cx, "nodeId").set(node_id as f64)?;
    result.prop(&mut cx, "serial").set(serial as f64)?;
    Ok(result)
}

fn js_push_frame(mut cx: FunctionContext) -> JsResult<JsBoolean> {
    let handle = cx.argument::<JsNumber>(0)?.value(&mut cx) as u32;
    let stream_id = cx.argument::<JsNumber>(1)?.value(&mut cx) as u32;
    let data = cx.argument::<JsBuffer>(2)?;
    let stride = cx.argument::<JsNumber>(3)?.value(&mut cx) as usize;
    let shared = with_producer(&mut cx, handle, |producer| {
        let streams = producer.streams.lock().unwrap();
        streams
            .get(&stream_id)
            .cloned()
            .ok_or_else(|| "无效的 myde-screencast stream handle".to_string())
    })?;
    let slice = data.as_slice(&cx);
    Ok(cx.boolean(shared.push(slice, stride)))
}

fn js_close_stream(mut cx: FunctionContext) -> JsResult<JsBoolean> {
    let handle = cx.argument::<JsNumber>(0)?.value(&mut cx) as u32;
    let stream_id = cx.argument::<JsNumber>(1)?.value(&mut cx) as u32;
    let (reply_tx, reply_rx) = mpsc::channel();
    let sent = with_producer(&mut cx, handle, |producer| {
        producer.streams.lock().unwrap().remove(&stream_id);
        producer
            .tx
            .send(Command::Close {
                id: stream_id,
                reply: reply_tx,
            })
            .map_err(|_| "PipeWire 线程已退出".to_string())?;
        Ok(true)
    })?;
    if sent {
        let _ = reply_rx.recv_timeout(CREATE_TIMEOUT);
    }
    Ok(cx.boolean(true))
}

fn js_is_active(mut cx: FunctionContext) -> JsResult<JsBoolean> {
    let handle = cx.argument::<JsNumber>(0)?.value(&mut cx) as u32;
    let stream_id = cx.argument::<JsNumber>(1)?.value(&mut cx) as u32;
    let shared = with_producer(&mut cx, handle, |producer| {
        let streams = producer.streams.lock().unwrap();
        Ok(streams.get(&stream_id).cloned())
    })?;
    Ok(cx.boolean(
        shared
            .map(|shared| shared.active.load(Ordering::Relaxed))
            .unwrap_or(false),
    ))
}

fn js_destroy_producer(mut cx: FunctionContext) -> JsResult<JsBoolean> {
    let handle = cx.argument::<JsNumber>(0)?.value(&mut cx) as u32;
    let producer = PRODUCERS.lock().unwrap().remove(&handle);
    let Some(mut producer) = producer else {
        return Ok(cx.boolean(false));
    };
    let _ = producer.tx.send(Command::Quit);
    if let Some(thread) = producer.thread.take() {
        let _ = thread.join();
    }
    Ok(cx.boolean(true))
}

#[neon::main]
fn main(mut cx: ModuleContext) -> NeonResult<()> {
    cx.export_function("createProducer", js_create_producer)?;
    cx.export_function("createStream", js_create_stream)?;
    cx.export_function("pushFrame", js_push_frame)?;
    cx.export_function("closeStream", js_close_stream)?;
    cx.export_function("isActive", js_is_active)?;
    cx.export_function("destroyProducer", js_destroy_producer)?;
    Ok(())
}
