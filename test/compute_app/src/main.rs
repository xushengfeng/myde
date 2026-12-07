//! 算力共享测试应用。
//!
//! 默认先在本机跑，如果找到已连接的 peer，再在远端跑一遍；两边都输出总耗时、
//! 排队耗时和输出校验和。代码是一个最小的 Wasm 模块：导出 memory 和 run，
//! 输入和输出使用同一段内存偏移，因此输出等于输入。

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use dbus::arg::{PropMap, RefArg, Variant};
use dbus::blocking::{Connection, Proxy};
use dbus::Path;
use serde::Deserialize;

const BUS_NAME: &str = "org.myde.Compute";
const OBJECT_PATH: &str = "/org/myde/Compute";
const MANAGER_IFACE: &str = "org.myde.Compute.Manager";
const SESSION_IFACE: &str = "org.myde.Compute.Session";
const JOB_IFACE: &str = "org.myde.Compute.Job";
const RESOURCE_IFACE: &str = "org.myde.Compute.Resource";
const CALL_TIMEOUT: Duration = Duration::from_secs(10);

/// (module
///   (memory (export "memory") 1)
///   (func (export "run") (result i32) i32.const 0))
const WASM: &[u8] = &[
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f, 0x03,
    0x02, 0x01, 0x00, 0x05, 0x03, 0x01, 0x00, 0x01, 0x07, 0x10, 0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f,
    0x72, 0x79, 0x02, 0x00, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x00, 0x0a, 0x06, 0x01, 0x04, 0x00, 0x41,
    0x00, 0x0b,
];

const TTL_MS: u32 = 10 * 60 * 1000;
const DEADLINE_MS: u32 = 60_000;

struct Args {
    device: String,
    runs: usize,
    size: usize,
    bus: Option<String>,
    list: bool,
}

struct RunStat {
    total_ms: f64,
    queue_ms: f64,
    run_ms: f64,
    device: String,
    checksum: u64,
    output_len: usize,
}

fn variant<T: RefArg + 'static>(value: T) -> Variant<Box<dyn RefArg>> {
    Variant(Box::new(value))
}

fn prop_str<'a>(map: &'a PropMap, key: &str) -> Option<&'a str> {
    map.get(key).and_then(|value| value.0.as_str())
}

fn prop_u64(map: &PropMap, key: &str) -> Option<u64> {
    map.get(key).and_then(|value| value.0.as_u64())
}

fn parse_args() -> Result<Args> {
    let mut args = Args {
        device: "both".to_string(),
        runs: 3,
        size: 64 * 1024,
        bus: None,
        list: false,
    };
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--device" => args.device = iter.next().context("--device 需要值")?,
            "--runs" => args.runs = iter.next().context("--runs 需要值")?.parse()?,
            "--size" => args.size = iter.next().context("--size 需要值")?.parse()?,
            "--bus" => args.bus = Some(iter.next().context("--bus 需要值")?),
            "--list" => args.list = true,
            "-h" | "--help" => {
                println!(
                    "用法: compute_app [--device both|auto|local|peer|peer:<id>|local:wasm] \
                     [--runs N] [--size BYTES] [--bus ADDRESS] [--list]"
                );
                std::process::exit(0);
            }
            other => bail!("未知参数 {other}"),
        }
    }
    if args.runs == 0 {
        bail!("--runs 必须大于 0");
    }
    if args.size == 0 || args.size > 4 * 1024 * 1024 {
        bail!("--size 必须在 1..=4 MiB 之间");
    }
    Ok(args)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn create_session(manager: &Proxy<&Connection>, device: &str) -> Result<Path<'static>> {
    let mut options = PropMap::new();
    options.insert("backends".into(), variant(vec!["wasm".to_string()]));
    options.insert("allowRemote".into(), variant(true));
    options.insert("idleTtlMs".into(), variant(60_000u32));
    if !device.is_empty() && device != "both" {
        options.insert("device".into(), variant(device.to_string()));
    }
    let (path,): (Path<'static>,) = manager
        .method_call(MANAGER_IFACE, "CreateSession", (options,))
        .context("CreateSession 失败")?;
    Ok(path)
}

fn create_resource(
    session: &Proxy<&Connection>,
    info: PropMap,
    data: &[u8],
) -> Result<Path<'static>> {
    let (path,): (Path<'static>,) = session
        .method_call(SESSION_IFACE, "CreateResource", (info, data.to_vec()))
        .context("CreateResource 失败")?;
    Ok(path)
}

fn submit(
    session: &Proxy<&Connection>,
    code: &Path<'_>,
    input: &Path<'_>,
    size: usize,
    device: &str,
) -> Result<Path<'static>> {
    let mut input_meta = PropMap::new();
    input_meta.insert("resource".into(), variant(input.to_string()));
    input_meta.insert("name".into(), variant("in".to_string()));
    input_meta.insert("wasmOffset".into(), variant(0u32));

    let mut output = PropMap::new();
    output.insert("name".into(), variant("out".to_string()));
    output.insert("byteLength".into(), variant(size as u64));
    output.insert("wasmOffset".into(), variant(0u32));
    output.insert("ttlMs".into(), variant(TTL_MS));

    let mut options = PropMap::new();
    options.insert("deadlineMs".into(), variant(DEADLINE_MS));
    options.insert("entrypoint".into(), variant("run".to_string()));
    if !device.is_empty() {
        options.insert("device".into(), variant(device.to_string()));
    }

    let mut request = PropMap::new();
    request.insert("kind".into(), variant("wasm".to_string()));
    request.insert("code".into(), variant(code.to_string()));
    request.insert("inputs".into(), variant(vec![input_meta]));
    request.insert("outputs".into(), variant(vec![output]));
    request.insert("options".into(), variant(options));

    let (path,): (Path<'static>,) = session
        .method_call(SESSION_IFACE, "Submit", (request,))
        .context("Submit 失败")?;
    Ok(path)
}

fn run_once(
    conn: &Connection,
    session: &Proxy<&Connection>,
    code: &Path<'_>,
    input: &Path<'_>,
    data: &[u8],
    device: &str,
) -> Result<RunStat> {
    let submit_at = now_ms();
    let start = Instant::now();
    let job_path = submit(session, code, input, data.len(), device)?;
    let job = Proxy::new(BUS_NAME, job_path, CALL_TIMEOUT, conn);

    let mut started_at = 0;
    let mut job_device = device.to_string();
    let mut error = String::new();
    loop {
        let (state,): (PropMap,) = job
            .method_call(JOB_IFACE, "GetState", ())
            .context("GetState 失败")?;
        let state_name = prop_str(&state, "state").unwrap_or("unknown");
        if let Some(value) = prop_str(&state, "device") {
            if !value.is_empty() {
                job_device = value.to_string();
            }
        }
        if let Some(value) = prop_u64(&state, "startedAtMs") {
            if value > 0 {
                started_at = value;
            }
        }
        match state_name {
            "succeeded" => break,
            "failed" | "cancelled" | "expired" => {
                error = prop_str(&state, "error").unwrap_or(state_name).to_string();
                break;
            }
            _ => {}
        }
        if start.elapsed() > Duration::from_secs(90) {
            bail!("等待结果超时");
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    let total = start.elapsed().as_secs_f64() * 1000.0;
    if !error.is_empty() {
        bail!("任务失败: {error}");
    }

    let (outputs,): (Vec<Path<'static>>,) = job
        .method_call(JOB_IFACE, "GetOutputs", ())
        .context("GetOutputs 失败")?;
    let output_path = outputs.first().context("没有输出资源")?.clone();
    let output = Proxy::new(BUS_NAME, output_path, CALL_TIMEOUT, conn);
    let (bytes,): (Vec<u8>,) = output
        .method_call(RESOURCE_IFACE, "Read", (0u64, data.len() as u64))
        .context("Read 失败")?;
    if bytes != data {
        bail!("输出与输入不一致");
    }
    let checksum = bytes.iter().map(|byte| *byte as u64).sum();
    let _: () = output
        .method_call(RESOURCE_IFACE, "Release", (false,))
        .context("Release 失败")?;
    let _: () = job
        .method_call(JOB_IFACE, "Release", ())
        .context("Release job 失败")?;

    let queue_ms = if started_at > 0 {
        started_at.saturating_sub(submit_at) as f64
    } else {
        0.0
    };
    Ok(RunStat {
        total_ms: total,
        queue_ms,
        run_ms: (total - queue_ms).max(0.0),
        device: job_device,
        checksum,
        output_len: bytes.len(),
    })
}

#[derive(Deserialize)]
struct DeviceInfo {
    id: String,
    name: String,
    #[serde(rename = "peerId")]
    peer_id: String,
}

fn list_devices(manager: &Proxy<&Connection>) -> Result<Vec<(String, String, String)>> {
    // 服务用 as + JSON 返回，避开 myde-dbus 对 aa{sv} 返回值的编码问题。
    let (devices,): (Vec<String>,) = manager
        .method_call(MANAGER_IFACE, "ListDevices", ())
        .context("ListDevices 失败")?;
    let mut result = Vec::new();
    for raw in devices {
        let device: DeviceInfo =
            serde_json::from_str(&raw).with_context(|| format!("设备 JSON 无效: {raw}"))?;
        result.push((device.id, device.name, device.peer_id));
    }
    Ok(result)
}

fn print_summary(label: &str, stats: &[RunStat]) {
    if stats.is_empty() {
        return;
    }
    let total: f64 = stats.iter().map(|stat| stat.total_ms).sum();
    let min = stats
        .iter()
        .map(|stat| stat.total_ms)
        .fold(f64::INFINITY, f64::min);
    let max = stats
        .iter()
        .map(|stat| stat.total_ms)
        .fold(f64::NEG_INFINITY, f64::max);
    println!(
        "[{label}] summary: {} 次 total min={:.3}ms avg={:.3}ms max={:.3}ms",
        stats.len(),
        min,
        total / stats.len() as f64,
        max
    );
}

fn main() -> Result<()> {
    let args = parse_args()?;
    if let Some(bus) = &args.bus {
        std::env::set_var("DBUS_SESSION_BUS_ADDRESS", bus);
    }
    let conn = Connection::new_session().context("连接会话总线失败")?;
    let manager = Proxy::new(BUS_NAME, OBJECT_PATH, CALL_TIMEOUT, &conn);
    let devices = list_devices(&manager)?;
    for (id, name, peer) in &devices {
        println!("device {id}  name={name}  peer={peer}");
    }
    if args.list {
        return Ok(());
    }

    let local = devices
        .iter()
        .find(|(id, _, peer)| peer.is_empty() && id.starts_with("local:"))
        .map(|(id, _, _)| id.clone());
    let remote = devices
        .iter()
        .find(|(_, _, peer)| !peer.is_empty())
        .map(|(id, _, _)| id.clone());

    let mut targets: Vec<(String, String)> = Vec::new();
    match args.device.as_str() {
        "both" => {
            if let Some(local) = local {
                targets.push(("local".to_string(), local));
            }
            if let Some(remote) = remote {
                targets.push(("remote".to_string(), remote));
            }
        }
        "local" => {
            targets.push(("local".to_string(), local.context("没有本机 wasm 设备")?));
        }
        "peer" => {
            targets.push((
                "remote".to_string(),
                remote.context("没有已连接的远程设备")?,
            ));
        }
        "auto" => targets.push(("auto".to_string(), "auto".to_string())),
        other => targets.push((other.to_string(), other.to_string())),
    }
    if targets.is_empty() {
        bail!("没有可运行的目标设备");
    }

    let session_path = create_session(&manager, "auto")?;
    let session = Proxy::new(BUS_NAME, &session_path, CALL_TIMEOUT, &conn);

    let mut code_info = PropMap::new();
    code_info.insert("kind".into(), variant("wasm".to_string()));
    code_info.insert("name".into(), variant("code".to_string()));
    code_info.insert("ttlMs".into(), variant(TTL_MS));
    let code = create_resource(&session, code_info, WASM)?;

    let data: Vec<u8> = (0..args.size).map(|index| (index % 251) as u8).collect();
    let mut input_info = PropMap::new();
    input_info.insert("kind".into(), variant("buffer".to_string()));
    input_info.insert("name".into(), variant("input".to_string()));
    input_info.insert("ttlMs".into(), variant(TTL_MS));
    let input = create_resource(&session, input_info, &data)?;

    for (label, device) in targets {
        let mut stats = Vec::new();
        for index in 0..args.runs {
            let stat = run_once(&conn, &session, &code, &input, &data, &device)?;
            println!(
                "[{label}] run {} device={} total={:.3}ms queue={:.3}ms run={:.3}ms out={} checksum={}",
                index + 1,
                stat.device,
                stat.total_ms,
                stat.queue_ms,
                stat.run_ms,
                stat.output_len,
                stat.checksum
            );
            stats.push(stat);
        }
        print_summary(&label, &stats);
    }

    let _: () = session
        .method_call(SESSION_IFACE, "Close", ())
        .context("Close 失败")?;
    Ok(())
}
