//! 分布式 WebBench（smallpt）测试。
//!
//! 把 1024x768 拆成 32x24 的 tile，按设备轮询提交到 MyDE 算力 API；每个 tile
//! 是一个 Wasm 任务，射线计数和 RGB 由 guest 模块返回。分数沿用 WebBench：
//! `总射线数 / 1e6 / 墙钟秒数`，单位 Megarads/s。

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use dbus::arg::{PropMap, RefArg, Variant};
use dbus::blocking::{Connection, Proxy};
use dbus::Path as DBusPath;

const BUS_NAME: &str = "org.myde.Compute";
const OBJECT_PATH: &str = "/org/myde/Compute";
const MANAGER_IFACE: &str = "org.myde.Compute.Manager";
const SESSION_IFACE: &str = "org.myde.Compute.Session";
const JOB_IFACE: &str = "org.myde.Compute.Job";
const RESOURCE_IFACE: &str = "org.myde.Compute.Resource";
const CALL_TIMEOUT: Duration = Duration::from_secs(10);

const IMG_W: u32 = 1024;
const IMG_H: u32 = 768;
const TILE_W: u32 = 32;
const TILE_H: u32 = 24;
const PIXELS: usize = (TILE_W * TILE_H * 3) as usize;
const OUTPUT_BYTES: usize = PIXELS + 4;
const IO_IN: u32 = 2 * 1024 * 1024;
const IO_OUT: u32 = IO_IN + 64;
const JOB_DEADLINE_MS: u32 = 60_000;
const INPUT_TTL_MS: u32 = 60_000;
const CODE_TTL_MS: u32 = 30 * 60 * 1000;

struct Args {
    devices: Vec<String>,
    samples: u32,
    runs: usize,
    parallel: Option<usize>,
    limit: usize,
    bus: Option<String>,
    wasm: Option<PathBuf>,
    ppm: Option<PathBuf>,
    list: bool,
}

#[derive(Clone)]
struct Device {
    id: String,
    name: String,
    peer_id: String,
    backends: Vec<String>,
}

#[derive(Clone, Copy, Debug)]
struct Tile {
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}

struct Pending {
    tile: Tile,
    device: String,
    job: DBusPath<'static>,
    input: DBusPath<'static>,
}

struct TileResult {
    tile: Tile,
    pixels: Vec<u8>,
}

#[derive(Clone, Default)]
struct DeviceStat {
    jobs: u64,
    rays: u64,
}

struct RunSummary {
    wall: f64,
    rays: u64,
    score: f64,
    checksum: u64,
    image: Vec<u8>,
}

fn variant<T: RefArg + 'static>(value: T) -> Variant<Box<dyn RefArg>> {
    Variant(Box::new(value))
}

fn prop_str<'a>(map: &'a PropMap, key: &str) -> Option<&'a str> {
    map.get(key).and_then(|value| value.0.as_str())
}

fn prop_strings(map: &PropMap, key: &str) -> Vec<String> {
    map.get(key)
        .and_then(|value| value.0.as_iter())
        .map(|iter| {
            iter.filter_map(|item| item.as_str().map(ToOwned::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn parse_args() -> Result<Args> {
    let mut args = Args {
        devices: Vec::new(),
        samples: 200,
        runs: 1,
        parallel: None,
        limit: 0,
        bus: None,
        wasm: None,
        ppm: None,
        list: false,
    };
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--device" => {
                let value = iter.next().context("--device 需要值")?;
                args.devices
                    .extend(value.split(',').map(|item| item.trim().to_string()));
            }
            "--samples" => {
                args.samples = iter.next().context("--samples 需要值")?.parse()?;
            }
            "--runs" => {
                args.runs = iter.next().context("--runs 需要值")?.parse()?;
            }
            "--parallel" => {
                let value: usize = iter.next().context("--parallel 需要值")?.parse()?;
                if value == 0 {
                    bail!("--parallel 必须大于 0");
                }
                args.parallel = Some(value);
            }
            "--limit" => {
                args.limit = iter.next().context("--limit 需要值")?.parse()?;
            }
            "--bus" => args.bus = Some(iter.next().context("--bus 需要值")?),
            "--wasm" => args.wasm = Some(PathBuf::from(iter.next().context("--wasm 需要值")?)),
            "--ppm" => args.ppm = Some(PathBuf::from(iter.next().context("--ppm 需要值")?)),
            "--list" => args.list = true,
            "-h" | "--help" => {
                println!(
                    "用法: webbench_app [--device all|local|peer|<id>] [--samples 200] \
                     [--runs N] [--parallel N] [--limit N] [--wasm PATH] [--ppm PATH] \
                     [--bus ADDRESS] [--list]"
                );
                std::process::exit(0);
            }
            other => bail!("未知参数 {other}"),
        }
    }
    if args.samples == 0 {
        bail!("--samples 必须大于 0");
    }
    if args.runs == 0 {
        bail!("--runs 必须大于 0");
    }
    Ok(args)
}

fn list_devices(manager: &Proxy<&Connection>) -> Result<Vec<Device>> {
    let (devices,): (Vec<PropMap>,) = manager
        .method_call(MANAGER_IFACE, "ListDevices", ())
        .context("ListDevices 失败")?;
    Ok(devices
        .into_iter()
        .map(|device| Device {
            id: prop_str(&device, "id").unwrap_or("").to_string(),
            name: prop_str(&device, "name").unwrap_or("").to_string(),
            peer_id: prop_str(&device, "peerId").unwrap_or("").to_string(),
            backends: prop_strings(&device, "backends"),
        })
        .filter(|device| !device.id.is_empty())
        .collect())
}

fn is_wasm(device: &Device) -> bool {
    device.backends.iter().any(|backend| backend == "wasm")
}

fn resolve_devices(all: &[Device], selectors: &[String]) -> Result<Vec<Device>> {
    let selectors = if selectors.is_empty() {
        vec!["all".to_string()]
    } else {
        selectors.to_vec()
    };
    let mut result: Vec<Device> = Vec::new();
    let mut push = |device: Device| {
        if is_wasm(&device) && !result.iter().any(|existing| existing.id == device.id) {
            result.push(device);
        }
    };
    for selector in selectors {
        match selector.as_str() {
            "all" => {
                for device in all {
                    push(device.clone());
                }
            }
            "local" => {
                for device in all.iter().filter(|device| device.peer_id.is_empty()) {
                    push(device.clone());
                }
            }
            "peer" => {
                for device in all.iter().filter(|device| !device.peer_id.is_empty()) {
                    push(device.clone());
                }
            }
            id => {
                let device = all
                    .iter()
                    .find(|device| device.id == id)
                    .with_context(|| format!("设备 {id} 不存在"))?;
                if !is_wasm(device) {
                    bail!("设备 {id} 不支持 wasm");
                }
                push(device.clone());
            }
        }
    }
    Ok(result)
}

fn create_session(manager: &Proxy<&Connection>) -> Result<DBusPath<'static>> {
    let mut options = PropMap::new();
    options.insert("backends".into(), variant(vec!["wasm".to_string()]));
    options.insert("allowRemote".into(), variant(true));
    options.insert("idleTtlMs".into(), variant(300_000u32));
    let (path,): (DBusPath<'static>,) = manager
        .method_call(MANAGER_IFACE, "CreateSession", (options,))
        .context("CreateSession 失败")?;
    Ok(path)
}

fn create_resource(
    session: &Proxy<&Connection>,
    kind: &str,
    name: &str,
    ttl_ms: u32,
    data: &[u8],
) -> Result<DBusPath<'static>> {
    let mut info = PropMap::new();
    info.insert("kind".into(), variant(kind.to_string()));
    info.insert("name".into(), variant(name.to_string()));
    info.insert("ttlMs".into(), variant(ttl_ms));
    let (path,): (DBusPath<'static>,) = session
        .method_call(SESSION_IFACE, "CreateResource", (info, data.to_vec()))
        .with_context(|| format!("CreateResource({name}) 失败"))?;
    Ok(path)
}

fn release_resource(conn: &Connection, path: &DBusPath<'static>) {
    let resource = Proxy::new(BUS_NAME, path.clone(), CALL_TIMEOUT, conn);
    let _: std::result::Result<(), _> = resource.method_call(RESOURCE_IFACE, "Release", (false,));
}

fn release_job(conn: &Connection, path: &DBusPath<'static>) {
    let job = Proxy::new(BUS_NAME, path.clone(), CALL_TIMEOUT, conn);
    let _: std::result::Result<(), _> = job.method_call(JOB_IFACE, "Release", ());
}

fn params(samples: u32, tile: Tile) -> Vec<u8> {
    let mut data = Vec::with_capacity(20);
    for value in [samples, tile.x, tile.y, tile.w, tile.h] {
        data.extend_from_slice(&value.to_le_bytes());
    }
    data
}

fn submit(
    session: &Proxy<&Connection>,
    code: &DBusPath<'static>,
    input: &DBusPath<'static>,
    tile: Tile,
    device: &str,
) -> Result<DBusPath<'static>> {
    let mut input_entry = PropMap::new();
    input_entry.insert("resource".into(), variant(input.to_string()));
    input_entry.insert("name".into(), variant("params".to_string()));
    input_entry.insert("wasmOffset".into(), variant(IO_IN));

    let mut output_entry = PropMap::new();
    output_entry.insert("name".into(), variant("tile".to_string()));
    output_entry.insert("byteLength".into(), variant(OUTPUT_BYTES as u64));
    output_entry.insert("wasmOffset".into(), variant(IO_OUT));
    output_entry.insert("ttlMs".into(), variant(INPUT_TTL_MS));

    let mut options = PropMap::new();
    options.insert("deadlineMs".into(), variant(JOB_DEADLINE_MS));
    options.insert("queueTimeoutMs".into(), variant(JOB_DEADLINE_MS));
    options.insert("device".into(), variant(device.to_string()));
    options.insert("entrypoint".into(), variant("run".to_string()));

    let mut request = PropMap::new();
    request.insert("kind".into(), variant("wasm".to_string()));
    request.insert("code".into(), variant(code.to_string()));
    request.insert("inputs".into(), variant(vec![input_entry]));
    request.insert("outputs".into(), variant(vec![output_entry]));
    request.insert("options".into(), variant(options));
    let (path,): (DBusPath<'static>,) = session
        .method_call(SESSION_IFACE, "Submit", (request,))
        .with_context(|| format!("Submit tile {},{} 失败", tile.x, tile.y))?;
    Ok(path)
}

fn submit_one(
    conn: &Connection,
    session: &Proxy<&Connection>,
    code: &DBusPath<'static>,
    device: &str,
    tile: Tile,
    samples: u32,
) -> Result<Pending> {
    let input = create_resource(
        session,
        "buffer",
        "params",
        INPUT_TTL_MS,
        &params(samples, tile),
    )?;
    match submit(session, code, &input, tile, device) {
        Ok(job) => Ok(Pending {
            tile,
            device: device.to_string(),
            job,
            input,
        }),
        Err(error) => {
            release_resource(conn, &input);
            Err(error)
        }
    }
}

fn poll_job(conn: &Connection, path: &DBusPath<'static>) -> Result<Option<String>> {
    let job = Proxy::new(BUS_NAME, path.clone(), CALL_TIMEOUT, conn);
    let (state,): (PropMap,) = job
        .method_call(JOB_IFACE, "GetState", ())
        .context("GetState 失败")?;
    let name = prop_str(&state, "state").unwrap_or("unknown").to_string();
    let error = prop_str(&state, "error").unwrap_or("").to_string();
    match name.as_str() {
        "succeeded" => Ok(Some(name)),
        "failed" | "cancelled" | "expired" => Ok(Some(if error.is_empty() {
            name
        } else {
            format!("{name}: {error}")
        })),
        _ => Ok(None),
    }
}

fn read_tile(conn: &Connection, path: &DBusPath<'static>) -> Result<(u32, Vec<u8>)> {
    let job = Proxy::new(BUS_NAME, path.clone(), CALL_TIMEOUT, conn);
    let (outputs,): (Vec<DBusPath<'static>>,) = job
        .method_call(JOB_IFACE, "GetOutputs", ())
        .context("GetOutputs 失败")?;
    let output_path = outputs.first().context("任务没有输出")?.clone();
    let output = Proxy::new(BUS_NAME, output_path.clone(), CALL_TIMEOUT, conn);
    let result = (|| -> Result<(u32, Vec<u8>)> {
        let (bytes,): (Vec<u8>,) = output
            .method_call(RESOURCE_IFACE, "Read", (0u64, OUTPUT_BYTES as u64))
            .context("Read 输出失败")?;
        if bytes.len() != OUTPUT_BYTES {
            bail!("输出长度 {}，期望 {OUTPUT_BYTES}", bytes.len());
        }
        let count = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        Ok((count, bytes[4..].to_vec()))
    })();
    let _: std::result::Result<(), _> = output.method_call(RESOURCE_IFACE, "Release", (false,));
    result
}

fn make_tiles(limit: usize) -> Vec<Tile> {
    let mut tiles = Vec::with_capacity((IMG_W / TILE_W * IMG_H / TILE_H) as usize);
    for y in (0..IMG_H).step_by(TILE_H as usize) {
        for x in (0..IMG_W).step_by(TILE_W as usize) {
            tiles.push(Tile {
                x,
                y,
                w: TILE_W,
                h: TILE_H,
            });
        }
    }
    if limit > 0 {
        tiles.truncate(limit);
    }
    tiles
}

fn assemble_image(results: &[TileResult]) -> Vec<u8> {
    let mut image = vec![0u8; (IMG_W * IMG_H * 3) as usize];
    for result in results {
        for row in 0..result.tile.h as usize {
            for col in 0..result.tile.w as usize {
                let src = (row * result.tile.w as usize + col) * 3;
                let dst = (((result.tile.y as usize + row) * IMG_W as usize)
                    + result.tile.x as usize
                    + col)
                    * 3;
                image[dst..dst + 3].copy_from_slice(&result.pixels[src..src + 3]);
            }
        }
    }
    image
}

fn checksum(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    hash
}

fn write_ppm(path: &Path, image: &[u8]) -> Result<()> {
    let mut file =
        BufWriter::new(File::create(path).with_context(|| format!("创建 {}", path.display()))?);
    write!(file, "P6\n{IMG_W} {IMG_H}\n255\n")?;
    file.write_all(image)?;
    Ok(())
}

fn run_once(
    conn: &Connection,
    session: &Proxy<&Connection>,
    code: &DBusPath<'static>,
    tiles: &[Tile],
    devices: &[Device],
    args: &Args,
) -> Result<RunSummary> {
    let parallel = args.parallel.unwrap_or_else(|| (devices.len() * 16).max(2));
    let mut active: Vec<Pending> = Vec::new();
    let mut next_tile = 0usize;
    let mut next_device = 0usize;
    let mut stats: HashMap<String, DeviceStat> = HashMap::new();
    let mut results = Vec::new();
    let mut errors: Vec<String> = Vec::new();

    let start = Instant::now();
    while next_tile < tiles.len() || !active.is_empty() {
        while active.len() < parallel && next_tile < tiles.len() {
            let tile = tiles[next_tile];
            let device = devices[next_device % devices.len()].id.clone();
            next_device += 1;
            next_tile += 1;
            match submit_one(conn, session, code, &device, tile, args.samples) {
                Ok(pending) => active.push(pending),
                Err(error) => errors.push(format!("tile {},{}: {error:#}", tile.x, tile.y)),
            }
        }
        if active.is_empty() {
            break;
        }

        let mut still = Vec::with_capacity(active.len());
        let mut completed = false;
        for pending in active {
            match poll_job(conn, &pending.job) {
                Ok(Some(state)) => {
                    completed = true;
                    if state == "succeeded" {
                        match read_tile(conn, &pending.job) {
                            Ok((count, pixels)) => {
                                let stat = stats.entry(pending.device.clone()).or_default();
                                stat.jobs += 1;
                                stat.rays += count as u64;
                                results.push(TileResult {
                                    tile: pending.tile,
                                    pixels,
                                });
                            }
                            Err(error) => errors.push(format!(
                                "tile {},{} device {}: {error:#}",
                                pending.tile.x, pending.tile.y, pending.device
                            )),
                        }
                    } else {
                        errors.push(format!(
                            "tile {},{} device {}: {state}",
                            pending.tile.x, pending.tile.y, pending.device
                        ));
                    }
                    release_job(conn, &pending.job);
                    release_resource(conn, &pending.input);
                }
                Ok(None) => still.push(pending),
                Err(error) => {
                    completed = true;
                    errors.push(format!(
                        "tile {},{} device {}: {error:#}",
                        pending.tile.x, pending.tile.y, pending.device
                    ));
                    release_job(conn, &pending.job);
                    release_resource(conn, &pending.input);
                }
            }
        }
        active = still;
        if !completed && !active.is_empty() {
            std::thread::sleep(Duration::from_millis(1));
        }
    }
    let wall = start.elapsed().as_secs_f64();
    let rays: u64 = stats.values().map(|stat| stat.rays).sum();
    let score = rays as f64 / 1_000_000.0 / wall;
    let image = assemble_image(&results);
    let checksum = checksum(&image);

    println!(
        "tiles={} samples={} devices={} parallel={} wall={:.3}s rays={} score={:.2} Mrad/s checksum={checksum:016x}",
        results.len(),
        args.samples,
        devices.len(),
        parallel,
        wall,
        rays,
        score
    );
    for device in devices {
        let stat = stats.get(&device.id).cloned().unwrap_or_default();
        let share = if rays > 0 {
            stat.rays as f64 * 100.0 / rays as f64
        } else {
            0.0
        };
        println!(
            "  {} jobs={} rays={} share={:.1}%",
            device.id, stat.jobs, stat.rays, share
        );
    }
    if !errors.is_empty() {
        println!("  errors={}", errors.len());
        for error in errors.iter().take(5) {
            println!("    {error}");
        }
    }

    Ok(RunSummary {
        wall,
        rays,
        score,
        checksum,
        image,
    })
}

fn default_wasm_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../webbench/target/wasm32-unknown-unknown/release/webbench_guest.wasm")
}

fn main() -> Result<()> {
    let args = parse_args()?;
    if let Some(bus) = &args.bus {
        std::env::set_var("DBUS_SESSION_BUS_ADDRESS", bus);
    }
    let conn = Connection::new_session().context("连接会话总线失败")?;
    let manager = Proxy::new(BUS_NAME, OBJECT_PATH, CALL_TIMEOUT, &conn);
    let all_devices = list_devices(&manager)?;
    if args.list {
        for device in &all_devices {
            println!(
                "device {}  name={}  peer={}  backends={}",
                device.id,
                device.name,
                device.peer_id,
                device.backends.join(",")
            );
        }
        return Ok(());
    }
    let devices = resolve_devices(&all_devices, &args.devices)?;
    if devices.is_empty() {
        bail!("没有可用的 wasm 设备");
    }
    let wasm_path = args.wasm.clone().unwrap_or_else(default_wasm_path);
    let wasm = std::fs::read(&wasm_path).with_context(|| {
        format!(
            "读取 guest wasm 失败：{}（先运行 pnpm build:webbench）",
            wasm_path.display()
        )
    })?;
    let tiles = make_tiles(args.limit);
    if tiles.is_empty() {
        bail!("没有 tile 可运行");
    }

    let session_path = create_session(&manager)?;
    let session = Proxy::new(BUS_NAME, session_path.clone(), CALL_TIMEOUT, &conn);
    let code = create_resource(&session, "wasm", "webbench", CODE_TTL_MS, &wasm)?;

    let mut summaries = Vec::new();
    let mut last_image = Vec::new();
    for index in 0..args.runs {
        println!(
            "run {}/{} devices={}",
            index + 1,
            args.runs,
            devices
                .iter()
                .map(|device| device.id.as_str())
                .collect::<Vec<_>>()
                .join(",")
        );
        let summary = run_once(&conn, &session, &code, &tiles, &devices, &args)?;
        last_image = summary.image.clone();
        summaries.push(summary);
    }

    if let Some(path) = &args.ppm {
        write_ppm(path, &last_image)?;
        println!("ppm={}", path.display());
    }
    if let Some(best) = summaries.iter().max_by(|a, b| a.score.total_cmp(&b.score)) {
        let total: f64 = summaries.iter().map(|summary| summary.score).sum();
        println!(
            "summary: runs={} score min={:.2} avg={:.2} max={:.2} Mrad/s wall_avg={:.3}s checksum={:016x}",
            summaries.len(),
            summaries
                .iter()
                .map(|summary| summary.score)
                .fold(f64::INFINITY, f64::min),
            total / summaries.len() as f64,
            best.score,
            summaries.iter().map(|summary| summary.wall).sum::<f64>() / summaries.len() as f64,
            best.checksum
        );
        if best.rays == 0 {
            bail!("没有成功完成任何 tile");
        }
    }

    let _: () = session
        .method_call(SESSION_IFACE, "Close", ())
        .context("Close 会话失败")?;
    Ok(())
}
