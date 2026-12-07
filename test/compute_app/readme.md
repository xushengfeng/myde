# compute_app

MyDE 算力共享的 Rust 测试应用。它通过 D-Bus 调用 `org.myde.Compute`，提交一个最小的 Wasm 任务，并打印每次运行的总耗时、排队耗时、执行/传输耗时和输出校验和。

默认行为是 `--device both`：先在本机跑，如果发现已连接的互联 peer，再在远端跑一遍。

## 构建

```bash
cargo build --manifest-path test/compute_app/Cargo.toml
```

或在项目根目录：

```bash
pnpm build:compute-app
```

产物：`test/compute_app/target/debug/compute_app`。

## 运行

```bash
# 本机 + 自动找第一个远程设备
test/compute_app/target/debug/compute_app

# 只在本机
test/compute_app/target/debug/compute_app --device local

# 指定本机设备
test/compute_app/target/debug/compute_app --device local:wasm

# 只跑第一个远程设备
test/compute_app/target/debug/compute_app --device peer

# 指定远程设备（用 ListDevices 打印的 id）
test/compute_app/target/debug/compute_app --device peer:<peerId>/local:wasm

# 指定 D-Bus 地址（例如桌面内部总线）
test/compute_app/target/debug/compute_app --bus unix:path=/run/user/1000/myde-internal-bus.sock
```

参数：

- `--device both|auto|local|peer|peer:<id>|local:<id>`，默认 `both`
- `--runs N`，默认 3
- `--size BYTES`，默认 65536，最大 4 MiB
- `--bus ADDRESS`，设置 `DBUS_SESSION_BUS_ADDRESS`
- `--list`，只列出设备

## 输出

```text
device local:wasm  name=Wasm  peer=
device peer:abc/local:wasm  name=Wasm  peer=abc
[local] run 1 device=local:wasm total=6.443ms queue=4.000ms run=2.443ms out=1024 checksum=125690
[local] summary: 3 次 total min=2.356ms avg=4.400ms max=6.443ms
[remote] run 1 device=peer:abc/local:wasm total=...ms queue=...ms run=...ms out=1024 checksum=125690
```

- `queue` 来自 `Job.GetState().startedAtMs` 和提交时刻的差。
- `run` 是总耗时减去 queue。
- 远程运行的 `run` 包含代码/输入上传和输出下载；当前 `Job` 不区分传输和计算时间。
- 输出校验和用于确认远端返回的字节与输入一致。

## 前置条件

- 桌面已加载并注册 `org.myde.Compute`。
- 应用从 MyDE 启动时，`DBUS_SESSION_BUS_ADDRESS` 已经是桌面内部总线；从普通终端运行时用 `--bus` 指向桌面总线。
- 远程运行需要两台桌面开启互联并已配对，接收方没有设置 `MYDE_COMPUTE_PROVIDE=never`。
- 远程 WebGPU 仍受 GPU hang 风险限制；测试应用默认只用 Wasm。
