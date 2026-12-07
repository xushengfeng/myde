# 算力共享 API 设计草案（v1：Wasm + WebGPU 纯计算）

状态：本地 + 互联远程闭环已实现（D-Bus、Resource/Job、Wasm/WebGPU Worker、Connect compute 协议、Rust 测试应用）。授权弹窗、fd/path 和 ONNX 待实现。

定位是“边缘计算”：应用提交一段代码（Wasm 或 WGSL）和输入数据，等待输出数据。没有渲染、没有宿主扩展、没有回调、没有流式输出。

首个版本不引入 ONNX Runtime。ONNX 作为后续可选后端，接入前单独审查依赖来源和打包方式。

## 1. 目标

- 应用通过 D-Bus 提交 Wasm / WebGPU 计算任务，拿回输出数据。
- 只使用 Wasm 和 WebGPU 的计算能力：不提供 WASI、文件、网络、时钟、随机数、DOM、canvas、渲染管线或外部纹理。
- 本机与已配对互联设备组成设备池；可以指定设备，也可以自动选择。
- 代码、输入、输出都是带 id 的资源，有明确的 TTL、传输进度、取消、手动释放和存活判断。
- 数据直接二进制传输：本地 D-Bus `ay`，远程 Connect 二进制流；v1 不引入 fd。
- 应用断开总线、peer 断线、Worker 崩溃时自动回收。

## 2. 非目标（v1）

- 渲染、显示、视频、流式推理、回调式接口。
- ONNX / ONNX Runtime。
- 文件描述符、memfd、dmabuf、零拷贝。
- 任意原生代码、Wasm 线程、共享内存。
- 任务跨设备迁移、抢占、断点续跑、跨桌面重启恢复。
- 资源持久化；资源只存在内存里，TTL 是回收期限，不保证重启后还在。
- 沙箱应用（Flatpak 等）直接访问；后续通过 xdg-desktop-portal 前端暴露。

## 3. 总体结构

```text
App 进程
  │ 控制面：D-Bus 方法/信号
  │ 数据面：ay / Connect 二进制流
  ▼
Compute broker（桌面渲染进程，Node + 桌面 API）
  ├─ 权限与策略            permission.ts / policy.ts
  ├─ 设备目录              device_directory.ts
  ├─ 调度与队列            scheduler.ts
  ├─ 会话/任务/资源        session.ts / resource.ts
  ├─ LocalExecutor  ── Worker 池 ── Wasm / WebGPU
  └─ RemoteExecutor  ── Connect app 协议 ── 对端 broker
```

- broker 在桌面渲染进程：它同时拥有桌面的 D-Bus、设置、温度/电源信息和 `MConnect()`。
- 执行器在 `ComputeExecutor` 接口后面。v1 用 Worker；后续可以换成隐藏渲染进程或原生进程，D-Bus 和调度不变。
- 纯 Node 环境可以运行 broker + Wasm 执行器，用于测试；WebGPU 执行器只在 Electron 中启用。
- 同一个 broker 同时承担计算提供者和请求者两种角色。

## 4. D-Bus 控制面

### 4.1 总线与名字

- 优先使用桌面的应用总线（内部总线，`MYDE_INTERNAL_BUS_ADDRESS`），没有内部总线时使用宿主会话总线。
- 总线名 `org.myde.Compute`，对象 `/org/myde/Compute`，接口版本 1。
- 单实例：申请总线名时不排队；名字已被占用时不注册服务，只记录日志。
- 服务随桌面启动而注册，随桌面退出而消失；没有 D-Bus 激活文件。

### 4.2 方法必须快速返回

`myde-dbus` 的 `dbusIO.call` 有固定 10 秒超时，因此：

- 所有方法只做校验、入队、取本地结果，立即返回。
- 权限询问、远程传输、执行都在后台推进，通过状态和信号通知。
- 应用不能靠一次方法调用等待计算完成。

### 4.3 Manager

接口 `org.myde.Compute.Manager`：

```text
GetInfo() -> a{sv}
  version: u
  enabled: b
  capabilities: as              # "wasm" / "webgpu"
  devices: u
  jobs: u
  limits: a{sv}                 # maxResourceBytes / maxJobBytes / maxJobMs / maxResourceTtlMs ...

ListDevices() -> as
  # 每个元素是一个设备 JSON 对象。myde-dbus 0.5.3 的 server 对 aa{sv}
  # 返回值编码会让 dbus-daemon 断开连接，因此用 as + JSON 保持字段完整。
  # id: "local:wasm" | "local:gpu0" | "peer:<peerId>/gpu0"
  # peerId: 本机为空字符串；kind: "cpu"|"gpu"；name
  # backends: ["wasm"|"webgpu"]；memoryBytes / maxJobBytes
  # state: "available"|"busy"|"paused"|"offline"
  # queueDepth / etaMs / thermalC / power / batteryPercent
  # cachedCode: 已缓存代码 id；freshnessMs: 远程统计年龄

Signal Changed(a{sv})
```

### 4.4 Session

接口 `org.myde.Compute.Session`，每个会话一个对象路径 `/org/myde/Compute/session/<n>`：

```text
CreateSession(options: a{sv}) -> o
  appName: s                    # 仅用于展示；实际身份取自 D-Bus sender
  backends: as                  # 必填，元素只能是 "wasm" / "webgpu"
  device: s                     # "auto"(默认) | "local" | "local:<id>"
                                # | "peer:<peerId>" | "peer:<peerId>/<id>"
  allowRemote: b=false
  remotePeers: as=[]            # 允许的 peer；空表示所有已配对 peer
  priority: s="normal"          # "low" | "normal" | "high"
  idleTtlMs: u=60000
  metadata: a{sv}

GetInfo() -> a{sv}
  grantedBackends: as           # 实际批准的后端
  expiresInMs: u
  jobs: u
  resources: u

CreateResource(info: a{sv}, data: ay) -> o
  # info: { kind: "wasm"|"wgsl"|"buffer", size?: t, ttlMs: u, name?: s }
  # ttlMs 必填，最大 7 天；资源只存在内存里，不保证跨桌面重启持久化
  # data 为空数组时按 size 进入 building 状态，用 Append 写入
  # D-Bus 方法没有可选参数：没有内联数据时也要传一个空 ay

Submit(request: a{sv}) -> o
  kind: s                       # "wasm" | "webgpu"
  code: o                       # Resource，kind 必须是 wasm / wgsl
  inputs: aa{sv}                # { resource: o, name, wasmOffset? / binding? / access? }
  outputs: aa{sv}               # { name, byteLength, wasmOffset? / binding?, ttlMs }
  options: a{sv}
    deadlineMs: u=300000
    queueTimeoutMs: u=120000
    device: s
    retry: s="none"             # "none" | "another-device"
    entrypoint: s               # 默认 "run" / "main"
    workgroups: au              # webgpu，默认 [1,1,1]

CancelJob(jobId: s) -> v
GetJobs() -> as                 # 每个元素是任务 JSON
ResourceAlive(resource: o) -> b
Renew() -> a{sv}                # { expiresInMs: u }
Close() -> v

Signal JobChanged(jobId: s, state: a{sv})
Signal Closed(reason: s)
```

权限：

- `backends` 必填；两个都不选直接 `InvalidArgument`。
- 服务把请求的后端与应用权限求交；结果为空返回 `Unauthorized`。
- 默认权限是两个都允许，暂不弹授权窗；后续按 xdg 的风格增加“勾选 wasm / webgpu，至少选一个”的询问流程。
- 会话的 `grantedBackends` 是后续 `Submit` 的上限；提交未批准的后端返回 `Unauthorized`。

会话绑定 `CreateSession` 的 D-Bus sender（唯一连接名）。应用断开总线时，会话立即关闭，所有任务取消、资源释放。Session 和 Job 对象路径可被同用户的其他进程猜测，因此每个方法都要校验调用 sender 是否等于创建者；不是创建者一律返回 `Unauthorized`。

### 4.5 Resource

接口 `org.myde.Compute.Resource`，对象路径 `/org/myde/Compute/resource/<n>`。代码、输入、输出都是同一种对象，用 `kind` 区分。

```text
GetInfo() -> a{sv}
  id: s                         # 对象路径，作为唯一 id
  kind: s                       # "wasm" | "wgsl" | "buffer"
  name: s
  state: s                      # 见 4.7
  size: t
  transferred: t
  progress: d                   # 0..1，building 时有效；远程看 transfer.progress
  hash: s                       # 代码资源的 sha256；buffer 为空
  expiresInMs: u
  refs: u                       # 正在引用它的任务数
  transfer: a{sv}               # 远程传输信息，见下
  errorCode: s
  error: s

Append(offset: t, data: ay) -> v
Finish() -> v
CancelTransfer() -> v
Read(offset: t, length: t) -> ay
Renew(ttlMs: u) -> a{sv}         # 从当前时间重新计时，最大 7 天
Release(force: b) -> v
Ping() -> b

Signal Changed(a{sv})
Signal Released(reason: s)      # "manual" | "expired" | "session-closed" | "failed"
```

- `transfer`：`{ target: s, jobId: s, direction: "upload"|"download", state: "queued"|"uploading"|"downloading"|"done"|"failed"|"cancelled", progress: d, bytes: t }`。
  - 本地内联或本地 Append 没有 `transfer`。
  - v1 一个资源同一时间只展示一个远程传输；同一资源被多个远程任务复用时，上传一次后复用，进度以当前传输为准。
- `CancelTransfer()` 取消当前 building / uploading / downloading，资源进入 `cancelled`；正在使用该资源的任务失败。
- `Append(offset, data)` 必须按 `transferred` 顺序追加，避免重叠写；`Finish` 校验写满后才进入 `ready`。
- `Release(force)`：
  - `refs > 0` 且 `force = false` → `Busy`，应用应先取消引用它的任务。
  - `force = true` → 取消引用它的任务，再释放。
- `Ping()` 在对象存活时返回 true；对象已释放/过期时调用返回 `NotFound`。不抛错的存活检查用 `Session.ResourceAlive(path)`。
- `Read(offset, length)` 用于读取输出；长度受 `maxReadBytes` 限制，避免一次返回过大。
- 代码资源在 `Finish` 时计算 SHA-256；`hash` 用于远程去重和授权记录。
- 输出资源由 `Submit` 创建，初始为 `pending`，任务成功后变 `ready`；失败则变 `failed`。
- `CreateResource` 的 `data` 为空时必须提供 `size`，否则 `InvalidArgument`。

### 4.6 Job

接口 `org.myde.Compute.Job`，对象路径 `/org/myde/Compute/job/<n>`：

```text
GetState() -> a{sv}
  state: s                      # 见 4.7
  device: s
  queuePosition: u
  etaMs: u
  startedAtMs: t
  errorCode: s
  error: s
  outputs: ao                   # 输出 Resource 路径，Submit 后立即可用

GetOutputs() -> ao
Cancel() -> v
Release() -> v

Signal Changed(a{sv})
```

- 执行本身没有进度；只有状态。传输进度在对应的 Resource 上。
- 输出资源在 `Submit` 时创建并通过 `GetOutputs` 返回，应用可以提前拿到 id、订阅进度。
- `succeeded` 表示所有输出资源都已 `ready`；远程下载也已完成。
- `Release` 只移除任务对象；输出资源继续按自己的 TTL 存活。
- 不提供阻塞等待：应用订阅 `JobChanged` 或轮询 `GetState()`，避免超过 D-Bus 的 10 秒调用超时。

### 4.7 状态

Resource：

```text
building -> ready -> released / expired
    │          │
    ├-> cancelled
    └-> failed

pending -> ready -> released / expired
    │          │
    ├-> failed
    └-> cancelled
```

- `building`：本地 Append 未完成。
- `ready`：数据完整，可用于任务。
- `pending`：输出资源已创建，任务还没产出数据。
- `released` / `expired`：对象被移除。
- 远程上传/下载状态在 `transfer.state` 里，不改变 Resource 的本地状态。

Job：

```text
waiting-approval -> queued -> transferring -> running -> succeeded
                                                  │
                                                  ├-> failed
                                                  ├-> cancelled
                                                  └-> expired
```

- `waiting-approval`：远程 provider 需要用户确认；本地任务直接从 `queued` 开始。
- `transferring`：代码/输入上传，发生在执行前。
- 执行后的输出下载仍然算 `running`，所有输出 Resource 变 `ready` 后才变 `succeeded`。
- 执行超时终止 Worker，任务失败；排队超时变 `expired`。

### 4.8 输入输出绑定

Wasm：

```text
输入：{ resource: o, name: s, wasmOffset: u }
输出：{ name: s, byteLength: t, wasmOffset: u }
```

WebGPU：

```text
输入：{ resource: o, name: s, binding: u, access: "storage"|"read-only-storage"|"uniform" }
输出：{ name: s, byteLength: t, binding: u }
```

- 输入的 `resource` 必须是 `kind: "buffer"` 且 `state: "ready"`；代码资源必须是 `kind` 匹配。
- 输出绑定的 `binding` 从 0 开始；服务用 `auto` layout 生成 bind group。
- uniform buffer 按 16 字节对齐并补齐；storage buffer 按 4 字节对齐。
- Wasm 输入/输出按 `wasmOffset` 读写导出的 `memory`；服务在需要时 `memory.grow`，超过上限则拒绝。

### 4.9 错误名

```text
org.myde.Compute.Error.Disabled
org.myde.Compute.Error.Unauthorized
org.myde.Compute.Error.InvalidArgument
org.myde.Compute.Error.NotFound
org.myde.Compute.Error.Busy
org.myde.Compute.Error.QueueFull
org.myde.Compute.Error.Unsupported
org.myde.Compute.Error.LimitExceeded
org.myde.Compute.Error.NotReady
org.myde.Compute.Error.DeadlineExceeded
org.myde.Compute.Error.ExecutorLost
org.myde.Compute.Error.HashMismatch
org.myde.Compute.Error.TransferCancelled
org.myde.Compute.Error.PeerOffline
org.myde.Compute.Error.PeerRejected
```

## 5. 二进制传输

### 5.1 本地 D-Bus

- v1 用 `ay` 直接携带代码、输入和输出。
- 默认上限：
  - 单个 Resource 4 MiB；
  - 单任务输入合计 4 MiB；
  - 单任务输出合计 4 MiB；
  - 单次 `Read` 1 MiB。
- 超限返回 `LimitExceeded`；这些值进入 `GetInfo().limits`。
- 发送时可以直接传 `Uint8Array`，编码器按字节遍历。接收端当前解码为 `number[]`，客户端转回 `Uint8Array`；这是 v1 上限压到 4 MiB 的原因。
- `myde-dbus` 更新后可以增加 `Uint8Array` 解码快路径，并把上限提高；接口不变。

### 5.2 远程 Connect

- Connect 单条应用消息默认上限 1 MiB，超过会抛 `MESSAGE_TOO_LARGE`。
- 远程二进制走 `bins` / 可靠流，分块建议 256 KiB；仍然没有 fd。
- 4 MiB 上限意味着最多十几块，适合直接按块传输。
- 代码按 SHA-256 去重；provider 已缓存时跳过上传，并复用该 hash 的 Worker 编译缓存。
- 传输进度回写到 Resource 的 `transfer`，并通过 `Changed` 信号节流通知（例如 100 ms 一次）。
- 无进展超过 30 秒视为传输超时，资源 `failed`，引用它的任务失败。

### 5.3 后续扩展

- `myde-dbus` 支持 `h` 后，Resource 增加 `fd: h` 和流式读写；大 WebGPU buffer 不再受 4 MiB 限制。
- path 作为兼容载体保留给不便使用 fd 的客户端。
- 接口字段在 v1 的描述里预留，未启用时返回 `Unsupported`。

## 6. 本地执行器

### 6.1 接口

```ts
interface ComputeExecutor {
    devices(): ComputeDevice[];
    execute(job: RunJob, signal: AbortSignal): Promise<Map<string, Uint8Array>>;
    close(): Promise<void>;
}
```

- `RunJob` 带代码、输入、输出描述、device、deadline，以及可选的 `onPhase` / `onTransfer` 回调。
- `execute` 返回按输出名索引的字节；broker 负责写入输出 Resource。
- `HybridExecutor` 按 `device` 前缀把任务路由到本地 Worker 或 `RemoteCompute`。
- 执行器不接触 D-Bus，也不关心调用者是本机应用还是远端 peer。

### 6.2 Worker 与超时

- Wasm：Worker 池，默认 2 个，每个 Worker 同时只跑一个任务。
- WebGPU：1 个 Worker，串行执行。
- Worker 按 `codeHash` 复用编译结果：Wasm 缓存 `WebAssembly.Module`，WebGPU 缓存 compute pipeline，最多 8 条；队列、缓冲区、linear memory 和 bind group 仍每任务新建。
- 本地任务和远程 provider 共用同一个执行器，因此同一个 Worker 上的编译缓存也共用。
- 超时/取消时终止对应 Worker；同 Worker 上的任务一起失败，broker 重建 Worker。
- Wasm 池里其他 Worker 不受影响；WebGPU 串行，被杀时只有当前任务，排队任务回到队列。
- Worker 崩溃、`device.lost`、OOM 上报 `ExecutorLost`，释放该 Worker 的全部资源。
- 队列任务在 Worker 重建后重新调度；运行中的任务失败，是否重试由 `retry` 决定。

### 6.3 Wasm（纯计算）

模块约定：

- 必须导出 `memory`。
- 必须导出 `options.entrypoint`，默认 `run`，无参数，返回 i32，0 表示成功。
- 输入按 `wasmOffset` 写入 memory；输出按 `wasmOffset` / `byteLength` 读取。
- 唯一允许的导入是 `env.abort`，只用于 trap；不提供 `myde_log`、WASI、文件、网络、时钟、随机数。
- 拒绝 shared memory、线程和 `memory64`。
- 默认单任务内存上限 256 MiB，可配置；deadline 到点终止 Worker。
- 不做 linear memory 复用和模块热替换；每个任务新建 Instance，按 `codeHash` 复用已编译的 `WebAssembly.Module`。

### 6.4 WebGPU（纯计算）

- 代码是 WGSL 源码；只有 compute pipeline，不支持 render pipeline、canvas、外部纹理和 swapchain。
- `entrypoint` 默认 `main`；`workgroups` 默认 `[1,1,1]`。
- 输入按 `binding` / `access` 创建 GPU buffer 并写入；输出按 `binding` 创建 storage buffer，执行后 readback。
- 使用 `auto` bind group layout、compute pipeline、单次 dispatch。
- compute pipeline 按 `codeHash + entrypoint + binding/access 布局` 缓存，最多 8 条；GPU buffer 和 bind group 仍每任务新建，`device.lost` 时清空缓存。
- 限制：绑定数量、单 buffer 大小、单任务总 buffer 大小、workgroup 总数和 shader 长度，均对照 `device.limits` 校验。
- GPU hang 无法在 JS 层可靠恢复：依靠 `device.lost`、Worker 终止和 Chromium 的 GPU 进程看门狗。
- v1 本机 Wasm/WebGPU 默认允许，按应用权限记录；授权弹窗后续接入。远程默认接受，可用 `MYDE_COMPUTE_PROVIDE=never` 关闭（见 7.4）。

### 6.5 进程隔离路线

1. Worker（v1）：实现简单，不阻塞桌面 UI。
2. 隐藏的 Electron 渲染进程：远程任务或不受信任任务需要更强隔离时使用，broker 通过 MessagePort / IPC 通信。
3. 原生 wgpu + wasm 运行时进程：真正的设备枚举、dmabuf、独立 GPU 上下文，不在本次范围。

## 7. 远程执行器（Connect）

### 7.1 协议

在 `src/connect/app` 增加 `compute` 协议，版本 1：

- `PROTOCOL_VERSIONS` 增加 `compute: 1`。
- `StreamProtocol` 增加 `"compute"`。
- `AppCapabilities` 增加 `compute`：设备、backend、最大二进制、已缓存代码 hash、是否接受远程任务。
- 消息：

```text
compute:offer       request  { kind, artifact: {hash, format, size}, inputBytes, outputBytes, deadlineMs }
                    response { accept, cached, queueEtaMs, device, maxJobBytes }
compute:submit      request  { jobId, kind, artifact, inputs, outputs, options }
                    response { accepted, jobId }
compute:job-state   event    { jobId, state, queuePosition?, etaMs?, device?, error? }
compute:cancel      send     { jobId, reason }
compute:release     send     { jobId }
compute:stats       request  # 预留，v1 用 offer 的队列估算
```

- 所有消息只带元数据，二进制走 stream：
  - `kind: "artifact"`：requester → provider，meta `{ jobId, hash, format, size }`。
  - `kind: "input"`：requester → provider，meta `{ jobId, index, name, byteLength }`。
  - `kind: "output"`：provider → requester，meta `{ jobId, index, name, byteLength }`。
- 流方向跟 `StreamHub` 一致：接收方 `request`，发送方 `accept` 后写。
  - artifact/input 的接收方是 provider，所以 provider 发起；
  - output 的接收方是 requester，所以 requester 在 submit 后发起。
- 分块建议 256 KiB，窗口沿用 `StreamHub` 的背压。
- 代码按 SHA-256 校验；校验失败时 provider 拒绝任务并删除临时内容。
- `compute:submit` 立即返回，结果全部走状态事件和输出流。

### 7.2 流程

1. 请求者 `compute:offer` 询问 peer 是否接受、队列 ETA、是否已缓存代码。
2. peer 返回 `accept` / `cached` / 设备 / 最大字节数；v1 默认接受，不做授权弹窗。
3. 请求者 `compute:submit`；provider 创建内部任务后，向请求者发起 artifact/input 流，请求者 accept 后写入。
4. provider 收齐代码和输入后发 `job-state: running`，执行；请求者在 submit 后发起 output 流，provider accept 后写入。
5. provider 写完所有输出并发 `job-state: succeeded`；请求者收齐输出后本机任务才 `succeeded`，输出 Resource 变 `ready`。
6. 任意一端取消/断线，另一端取消任务并清理临时内容。

### 7.3 传输进度与取消

- 每个远程任务的代码/输入/输出在请求者侧对应 Resource 的 `transfer`：方向、目标 peer、进度、字节数；`onTransfer` 回调在每块传输后更新。
- `Resource.CancelTransfer()` 取消 Resource 的本地 building，或任务的信号中止远程流；provider 收到 `compute:cancel` 后释放。
- provider 侧只保留内部临时资源，不暴露成本机应用的 Resource。
- 代码上传成功后缓存在 provider，后续任务命中缓存则跳过 artifact 流；provider 的 `cachedCode` 能力随缓存更新，peer 侧 `ListDevices` 能看到缓存的 hash。
- provider 的代码缓存是内存态，最多 8 条，不随请求者资源 TTL 续期；provider 重启或缓存淘汰后需要重新上传。
- 无进展超时和更细的流控后续补充；当前依赖 Connect 心跳和 `StreamHub` 的窗口。

### 7.4 远程安全默认值

- 只有已配对且当前连接的设备，并且双方都启用 `compute` 才能提交。
- 请求者必须显式 `allowRemote: true`，或用 `device: "peer:<id>"` 指定；默认本地执行。
- provider 默认接受远程任务；设置 `MYDE_COMPUTE_PROVIDE=never` 可关闭。按 peer、按后端的 ask/auto/never 策略和授权弹窗后续接入。
- 远程 WebGPU 的 GPU hang 风险无法完全消除；v1 默认允许，后续默认改为询问。
- 温度、电量、空闲、并发上限对远程和本地一样生效；电池低于阈值时拒绝 WebGPU 任务。

## 8. 权限模型

- 每个应用有 `wasm` / `webgpu` 两个权限位，默认都允许；v1 不弹窗。
- `CreateSession.backends` 是应用选择的后端集合：
  - 空集合 → `InvalidArgument`；
  - 含未知后端 → `InvalidArgument`；
  - 与权限求交为空 → `Unauthorized`。
- 会话的 `grantedBackends` 决定后续 `Submit` 能用的 `kind`。
- 后续按 xdg 风格增加询问：弹窗里勾选 Wasm / WebGPU，至少选一个；一个都不选则拒绝。权限可按应用记住，设置里可改为允许/询问/拒绝。
- 权限是资源/能耗同意，不是安全边界；同一用户会话内的进程无法被 D-Bus 硬隔离。

## 9. 设备选择与算力均衡

### 9.1 设备描述

本机设备由 broker 采集：

- `local:wasm`：CPU 核心拓扑、当前负载、Wasm Worker 队列。
- `local:gpu0`：WebGPU adapter、温度、显存/内存预算。
- 温度/电源：`temperature`、`power`、`powerProfiles` 的现有数据。

远程设备由 peer 的 hello 能力提供，标上 `freshnessMs`；v1 没有周期性 `compute:stats`，队列估算来自 offer。超过 30 秒没有更新的远程设备标记为 `stale`，不参与自动选择，但仍可显式指定。

### 9.2 两级选择

请求者只选“本机设备或哪个 peer”，peer 内部再选自己的本地设备：

- 请求者看到每个 peer 的聚合队列、ETA、网络 RTT/吞吐、代码缓存和策略。
- 显式 `peer:<id>/<device>` 才固定到对端的具体设备。
- peer 的 offer 返回实际选择的设备，避免请求者猜测对端内部负载。

### 9.3 评分

先过滤：

- `kind` 支持、输入输出大小、`allowRemote` / `remotePeers`。
- provider 策略：是否提供、温度/电量、是否空闲、并发上限、peer 配额。
- 请求者策略：device 固定、deadline 是否还够。

再打分：

```text
cost = queueEtaMs
     + transferEstimateMs
     + runEstimateMs
     + energyPenalty
     + thermalPenalty
     + remotePenalty

transferEstimateMs = 代码未缓存 ? size / linkBps : 0
runEstimateMs      = 该设备该代码 hash 的 EMA 运行时间
energyPenalty      = 电池供电时按剩余电量加权；AC 为 0
thermalPenalty     = 超过软阈值后线性增长
remotePenalty      = 远程延迟/数据外发偏好；本地设备取 0
```

- 本地优先：只有本地队列 ETA 超过阈值，或本地不可用，才考虑远程。
- Wasm 代码通常几百 KiB 到几 MiB，传输成本低；远程主要看 RTT 和队列。
- WebGPU 任务按设备串行，队列 ETA 权重更高。
- 滞回：同一应用/代码 3 秒内不来回切换；新设备便宜 20% 以上才换。
- 公平：每应用默认最多 2 个并发，高优先级权重 2，peer 默认 1；按 deficit round-robin 排队。
- v1 不做批处理。

### 9.4 失败与重试

- provider 拒绝：请求者可以在 deadline 内换下一个设备，最多重试 1 次。
- `ExecutorLost`：可重试；deadline 不够时不重试。
- 已经产生部分输出的任务不重试，避免重复副作用。
- 远程 offer 只是估算，provider 仍会在真正提交时做准入；不预留资源。

## 10. 超时与生命周期

### 10.1 默认值

| 项目 | 默认 | 说明 |
| --- | --- | --- |
| 会话空闲 TTL | 60 s | 只在没有任务、没有资源时计时；`Renew` 重置 |
| 代码/输入资源 TTL | 调用者设置 | 最大 7 天；从创建开始计时，不持久化 |
| 输出资源 TTL | 调用者设置 | 最大 7 天；从 `ready` 开始计时 |
| 队列超时 | 120 s | 从提交开始，未开始执行则 `expired` |
| 任务总时限 | 300 s | `deadlineMs`，队列 + 传输 + 执行 |
| 传输无进展超时 | 30 s | 触发资源 `failed`、任务失败 |
| 远程统计刷新 | 5 s | 有活动任务时 |
| 远程统计过期 | 30 s | 自动选择不使用 |
| Connect 心跳 | 8 s | 已有实现 |

具体上限由策略限制，应用传入的值只能更小。资源 TTL 是内存回收期限，不是持久化承诺；桌面重启、崩溃或断电都会丢失资源。

### 10.2 会话

- 绑定创建者的 D-Bus 唯一名。监听 `NameOwnerChanged`，所有者消失时立即关闭会话。
- 会话空闲 TTL 只在没有任务、也没有资源时计时；有资源时由资源自己的 TTL 决定回收，避免 7 天的资源被 60 秒空闲关闭。
- 关闭顺序：取消排队任务 → 通知运行任务取消 → 等待短暂宽限 → 终止 Worker → 释放 buffer、临时内容。
- 桌面退出/崩溃时，D-Bus 连接消失，所有会话随之结束；没有跨重启恢复。

### 10.3 资源

- `CreateResource.ttlMs` 必填；代码/输入从创建开始计时，输出从 `ready` 开始计时。`Renew` 从当前时间重新计时，两者都受 7 天上限约束。
- 被任务引用时资源被 pin 住，TTL 暂停；任务结束后恢复计时。若恢复时已过期，立即释放。
- 资源只存在内存里；桌面重启、崩溃或断电会丢失，不保证持久化。
- 过期/释放时：取消未完成的传输；关闭输出；从会话移除对象；发 `Released` 信号。
- `Release` 在 `refs > 0` 时默认返回 `Busy`；`force` 会先取消引用它的任务。
- 会话关闭时强制释放所有资源，不等 TTL。

### 10.4 任务

- 提交时记录 `deadlineAt = now + deadlineMs`、`queueDeadlineAt = now + queueTimeoutMs`。
- 排队期间到期 → `expired`；运行期间到期 → 终止执行器 → `failed`（`DeadlineExceeded`）。
- 取消是幂等的；已结束的任务再取消返回成功。
- 成功时所有输出 Resource 已 `ready`，任务才变 `succeeded`。
- 任务进入终态后保留 60 秒供客户端查询，之后自动移除；输出资源仍按自己的 TTL 存活。

### 10.5 存活判断

- `Resource.Ping()`：对象存活时返回 true；已释放/过期返回 `NotFound`。
- `Session.ResourceAlive(path)`：即使对象已移除也能返回 false，不抛错，适合客户端做存活检查。
- `Resource.GetInfo()`：返回 `expiresInMs`、`state`、`refs` 和 `transfer`。
- 信号可能丢失，客户端重连或超时后应以 `GetInfo` / `ResourceAlive` 为准。

## 11. 桌面侧 API 与设置

`myde.MSysApi.compute` 供桌面设置、状态面板和授权弹窗使用：

```ts
interface compute {
    init(): Promise<void>;
    getInfo(): Promise<ComputeInfo>;
    listDevices(): Promise<ComputeDevice[]>;
    getJobs(): Promise<ComputeJobSummary[]>;
    getPermissions(appKey: string): Promise<ComputePermission>;
    setPermission(appKey: string, permission: ComputePermission): Promise<void>;
    approveRequest(requestId: string, decision: "once" | "session" | "always" | "deny"): Promise<void>;
    on(event: "devices-changed" | "jobs-changed" | "request" | "error", handler: (data: unknown) => void): () => void;
}
```

权限：

```ts
type ComputePermission = {
    wasm: "allow" | "ask" | "deny";
    webgpu: "allow" | "ask" | "deny";
};
```

设置键（`MSetting`）：

```text
compute.enabled
compute.provide.local          # "always" | "ask" | "never"
compute.provide.remote.wasm    # "ask" | "auto" | "never"
compute.provide.remote.webgpu  # "ask" | "auto" | "never"
compute.use.remote             # "off" | "ask" | "auto"
compute.limits.maxConcurrentPerApp
compute.limits.maxResourceBytes
compute.limits.maxJobBytes
compute.limits.maxJobMs
compute.limits.maxQueueMs
compute.limits.maxWasmMemoryBytes
compute.limits.maxReadBytes
compute.cache.maxBytes
compute.thermal.maxC
compute.thermal.softC
compute.battery.minPercent
compute.permissions.<appKey>.wasm
compute.permissions.<appKey>.webgpu
compute.peers.<peerId>.wasm
compute.peers.<peerId>.webgpu
```

官方桌面设置页增加“算力”分区：开关、本机设备、远程 peer、当前任务、缓存大小、权限记录。涉及系统 API 的改动按现有流程同步到 `desktop/readme.md`。

## 12. 代码落点

```text
src/sys_api/compute/
  design.md
  compute.ts              # broker 服务，D-Bus 注册
  wire.ts                 # a{sv} 解析/校验
  errors.ts               # D-Bus 错误名
  types.ts                # 设备/任务/资源/执行器类型
  session.ts              # 会话/任务状态机，纯逻辑，可测试
  resource.ts             # 代码/输入/输出资源，TTL、传输、释放
  scheduler.ts            # 本机/peer 设备选择
  permission.ts           # 按应用的 wasm/webgpu 权限
  cache.ts                # 内容寻址缓存、SHA-256
  test/

src/renderer/compute/
  executor.ts             # 本地 Worker 池，超时终止
  remote.ts               # Connect 远程请求者 + 提供者，流和缓存
  hybrid.ts               # 按 device 前缀路由本地/远程
  worker.ts               # Worker 入口
  wasm.ts                 # 纯计算 Wasm 执行
  webgpu.ts               # 纯计算 WebGPU 执行

src/connect/app/compute.ts      # 远程协议类型
src/connect/app/protocol.ts     # compute 版本与能力
src/connect/app/stream.ts       # StreamProtocol 增加 "compute"
src/connect/app/client.ts       # 协议分发与 stream
src/connect/app/index.ts        # 导出
src/desktop-api.ts              # MSysApi.compute 类型
src/renderer/view/desktop-loader.ts  # 初始化

test/compute_app/               # Rust D-Bus 测试应用，输出本地/远程耗时
```

外部依赖：

- v1 不要求 `myde-dbus` 改动；`ay` 已经能携带二进制。
- `myde-dbus 0.5.3` 的 server 返回 `aa{sv}` 时编码会让 dbus-daemon 断开连接，因此 `ListDevices` / `GetJobs` 改用 `as` + JSON；其他 `a{sv}` 返回正常。
- 后续 fd 版本再补 `h` 类型、`UNIX_FDS`、`SCM_RIGHTS` 和 `Uint8Array` 解码快路径；接口字段已预留。
- server handler 的 sender 上下文仍建议补上；v1 可以沿用 `appIndicator` 的 `currentSender` 做法，但必须在 handler 入口同步捕获，不能跨 `await` 再读。
- `createAppClient` 现在按 Connect 共享一个 AppClient，并用引用计数管理 dispose；桌面互联和算力不会各自创建一份导致消息重复处理。

## 13. 分阶段

1. 本地闭环：已完成——Manager/Session/Resource/Job、TTL 与释放、Wasm + WebGPU Worker、D-Bus 二进制、Node 测试。
2. 远程闭环：已完成——`compute` 协议、offer/submit、代码/输入/输出流、传输进度、offer 估算、Rust 测试应用。
3. 权限与体验：权限弹窗、设置页、任务/资源面板、温度/电量策略。
4. 后续：fd/path、更高上限、隐藏渲染进程、ONNX 可选后端。

## 14. 待确认

- `Release` 在仍有任务引用时返回 `Busy`（需要先取消任务）已确认。
- 本地单次二进制上限 4 MiB 已确认。
- 资源 TTL 由调用者设置、最大 7 天、不保证持久化，已确认。
- 远程 provider 当前默认接受、`MYDE_COMPUTE_PROVIDE=never` 关闭；后续是否改为默认询问。
- Wasm ABI 用固定 `wasmOffset`、只允许 `env.abort` 导入，是否够用。
- `ListDevices` / `GetJobs` 先用 `as` + JSON；`myde-dbus` 修复后可改回 `aa{sv}`。
