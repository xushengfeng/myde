# webbench_app

把 [WebBench](https://mayfield.github.io/webbench/) 的 smallpt 负载拆成 tile，通过 MyDE 算力 API 分发到本机和已连接的 peer。

WebBench 原生版本用 Emscripten 的 `renderBlock(samples, x, y, w, h)`，并依赖 JS 运行时和 canvas。这里把 `render.cpp` 重写成不依赖 Emscripten 的 Rust Wasm 模块：

- 导出 `memory` 和 `run`，入口无参数；
- 参数从固定偏移 `2 MiB` 读入：`samples, x, y, width, height`；
- 输出从 `2 MiB + 64` 写出：`u32` 射线计数 + 32x24 RGB；
- 没有 WASI、JS glue 或宿主回调，符合算力 API 的 Wasm ABI。

分数沿用 WebBench：

```text
score = 总射线数 / 1e6 / 墙钟秒数   # Megarads/s
```

## 构建

需要 Rust 的 `wasm32-unknown-unknown` target：

```bash
rustup target add wasm32-unknown-unknown
pnpm build:webbench
```

等价于：

```bash
cargo build --manifest-path test/webbench/Cargo.toml --target wasm32-unknown-unknown --release
cargo build --manifest-path test/webbench_app/Cargo.toml
```

产物：

- `test/webbench/target/wasm32-unknown-unknown/release/webbench_guest.wasm`
- `test/webbench_app/target/debug/webbench_app`

## 运行

```bash
# 只在本机跑完整官方参数
test/webbench_app/target/debug/webbench_app --device local --samples 200

# 本机 + 所有已连接 peer
test/webbench_app/target/debug/webbench_app --device all --samples 200

# 快速验证分发；只跑前 32 个 tile
test/webbench_app/target/debug/webbench_app --device all --samples 10 --limit 32

# 指定设备
test/webbench_app/target/debug/webbench_app --device local:wasm --device peer:<peerId>/local:wasm

# 列出设备
test/webbench_app/target/debug/webbench_app --list

# 从普通终端连接桌面内部总线
test/webbench_app/target/debug/webbench_app --device all --bus unix:path=/run/user/1000/myde-internal-bus.sock
```

参数：

- `--device all|local|peer|<id>`，可以重复或逗号分隔；默认 `all`
- `--samples N`，默认 200（官方值）
- `--runs N`，默认 1
- `--parallel N`，同时在途的任务数；默认 `设备数 * 4`
- `--limit N`，只跑前 N 个 tile；默认 0 表示全部 1024 个
- `--wasm PATH`，guest wasm 路径；默认使用构建产物
- `--ppm PATH`，输出 P6 PPM 图片
- `--bus ADDRESS`，设置 `DBUS_SESSION_BUS_ADDRESS`
- `--list`，只列出设备

## 输出

```text
run 1/1 devices=local:wasm,peer:abc/local:wasm
tiles=1024 samples=200 devices=2 parallel=8 wall=...s rays=... score=... Mrad/s checksum=...
  local:wasm jobs=512 rays=... share=...%
  peer:abc/local:wasm jobs=512 rays=... share=...%
summary: runs=1 score min=... avg=... max=... Mrad/s wall_avg=...s checksum=...
```

- `tiles` 是成功完成的 tile 数；用 `--limit` 时不是 1024。
- `share` 是设备贡献的射线比例。
- `checksum` 是对完整 1024x768 图像做的 FNV-1a；相同参数下，本地运行和分布式运行应得到相同 checksum。
- 失败 tile 会打印到 `errors=` 下，仍继续跑完剩余 tile。

## 和官方分数的关系

官方 WebBench 默认按 `navigator.hardwareConcurrency` 开线程，跑满 CPU。MyDE 算力服务默认每个设备只有 **2 个 Wasm Worker**，所以默认分数不能直接和官方 120–140 分比较。

要接近官方分数，启动桌面时提高本机 Worker 数：

```bash
MYDE_COMPUTE_WASM_WORKERS=16 pnpm dev
test/webbench_app/target/debug/webbench_app --device local --samples 200 --parallel 32
```

远程 peer 也要用同样的环境变量启动，它才会贡献更多 Worker。提高 Worker 数后记得同时提高 `--parallel`，否则在途任务不足以占满 Worker。默认值仍是 2，不会影响日常桌面。

在 16 核机器、16 个 Worker、`--parallel 32` 下，完整 1024 tile / 200 spp 的实测约 128 Mrad/s，落在官方 120–140 区间；不同 CPU 和桌面负载会不同。

## 说明

- 每次运行只创建一份代码资源；provider 按 hash 缓存代码，后续 tile 只传参数和输出。
- 每个 tile 独立随机种子，拆分到不同设备不会改变结果。
- 官方 `renderBlock` 的 y 循环是闭区间，24 行 tile 实际计算 25 行，多出的一行计入射线数但不写入输出。guest 保留这个行为，以便分数和官方实现一致。
