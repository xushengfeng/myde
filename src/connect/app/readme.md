# connect 应用层

`src/connect/app` 是 connect 之上的应用层封装。connect 只负责路由和字节；这里定义应用消息、协议版本、可靠流，以及文件和视频接口。

## 协议版本

连接建立后交换一次 `hello`，只统一版本：

```ts
const PROTOCOL_VERSIONS = {
    reg: 1,
    file: 1,
    video: 1,
    clipboard: 1,
    msg: 1,
    window: 2,
    compute: 1,
    fs: 1,
    icon: 1,
} as const;
```

版本不一致时该协议直接不可用，不做字段级降级。文件 offset/hash、视频 codec/分辨率/码率等具体参数在订阅时协商。

## 消息信封

```ts
{
    serverName: "myde.app",
    protocol: "reg" | "file" | "video" | "clipboard" | "msg" | "window" | "compute" | "fs" | "icon",
    v: 1,
    type: string,
    data?: unknown,
    stream?: StreamFrame,
    _?: { messageId, sourceId, path, ... } // connect 路由
}
```

- `reg`：通用 send/request；互联桥在其上用 `collection` 消息同步 registry 列表（通知、媒体、剪贴板、亮度、电源、应用列表 `app.list`、托盘 `tray.list`）。图标/图片字段用 `IconValue` 传输，大图走 `icon` 协议流式拉取；`appIcon` 请求保留给不支持 `icon` 的老对端按需取应用图标（data URL）。set/remove/batch/ref 级的 registry 状态转发还没接入。
- `file`：文件 offer、文件流。
- `video`：视频订阅、control、视频流。
- `clipboard`：剪贴板字节流；元数据走 reg。共享目录里的路径由源端换成虚拟路径，拉取响应的 `meta.paths` 列出替换过的虚拟路径，消费端用自己的设备挂载前缀还原。
- `msg`：临时文本消息；只经 connect 转发，不保存、不补发。
- `window`：窗口共享；窗口列表和输入走普通消息，预览帧走 video。
- `icon`：图标流；图标值可以用内联字符串（data URL / http URL），也可以用 `IconRef` 引用属主设备上的图标源，字节按块走 icon 流拉取，适合大图标，不要求单条消息一次传完。

## 基本用法

```ts
import { createAppClient } from "./app";

const app = createAppClient(connect, {
    capabilities: {
        videoCodecs: [{ codec: "raw", hardware: false }],
    },
});

// send
await app.send("peer", "reg", "ping", { value: 1 });
app.on("reg", "ping", (event) => {});

// request / response
app.onRequest("reg", "add", (request) => {
    const { a, b } = request.data as { a: number; b: number };
    return { ok: true, data: a + b };
});
const result = await app.request("peer", "reg", "add", { a: 1, b: 2 });
```

## 临时消息

```ts
await app.msg.send("peer", "你好");
const off = app.msg.onText((message) => {
    console.log(message.from, message.text, message.time);
});
```

`msg` 只承载一次性文本，不进入 registry、不写磁盘，也不会为断线期间的消息补发。

## 图标

图标值 `IconValue` 是 `string | IconRef`：小图标仍可直接内联 data URL / http URL；大图标或本机文件来源用 `IconRef`（`{ type: "icon", id }`），由属主设备按 id 解析图标源并分块发送。

```ts
import { isIconRef, type IconValue } from "./app";

appB.icon.setResolver((id) => {
    const file = findIconFile(id);
    if (!file) return undefined;
    return {
        mime: "image/png",
        size: file.size,
        read: (offset, length) => file.read(offset, length),
    };
});

const value: IconValue = { type: "icon", id: "tray-icon:foo:rev" };
if (isIconRef(value)) {
    const { blob, mime } = await appA.icon.pull("B", value.id);
    // blob 用于本地展示，或转成 object URL
}
```

- `IconSource.read(offset, length)` 按块读取底层文件/Blob，字节不随 registry 消息一次发送。
- icon 流复用可靠有序流，有 ack 窗背压；`pull` 可传 `signal` 取消、`maxBytes` 限制大小。
- 远端 `IconRef` 只有属主设备能解析；解析不到或对端不支持 `icon` 协议时，调用方退回内联值或占位图标。

## 窗口共享

`window` 协议承载顶层窗口列表、输入和"移动到新显示器"，元数据不进入 registry：

- 源端广播 `window:list`：`{ windows: [{ id, clientId, parent, modal, title, appid, decorated, width, height, states, minSize, maxSize }] }`。
  `clientId` 是源端 wayland 客户端标识（可缺省，老对端不发时为空），接收方按 `clientId`/`appid` 打自动拉取标记；
  `parent`/`modal` 标记子窗口（`xdg_toplevel.set_parent` 的对话框，顶层为空）：接收方把子窗口挂到父镜像上，不给它单独的待拉取 mask/屏；
  `states` 是源窗口当前的最大化/全屏状态，接收方按同样状态打开镜像；`minSize`/`maxSize` 是源客户端自己的内容尺寸限制（逻辑 px，0 表示不限制），和接收方可用区限制一起由接收方窗口管理计算
- 接收端发 `window:input`：`{ window, event }`，event 是 `pointer` / `scroll` / `key` / `text` / `focus` / `close`；
  `text` 是输入法上屏/预编辑 `{ text, preedit }`，源端落成 `input.text`；`focus` 让源客户端跟着镜像窗口获得焦点
- 接收端向源端请求 `window:textInput`：`{ window }`，返回 `{ window, state }`。
  state 是该窗口的 text-input 状态（`supported` / `enabled` / `protocol` / `cursorRect`），
  `cursorRect` 已从 surface 坐标换算成窗口内容坐标，供接收端输入法定位候选窗
- 接收端发 `window:move`：`{ window, display: { width, height, scale, maximized, fullscreen } }`。
  接收方把窗口当作一块新显示器，`width`/`height` 是源窗口应重排到的 surface 逻辑尺寸，
  `scale` 是接收方输出缩放。源端按尺寸重排、跟随 `maximized`/`fullscreen` 状态，
  并用 `window.setScale` 让客户端按接收方缩放重绘，同时把源窗口的本地 content 替换成 mask
- 接收端发 `window:leave`：源窗口恢复原来的尺寸和最大化/全屏状态，不关闭窗口（取消订阅）
- 源端发 `window:startMove`：客户端自绘标题栏开始拖动（`xdg_toplevel.move`），接收方移动本地镜像
- 源端发 `window:state`：源窗口自己改了最大化/全屏（例如客户端标题栏按钮），接收方镜像跟随并回传新尺寸
- 源端发 `window:takeback`：源端用户点了 mask 上的"断开"，接收方关闭本地镜像
- 源端发 `window:cursor`：`{ window, cursor: { kind: "hidden" | "shape", shape? } }`。
  窗口被远端显示器占用时转发客户端光标（`wp_cursor_shape` 枚举名），图像光标没有可共享的 surface，按默认箭头处理
- 预览帧走 video 协议，源端用 `windows.preview()` 取帧，按双方硬件编解码能力从 VP8/VP9/H.264/HEVC/AV1 中协商共同 codec；不可用时回退 raw
- 窗口列表在窗口创建、变化、关闭和 peer 就绪时更新

## 文件

源注册 `FileSource`，接收方用 transferId + offset 拉取：

```ts
appB.file.register({
    transferId: "file-1",
    size,
    read(offset, length) {
        return readFileChunk(offset, length);
    },
});

await appB.file.offer("A", { transferId: "file-1", name: "a.bin", size });

await appA.file.pull(
    "B",
    { transferId: "file-1", offset: 0 },
    {
        async open(meta) {},
        async write(offset, chunk) {},
        async close(meta) {},
        abort(reason) {},
    },
);
```

- `offset` 是文件位置，用于续传；流的字节 offset 仍从 0 开始。
- `write` 写盘完成后才 resolve，流层随后 ack。
- 远端只能拉已经注册/offer 的 `transferId`，不能传任意路径。

## 远程文件系统

`fs` 协议把提供端的一张虚拟文件系统暴露成路径操作，挂载端（通常是 FUSE）只发请求，不关心背后是本地目录还是别的虚拟文件：

```ts
app.fs.serve((from) => providerForPeer(from)); // 提供端，按请求方返回 FsProvider
const entries = await app.fs.client.list("B", "/");
const file = await app.fs.client.open("B", "/a.txt", 2);
const chunk = await app.fs.client.read("B", file.fh, 0, 4096);
await app.fs.client.write("B", file.fh, 0, bytes);
await app.fs.client.release("B", file.fh);
```

操作：`stat`、`list`、`open`、`read`、`write`、`fsync`、`release`、`create`、`mkdir`、`unlink`、`rmdir`、`rename`、`setattr`、`statfs`、`access`。

- 路径是提供端解释的虚拟绝对路径，由 `normalizeFsPath` 校验，拒绝 `..`。
- `read`/`write` 的数据走请求自带的二进制（`AppClient.requestWithBins`），不 base64。
- 错误用 errno 名（`ENOENT`/`EROFS`/`EXDEV` 等）放在 `AppResult.error.code`。
- 提供端按请求方选择 `FsProvider`，所以每台设备看到的导出树可以不同。
- 挂载端打开的句柄由提供端记录，peer 断开时统一 `release`。

## 视频

接收方订阅一次，源按自己的节奏 push：

```ts
appB.video.onRequest(async (from, options) => {
    return {
        accept(options) {
            return { codec: options.codec, width: 1280, height: 720, fps: 30, bitrate: 2_000_000, epoch: 1 };
        },
        start(options, sink) {
            let stopped = false;
            void (async () => {
                for await (const frame of capture(options)) {
                    if (stopped) return;
                    if (!sink.writable) continue; // 编码前跳过，不能丢已编码帧
                    await sink.write(frame);
                }
            })();
            return () => {
                stopped = true;
            };
        },
        requestKeyframe() {},
        setQuality(op) {},
        pause() {},
        resume() {},
    } satisfies VideoSource;
});

const sub = await appA.video.subscribe(
    "B",
    { windowId: "w1", codec: "raw", maxFps: 30, maxBitrate: 2_000_000 },
    {
        configure(meta) {},
        async write(frame) {},
        close() {},
    },
);

sub.requestKeyframe();
sub.setQuality({ maxFps: 15 });
sub.pause();
sub.resume();
sub.close();
```

- 源用 `sink.writable` / `sink.onDrain` 决定是否继续编码；已编码帧不能丢。
- `requestKeyframe`、`setQuality`、`pause`、`resume` 是普通 control 消息，不占数据流窗口。
- `epoch` 变化表示分辨率/编码配置变了，接收方应重建解码器。
- `VideoOptions.codecs` 是接收方按优先级排好的可解码列表，`createAppClient` 之外的两端实现应按本机 WebCodecs 能力生成；源端用 `encoderCodecsFor` 探测可编码列表，再用 `selectVideoCodec` 求交。硬件加速优先，其次按 codec 画质顺序。没有共同项时回退 raw。
- H.264/HEVC 使用 AVC/HEVC 格式时，`EncodedFrame.description` 携带 decoder config 的 base64 description；接收方在首帧前用它配置 `VideoDecoder`。Annex B 不需要该字段。
- 码率/fps 由源端按接收方 `decodeQueue`、`decodeMs` 和发送背压自适应，`VideoSource.setQuality` 只调整上限。`maxBitrate` 是目标码率上限，不是质量指标；源端可以按自己的质量模型（例如 bit/pixel/frame × 像素数 × 编码器目标帧率）换算出实际码率，换算时的帧率必须和写进编码器的目标帧率一致。

## 流层

`StreamHub` 提供可靠有序流：

```
open -> accept/reject -> data -> ack -> end/cancel
```

- 每个流有独立 ack 窗口；`write` 在窗口满时等待。
- 接收方 `onData` 完成后才 ack；async handler 天然形成背压。
- 只有可靠模式，没有 latest/自动丢帧。
- 文件/视频共用同一条底层有序通道；peer 级优先级调度还没做。

## 还没做

- `reg` 的 set/remove/batch/ref 状态转发（等 registry 方案确定）。
- 接入官方桌面/hub。
- peer 级带宽预算和文件/视频优先级调度。
- 文件 hash 校验和更完整的断点续传 UI。
