# myde-screencast

MyDE 的 PipeWire 视频源节点。它是 xdg-desktop-portal `ScreenCast` 后端的抓帧落点：
桌面把原始像素推进来，这个模块创建 `Video/Source` 节点，应用（Chrome、OBS、
GStreamer 等）通过 xdg-desktop-portal 的 `OpenPipeWireRemote` 连接。

## 依赖

- `libpipewire-0.3` 开发文件（Debian/Ubuntu: `libpipewire-0.3-dev`，Fedora: `pipewire-devel`）
- 构建时 `libclang`（`pipewire-sys` 用 bindgen 生成绑定）
- 运行时 `libpipewire-0.3.so`；目标桌面本来就在跑 PipeWire

只支持 Linux。编译：

```bash
pnpm build:native   # Rust cdylib -> prebuilds/<platform>-<arch>/index.node
pnpm build          # 再加 dist/ 的 TS 包装
```

## 用法

```ts
import { ScreenCastProducer } from "myde-screencast";

const producer = new ScreenCastProducer();
const stream = producer.createStream({
    width: 1920,
    height: 1080,
    format: "bgra", // Electron NativeImage.toBitmap()，Linux 上为 BGRA
    maxFps: 30,
    name: "myde-monitor",
});

// 应用通过 portal 拿到 stream.nodeId 后连接；消费者出现前抓帧可以跳过。
if (producer.isActive(stream.streamId)) {
    producer.pushFrame(stream.streamId, {
        data: bitmap,          // Uint8Array / Uint8ClampedArray / Buffer
        stride: 1920 * 4,
    });
}

producer.closeStream(stream.streamId);
producer.destroy();
```

窗口 canvas 的 `getImageData()` 是 RGBA，创建流时用 `format: "rgba"` 即可。
`pushFrame` 非阻塞；流不存在或数据长度不够时返回 `false`。消费者没连接时帧仍会留在
最新帧槽里，等消费者连上后再由 `trigger_process` 送出。

## 实现

- `pipewire` crate（libpipewire 的 Rust 绑定），使用 `pw_stream` 的
  `DRIVER | ALLOC_BUFFERS`，每个流在 `add_buffer` 里创建 memfd，`process` 回调把
  最新帧复制进去。
- 协商后必须按实际格式填写 `SPA_PARAM_BUFFERS_size` / `stride`；GStreamer 的
  `pipewiresrc` 按这两个值分配缓冲区，填 0 会报 `error alloc buffers: Invalid argument`，
  表现为 RustDesk 等客户端起流失败（`Element failed to change its state`）。
- 每个 producer 一个后台 PipeWire 线程；JS 线程只持有帧槽和命令通道。
- 原生 API 是过程式的（`createProducer` / `createStream` / `pushFrame` / ...），
  TypeScript 类负责句柄和生命周期。
