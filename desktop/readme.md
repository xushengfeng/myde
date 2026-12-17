# MyDE 桌面实现开发文档

开发流程见[AGENTS.md#桌面实现开发](../AGENTS.md#桌面实现开发)

## 背景介绍

通过electron运行桌面。

实际类似开发传统浏览器单页页面，可以使用浏览器的所有api，但是不需要提供html页面，而是操控已经存在的页面。

尽管运行在electron中，但是考虑到后续整合方便，**屏蔽了nodejs相关的系统操作api，包括fs之类**，统一由`myde`全局变量提供。

在这个框架中，提供了界面窗口渲染和内部的管理，插件需要把提供的数据添加到网页，按需创建壁纸、启动器等，把鼠标键盘等事件发送到框架内。

## 加载机制

启动器读取插件目录的 `package.json`，获取 `main` 字段，动态加载脚本。

不要使用动态加载机制，而是一起打包，建议使用vite。如果加载资源，可以使用`MSysApi.fs`，可以读取插件文件夹下的所有文件。

原生模式和窗口模式可以同时运行（例如在原生模式的终端里启动窗口模式桌面调试）。窗口模式把 Chromium 会话数据（Local Storage、Cache 等）放在 `<userData>/window-session`，`setting.json` 等 myde 配置仍在 `<userData>`：两个 Electron 实例共用同一个会话目录时，后启动的实例同步访问 `localStorage` 会等前一个实例的文件锁，官方桌面启动时初始化 Connect，表现为窗口长时间黑屏。

## myde 全局变量

插件通过 `myde` 访问系统 API：

```typescript
import type {} from "../../src/desktop-api";
const { MSysApi, MRootDir, MInputMap, MUtils } = myde;
```

定义自`src/desktop-api.ts`

## MSysApi

### 创建Wayland服务器

```typescript
const { server, runApp, runAppArgs } = MSysApi.server({ render });
```

### 命令执行

```typescript
const result = await MSysApi.exec("git", ["status", "--short"], {
    cwd: "~/Projects/demo",
    timeoutMs: 3000,
    maxOutputBytes: 256 * 1024,
});
// result: { code, signal, stdout, stderr, stdoutTruncated, stderrTruncated, timedOut, aborted, ok, durationMs }
```

直接以参数数组启动，不经过 shell；需要管道/重定向时显式调用 `/bin/sh -c`。`env` 合并到会话环境（undefined 删除变量），`input` 写入 stdin 后关闭；非零退出码、超时和取消通过结果字段返回，只有参数非法或进程无法启动才 reject。

### 应用管理

```typescript
// 获取桌面应用列表（带缓存，自动监听目录变化）
const apps = await MSysApi.getDesktopEntries();
// [{ name, nameLocal, exec, args, icon, actions? }]
// nameLocal 默认按会话语言（LANGUAGE / LC_ALL / LC_MESSAGES / LANG）匹配 Name[zh_CN] 等本地化字段，
// 也可以显式传入语言列表覆盖：getDesktopEntries(["zh_CN", "zh"])

// 强制刷新缓存
const apps = await MSysApi.refreshDesktopEntries();

// 获取单个应用信息
const app = await MSysApi.getDesktopEntry("firefox");
// app.actions: [{ id, name, nameLocal, icon, exec, args, env? }]
// `Actions=NewWindow;Private;` 声明的动作，args 是保留字段码的参数模板，展开后交给 runAppArgs(action.exec, args, { env: action.env })

// 获取图标 (返回 blob URL，带缓存)
const iconUrl = await MSysApi.getDesktopIcon("firefox", { theme: "breeze" });
img.src = iconUrl;

// 获取环境变量
const env = MSysApi.getEnv();
// { HOME, USER, LANG, XDG_RUNTIME_DIR, ... }
```

### fs

只读虚拟文件系统，基于插件根目录，可以读取插件目录下的内容（类似相对路径），但是不能读取外部的其他系统文件：

```typescript
const fs = MSysApi.fs;

// 读取文件
const text = await fs.readTextFile("config.json");
const data = await fs.readFile("data.bin"); // ArrayBuffer
const dataUrl = await fs.readFileAsDataURL("icon.png");
const blob = await fs.readFileAsBlob("image.png");

// 目录
const files = await fs.readdir("assets");
const entries = await fs.readdirWithTypes("assets");

// 检查
const exists = await fs.exists("file.txt");
const isFile = await fs.isFile("file.txt");
const isDir = await fs.isDirectory("dir");
const stat = await fs.stat("file.txt"); // { size, mtime, isFile, isDirectory }
```

所有方法都有同步版本（如 `readTextFileSync`）。

### nativefs

原生文件系统接口。`list` 列出目录和元数据，`readImage` 只读取图片文件并返回 data URL（默认上限 32MB）。支持绝对路径和 `~`，默认列主目录：

```typescript
const listing = await MSysApi.nativefs.list("~/Documents", { showHidden: false });
// listing.path: 解析后的绝对路径
// listing.entries: [{ name, path, kind, targetKind?, size, mtime, hidden, mime }]

await MSysApi.nativefs.list("/", { showHidden: true });

const imageDataUrl = await MSysApi.nativefs.readImage("~/Pictures/wallpaper.jpg");
// data:image/jpeg;base64,...；只接受 image/*，可用 { maxBytes } 调整大小上限

// 需要读写文件内容时打开受限目录句柄；所有路径相对该目录，不能越界
const root = await MSysApi.nativefs.root("~/Projects");
const entries = await root.list(""); // [{ name, stat }]，stat.mode 含文件类型位
const fh = await root.open("a.txt", 0); // Linux open(2) flags
const chunk = await root.read(fh, 0, 4096);
await root.close(fh);
await root.dispose(); // 关闭所有句柄
```

`root` 会跟随符号链接；解析后落在目录外的链接按不存在处理，避免共享目录通过链接泄漏。元数据操作（`stat`/`list`/`unlink` 等）每次都会校验父目录真实路径，`open` 之后按 fd 读写。

目录项按目录优先、名称自然排序。符号链接的 `kind` 为 `symlink`，指向目录时 `targetKind` 为 `directory`。文件选择器用它列出目录。

`namespace(name)` 返回该桌面自己的可写目录，根目录为 `$XDG_STATE_HOME/myde/<name>`（默认 `~/.local/state/myde/<name>`）。文件路径相对命名空间根，不能越界：

```typescript
const store = MSysApi.nativefs.namespace("official");
await store.writeText("perf/state.json", json); // 原子写，自动创建父目录
await store.appendText("perf/2026-12-03.jsonl", line + "\n");
const text = await store.readText("perf/state.json"); // 不存在返回 null
const files = await store.list("perf");
await store.remove("perf/2026-11-30.jsonl");
```

### fuse

通用 FUSE 宿主。桌面注册 `getattr`、`readdir`、`read`、`write` 等异步回调，由它挂载成普通目录，应用的路径访问会转到这些回调：

```typescript
const hello = Buffer.from("hello world\n");

const volume = await MSysApi.fuse.mount({
    name: "demo",
    fs: {
        async getattr(ctx, path) {
            if (path === "/") return { mode: 0o040755, nlink: 2 }; // 目录
            if (path === "/hello.txt") return { mode: 0o100644, size: hello.length }; // 文件
            return null; // ENOENT
        },
        async readdir(ctx, path) {
            if (path !== "/") return [];
            return ["hello.txt"];
        },
        async read(ctx, path, fh, offset, size) {
            if (path !== "/hello.txt") throw new Error("ENOENT");
            return hello.subarray(offset, offset + size);
        },
        async create(ctx, path, mode, flags) {
            return { stat: { mode: 0o100644, size: 0 } };
        },
    },
});

console.log(volume.mountpoint); // 省略 mountpoint 时在 $XDG_RUNTIME_DIR/myde/fuse/<name>
await volume.unmount();

MSysApi.fuse.list();
MSysApi.fuse.checkEnvironment(); // { available, reason?, fusermount3? }
```

- `mode` 是完整的 POSIX mode（含 `S_IFDIR`/`S_IFREG` 类型位）；省略类型位按普通文件处理。属主/时间等可省略，取当前用户和当前时间。
- 不传 `mountpoint` 时挂载点自动创建，卸载后会删除；传了会自动创建缺失的目录，卸载时保留，目录已有内容时由 `fusermount3` 报错。
- `readdir` 返回名称数组时会对每个名字调用 `getattr` 得到类型/属性；返回 `{ name, kind, stat }` 可跳过这次查询。
- `open`/`opendir` 不实现时按无状态 IO 处理；`O_TRUNC`、`O_APPEND` 等打开语义由文件系统自己在 `open` 里处理。
- 未实现的写操作返回 `ENOSYS`；`create` 不实现时内核会回退到 `mknod` + `open`。
- 回调出错时抛 `MSysApi.fuse.error(MSysApi.fuse.errno.ENOENT)`，或抛带 `code` 的普通错误；其他异常映射为 `EIO`。
- 回调在 FUSE 请求上下文执行，不能同步访问同一个挂载点，否则会阻塞事件循环导致挂载卡死；一律使用异步 API。
- 回调可以返回 Promise，适合访问网络、数据库等慢资源：FUSE 请求会等待 Promise，多个请求可并行；网络调用应自带超时，避免应用一直卡在 read/stat 上。
- 默认只有当前用户可访问；`allowOther`/`allowRoot` 需要 `/etc/fuse.conf` 允许，跨用户权限检查可开 `defaultPermissions` 或实现 `access`。
- `reclaim: true` 会在挂载前把挂载点上残留的挂载（例如上次进程崩溃留下）用 `fusermount3 -uz` 清掉，适合固定挂载点的桌面特性。
- `autoUnmount: true` 让进程异常退出时由 `fusermount3` 自动卸载；默认关闭，因为挂载点突然变空可能让备份/镜像工具误判文件被删除。在 Electron 渲染进程里它可能让挂载调用卡住，官方桌面改用 `reclaim`，不在桌面进程里开 `autoUnmount`。
- 只支持 Linux，需要 `/dev/fuse` 和 `fusermount3`（不依赖 libfuse 运行库）。`checkEnvironment()` 返回不可用原因。

### login

设置系统关机、挂起等，锁屏自己实现

`login("logout")` 通过 loginctl 结束当前登录会话，只在桌面模式下生效（窗口模式的 `XDG_SESSION_ID` 属于宿主会话）。

官方桌面在系统菜单点挂起时先锁屏并熄屏（黑层上屏、DPMS 关闭）再执行挂起，恢复后停在锁屏界面；系统菜单的注销按钮直接结束会话回到登录界面。

### lid

笔记本合盖状态，来自 logind 的 `org.freedesktop.login1.Manager.LidClosed`：

```typescript
await MSysApi.lid.init();
MSysApi.lid.isClosed(); // 当前是否合盖
MSysApi.lid.on("changed", (closed) => {
    // closed=true 合盖，false 开盖
});
```

没有合盖开关的机器始终为 `false`。logind 的 `HandleLidSwitch` 默认可能是 `suspend`，桌面要自己处理合盖时需把 `HandleLidSwitch`（以及 `HandleLidSwitchDocked` / `HandleLidSwitchExternalPower`）设为 `ignore`，否则 logind 会在事件之后挂起系统。官方桌面收到合盖后锁屏并熄屏，开盖回到锁屏界面。

### display

桌面模式（`displayType=desktop`）下控制 wrap 的输出：

```typescript
// wrap 是否支持屏幕电源（只有 DRM 后端会设置 MYDE_WRAP_SCREEN_POWER）
if (MSysApi.display.supports("screen-power")) {
    // screenIndex 缺省表示所有屏幕；winit 后端返回 screens: []
    await MSysApi.display.setScreenPower(false);
    await MSysApi.display.setScreenPower(true);
}

// 屏幕当前模式与可切换模式；refresh_rate 单位 Hz，winit/旧版 wrap 的 modes 为空
const [screen] = await MSysApi.display.getScreens();
console.log(screen.width, screen.height, screen.refresh_rate, screen.modes);

// 切换刷新率（只有 DRM 后端、且 wrap 广告 MYDE_WRAP_SCREEN_MODE=1 时可用）
if (MSysApi.display.supports("screen-mode")) {
    await MSysApi.display.setScreenRefreshRate(0, 120);
    // 或指定完整模式：
    // await MSysApi.display.setScreenMode(0, { width: 1920, height: 1080, refresh_rate: 120 });
}
```

`setScreenPower` 走 DRM connector 的 DPMS，只关显示输出，不挂起系统。官方桌面在锁屏进入息屏状态时先铺黑并等一帧，再关 DPMS；任意输入唤醒时先开屏并吞掉该输入。

桌面模式下 `display` 会自动维持与 wrap 的心跳：wrap 每 3 秒发 `Ping`，但只有桌面入口脚本执行到末尾后 `display` 才回 `Pong`（加载器会自动在入口末尾调用 `display.markReady()`）。桌面初始化抛错或卡住时不会回 Pong，wrap 会在 30 秒启动超时后退出；就绪后页面事件循环卡死超过 10 秒也会退出并释放屏幕，避免最后一帧一直留在显示器上。

控制连接带认证：wrap 的一次性 token 经继承的 fd（`MYDE_WRAP_AUTH_FD`）交给主进程，主进程读出后经 `wrapSocket` / `wrapToken` 两个 URL 参数交给渲染进程，并把 `MYDE_WRAP_SOCKET`、`MYDE_WRAP_AUTH_FD` 从环境里删掉。加载器负责在连接后立刻发 `Auth`，桌面本身不用处理。

官方桌面的退出快捷键（Super+Shift+E、Ctrl+Alt+Delete）在输入聚合层（`dispatchInput`）判定，早于桌面 UI 和状态机，所以即使页面部分逻辑失效，只要输入读取和 JS 事件循环还在就能退出；整个事件循环卡死时则由上面的心跳兜底。锁屏界面按这两个快捷键退出时会同时注销当前登录会话并回到登录界面，解锁状态下只退出桌面进程。

`getScreens` 的 `refresh_rate` 与 `modes` 来自真实输出模式。DRM 下 wrap 启动时会在 EDID 首选分辨率里选刷新率最高的模式，`wp_presentation` 的 `refresh` 也跟随当前输出，而不是固定 120Hz。官方桌面的 `ScreenManager` 已提供 `getResolution()` / `getResolutions()` / `setResolution()` 和 `getRefreshRate()` / `getRefreshRates()` / `setRefreshRate()`，切换后会把新模式同步给 wayland server 的 `outputs.set`，分辨率变化时还会重设窗口尺寸并让最大化窗口重新 configure；设置窗口的"显示 → 分辨率 / 刷新率"就是这些接口的入口。

### media

mpris，获取正在播放的媒体相关信息，并控制播放暂停等

播放器出现/退出会发出 `new-player` / `remove-player`；单个播放器的元数据和播放状态变化可通过 `onMetaChange` / `onStatusChange` 订阅。官方桌面写 `media[].set[].cover` 前会把本地封面路径读成 data URL，`http(s)` 封面保持 URL。

### notification

通知

新通知发出 `new`，用户或应用关闭通知时发出 `closed`，通知操作被触发时发出 `action`。桌面关闭通知用 `close(id, reason)`，触发操作事件用 `invokeAction(id, actionKey)`

本机代码也可以用 `notify({ summary, body?, app_name?, app_icon?, actions?, hints?, expire_timeout?, replaces_id? })` 直接发送通知并返回通知 id；与 D-Bus `Notify` 共用同一套 id 分配/复用、超时、`new` 事件和 `NotificationClosed` 信号处理。

`Notify` 的 `expire_timeout` 由 API 自动处理：`>0` 使用该毫秒数，`0` 不自动过期，`-1` 使用默认值；默认值可在 `init({ defaultTimeout })` 时设置，也可用 `setDefaultTimeout(ms)` 修改。超时关闭会发出 `closed(id, 1)`，并发送 D-Bus `NotificationClosed` 信号；用户关闭是 `2`，`CloseNotification` 是 `3`。`replaces_id` 指向不存在的通知时会分配新 id。

官方桌面的 `notification[].set[]` 已导出 `appName`、`appIcon`、`image`、`actions`、`hints`、`expireTimeout`、`replacesId`、`closed`、`reason`；`appIcon` 和 `image` 都已转成可直接显示的来源（本地 data URL，互联同步的大图标/大图为 `icon` 流拉取后的 blob URL）。下拉面板和 OSD 都显示应用图标；应用通过 `image-data` / `image_path` 等 hint 提供大图时，条目左侧显示大图，原始应用图标缩成右上角角标。图标和图片共用同一个方槽位，应用图标带白底圆角容器，大图保持原比例、不做圆角裁切；来自互联设备的通知在图标/图片区右下角显示连接图标；没有图标和图片时用连接图标占住图标区。应用图标先取 `app_icon`，为空或解析不到时用 `desktop-entry` hint 查 `.desktop` 的图标（文件名匹配忽略大小写，Firefox/Slack 只给这个 hint）；`image-data` / `icon_data` 的像素按 gdk-pixbuf 的 RGB/RGBA 顺序解析。`image` hint 的原始像素不再放进 registry，避免单条通知超过互联消息上限。通知不区分活动与历史；关闭后的通知留在列表里作为历史，面板项的删除对活动通知先 `close(id, 2)` 再移除，对历史项直接移除；清空按钮逐项执行同样的删除逻辑。

### portal

xdg-desktop-portal 后端（`org.freedesktop.impl.portal.desktop.myde`）。当前实现 `FileChooser` 的 `OpenFile` / `SaveFile` / `SaveFiles`，`Screenshot` 的 `Screenshot` / `PickColor`，`ScreenCast` 的 `CreateSession` / `SelectSources` / `Start` / `Session`，`RemoteDesktop` 的 `CreateSession` / `SelectDevices` / `Start` / `Notify*`，权限对话框 `Access`，以及 `Inhibit`；由系统的 xdg-desktop-portal 前端转发，桌面只负责弹窗和返回用户选择。

```typescript
const portal = MSysApi.portal;

portal.on("fileChooser.request", async (req) => {
    // req.mode: "open" | "save" | "save-many"
    // req.filters / req.choices / req.currentFolder / req.currentName ...
    const places = await portal.browse.places();
    const listing = await MSysApi.nativefs.list(req.currentFolder ?? places[0].path);
    const entries = listing.entries;

    // 用户确认后返回绝对路径，后端负责转成 file:// URI
    const result = await req.accept({
        paths: ["/home/me/file.txt"],
        choices: { encoding: "utf8" },
        currentFilter: req.filters[0],
    });
    if (!result.ok) console.warn(result.error);

    // 用户关闭窗口：await req.cancel()
    // 应用调用 Request.Close：req.onCancel(() => closeDialog())
});
```

- 目录枚举用 `MSysApi.nativefs.list`；portal 自带的 `browse` 也保留 `list` / `stat` / `places` / `home` / `matchFilter`，不提供 `readFile`
- `accept` 的路径由后端校验：打开要求存在，保存要求父目录存在、文件本身可以不存在
- `parent_window` 用 xdg-foreign 导出的句柄解析（`server.windows.lookupExport`）；应用没导出或句柄失效时，文件选择器挂到当前聚焦窗口；模态按请求的 `modal` 处理，由桌面用自己的窗口遮挡
- 需要系统安装 xdg-desktop-portal，并安装 `assets/portal` 里的 `myde.portal` 和 `myde-portals.conf`；会话设置 `XDG_CURRENT_DESKTOP=MyDE`。开发测试用 `XDG_DESKTOP_PORTAL_DIR` 指向 `assets/portal/portals`，不要改系统配置
- 默认启动私有 dbus 和 xdg-desktop-portal，MyDE 启动的应用会连到私有总线，不影响宿主 portal；用 `--no-internal-portal` 或 `MYDE_INTERNAL_PORTAL=0` 关闭，测试实例默认关闭
- 总线归属用 `--bus-mode=internal|mixed|external` / `MYDE_BUS_MODE` 选择，默认 `mixed`：`internal` 连输入法也走私有总线，`mixed` 只有输入法走宿主，`external` 不启动私有总线、全部走宿主

### screenshot

截取桌面输出（所有窗口、壁纸、面板，不包含系统光标）。需要 Electron 渲染进程。

```typescript
// 整个桌面；HiDPI 下 png 的实际像素尺寸会大于 CSS 尺寸
const image = await MSysApi.screenshot.capture();
// 只截一块区域（CSS px，相对页面左上角）
const area = await MSysApi.screenshot.capture({ rect: { x, y, width, height } });
// 写到 <Pictures>/Screenshots，重名自动加序号
const saved = await MSysApi.screenshot.save(image); // { path, uri }
```

portal 的 Screenshot 后端：

```typescript
portal.on("screenshot.request", async (req) => {
    // req.interactive / req.target / req.permissionStoreChecked
    const image = await MSysApi.screenshot.capture({
        rect: req.target === "active-window" ? activeWindowRect() : undefined,
    });
    const result = await req.accept(image, { directory: "/home/me/Pictures/Screenshots", name: "shot.png" });
    // if (!result.ok) await req.fail(result.error)
});

portal.on("screenshot.pickColor", async (req) => {
    // 等用户点一个像素，返回 sRGB 0..1
    await req.accept([0.2, 0.4, 0.8]);
});
```

- **默认行为**：官方桌面没有监听 `screenshot.request`，所以任何应用截屏都直接拿全屏、无确认，后端保存到图片目录后返回 URI
- 没有 `screenshot.request` 监听者时，后端直接截全屏并保存，应用无需桌面配合也能用
- `accept` 由后端把 PNG 写到图片目录（缺省 `<Pictures>/Screenshots`）并返回 `file://` URI；`cancel()` = 用户取消，`fail()` = 内部错误
- `interactive` 和 `permission_store_checked` 目前只解析，不改变默认的“直接整屏”行为
- 截屏目标默认只广告 `screen`。桌面能处理窗口/区域选择时，在收到请求前调用 `portal.setScreenshotTargets(["screen", "window", "area", "active-window"])`
- `PickColor` 需要桌面自己做取色 UI；没有 `screenshot.pickColor` 监听者时请求失败
- 前端只有在配置了 `Access` 后端时才会提供 Screenshot portal，所以 `myde.portal` 里两个接口必须一起声明

### screencast

录屏 portal。`CreateSession` / `SelectSources` 只记录会话选项，`Start` 时发出
`screencast.request`，桌面选择源并调用 `accept` 后由 `MSysApi.screencast` 创建 PipeWire
节点：

```typescript
portal.on("screencast.request", async (req) => {
    // req.sessionId / req.appId / req.types: ("monitor" | "window")[]
    // req.multiple / req.cursorMode / req.restoreData
    const result = await req.accept([{ type: "monitor" }], { frameRate: 30 });
    if (!result.ok) return req.fail(result.error);
    // result.session: { id, appId, streams, stop(), onStop() }
    // 用户点“停止录制”时 result.session.stop()
    // 应用关闭 Session 时 onStop("app") 触发
});
```

- `monitor` 源在**主进程**用 `webContents.capturePage()` 抓帧，BGRA；`window` 源在**渲染进程**用 `server.windows.preview()` 的窗口 canvas，RGBA，不带遮挡/桌面光标
- 每个源创建一个 PipeWire `Video/Source`；`streams` 里的 `nodeId` 就是 portal `Start` 返回给应用的值。当前广告 `version=3`（不处理 restore token）、`AvailableSourceTypes=monitor|window`、`AvailableCursorModes=hidden|embedded`；只录视频，不含音频
- 应用（如 OBS）默认请求 `hidden`，所以 hidden 必须一起广告，否则前端在 `SelectSources` 阶段直接拒绝，桌面收不到请求
- 应用关闭 Session 时，仍在等用户选择的 Start 请求会一起结束（response=1），桌面收起选择器
- 没有 `screencast.request` 监听者时，后端 `acceptDefault()` 直接整屏，但只在请求允许 monitor 时；否则返回错误。这是后端的兜底，不是官方桌面的默认
- `accept(sources, { allowAnyType: true })` 可以跳过 `SelectSources` 的 `types` 限制，让桌面在关闭选择器时对 window-only 请求也给整屏

**官方桌面默认行为（`desktop.screencastPicker=false`）**：

| 应用请求 | 返回的源 |
| --- | --- |
| `multiple=false` | 一个整屏源，不看 `types`（window-only 也给整屏） |
| `multiple=true`，允许 monitor | 一个整屏源（MyDE 只有一个输出） |
| `multiple=true`，允许 window | 当前所有顶层窗口，每个窗口一个源 |
| `multiple=true`，同时允许 monitor/window | 整屏 + 所有窗口（内容有重叠） |
| `multiple=true`，没有匹配窗口 | 回退为一个整屏源 |

整屏不弹窗、不做权限确认；每个源一条流，按顺序出现在 `streams` 里。设置 → 录屏 →
“选择录制源”打开选择器后，`multiple=false` 点击即选，`multiple=true` 多选后点“共享”；
`Escape` 或点遮罩取消。

- MyDE 光标画在桌面页面里，monitor 源的帧在两种光标模式下都会包含光标；窗口 canvas 本身不含光标
- Chromium/Electron 一次分享会开多个 ScreenCast 会话（预览缩略图 + 实际采集）；选择器打开时每个会话都会弹一次，这是应用侧行为，不是后端重复弹窗

### remoteDesktop

远程控制 portal，实现 `org.freedesktop.impl.portal.RemoteDesktop` **v1**：只支持 D-Bus
`Notify*` 输入，不提供 `ConnectToEIS` / libei。远程会话和 ScreenCast 共用同一个 session。

```typescript
portal.on("remoteDesktop.request", async (req) => {
    // req.sessionId / req.appId / req.types / req.multiple / req.cursorMode
    // req.devices: ("keyboard" | "pointer" | "touchscreen")[]
    const result = await req.accept({
        // 整屏用 { type: "monitor" }；单窗口用 { type: "window", id: handle, rect }
        sources: [{ type: "window", id: handle, rect }],
        devices: req.devices,
        // 绝对坐标和滚轮量是 0..1，按键是 evdev keycode
        onInput: (event) => router.handle(event),
    });
    if (!result.ok) return req.fail(result.error);
    // result.session: { id, appId, streams, devices, stop(), onStop() }
});
```

- 应用流程：`RemoteDesktop.CreateSession` → `RemoteDesktop.SelectDevices` →
  `ScreenCast.SelectSources`（同一个 session）→ `RemoteDesktop.Start`；`Start` 结果同时带
  `streams` 和 `devices`
- `devices` 位：keyboard=1、pointer=2、touchscreen=4；`AvailableDeviceTypes=7`
- 没有 `remoteDesktop.request` 监听者时直接失败，不会自动放行；远程控制必须由桌面确认
- `NotifyPointerMotionAbsolute` / `NotifyTouch*` 的坐标按流的 logical size 归一化成
  0..1 再交给桌面，`NotifyPointerAxis` 的滚动量也一样；整屏流对应桌面页面坐标，窗口流
  对应窗口内容区，桌面再按目标当前尺寸反算
- 输入最终由桌面决定落点：官方桌面整屏模式把事件送进自己的本地输入管线（面板、窗口
  装饰、快捷键都可用），窗口模式固定路由到选中的窗口并按内容区换算坐标
- 指针按钮是 evdev 码（`BTN_LEFT` 等）；键盘同时支持 `NotifyKeyboardKeycode`（evdev）
  和 `NotifyKeyboardKeysym`（按 US 布局换算，大写/符号自动补 Shift；非 ASCII 字符应用应走剪贴板）
- 只共享视频，不含音频；`Notify*` 每个事件一次 D-Bus 调用，低延迟的 EIS 路径留到以后
- 输入 seat 由桌面决定：`window.inputSeats` 查询窗口实际 bind 的 seat，优先 `seat1`，
  只 bind `seat0` 的客户端（Chromium/Electron）回退 `seat0`
- 官方桌面的远程选择器同时提供整屏和窗口；应用只请求 `monitor` 时也能选窗口（`allowAnyType`）

### access

前端的权限对话框。需要用户确认时发出 `access.request`：

```typescript
portal.on("access.request", async (req) => {
    // req.title / req.subtitle / req.body / req.denyLabel / req.grantLabel / req.icon / req.choices
    const allow = await showDialog(req);
    if (allow) await req.accept({ remember: "true" });
    else await req.deny();
});
```

没有 `access.request` 监听者时默认允许（权限记录与控制后续在 myde 侧做）；`accept()` = response 0，`deny()` = response 1。

### inhibit

会话抑制 portal，实现 `org.freedesktop.impl.portal.Inhibit`。`Inhibit(handle, app_id, window, flags, options)` 立即接受请求并在 `handle` 上导出 `org.freedesktop.impl.portal.Request`；应用关闭 portal 请求（前端调用后端 `Request.Close`）时释放。支持 flags 位 `1` logout、`2` user switch、`4` suspend、`8` idle；当前 `idle` 位接入桌面空闲自动锁屏（与 Wayland idle-inhibit 合并生效），其余位只记录不阻断系统操作。`CreateMonitor` 创建监控会话对象（`Session.Close` 清理），`QueryEndResponse` 空实现。

```typescript
portal.on("inhibit.changed", (inhibited) => {
    // 当前是否有应用持有包含 idle 位（8）的抑制请求
});
// 也可直接读取 portal.isIdleInhibited()
```


### polkit

polkit 认证前端 agent。主进程启动最早阶段会拉起一个 session helper 进程（在 Electron 把主进程搬进 `app-*.scope` 之前），helper 留在登录会话里、等桌面报告 UI 就绪后注册会话级 agent；需要用户认证时 polkitd 调用 agent，事件经主进程转到桌面，密码等输入再回传。PAM 由 `polkit-agent-helper-1`（socket 激活或 setuid helper）完成，API 不包含 UI。`MYDE_SESSION_HELPER=0` 可关闭 helper。

```typescript
const polkit = MSysApi.polkit;

polkit.on("auth-request", (req) => {
    // req.id 进程内唯一；req.actionId / req.message / req.iconName
    // req.identities / req.details / req.command / req.vendor / req.vendorUrl
    // req.selectedIdentity
    openDialog(req, {
        onSubmit: (password) => req.submitPassword(password),
        onSelectIdentity: (id) => req.selectIdentity(id),
        onCancel: () => req.cancel(),
    });
});
polkit.on("auth-prompt", (req, prompt, echo) => {
    // echo=false 时输入密码；echo=true 是普通输入（如用户名）
    updateDialog(req, prompt, echo);
});
polkit.on("auth-info", (req, message) => updateInfo(req, message));
polkit.on("auth-error", (req, message) => updateError(req, message));
polkit.on("auth-identity-changed", (req, identity) => updateIdentity(req, identity));
polkit.on("auth-end", (req, { success, cancelled }) => closeDialog(req));

// 监听都装好后再告诉 helper 可以接收认证；提前注册会把会话里的认证抢过来却没人应答
polkit.ready();
```

- 只处理 `unix-user` 身份；默认选中当前用户，`selectIdentity` 会重启 PAM 会话
- 同一时间只处理一个请求，后续请求排队；当前请求结束后才会为下一个发出 `auth-request`
- `req.id` 是进程内唯一编号（不是 polkit cookie），用于日志和自建状态表；`auth-end` 可能来自没发出过 `auth-request` 的排队请求，按 `id` 忽略即可
- `req` 只在 `auth-request` 之后可用；`submitPassword` 应在 `auth-prompt` 回调里调用，且每次 prompt 只调用一次（helper 的 stdin 会缓存，提前或重复发送会被后续 PAM 问题消费）；`cancel` / `selectIdentity` 可在 `auth-request` 到 `auth-end` 之间调用；`auth-end` 之后所有操作静默无效
- helper 收到 `polkit.ready()`（经 IPC 转成 helper 的 `arm`）之后才注册 agent；在此之前会话里的认证仍由应用自己的终端 agent/宿主 agent 处理，不会因为 myde 没有对话框而失败
- 注册后覆盖会话内所有进程（包括应用派生的子进程）；helper 不在会话里（例如从没有 logind 会话的环境启动）时，会话按 polkitd 的方式查找（PID → 用户 display session → `XDG_SESSION_ID`），失败则退化为按进程（`unix-process`）注册，`runApp` 启动的应用会再按应用 pid 补注册
- 桌面模式的应用由 helper 代 `runApp` 启动（`MSysApi.session.spawnApp`），因此应用和终端里再派生的命令都在会话里；helper 不可用时回退到本地 spawn
- 只有桌面模式（`runAsDesktop`）启动 helper；窗口模式的认证交给宿主桌面，避免抢占宿主 agent
- 认证依赖 `polkit-agent-helper-1`（`/run/polkit/agent-helper.socket` 或带 setuid 的 helper）
- 无 system bus / 无 logind 时只告警，退化为按进程注册；helper 起不来时 `MSysApi.session.available` 为 `false`，应用走本地 spawn。polkitd 重启后会自动重新注册

### verifyUserPassword

判断当前用户输入密码是否正确，用于锁屏，底层是pam

多次错误会导致验证锁定（视pam设置而定）

### fingerprint

fprintd 指纹识别，用于锁屏等需要验证当前用户的场景：

```typescript
await MSysApi.fingerprint.init();
const device = await MSysApi.fingerprint.getDefaultDevice();
if (device) {
    // 空字符串表示当前进程用户；查询其他用户需要 polkit 授权
    const fingers = await device.listEnrolledFingers("");
    if (fingers.length > 0) {
        device.on("verify-status", ({ result, done }) => {
            if (result === "verify-match") {
                // 验证成功，之后调用 verifyStop / release
            }
        });
        // 设备同一时间只能被一个客户端 claim，锁屏显示时占用，离开锁屏要 release
        await device.claim("");
        await device.verifyStart("any");
    }
}
```

`verify-status` / `enroll-status` 的 `result` 是 fprintd 的 `verify-*` / `enroll-*` 字符串，`done` 表示这次验证/录入结束；`finger-selected` 是 `VerifyStart("any")` 选中的手指，`finger-present` 表示手指是否放在传感器上。验证结束（包括不匹配）后要 `verifyStop()` 再重新 `verifyStart("any")` 才能继续。

`isAvailable()` 判断是否已初始化和有设备，`hasEnrolledFingers()` 查默认设备上当前用户是否录入；两者都不代表当前能立即开始验证。

需要持续验证时用 `verifySession()`，多个消费者共享同一条验证流：

```typescript
const session = MSysApi.fingerprint.verifySession();
session.on("state", (state) => {
    // state.result：match / no-match / retry / disconnected / unknown
    // state.rawResult：fprintd 原始 verify-* 字符串
    // state.owners / active：当前还有哪些命名空间在申请
});
const lease = session.acquire("lock", { ttlMs: 30_000 });
// 用完结束自己的申请；最后一个 owner 结束时才 VerifyStop/Release
await lease.release();
```

每个 owner 是租约，超时会从 `owners` 移除并发出 `timeout`；需要继续的一方重新 `acquire()`。验证失败后会话会在还有 owner 时自动快速重试，匹配成功后结束本次会话并清空所有 owner。

fprintd 没有设备热插拔信号，插入指纹仪后调用 `refreshDevices()` 重新枚举，会发出 `device-added` / `device-removed`。错误信息是 `[net.reactivated.Fprint.Error.Xxx] 消息` 形式，`fingerprintErrorName()`（从 `src/sys_api/fingerprint` 引入）可以取出 `Xxx`，官方桌面用它在遇到 `AlreadyInUse` 时稍后重试。

官方桌面把指纹会话封装在 registry 里：`fingerprint.verify.request` / `fingerprint.verify.stop` 以命名空间申请和结束，多个命名空间共享同一条验证流和 claim，最后一个命名空间结束时才 `VerifyStop`/`Release`；每个命名空间是一个租约，超时后自动移除并发布 `reason: "timeout"`，需要继续的一方重新 request。锁屏在显示时以 `lock` 申请，息屏、解锁时停止。不匹配后只 `VerifyStop`、保留 claim 快速重试，连续失败或租约结束时才释放；所有设备调用带超时，fprintd 重启或设备状态异常时丢弃缓存并重新初始化，避免一次卡住的调用让锁屏指纹永久失效。

### tray

拖盘

托盘项新增/移除发出 `new` / `remove`，菜单变化发出 `menuUpdate`，图标、标题等属性变化发出 `changed`。官方桌面写 `tray[].set[].icon` 和菜单项图标前会把图标转成可显示来源；托盘项列表随互联同步到其它设备，小图标内联，大图标通过 `icon` 协议流式拉取。

`init()` 会在当前会话总线上提供 `org.kde.StatusNotifierWatcher`（内部总线模式下由 MyDE 自己承担 watcher；外部已有 watcher 时排队并使用已有的那个），应用通过 `RegisterStatusNotifierItem` 注册托盘项；项所属连接断开后自动移除。

### power

电量获取，包括笔记本电池、蓝牙设备电源等

监听 UPower 的 `PropertiesChanged` 和 `DeviceAdded`/`DeviceRemoved`：设备属性变化时 `powerDevice` 发出 `changed`，设备增减时 `power` 发出 `device-added`/`device-removed`，桌面可据此实时刷新电量

`powerDevice.isCharging()` 返回是否正在充电；`powerDevice.getOnline()` 读取 UPower `Online`，对 `Line Power` 设备表示是否接通市电（其他类型没有接入供电语义）

`powerDevice.getEnergyRate()` 返回 UPower 的 `EnergyRate`（W），`EnergyRate` 变化时发出 `energy-rate-changed`；`getEnergy()` 返回 `Energy`（Wh）。插电、非电池设备或设备不报告时可能为 0

### powerProfiles

性能模式，来自 power-profiles-daemon。`init()` 会依次尝试新版 `org.freedesktop.UPower.PowerProfiles` 和旧版 `net.hadess.PowerProfiles`，都不可用时返回 `false`

`getProfiles()` 返回当前机器支持的模式（通常是 `power-saver` / `balanced` / `performance`），`getActiveProfile()` / `setActiveProfile()` 读写当前模式，外部切换时发出 `changed`

### blue

蓝牙设备，包括显示连接设备、记住的设备、设备连接断开

适配器属性变化发出 `adapter-changed`，设备属性变化发出 `changed`，设备增减发出 `device-added`/`device-removed`

`refresh()` 重新读一次 BlueZ 的设备表，补上漏掉的增减（例如外部配对、bluetoothd 重启），并发出对应的 `device-added`/`device-removed`

### network

主要查看无线网络连接名称，包括设备连接和断开，还没有开发新连接

NetworkManager 属性变化发出 `changed`；无线设备属性、接入点增减和接入点属性变化分别发出对应事件

桌面模式下会自动注册 NetworkManager secret agent：agent 在系统总线上实现 `org.freedesktop.NetworkManager.SecretAgent`，密码通过 `MSysApi.secretStorage` 读写。item 沿用 KDE plasma-nm 的 `org.qt.keychain` 属性（`server=Network Management`、`user={connection-uuid};{setting-name}`），所以能读取 KWallet 里已有的 Wi-Fi 密码。没有已保存密码时，agent 调用 `networkSecretAgent.setRequestSecret()` 设置的回调让桌面输入。`MYDE_NM_AGENT=0` 可关闭注册；测试模式不注册。

`secretStorage` 默认同时尝试两条会话总线，按顺序回退：

1. 宿主会话总线：登录管理器 / `pam_kwallet5` 在登录时启动并解锁的 ksecretd，钱包在 `~/.local/share/kwalletd`。
2. myde 内部总线：`userData/portal/data` 下复制过去的钱包。

宿主总线没有 Secret Service，或没有对应 item 时，才查内部总线。`MYDE_SECRET_BUS=host` 只用宿主，`MYDE_SECRET_BUS=session`（或 `internal`）只用内部。两条总线上的 keyring 是独立实例，宿主总线上的解锁不会自动作用于内部总线。

`MSysApi.secretStorage` 指向第一份可用的 store；agent 内部使用完整的集合，`SaveSecrets` 尽量写回原来有 item 的那条总线。没有可用 keyring 时 `init()` 不报错，查询/写入时会重试连接，因此 agent 总是会注册。

私有总线激活的服务需要能显示窗口：`internal_portal` 把 dbus-daemon 的 `WAYLAND_DISPLAY` 设成 `myde-wayland-<pid>-<rand>`，桌面 Wayland server 启动后在 `XDG_RUNTIME_DIR` 下创建同名链接指向自己的 socket。因此 ksecretd 的解锁框会出现在 myde 里，而不是宿主/测试的 `wayland-1`。agent 注册前会等这个链接出现（最长 10 秒），避免桌面 server 还没启动时 ksecretd 被激活、连不上显示直接退出。

钱包 collection 锁着时 ksecretd 的 `SearchItems` 可能什么都不返回，所以交互请求（NM 带 `ALLOW_INTERACTION`）会先解锁默认 collection 再查 item。`Unlock` 的提示完成后不能直接用返回的列表（提示前已解锁的对象才是那个列表的内容），需要重新 `SearchItems`；`GetSecrets` 返回空时还会重开 Secret Service 会话再试一次。

### secretStorage

`MSysApi.secretStorage` 是 `org.freedesktop.secrets` 的客户端，不是 Secret Service 实现，gnome-keyring、KWallet/ksecretd 都可以作为后端。`searchItems` / `getSecret` / `store` / `remove` / `unlock` 直接操作 keyring。

内部总线的 `org.freedesktop.secrets` 没有系统级 .service 文件，`internal_portal` 会在私有总线的服务目录里补一个（优先 `ksecretd`，其次 `gnome-keyring-daemon`），首次请求时按需激活。被激活的 daemon 继承私有总线的 XDG 目录，钱包落在 `userData/portal/data` 下，和宿主钱包分开；复制宿主钱包后仍需要解锁（PAM 或 keyring 自己的提示界面），启动 daemon 本身不会解锁。

### volume

音频设备与应用音量控制。PipeWire/WirePlumber 没有音频控制的 D-Bus 接口，这里用 `pactl subscribe` 订阅事件，收到事件后再用 `pactl --format=json` 刷新，不做轮询

应用（stream）只包含播放/录音流，monitor source 不算输入设备。`id` 用于回传控制：sink 与输出流直接用 pactl 索引，source 与输入流用 `-(index + 1)`，因为 pactl 的这两类索引是独立命名空间、可能重号。`getDevices()` 只有 sink 和 source，不包含硬件 card

音量与静音变化会通过 `deviceVolumeChange` / `deviceMuteChange` / `streamVolumeChange` / `streamMuteChange` 事件通知，外部（如键盘音量键）修改也能收到

默认输出/输入设备变化（插拔、连接蓝牙、手动切换）会发出 `defaultDeviceChange`，参数是 `"sink"` / `"source"` 和新默认设备的 `id`（没有默认设备时为 `undefined`）

音量条拖动这类高频输入在桌面层用 `MUtils.throttle` 限制写入频率（见“MUtils”），API 本身每次都立即生效

键盘音量键（evdev 的 `KEY_VOLUMEUP` / `KEY_VOLUMEDOWN` / `KEY_MUTE`，DOM 的 `AudioVolumeUp` / `AudioVolumeDown` / `AudioVolumeMute`）在输入聚合层处理，锁屏时也能用，事件不再转发给应用。音量键每次调整默认输出 5%（最高 100%），静音键切换默认输出的静音状态。

### brightness

屏幕亮度，内置屏和外接屏统一按 0-100 百分比控制：

```typescript
await MSysApi.brightness.init();
// [{ id, kind: "backlight" | "ddc", name, brightness, writable }]
const displays = MSysApi.brightness.getDisplays();

// 返回实际生效值；同一屏幕的连续调用会合并成最新值
await MSysApi.brightness.setBrightness(displays[0].id, 60);

// 内置屏的 Fn 键等外部修改也会通知；外接屏不轮询
MSysApi.brightness.on("changed", (id, value) => {
    console.log(id, value);
});

// 外接屏热插拔后重新扫描
await MSysApi.brightness.refresh();
```

内置屏读 `/sys/class/backlight/*`，写入优先直接写 sysfs；普通用户没有 sysfs 写权限时自动回退到 logind `Session.SetBrightness`（需要活动登录会话，polkit 对活动会话默认放行）。`fs.watch` 监听 sysfs，所以键盘亮度键或其他程序改亮度也能收到 `changed`。

外接屏用 `ddcutil` 的 `detect` / `getvcp 10` / `setvcp 10`（DDC/CI）。需要安装 `ddcutil` 并有 i2c 权限（udev `uaccess` 规则或把用户加入 `i2c` 组）；不可读的显示器不会出现在列表里，只打印一次告警。`init()` 会跑一次 `ddcutil detect`（可能耗时一两秒），桌面入口不要阻塞等待它。

官方桌面的顶栏亮度工具（太阳图标）为每个可控屏幕显示一个滑块，拖动在桌面层用 `MUtils.throttle` 节流；外接屏的亮度外部变化不会自动刷新，重新打开工具或调用 `refresh()` 后更新。

### 色彩

`MSysApi.display` 上的颜色接口是统一的屏幕颜色 API：每台物理显示器一条记录，底层把 DDC/CI（显示器固件）和 wrap（DRM 输出）合并，桌面不需要关心走哪条路。

- 色温、RGB 增益：有 DDC 就写显示器固件，没有就由 wrap 生成 gamma LUT；
- gamma、CTM、3D LUT：只走 wrap；
- wrap 屏幕和 DDC 显示器按 DRM connector 名合并（没有时回退 connector id），同一块外接屏不会出现两次；
- 窗口模式仍可用 DDC；wrap 相关能力只在 `runAsDesktop` + DRM 下出现。

```typescript
await MSysApi.display.initColor();
// [{ id, name, connectorId?, capabilities, colorTemperature?, rgbGain? }]
const displays = MSysApi.display.getColorDisplays();

for (const display of displays) {
    if (display.capabilities.colorTemperature) {
        await MSysApi.display.setColorTemperature(display.id, 6500);
    }
    if (display.capabilities.rgbGain) {
        await MSysApi.display.setRgbGain(display.id, { red: 100, green: 96, blue: 90 });
    }
    if (display.capabilities.lut3d) {
        // 只走 wrap；gamma/ctm/lut3d 未提供即复位
        await MSysApi.display.setColorPipeline(display.id, { lut3d: { size: 2, data: [] } });
    }
}

// 热插拔后重新扫描
await MSysApi.display.refreshColorDisplays();
```

`capabilities` 是能力集合：`colorTemperature`（含 min/max）、`rgbGain`、`gamma`、`ctm`、`lut3d`。`id` 是稳定标识（优先 `display:<sysfs connector 名>`，如 `display:card0-eDP-1`；旧 wrap 回退到 connector id），设置按 id 持久化。`initColor()` 会首次扫描 DDC（可能耗时几秒），不要阻塞桌面入口。

底层仍保留 `display.setScreenColor(screenIndex, { gamma, ctm, lut3d })`：它直接写 wrap 的 DRM 属性，上面的颜色接口内部就是用它作为 wrap 后端；桌面一般只调用 `initColor`/`getColorDisplays` 等接口。`display` 同时提供 `getScreens` 等 wrap 屏幕操作，两者共用同一个实例。`gamma`/`ctm` 立即生效，屏幕电源和模式切换后 wrap 会自动重下发；`lut3d` 由 wrap 的合成着色器实现，启用后强制离屏合成，只作用于应用画面。

官方桌面的 **设置 → 色彩** 按显示器列出控件：色温/RGB 滑块和可选的 `.cube` 3D LUT；色温与 LUT 路径按显示器 id 存在桌面设置里，启动时自动恢复。

### temperature

温度传感器，读 `/sys/class/hwmon` 和 `/sys/class/thermal`，不需要 root：

```typescript
await MSysApi.temperature.init(); // 扫描一次并开始轮询，默认 5 秒
// [{ id, kind, name, value, max?, crit?, source }]
const sensors = MSysApi.temperature.getSensors();
MSysApi.temperature.on("changed", (sensors) => { /* 数值/列表变化 */ });
MSysApi.temperature.start(10000); // 修改轮询间隔
MSysApi.temperature.stop();
```

- `kind` 是 `cpu` / `gpu` / `nvme` / `battery` / `wifi` / `acpi` / `other`，按 hwmon 名称和标签归类
- `value`、`max`、`crit` 单位是摄氏度
- 同一硬件同时出现在 hwmon 和 thermal_zone 时会去重；传感器不可读或不存在时自动跳过
- 没有内核事件，只能轮询；桌面不需要时不要 `init()`，避免无谓扫描

### 键盘特殊键

菜单键（evdev 的 `KEY_COMPOSE` / `KEY_MENU` / `KEY_CONTEXT_MENU`，DOM 的 `ContextMenu`）在输入聚合层转换为当前指针位置的右键按下/抬起，和鼠标右键行为一致，不再作为键盘按键转发给应用。

媒体键（evdev 的 `KEY_PLAYPAUSE` / `KEY_PLAY` / `KEY_PLAYCD` / `KEY_PAUSECD` / `KEY_NEXTSONG` / `KEY_PREVIOUSSONG` / `KEY_STOPCD` 等，DOM 的 `MediaPlayPause` / `MediaPlay` / `MediaPause` / `MediaTrackNext` / `MediaTrackPrevious` / `MediaStop` 等）通过 MPRIS 控制播放器：优先正在播放的播放器，没有时用最近加入的；播放/暂停键调用 `PlayPause`。没有可用播放器时按键仍被消费，不转发给应用。

### input

原生输入设备读取（evdev），支持键盘、鼠标、触控板、数位板、触屏、游戏手柄。由 `myde-input` 模块提供（Rust 子进程读取，不占用渲染进程线程）。

加载器已完成 `init()`，用 `input.isInitialized()` 判断是否可用（子进程缺失时为 false，此时应使用 DOM 事件回退）。`deviceAccess: "auto"`（默认）先直接读 `/dev/input/event*`（有权限时最省事、不影响 TTY），失败再走 systemd-logind `TakeDevice`（不需要权限，但会 `TakeControl` 接管 VT 并关闭该 VT 的键盘，TTY 的 Ctrl+C 不再送到启动它的 shell）；实际方式用 `input.getAccessMode()`（`"logind"` / `"direct"`）查看，构造时可用 `new InputManager({ deviceAccess: "auto" | "logind" | "direct" })` 指定。

```typescript
const { input } = MSysApi;

if (input.isInitialized()) {
    // 获取所有输入设备信息（DeviceInfo[]，仅元数据，不含事件流）
    const devices = input.getDevices();

    // 获取单个设备并显式开始读取事件
    const dev = input.getDevice("/dev/input/event3");
    if (dev) {
        dev.startReading();
        dev.on("keyDown", (code) => console.log("按下", code));
        dev.on("relative", (code, value) => console.log("相对移动", code, value));
    }

    // 监听设备热插拔（管理器事件）
    input.on("deviceAdded", (info) => {
        console.log("设备接入:", info.name, info.type);
        input.getDevice(info.path)?.startReading();
    });
    input.on("deviceRemoved", (path) => {
        console.log("设备断开:", path);
    });
    input.on("error", (e) => {
        console.warn(e.code, e.message);
    });
}
```

设备信息 (`DeviceInfo`)：`path`、`name`、`type`、`phys`、`vendor`/`product`/`version`、`capabilities`（`eventTypes`/`keyCodes`/`relAxes`/`absAxes`、`hasKeyboard`/`hasMouse`/`hasTouchpad`/`hasTouchscreen`、`maxTouchSlots`）、`touchInfo`（触屏物理轴信息）、`absInfo`（所有绝对轴量程 `Partial<Record<轴码, AxisInfo>>`，只有部分轴存在，绝对定位设备坐标校准用，归一化为小数见 `MInputMap.absRatio`/`absPosMapping`）、`access`（该设备的打开方式 `"logind"` / `"direct"`）、`errors`（如权限不足）

设备类型 (`info.type`)：

- `"keyboard"` - 键盘
- `"mouse"` - 鼠标
- `"touchpad"` - 触控板
- `"touchscreen"` - 触屏
- `"tablet"` - 数位板
- `"gamepad"` - 游戏手柄
- `"unknown"` - 未知设备（常见于无权限读取能力信息）

每个设备 (`InputDevice`) 可监听的事件：

- `"key"` - `(code, value, timestamp)` 按键原始事件，value=1按下、value=0释放、value=2长按
- `"keyDown"` / `"keyUp"` / `"keyRepeat"` - `(code)` 语义化按键事件
- `"relative"` - `(code, value)` 相对移动（鼠标、触控板），code 区分轴向（0=REL_X、1=REL_Y、8=REL_WHEEL、6=REL_HWHEEL）
- `"absolute"` - `(code, value)` 绝对位置（触屏、数位板）
- `"sync"` - `()` 同步帧结束（一帧事件收齐，适合批量处理移动）
- `"raw"` - `(event)` 原始事件 `{ devicePath, type, code, value, timestamp }`
- `"error"` - `(error)` 读取错误

管理器 (`input`) 事件：`"deviceAdded"` `(info: DeviceInfo)`、`"deviceRemoved"` `(path: string)`、`"error"` `(error)`。热插拔由 Rust 侧 udev 监听推送，拔出也会在读取返回 `ENODEV` 时发现；`device_list` 是完整快照，不在列表里的设备按已移除处理

方法：

- `input.getDevices()` / `input.getDevice(path)` / `input.isInitialized()` / `input.destroy()`
- `input.getAccessMode()`（实际：`"logind"` / `"direct"` / `"none"`）/ `input.getAccessError()`（回退 direct 时 logind 的失败原因）
- `dev.startReading()` / `dev.stopReading()` / `dev.isReading()`
- `input.setLeds({ capsLock, numLock }, paths?)` 设置键盘指示灯：向设备写 evdev `EV_LED` 事件，只作用于已开始读取的设备（`paths` 缺省为全部；不支持 LED 的设备由内核忽略）
- 方法返回 `Result`：`{ ok: true, value }` 或 `{ ok: false, error: { code, message, detail? } }`，不会抛出异常

按键码为 Linux evdev 键码（如 30=KEY_A、272=BTN_LEFT），浏览器 `e.code` 可用 `MInputMap.mapKeyCode` 转换

权限要求：logind 模式下只需从登录会话（TTY/显示管理器）启动；找不到会话时还会用环境变量 `XDG_SESSION_ID` 定位登录会话（Electron 会把主进程移进 `app-*.scope`，此时按 PID 查不到会话）。回退到 direct 时用户需要能读 `/dev/input/event*`（`input` 组或 `uaccess` 规则，`script/input_access.sh` 可一键配置），否则设备列表为空或 `errors` 提示 Permission denied。VT 切走时 logind 会让读取暂停，切回后用新的 fd 继续。

### inputSim

统一输入事件 → 模拟 DOM 事件。桌面主文件把 DOM 原生事件与 input api（`input`）聚合（区分来源、融合坐标/帧/按键）成统一输入事件后传入，当前行为是模拟对应的 DOM 事件（Pointer/Wheel/Mouse/Keyboard），UI 组件与 wayland 窗口转发照旧消费 DOM 事件。

```typescript
const { inputSim } = MSysApi;

// 指针移动（视口坐标）
inputSim.emit({ kind: "pointer", type: "move", x: 100, y: 100, pointerType: "mouse", source: "evdev" });
// 左键按下 / 抬起（抬起时合成 click 并补齐聚焦）
inputSim.emit({ kind: "pointer", type: "down", x: 100, y: 100, button: 0, source: "evdev" });
inputSim.emit({ kind: "pointer", type: "up", x: 100, y: 100, button: 0, source: "evdev" });
// 滚轮
inputSim.emit({ kind: "pointer", type: "wheel", x: 100, y: 100, deltaX: 0, deltaY: 100, source: "evdev" });
// 键盘（evdev 键码 30=KEY_A，自动补出 KeyboardEvent.code="KeyA"、key="a"）
inputSim.emit({ kind: "key", type: "down", code: 30, source: "evdev" });
inputSim.emit({ kind: "key", type: "up", code: 30, source: "evdev" });
```

统一输入事件：

- `UniPointerEvent`：`kind: "pointer"`，`type: "move" | "down" | "up" | "wheel"`，`x`/`y`（视口坐标），`button?`（down/up，0左 1中 2右），`pointerType?`（"mouse"/"touch"/"pen"），`pointerId?`，`isPrimary?`（同一指针类型中的主指针，缺省 true；多指触摸只有第一根为 true），`deltaX?`/`deltaY?`/`deltaMode?`（wheel），`wheelSource?`（"wheel"/"finger"/"continuous"）、`wheelDevice?`（"mouse"/"touchpad"）、`naturalScroll?`（源设备使用自然滚动，转发给客户端时决定 axis 方向）、`value120X?`/`value120Y?`（高精度滚轮刻度，1/120 格）、`ctrlKey?`（DOM wheel 的 Ctrl 状态；window 模式宿主用 Ctrl+wheel 合成 pinch）、`scrollEnd?`（连续滚动抬手），`target?`（指定派发目标，缺省按坐标命中测试）
- `UniKeyEvent`：`kind: "key"`，`type: "down" | "up"`，`code`（evdev 键码），`webCode?`（DOM `KeyboardEvent.code`，缺省由 evdev 码反查），`key?`（DOM `KeyboardEvent.key`，缺省按美式布局 + 修饰键推导），`repeat?`，`target?`（缺省为当前聚焦元素）
- `source`："dom"（DOM 原生事件）或 "evdev"（input api），聚合层用它区分/去重来源

行为细节：

- 左键按下后抬起才合成 `click`，并补齐聚焦（最近的 `input, textarea, select, [tabindex]`）；按钮位掩码按指针分开维护（多指互不影响），修饰键（Shift/Ctrl/Alt/Meta、CapsLock）状态由 api 自己维护
- `pointerover/out/enter/leave`、`mouseover/out/enter/leave` 在目标变化时由 api 补齐（`source` 为 `"dom"` 时跳过，浏览器已经生成过原生 hover 事件）；`mousedown/up`、`auxclick`、`dblclick`、`contextmenu` 不模拟
- 多指触摸按 `pointerId` 各自产生独立的 pointer 事件（第一根 `isPrimary`），按键状态也按指针分开维护，一根手指抬起不会清掉另一根的 buttons
- 触摸的 `click` 只在单指接触（这一轮没有出现两指以上）且主指针抬起时合成，多指手势（长按、双指缩放等）由交互层自己根据 pointer 事件处理
- 合成事件没有浏览器默认行为：按键派发后未被 `preventDefault` 时补齐文本输入（`input`/`textarea`/contenteditable 的插入、Backspace、Delete）；滚轮派发后未被 `preventDefault` 时滚动最近的可滚动祖先，原生 `overflow: auto/scroll` 容器也能滚动
- CapsLock/NumLock 由 api 维护：按下翻转，`getLocks()` 读当前状态，`onLockChange()` 订阅变化，非 DOM 来源（虚拟键盘）用 `handleLockKey(code)` 只更新状态。官方桌面在变化时同步 `server.setKeyboardLocks()`（Wayland 客户端）和 `input.setLeds()`（物理键盘指示灯）
- DOM 操作通过宿主接口 `InputSimHost`（`targetAt`/`activeTarget`/`focus`/`dispatch`）访问，默认实现 `domInputSimHost()` 操作真实 DOM，纯 node 环境可 `new inputSim(host)` 注入自定义宿主

聚合层参考实现见 `desktop/official`：`main.ts` 的"输入聚合层"完成聚合/融合/分发——window capture 捕获真实 DOM 事件（只收 `isTrusted`，合成事件不回流防环）归一化，`useEvdevDevice` 解码 input api 事件（EV_SYN 帧合并、相对位移积分、绝对轴小数映射、滚轮换算、按键分流，判定/换算工具在 `input_evdev.ts`），统一传入本 api；来源只以 `source` 标记保留类型数据，不做去重。input api 热插拔按 `deviceAdded`/`deviceRemoved` 接入：新设备按 path 注册，移除时解除监听并清掉该设备的共享状态（同 `phys` 的伴随节点还在就保留），同时把该设备还按着的键盘键、鼠标键、触屏接触点和触摸板手势补成抬起/结束，避免模拟层和 Wayland 客户端卡在按下状态。

触摸板（`type === "touchpad"`）的绝对坐标**不直接映射到屏幕**，只用来计算相邻帧位移；`BTN_TOUCH` 只表示手指接触、不是点击（点击走 `BTN_LEFT`）。仓库的 `src/utils/touchpad.ts` 把设备事件封装成 `move`/`scroll`/`scrollEnd`/`pinchStart`/`pinchUpdate`/`pinchEnd`/`holdStart`/`holdEnd`/`multiStart`/`multiMove`/`multiEnd`/`button` 语义事件：单指轻触左键、双指轻触右键、三指轻触中键、双指自然滚动、双指捏合缩放/旋转、按住、轻触后第二下按住拖拽。轻触/拖拽行为对齐 libinput（COSMIC、KWin 都直接使用它）：接触不超过 180ms、位移不超过 1.3mm（按设备分辨率折算，缺失时按默认 DPI）才算轻触；接触中移动超过 1.3mm 或按住超过 180ms 都不点击；判定期间的位移直接丢弃而不是攒到确认移动时补发，避免开始移动光标时跳一下。轻触在抬手时按下左键，并等 180ms 拖拽窗口：窗口内第二下按住（移动超阈值或保持到超时）沿用按住的左键进入拖拽，抬手结束；第二下快速抬起则按双击处理；没有第二下时窗口结束自动抬起完成点击。双指滚动是连续滚动，转发给 Wayland 时要带 `source: "finger"`（不发离散步进），手指数量变化时发 `scrollEnd` 让客户端补 `axis_stop`。两指先分类再发滚动：质心移动超过 1.5mm 且大于两指距离变化才判为滚动；双指距离相对 begin 变化超过 8% 且不少于 2mm，或夹角变化超过 10° 判为捏合；分类期间的位移直接丢弃，判为滚动或捏合的那一帧只发本帧位移，避免手势开始时跳一下；已判为滚动后本轮不再改判捏合，捏合期间滚动继续；`scale` 是相对 begin 的绝对比例，`rotation` 是相对上一次事件的顺时针角度，捏合期间不再发滚动。手指保持不动 300ms、质心位移不超过 2mm 发 hold，移动或换指则取消；官方桌面只把 1-2 指的 hold 转发给应用。三指及以上移动不发滚动，单独发 `multiStart`/`multiMove`/`multiEnd`（即 swipe 语义）；本轮出现过多指后，残留的两指/单指也不再产生滚动、捏合或光标移动，避免抬手不齐时误触双指滚动。手指数变多是允许的（单指→双指滚动→多指手势）；变少时本轮结束，例外是 2→1，剩下的单指继续移动光标。官方桌面把三指手势当作全局快捷键消费（横轴切虚拟屏/预览选窗，纵轴在搜索叠加、常规、全局预览之间连续移动，两轴同时生效），不转发给应用；四指及以上作为 swipe 发给应用。双指捏合和 hold 发给应用。MT-B 用 `slot` + `ABS_MT_TRACKING_ID` 跟踪接触点，没有 tracking id 的旧设备用 `BTN_TOOL_*` 手指数兜底。触摸板常带一个同 `phys` 的伴随鼠标节点，如果那个相对通道真的在出事件，则忽略触摸板的绝对位移，避免双倍移动。window 模式没有 evdev，宿主会把触摸板 pinch 合成成 `Ctrl+wheel`；官方桌面在物理 Ctrl 没按下时把它还原成 pinch 并转发，scale 按 `exp(-deltaY/100)` 累积，物理 Ctrl+wheel 仍按普通滚轮处理。虚拟机绝对指针（VirtualBox / QEMU USB Tablet 等）同样有 `ABS_X`/`ABS_Y`，但没有 `BTN_TOUCH`/`BTN_TOOL_*` 手指信号，官方桌面按绝对定位设备直接映射屏幕，不进入触摸板路径。

触屏（`type === "touchscreen"`）的绝对坐标直接映射到视口，MT-B 用 `slot` + `ABS_MT_TRACKING_ID` 跟踪每个接触点：一根手指对应一个 `pointerId`，各自产生独立的 down/move/up，第一根按下的手指 `isPrimary` 为 true。没有 tracking id 的旧设备退回单指 `BTN_TOUCH` 路径。统一输入事件的 `pointerType` 为 `"touch"`，`inputSim` 合成 `PointerEvent` 时保留 `pointerType`/`pointerId`/`isPrimary`，UI 只监听 pointer 事件即可同时响应鼠标、触摸板和触屏，多指手势由交互层处理。落在客户端窗口上的触摸点转发为 `input.touch`（`wl_touch`）：每个 `pointerId` 一段独立序列，down 时命中窗口即锁定，move/up 跟着同一个窗口；落在桌面 UI 上的触摸仍走模拟 pointer 事件。

注意被吞掉的原生事件只对**聚合层之后**注册的监听不可见：排在它之前的 window capture 监听仍会先收到原生事件，而原生 `click` 不受 `preventDefault` 影响（它不是兼容鼠标事件），且派发在 inputSim 合成的 `click` 之后——一次物理点击就被处理两遍，出现「合成 click 打开弹窗 → 原生 click 立刻关闭」的点击无反应（evdev 来源没有原生事件，只用 evdev 时看不出）。因此：① 吞事件的注册要早于所有 UI 监听（`desktop/official` 把整个「输入聚合层」放在工具栏 plant 循环之前）；② 若确要在它之前注册监听，该监听必须忽略 `isTrusted` 事件（`desktop/official` 的 Tools 关闭弹窗监听保留了这条守卫）。

### inputMethod

输入法（fcitx5，dbus 连接）。传入字母（按键），返回合成中的预编辑文本、候选词、提交文本。fcitx5 不可用时 `MSysApi.inputMethod` 为 `undefined`（加载器初始化时探测）。

```typescript
const im = MSysApi.inputMethod;

// 创建合成会话（一个输入上下文）
const ctx = await im.createContext("myde");
await ctx.focus();

// 传入字母，返回合成结果
const r = await ctx.type("nihk"); // 自然码双拼：ni + hao →「你好」
// { preedit, preeditCursor, auxiliary, candidates, candidateLabels,
//   candidateCursor, candidateLayout, hasPrev, hasNext, handled, committed }

console.log(r.preedit, r.candidates); // "ni hao" ["你好","你好","你","拟","尼"]

// 事件订阅（合成状态实时推送）
const off1 = ctx.on("update", (state) => render(state)); // 合成状态更新（预编辑/候选词等）
const off2 = ctx.on("commit", (text) => insert(text)); // 提交文字
const off3 = ctx.on("im", (imInfo) => show(imInfo)); // 当前输入法变化

// 单个按键（X keysym，如 0x61='a'、0xff08=BackSpace）
const r2 = await ctx.keyEvent(0xff08);
// 交互式逐键输入：带修饰状态/keycode，并跳过 30ms 等待
const r2b = await ctx.keyEvent(0x61, { state: 1, keycode: 30, settleMs: 0 });

// 选择候选词（下标对应 r.candidates，选中即上屏）
const r3 = await ctx.selectCandidate(0);
console.log(r3.committed); // 上屏文字

// 提交当前合成上屏
await ctx.commit(); // 回车：上屏原文
await ctx.commit(false); // 空格：上屏高亮/首选候选

// 候选翻页（返回翻页后的合成状态）
const p1 = await ctx.nextPage();
const p2 = await ctx.prevPage();

// 丢弃合成（不提交）
await ctx.reset();
await ctx.destroy();
```

- `type(text)` 逐字符发按键（按下+抬起），返回合成快照；`keyEvent(keyval, opt?)` 单按键，`opt` 可带 `isRelease`、`state`（X11 modifier mask）、`keycode`、`time`、`settleMs`（交互式传 0 去掉固定等待）
- **插入文字的正确姿势（桌面 UI 必读）**：协议只有按键没有文本通道，文字经两条路上屏——
  1. `ctx.on("commit", cb)`：输入法主动提交（合成完成、选词整词、标点转全角等）
  2. `keyEvent`/`type` 返回 `handled=false` 且 `committed=""`：输入法**放行**该按键，客户端按默认行为自己插入字符（典型：无合成时的数字、输入法停用时的字母）
  - 合成中数字 `1-9` 会被输入法消费为选词快捷键（不放行）；合成中标点会连同合成一起上屏（一次 commit）
- `selectCandidate(index)` 选词上屏，下标对应 `state.candidates`（fcitx5 跳过占位符后的下标）；`commit(raw?)` 提交当前合成（true=回车上屏原文，false=空格上屏高亮候选）；`nextPage()`/`prevPage()` 翻页返回翻页后状态
- 事件（`ctx.on(event, cb)` 返回取消订阅函数）：`update`（合成状态更新）/ `commit`（提交文字）/ `im`（当前输入法变化）
- `getState()` 当前合成状态快照；`getCurrentIM()` 当前输入法（`{ name, uniqueName, language }`）
- 合成快照 `ImComposeState`：`preedit`（合并后的预编辑）/ `preeditCursor` / `panelPreedit`（面板预编辑）/ `clientPreedit`（客户端内联预编辑）/ `clientPreeditEnabled`（fcitx 是否在发内联预编辑）/ `auxiliary`（辅助文本）/ `candidates`（候选词）/ `candidateLabels`（候选标签）/ `candidateCursor` / `candidateLayout` / `hasPrev` / `hasNext`
  - `clientPreeditEnabled` 来自是否收到过 `UpdateFormattedPreedit`；fcitx 关闭“在应用中显示预编辑”或把应用列入 `FCITX_NO_PREEDIT_APPS` 时为 false，此时应把 `panelPreedit` 显示在候选窗里作为兜底
- `ImKeyResult` 追加 `handled`（按键是否被输入法处理）与 `committed`（本次输入提交的文本）
- `createContext(program, capabilities?)` 可自定义能力位图（缺省 ClientSideUI|Preedit|FormattedPreedit|ClientSideInputPanel；**注意不要全置 1**，会带上 Disable/Password 位导致 fcitx5 退化为键盘布局不合成）
- 底层为 fcitx5 `org.fcitx.Fcitx.InputMethod1` → `org.fcitx.Fcitx.InputContext1`（信号 `UpdateClientSideUI`/`UpdateFormattedPreedit`/`CommitString`/`CurrentIM`）

输入法列出与切换（fcitx5 `org.fcitx.Fcitx.Controller1`）：

```typescript
const im = MSysApi.inputMethod;

// 列出全部可用输入法（含所有键盘布局，几百个）
const all = await im.listInputMethods(); // ImEntry[]
// { uniqueName ("rime"), name ("中州韵"), nativeName, icon, label ("中"), languageCode ("zh"), addon, layout, isConfigurable }

// 当前输入法 / 组
const cur = await im.getCurrentIM(); // ImEntry（无聚焦上下文时 uniqueName 为空）
const group = await im.getGroupInfo(); // 当前组：{ name, defaultInputMethod, defaultLayout, inputMethods }
const groups = await im.listGroups(); // 组名列表
await im.getCurrentGroup(); // 当前组名

// 切换输入法（uniqueName）
await im.setCurrentIM("rime"); // 切到合成输入法（激活）
await im.setCurrentIM("keyboard-us"); // 切回键盘布局（停用合成，等价 fcitx5-remote -s）
await im.switchGroup("默认"); // 切换输入法组

// 激活状态
await im.getState(); // 0 关闭 / 1 未激活（打英文）/ 2 激活（合成）
await im.activate();
await im.deactivate();
await im.toggle();
```

- 切换菜单用 `getGroupInfo().inputMethods`（组内启用项，第一个是键盘布局）；`listInputMethods()` 是全部可用（含几百个键盘布局，供设置页添加用）
- `setCurrentIM` 作用于最近聚焦的输入上下文；受 fcitx5 `ShareInputState` 设置影响（No=按窗口独立记忆）

### appControl

`getPidTree` 获取所有进程树，包括 pid、ppid、名称、内存使用；直接读 `/proc`，不依赖 `ps`

`getPid` 返回一个对象可以进行进一步控制，如 `setPriority` 调节优先级，或者用 `suspend` 挂起应用，甚至可以用 `kill` 关闭应用

`getSystemSnapshot()` 读取一次整机快照：CPU（总体/每核使用率、负载、时间占比）、内存（total/available/used/swap）、所有进程的扁平列表（pid、ppid、startTime、uid、名称、状态、CPU 使用率、累计 CPU 时间、RSS、nice、线程数）。CPU 使用率需要两次采样，第一次 `cpu.usage`、`perCpu`、`breakdown` 和每个进程的 `cpu` 都是 `null`

`watchSystem(callback, { interval = 1000, signal })` 周期性采样，返回停止函数；每个 watcher 有自己的采样基线。进程 CPU 百分比是多线程累计值，可能超过 100。进程状态里的 `idle` 是内核线程状态 `I`，不是调度策略 `SCHED_IDLE` 或 CPU C-state

`getProcessDetail(pid)` 读取单个进程的补充信息：`cmdline`、`cgroup`、`affinity`（`Cpus_allowed_list`）、`exe`；同 uid 且进程可读时还返回 PSS 和 IO，无权限时省略对应字段。进程不存在时返回 `null`

`getAffinity(pid)` / `getPid(pid).getAffinity()` 返回主线程允许运行的 CPU 列表；`setAffinity(pid, cpus)` / `getPid(pid).setAffinity(cpus)` 设置进程所有线程的亲和度。设置走 util-linux 的 `taskset -apc`，同 uid 不需要特权；失败时抛出带 stderr 的错误，设置后应重新读取内核状态而不是依赖桌面缓存

`getCpuTopology()` 返回 CPU 型号、P/E/LPE 核集合和物理核信息。优先读 Intel 混合架构的 `/sys/devices/cpu_core/cpus`、`cpu_atom/cpus`、`cpu_lowpower/cpus`；没有时依次用 `acpi_cppc`、`cpu_capacity`、`cpufreq/cpuinfo_max_freq` 分组回退，无法区分时归到 `unknown`（`hybrid: false`）。`performance` / `efficiency` / `lowPowerEfficiency` / `unknown` 只包含在线逻辑 CPU，可直接传给 `setAffinity()`；`cores` 按物理核合并 SMT 兄弟线程，包含 `capacity`、`maxFreq`（MHz）和 `online`

### compute

`myde.MSysApi.compute` 是算力共享服务，D-Bus 总线名 `org.myde.Compute`，对象 `/org/myde/Compute`。应用直接调用 D-Bus；桌面侧对象用于设置、状态面板和后续授权弹窗。

v1 只提供 Wasm 和 WebGPU 的计算能力，定位是“提交代码 + 输入，等待输出”的边缘计算：

- Wasm 模块必须导出 `memory` 和入口函数（默认 `run`，无参数，返回 i32，0 表示成功）；输入输出按 `wasmOffset` 读写导出的内存。唯一允许的导入是 `env.abort`，没有 WASI、文件、网络、时钟、随机数、线程。
- WebGPU 只支持 WGSL compute pipeline；输入是 storage/uniform buffer，输出是 storage buffer + readback，不支持 canvas、render pipeline 或外部纹理。
- 不提供流式输入输出、执行进度或回调；任务状态只有排队、运行、成功、失败、取消、过期。

应用侧流程：

```text
Manager.CreateSession({ backends: ["wasm"] | ["webgpu"] | ["wasm","webgpu"] })
  -> session

session.CreateResource({ kind: "wasm"|"wgsl"|"buffer", ttlMs, size?, name? }, data?)
  -> resource
  # D-Bus 方法没有可选参数：没有内联数据时传空 ay，用 size + Append/Finish 写入

session.Submit({
  kind: "wasm" | "webgpu",
  code: resource,
  inputs: [{ resource, name, wasmOffset? / binding? / access? }],
  outputs: [{ name, byteLength, wasmOffset? / binding?, ttlMs }],
  options: { deadlineMs, queueTimeoutMs, device?, entrypoint?, workgroups? }
}) -> job

job.GetOutputs() -> [resource]
resource.Read(offset, length) -> ay
resource.Release(false)
```

- `ttlMs` 必填，最大 7 天；资源只存在内存里，不保证跨桌面重启持久化。被任务引用时暂停计时。
- 同一个代码资源在 TTL 内可以反复 `Submit`；本地 Worker 和远程 provider 按代码 hash 复用编译结果（Wasm Module / WebGPU pipeline），后续任务只上传新的输入。provider 的代码缓存是内存态、最多 8 条，重启后需要重新上传。
- `Release` 在仍有任务引用时返回 `Busy`；`force = true` 会先取消引用它的任务。
- 传输进度和取消在 Resource 上：`GetInfo().transfer`、`CancelTransfer()`。
- `Resource.Ping()` 判断存活；对象被移除后调用会返回 `NotFound`，不抛错的检查用 `Session.ResourceAlive(path)`。
- 本地单次二进制上限默认 4 MiB（单个资源、任务输入合计、任务输出合计），`Read` 单次 1 MiB；超限返回 `LimitExceeded`。远程走 Connect 的二进制流，不引入 fd。
- 会话绑定调用者的 D-Bus 唯一名；应用断开总线后，会话、任务、资源自动清理。
- `ListDevices` 和 `GetJobs` 返回 `aa{sv}`，每个元素是一个字典；设备字段和任务字段与设计文档一致。

权限按应用记录 `wasm` / `webgpu`，默认都允许；`CreateSession` 的 `backends` 为空会直接拒绝，求交为空返回 `Unauthorized`。后续会增加类似 xdg 的“勾选 wasm / webgpu，至少选一个”授权弹窗。

远程 provider 默认接受，可通过 `MYDE_COMPUTE_PROVIDE=never` 关闭；按 peer 的 ask/auto/never 和授权弹窗后续接入。远程 WebGPU 的 GPU hang 风险无法完全消除。

设置 `MYDE_COMPUTE=0` 可以关闭桌面上的算力服务。每个设备的 Wasm Worker 默认 `auto`：按需增长到 `navigator.hardwareConcurrency`，空闲 30 秒后缩回 2 个；`MYDE_COMPUTE_WASM_WORKERS` 可设上限（最高 64，`auto` 或不设表示自动）。执行器在 `src/renderer/compute/`，服务与状态机在 `src/sys_api/compute/`，完整接口见 [`src/sys_api/compute/design.md`](../src/sys_api/compute/design.md)。本地/远程测试应用在 [`test/compute_app`](../test/compute_app/readme.md)，会打印本机和 peer 的耗时统计；分布式 WebBench 在 [`test/webbench_app`](../test/webbench_app/readme.md)。

## MUtils

### 脚本运行器

`MUtils.loadScriptModule(code)` 编译 CommonJS 沙箱脚本并返回模块句柄（检查语法和 `module.exports`），`MUtils.callScriptModule(module, name, input, { helpers?, timeoutMs?, syncTimeoutMs?, signal? })` 每次调用在独立 `node:vm` 上下文重新加载模块并 await 导出函数。输入/输出及 helper 通过 JSON 字符串交换，脚本拿不到宿主对象引用；`helpers` 会合并进输入对象（如 `ctx.exec`）。官方桌面自定义搜索 provider 用它执行用户脚本。


### renderToolsHtmlEl

myde不处理DOM，需要DOM渲染器帮忙，这是为了方便测试或者在纯nodejs环境使用

内置的 DOM 渲染器：

```typescript
const render = new MUtils.renderToolsHtmlEl();

render.on({
    onToplevelCreate: (wid, el) => document.body.appendChild(el),
    onToplevelRemove: (wid, el) => el.remove(),
});

// 获取窗口元素
const el = render.getXdgSurfaceEle(renderId);
```

客户端用 `ext-background-effect-v1` 声明模糊区域时，渲染器会在窗口画布下方垫一层
`backdrop-filter`（裁剪到客户端给的区域）。桌面不需要额外代码，模糊强度由渲染器决定。

### throttle

高频输入（拖动滑块、滚轮等）的节流工具，默认第一次立即执行、结束时补发最后一次。节流放在桌面层做，系统 API 不做频率限制。

```typescript
const setVolume = MUtils.throttle((v: number) => {
    volume.setDeviceVolume(id, v);
}, 50);

setVolume(0.5); // 立即执行
setVolume(0.6); // 100ms 内只保留最后一次

setVolume.flush(); // 立即补发挂起的最后一次
setVolume.cancel(); // 丢弃挂起的调用
```

## MInputMap

把浏览器键盘码转换为Linux键码，才能发送给窗口

```typescript
const keyCode = MInputMap.mapKeyCode("KeyA");
```

abs 轴转换工具，abs 值统一为小数（abs值比上 abs 范围，即量程占比），需要目标坐标时再映射：

```typescript
// abs 值 → 小数：(值 - min) / (max - min)，min=0 时即 值 ÷ 量程；无量程信息返回 undefined
const ratio = MInputMap.absRatio(info, code, value);

// abs 轴量程（absInfo，旧固件/读取失败时 MT 定位轴可回退 touchInfo）
const range = MInputMap.absRange(info, code);

// 触屏/数位板的 X/Y 轴（单点 ABS_X/ABS_Y 优先，其次多点 ABS_MT_POSITION_*）→ 小数转换
const abs = MInputMap.absPosMapping(info);
if (abs) {
    const x = abs.ratioX(value) * (window.innerWidth - 1); // 需要时再映射到目标坐标
    const y = abs.ratioY(value) * (window.innerHeight - 1);
    // abs.xCode / abs.yCode 为使用的轴码，便于和事件 code 比较
}
```

## MSetting

提供设置读写，这个设置可以由启动器共享，意味着换桌面实现后还可以保留，比如壁纸等。桌面还可以创建读写命名空间，也就是自定义设置。

自带类型约束和默认配置。

## MConnect

远程连接。设备 id、配对凭据和连接配置由连接层持久化，桌面只需按类似 NetworkManager 的方式查询和操作：

```typescript
const connect = myde.MConnect();
await connect.init();

const myId = connect.getId();
const saved = connect.getSavedConnections();
const active = connect.getActiveConnections();

// 整体开关：关闭时断开所有活动连接并拒绝新连接
connect.setEnabled(false);
connect.setEnabled(true);

// 单个设备
await connect.connect("peer-device-id");
// 自动维持连接：注册/拨号失败或断开后按退避重试；断开或关闭互联时停止
connect.setAutoConnect("peer-device-id", true);
connect.setAutoConnect("peer-device-id", false);
await connect.disconnect("peer-device-id");
connect.removeConnection("peer-device-id");

const pairing = await connect.startPairing();
// pairing.pin 展示给对端；这里输入对端展示的 PIN
const result = await pairing.connect("peer-device-id", { remember: true });
result.inputOtherPin(remotePin);
await result.waitForPair();

// 诊断：应用层往返延迟、上下行网速 + 两端环境/P2P 或 TURN/候选对/字节统计
const latency = await connect.testLatency("peer-device-id");
const speed = await connect.testSpeed("peer-device-id");
const details = await connect.getConnectionDetails("peer-device-id");
const localStats = await connect.getTransportStats("peer-device-id");
```

`remember: false` 创建临时连接，不写入存储。事件：`connection-added`、`connection-removed`、`connection-changed`、`connected`、`disconnected`、`id-changed`、`error`。

官方桌面的自动连接只让一侧拨号：比较 `connect.getId()` 和 `device.targetId`，较小的一侧调用 `setAutoConnect`，另一侧只保持注册等待对方连入。两端同时拨号会互相把对方的连接当成重复连接关掉。

### 官方桌面的设备文件树

官方桌面在 `$XDG_RUNTIME_DIR/myde/devices` 挂一个 FUSE 目录，下面按设备 id 分目录：

```
$XDG_RUNTIME_DIR/myde/devices/<设备 id>/<对方导出的虚拟路径>
```

- 挂载点固定，不随设备增删变化；设备目录在访问时按需请求，离线或对端不支持时返回 `EIO`。启动时用 `reclaim` 清掉上次崩溃留下的残留挂载。
- `MYDE_FILE_SHARE_DIR` 可覆盖挂载根（默认 `$XDG_RUNTIME_DIR/myde/devices`），测试用它隔离实例。
- 设置里统一配置“本机目录 → 虚拟路径”，所有互联设备共用同一份映射；可多条，每条单独只读/可写。对方的文件树完全由对方设置决定，本机不参与。
- 文件选择器的左侧位置栏固定列出每台设备对应的目录，离线设备也保留位置但访问返回 `EIO`。
- 剪贴板里如果复制的是整段绝对路径或 `text/uri-list` 文件列表，源端按全局导出表换成虚拟路径后广播预览、发送字节；接收端把虚拟路径加上自己的 `<挂载点>/<设备 id>` 前缀。只处理这两种结构化路径，正文里夹带的路径不转换；源端文件共享关闭时保持原样，接收端没有可用挂载点时只保留虚拟路径。
- 路径按最长前缀叠加：对方可以把 `/` 整体导出，再把 `/photos` 叠在上面；只用于中间层的目录是合成目录，只能浏览，不能创建或删除。
- 跨导出根或跨设备的 `rename` 返回 `EXDEV`，由 `mv` 自己退化成拷贝 + 删除。
- 实际传输走 connect 应用层的 `fs` 协议（`src/connect/app/fs.ts`），挂载端只发路径操作，不关心提供端背后是本地目录还是别的虚拟文件。
- 一次 `readdir` 返回整个目录，超大目录会占用较多内存；每次 `read`/`write` 是一次 connect 往返，适合中低吞吐，后续可以按句柄换成长流。
- 回调不能同步访问同一个挂载点；桌面和读取方在同一个进程里，所有访问都要用异步 API。

## Wayland 服务器

从 `MSysApi.server({ render })` 导出的 `server` 变量的进一步用法。

**server 是主通道**：窗口、光标、剪贴板的事件/查询/命令都在它上面，一次订阅覆盖全部客户端。
`server.clients` 只留给连接生命周期、remote/调试等明确要底层 client 对象的场景。

### 窗口身份

Wayland 对象 id 由**客户端本地分配**（实测两个客户端可同时用 `id: 9`），不能当全局身份用。
服务端因此提供单调递增的 handle（`"w1"`、`"w2"`…）：客户端断开重连后对象 id 会复用，递增 handle 不会串台。

```typescript
interface WindowInfo {
    handle: string; // 全局身份，所有命令/查询都用它
    clientId: string; // 需要按连接过滤时才用
    appid: string; // 该窗口自己的 set_app_id；同一连接里的窗口可以不同
    title: string;
    decorated: boolean; // xdg-decoration 是否协商为 server_side，桌面据此画标题栏
    rect: { x: number; y: number; w: number; h: number };
    scale: number; // 输出缩放：显示尺寸 = rect × scale，输入坐标 = 桌面坐标 ÷ scale
    states: { activated: boolean; maximized: boolean; minimized: boolean; fullscreen: boolean };
    parent: string | null; // 父窗口（xdg_toplevel.set_parent）；顶层窗口为 null
    modal: boolean; // 模态提示（xdg-dialog-v1）；只在有 parent 时有意义
    minSize: { width: number; height: number }; // set_min_size；0 = 该轴不限制
    maxSize: { width: number; height: number }; // set_max_size；0 = 该轴不限制
    renderId: string; // render.getXdgSurfaceEle(info.renderId)
}
```

`minSize` / `maxSize` 是 surface 逻辑尺寸，桌面缩放窗口时按 `× scale` 换算；`min>max`
或负数由 server 按协议报 `invalid_size`。桌面自己的兜底最小尺寸（200×150）取两者较大值。

`parent` / `modal` 是**客户端声明的**父子与模态信息：位置、层级、是否阻塞输入全归桌面。
父窗口销毁时 server 按协议把子窗口接到祖父窗口（没有祖父就置 null）并补发 `window.changed`，
所以桌面不要缓存过期的父 handle。

`decorated` 为 true 时，客户端已把装饰交给桌面：桌面画标题栏/边框，客户端不再画 CSD；
标题栏高度属于桌面布局，`rect`/configure 仍只表示客户端内容尺寸。为 false 时不要再加一层装饰。
官方桌面在标题栏空白处按住拖动窗口，双击最大化/恢复（标题栏按钮也提供最大化/恢复）。

`rect` 的 `w`/`h` 是客户端 `set_window_geometry` 声明的 **surface 逻辑尺寸**；客户端不声明时按协议退化为 surface 尺寸
（xwayland-satellite 就属于这种，靠 size 变化补发 `window.changed`）。`x`/`y` 是 surface 局部的几何偏移，
**不是屏幕位置**（摆放由桌面负责，渲染时几何原点即窗口元素左上角）。

桌面显示尺寸是 `rect × scale`：渲染侧会按 scale 放大窗口 DOM，桌面输入转发前要除回 scale。
命中检测用 `server.windows.hitTest(handle, p)`（窗口元素的局部坐标）：它包含 popup 树、subsurface
与 input region，popup 超出顶层窗口范围时也能命中；只比较 `rect` 会漏掉超出的 popup。

窗口创建时还没有 buffer，`rect` 是 0×0；初始 configure 的宽高由桌面用 `window.setBox` 决定，
0 表示让客户端自己选尺寸。客户端选完尺寸提交首帧后才从 `window.changed` 拿到真实 `rect`。

### 事件

```typescript
server.on("window.created", (info: WindowInfo) => {});
server.on("window.changed", (info) => {}); // rect/states/title/appid/decorated 任一变化，payload 自包含
server.on("window.frame", (handle) => {}); // 窗口（含 popup/subsurface）合成了新像素
server.on("window.closed", (handle) => {});
server.on("window.startMove", (handle) => {});
server.on("cursor.changed", (clientId, state: CursorState) => {});
server.on("clipboard.changed", (change, reason) => {});
server.on("client.opened", (clientId) => {});
server.on("client.closed", (clientId) => {});
```

`window.changed` 是**合并事件**：客户端请求 resize / maximize、改标题、设 `app_id` 都从它下来。
`window.frame` 不合并：静态窗口不会持续触发，只在真正合成新像素时发一次，可用于按需推流/编码。
桌面拿 `info.states` / `info.rect` 与自己已应用的状态做差分即可，参考：

```typescript
const applied = new Map<string, { w: number; h: number; maximized: boolean }>();
server.on("window.created", (info) => {
    applied.set(info.handle, { w: info.rect.w, h: info.rect.h, maximized: false });
});
server.on("window.changed", (info) => {
    const a = applied.get(info.handle);
    if (!a) return;
    if (a.w !== info.rect.w || a.h !== info.rect.h) {
        // 客户端改了几何
    }
    if (a.maximized !== info.states.maximized) {
        a.maximized = info.states.maximized;
        // 客户端请求最大化 / 取消
    }
});
```

客户端断开时，server **统一补发**该客户端全部窗口的 `window.closed`，再发 `client.closed`。

### 查询

```typescript
server.windows.list(); // WindowInfo[]
server.windows.get(handle); // WindowInfo | undefined
server.windows.preview(handle, { contentOnly?: boolean; popups?: boolean }); // OffscreenCanvas | undefined（缩略图；popups 合成 xdg 菜单/提示）
server.windows.hitTest(handle, { x, y }); // boolean：含 popup/subsurface/input region 的完整几何命中
server.windows.lookupExport(handle); // xdg-foreign 导出句柄 → WinHandle | undefined
server.cursor.get(clientId); // CursorState
await server.request("window.get", handle); // WindowInfo，未知 handle 会 reject
await server.request("window.getBounds", handle); // Rect
```

`lookupExport` 用于把 xdg-desktop-portal 请求里的 `parent_window` 解析回窗口：应用用
`xdg-foreign` 导出窗口得到不透明句柄，portal 原样转给后端；没有 valid 句柄时返回 `undefined`，
桌面可退回“当前聚焦窗口”。句柄随导出对象销毁或窗口关闭失效。

### 窗口命令

```typescript
server.notify("window.focus", handle);
server.notify("window.blur", handle);
server.notify("window.close", handle);
server.notify("window.setBox", handle, { width, height }); // 只记盒子，不发 configure
server.notify("window.setSize", handle, { width, height });
server.notify("window.maximize", handle, { width, height });
server.notify("window.unmaximize", handle, { width, height });
server.notify("window.fullscreen", handle, { width, height });
server.notify("window.unfullscreen", handle, { width, height });
server.notify("window.minimize", handle);
// 限制该窗口的渲染帧率；null 恢复跟随输出刷新率
server.notify("window.setFrameRate", handle, 30);
```

`window.maximize` 与 `window.fullscreen` 互斥（进入一个会清掉另一个），分别对应
`xdg_toplevel.configure` 的 `maximized` / `fullscreen` state。退出全屏会恢复进入前的
最大化状态（从最大化进入的全屏，退出后仍是最大化）。客户端自己调用
`set_fullscreen` / `unset_fullscreen` 时，桌面会收到 `window.changed`（看 `states.fullscreen`），
再由桌面用 `window.fullscreen` / `window.unfullscreen` 下发最终盒子。`wm_capabilities` 已声明
`minimize` / `maximize` / `fullscreen`。

`window.setFrameRate` 只限制客户端 `wl_surface.frame` 的回调节奏，不改合成与上屏频率：

```typescript
server.notify("window.setFrameRate", handle, 30); // 目标约 30Hz
server.notify("window.setFrameRate", handle, null); // 恢复跟随输出刷新率
```

server 按输出刷新率取整数因数 `round(refresh / fps)`，实际帧率是 `refresh / 因数`，
因此按桌面 rAF 均匀分频：120Hz 下传 30 得到 30Hz，144Hz 下得到 28.8Hz，165Hz 下得到 27.5Hz；
`fps` 不小于输出刷新率（或传 `null`）时不限速。限制作用在窗口的主 surface、之后创建的
popup 以及它们的 subsurface 上；同一个客户端里的其他窗口互不影响。

官方桌面默认把**不在聚焦虚拟屏上的窗口**压到 30Hz（按上面的因数换算到最接近的输出分频），
聚焦虚拟屏上的窗口保持跟随输出刷新率。切换虚拟屏、窗口在屏间移动或窗口关闭时，
`ViewData.applyAxes` 会差分下发新的上限。

官方桌面（`desktop/official`）对全屏的处理：舞台（`windowElWarp`/`windowEl`）始终铺满视口，
工具栏占位只体现为窗口可用区（最大化尺寸、普通窗口居中、`surfaceBounds`）的内缩，不再限制
舞台 DOM。全屏时只是让工具栏**模糊淡出**，全屏窗口按整块输出 configure；进入全局预览、
或切到没有全屏窗口的虚拟屏时工具栏原样恢复。`Super+F` 切换当前聚焦窗口的全屏。总览 grid
与顶部搜索栏按工具栏占位内缩，避免被顶部工具栏覆盖。

官方桌面的顶栏工具还可以在下拉弹窗之外弹出自动消失的临时提示。提示与下拉弹窗共用毛玻璃
材质、锚点和缩放淡入动画，二者互斥；提示自身不接收指针，显示时长由各工具决定。具体触发与
内容见 `desktop/official/readme.md` 的“工具栏临时提示”。

`window.focus` / `window.blur` 是**键盘焦点的唯一入口**——`wl_keyboard.enter/leave`、text-input 的
enter/leave、剪贴板 selection 归属都跟它走。指针 hover **不**自动切键盘焦点，要不要 focus-follows-mouse
完全由桌面自己决定（想跟随就在 hover 时调 `window.focus`）。重复 focus/blur 会被内部去重，
与「目标 focus + 其余 blur」的全量循环配合时与遍历顺序无关。

桌面自己接管键盘的模式（总览、搜索栏、锁屏等）要在**进入时**对客户端 `window.blur`、**退出时**再
`window.focus`：server 在 `leave` 前把按住的键补成 release，失焦期间桌面吞掉的 keyup 不会让客户端
停在按住状态。焦点切换本身就带这一步，桌面只需要保证模式进出各发一次。

### 父子窗口

`WindowInfo.parent` 是客户端 `xdg_toplevel.set_parent` 声明的父窗口，`modal` 来自 `xdg-dialog-v1`
（没有 `parent` 时无意义）。服务器只负责**记录与转发**：子窗口怎么摆、是否挡住父窗口输入，
都是桌面的政策。

官方桌面（`desktop/official`）的做法：

- 子窗口**不占虚拟屏**：它叠在父窗口所在屏的上面，初始居中覆盖父窗口并夹在舞台内；
  客户端没有声明几何时桌面用 `configure(0×0)` 让客户端自己选尺寸（对话框通常有固有尺寸）。
- 顶层窗口的初始 configure 同样是 `0×0`，尺寸由客户端自己决定；800×600 只是启动动画的默认目标，
  客户端首帧带真实尺寸后按真实尺寸 retarget。子窗口出现时视图切到父窗口所在的屏。
- 指针/滚动按「子窗口先」命中；`modal` 子窗口存在时，父窗口的指针、滚动、键盘都被挡住，
  点父窗口只会把焦点收回对话框并闪一下边框。焦点入口（`focusWin`）也会自动落到最内层模态子窗口。
- 子窗口跟随父窗口拖动；用户手动拖过子窗口后不再自动居中。父窗口关闭时，挂在它上面的
  桌面内部窗口（文件选择器）一起关闭，客户端子窗口由 server 的父关系更新兜底。
- 缩放窗口时尊重客户端的 `minSize` / `maxSize`（对话框常见的固有尺寸下限）。
- 总览里子窗口跟着父窗口那张卡片缩放，不单独成卡，也没有自己的关闭按钮。

桌面自己的内部窗口（文件选择器、设置等）走同一套映射：`openInternalWindow({ parent, modal })`
有 `parent` 时同样覆盖在父窗口上。官方桌面的文件选择器把 portal 请求的 `parent_window`
经 `server.windows.lookupExport` 解析成父窗口（解析不到时退回当前聚焦窗口），并按请求的
`modal` 决定是否挡住应用。

### 输入事件

`input.*` 末尾都可以带可选的 `seat`（缺省 `"seat0"`）：多光标 / 多 seat 时按**人**选择，
是选择器**不是广播**——同一事件发给多个 seat 会被客户端当成几把同步光标（点击双发、文本双打）。
第二个光标（如远程协作者）就 `server.notify("input.pointer", handle, ev, "seat1")`。

```typescript
// x、y 相对该窗口的 xdg_surface 元素左上角（几何原点）
server.notify("input.pointer", handle, { type: "move" | "down" | "up", x, y, button });
// 触摸屏（wl_touch）：一个 id 一段序列，down 命中谁就整段发给谁；
// 多根手指各自独立，move/up 仍用 down 时的 handle（不要中途换窗口）
server.notify("input.touch", handle, { type: "down", id, x, y });
server.notify("input.touch", handle, { type: "move", id, x, y });
server.notify("input.touch", handle, { type: "up", id });
server.notify("input.touch", handle, { type: "cancel" });
// 滚轮（source 缺省 wheel）：delta 按桌面 px，一格 100px；
// value120 是高精度滚轮刻度（1/120 格），不填时按 delta 换算
server.notify("input.scroll", handle, { deltaX, deltaY, deltaZ, value120X, value120Y });
// 触摸板/连续滚动：delta 是 surface-local 像素，只发连续 axis；
// 自然滚动带 relativeDirection，抬手时发 stop 结束滚动序列（客户端据此收尾/惯性）
server.notify("input.scroll", handle, { deltaX, deltaY, deltaZ: 0, source: "finger", relativeDirection: "inverted" });
server.notify("input.scroll", handle, { deltaX: 0, deltaY: 0, deltaZ: 0, source: "finger", relativeDirection: "inverted", stop: true });
// 触摸板语义手势（pointer-gestures-unstable-v1）：begin → update* → end，hold 只有 begin/end。
// delta 按手指方向（不做自然滚动翻转）；scale 相对 begin；rotation 是相对上一次的顺时针角度。
server.notify("input.gesture", handle, { type: "pinch", phase: "begin", fingers: 2 });
server.notify("input.gesture", handle, { type: "pinch", phase: "update", deltaX, deltaY, scale, rotation });
server.notify("input.gesture", handle, { type: "pinch", phase: "end", cancelled: false });
server.notify("input.gesture", handle, { type: "hold", phase: "begin", fingers: 1 });
server.notify("input.gesture", handle, { type: "swipe", phase: "begin", fingers: 4 });
// mapKeyCode 转换过来的
server.notify("input.key", handle, keyCode, "pressed" | "released");
// 输入法文本（preedit为true表示合成中的预编辑），统一走该入口，
// 按客户端 text-input 焦点自动分发 zwp_text_input_v1 / zwp_text_input_v3
//（两者是竞争协议，单客户端内后激活者胜出：v1 activate / v3 enable 抢占，文本只发给持有对象）
server.notify("input.text", handle, text, preedit);

// 聚焦窗口的 text-input 状态：是否支持、是否已启用、光标矩形（surface 局部坐标）
const ti = await server.request("textInput.get", handle);
// { supported, protocol?, enabled, cursorRect: { x, y, w, h } | null }
// 只有 supported && enabled 时 input.text 才会真正上屏；cursorRect 由客户端
// zwp_text_input_v3.set_cursor_rectangle 上报，v1 或未上报时为 null。
```

发送门槛（没到门槛就静默丢弃，不报错）：`input.key` 只在**该 seat 有键盘焦点**时下发、
`input.scroll` 只在该 seat 有指针焦点时下发；`input.gesture` 按目标窗口下发，桌面要先按指针落点
选出窗口并锁住目标——所以**先 `window.focus` 再注入按键**。`input.touch` 没有焦点前置：
`down` 的坐标直接命中 surface，整段触摸序列固定在这块 surface 上。

触摸板连续滚动按规范只发 `axis`（连续、无离散步进）；`axis_value120` 是滚轮通道，只随 `wheel` 发送。滚轮的高精度事件可以同帧发 `axis` + `axis_value120`（v8+）或 `axis` + `axis_discrete`（v5-7）。自然滚动通过 `axis_relative_direction`（v9）告诉客户端物理方向。客户端之间轴值换算差异（Chromium 的 ×12、GTK3/Firefox 的 ÷10×40 等）属于客户端行为，官方桌面只提供按设备的速度/滚动倍率，不按 appid 改轴值。

键盘与剪贴板是**连接级**的：同一客户端有多个窗口时按 `clientId` 去重后再发，否则会重复收键。

### 剪贴板与数据中转

server 不保存剪贴板字节，只记录“当前 selection 是哪个源、有哪些 mime”。字节、历史、持久化都在桌面：

```typescript
// 客户端复制：server 先给 token；桌面按需读取自己要存的 mime（立刻读，source 退出后就没了）
server.on("clipboard.changed", (change, reason) => {
    if (!change) {
        if (reason === "sourceGone") {
            // 源客户端退出了；桌面可以把最后一条放回剪贴板
            server.notify("clipboard.set", { id: "last", mimes: ["text/plain;charset=utf-8"] });
        }
        return;
    }
    void server.request("clipboard.read", change.token, "text/plain;charset=utf-8").then((bytes) => {
        // 存历史 / 更新中转站；bytes 是 Uint8Array | null
    });
});

// 桌面作为源：只声明 id 和 mime，不把字节交给 server
server.notify("clipboard.set", { id: "item-1", mimes: ["text/plain;charset=utf-8"] });
server.respond("clipboard.requestData", (id, mime) => items.get(id)?.bytes.get(mime) ?? null);

// 键盘焦点进入窗口时 offer 当前 selection
server.notify("clipboard.offer", handle);
```

- 应用 → 应用粘贴时，server 直接把目标 `receive` 的 fd 转给源客户端的 `wl_data_source.send`，**字节不经过桌面**。
- 桌面 → 应用时，server 在 `receive` 时用 `clipboard.requestData` 向桌面要（3 秒超时，超时关 fd）。
- `clipboard.set(null)` / `clipboard.clear()` 清空；`clipboard.changed(null, "cleared")` 是客户端主动清空。
- 读取失败、源已退出、token 过期都返回 `null`，桌面按“没有数据”处理。

拖拽（drag-and-drop）走 Wayland 的 `wl_data_device.start_drag`。源客户端开始拖拽后，桌面通过
`dnd.move` 决定目标窗口，`dnd.drop` 完成投递：

```typescript
server.on("dnd.started", (drag) => {
    // { token, clientId, appid, seat, mimes, actions }
    // 这里可以自动展开中转站弹窗
});
server.notify("dnd.move", drag.token, { handle, x, y });  // x/y 是目标窗口 surface-local 逻辑坐标
server.notify("dnd.move", drag.token, null);              // 离开当前目标
server.notify("dnd.drop", drag.token, { handle, x, y });  // 在目标窗口放下
server.notify("dnd.drop", drag.token, null);              // 窗口外释放（不是取消）
server.notify("dnd.cancel", drag.token);                  // 取消（Esc / 源销毁）
server.on("dnd.finished", (token, reason) => {});         // reason: finished | cancelled
```

源客户端通过 `start_drag` 提供的图标 surface 走 `dnd.icon`：`canvas` 是已复制的帧，`size` 是
surface 逻辑尺寸，`offset` 是 `wl_surface.offset`（相对指针热点）。桌面应把它按输出缩放叠在
指针下、光标图层之下，而不是替换光标；`dnd.icon(token, null)` 表示图标被解绑/销毁，
`dnd.finished` 时也要移除。

```typescript
server.on("dnd.icon", (token, icon) => {
    // 显示位置 = 指针 + offset × scale，尺寸 = size × scale
    if (icon) showDragIcon(icon.canvas, icon.size, icon.offset);
    else hideDragIcon();
});
```

`dnd.move` 第一次到达时 server 会撤掉源客户端自己的本地目标，之后由全局会话跨客户端发
`enter/motion/leave/drop`；目标 `receive` 的 fd 直接转给源客户端的 `wl_data_source.send`。
桌面不实现 `dnd.move` 时，同一客户端内的拖拽仍按本地路径工作。

桌面作为拖拽源（从中转站拖出）：

```typescript
const token = await server.request("dnd.start", { id: "item-1", mimes: ["text/plain;charset=utf-8"] }, ["copy"]);
server.notify("dnd.move", token, { handle, x, y });
server.notify("dnd.drop", token, { handle, x, y });
server.respond("dnd.requestData", (id, mime) => items.get(id)?.bytes.get(mime) ?? null);
```

中转站收下客户端拖拽仍走 `dnd.read(token, mime)` + `dnd.cancel(token)`（先读后取消）。
官方桌面把剪贴板历史和中转站做成同一个顶栏工具（`src/clipboard_tool.ts`），`dnd.started` 时自动展开，
指针落在弹窗上松手就收进拖拽分组；条目也可以拖出到应用窗口。

### 桌面提供可用空间

注册一次即可（server 在 `xdg_surface.get_toplevel` 的同步 handler 里取值，所以必须同步返回）。
参数是 **surface 逻辑尺寸**，高 DPI 下要用物理视口除以 `scale`：

```typescript
server.respond("surfaceBounds.request", () => ({
    width: window.innerWidth / scale,
    height: window.innerHeight / scale,
}));
```

### 输出与缩放

桌面把屏幕模式与客户端缩放交给 server：

```typescript
server.outputs.set({
    name: "eDP-1",
    description: "eDP-1",
    mode: { width: 3840, height: 2160, refresh: 60000 }, // 物理像素，refresh 单位 mHz
    scale: 2, // 1 surface 逻辑 px = 2 桌面物理 px
    transform: "normal",
});
```

server 会据此发送 `wl_output.mode/geometry/scale`、`wl_surface.preferred_buffer_scale`，
并让支持分数的客户端通过 `wp_fractional_scale_v1` 拿到精确值。修改 scale 不需要重连客户端：
客户端按新偏好重绘，渲染侧同时把窗口 DOM 尺寸按 `rect × scale` 重设。

默认 `scale = 1`；不调用 `outputs.set` 时保持旧行为（1920×1080、1x）。
myde-wrap 的 winit 后端（屏幕名 `winit`）以及普通窗口模式由宿主桌面负责缩放，
desktop 应把 `scale` 固定为 1，避免再叠一层内部缩放。

### 连接

```typescript
server.on("client.opened", (clientId) => {
    server.clients.get(clientId)?.setLogConfig({ receive: [], send: [] });
});
```

## 输入处理

推荐用聚合层统一输入：捕获 DOM 原生事件（只收 `isTrusted`，合成事件不回流）与 input api（evdev）事件，区分来源、融合（evdev EV_SYN 帧合并、相对位移积分、绝对轴映射、滚轮换算）后传给 `MSysApi.inputSim` 模拟 DOM 事件。滚轮/触摸板建议在聚合层**直接用统一输入事件的字段转发**给窗口，因为模拟成 DOM `WheelEvent` 会丢掉 `wheelSource`（滚轮还是触摸板）和高精度刻度；其它事件继续消费 DOM 事件即可（两种输入来源走同一条路径）。`desktop/official/src/main.ts` 的"输入聚合层"是完整参考实现。

```typescript
function windowAtPoint(p) {
    for (const info of server.windows.list()) {
        const el = render.getXdgSurfaceEle(info.renderId);
        const rect = el.getBoundingClientRect();
        const nx = p.x - rect.left,
            ny = p.y - rect.top;
        // 完整几何命中（主 surface + popup + subsurface + input region），
        // popup 超出窗口范围时也能命中；堆叠桌面还要看遮挡关系
        if (server.windows.hitTest(info.handle, { x: nx, y: ny })) return { info, x: nx, y: ny };
    }
    return undefined;
}

function sendPointerEvent(type, p) {
    const at = windowAtPoint(p);
    if (!at) return;
    server.notify("input.pointer", at.info.handle, {
        type,
        x: at.x,
        y: at.y,
        button: p.button,
    });
    if (type === "down") server.notify("window.focus", at.info.handle);
}

document.addEventListener("pointermove", (e) => sendPointerEvent("move", e));
document.addEventListener("pointerdown", (e) => sendPointerEvent("down", e));
document.addEventListener("pointerup", (e) => sendPointerEvent("up", e));

document.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (focusHandle === undefined) return; // 桌面自己记录的焦点窗口
    server.notify("input.key", focusHandle, MInputMap.mapKeyCode(e.code), "pressed");
});

document.addEventListener("wheel", (e) => {
    const info = windowAtPoint(e);
    if (!info) return;
    // 真实触摸板的 DOM wheel 是像素连续滚动，应标 finger；滚轮按缺省 wheel 处理
    server.notify("input.scroll", info.handle, { deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ });
});
```

要把按键广播给每个连接（而不是只给焦点窗口），按 `clientId` 去重：

```typescript
const seen = new Set<string>();
for (const info of server.windows.list()) {
    if (seen.has(info.clientId)) continue;
    seen.add(info.clientId);
    server.notify("input.key", info.handle, keyCode, "pressed");
}
```

## 启动应用

```typescript
const serverX = MSysApi.server({ render });

// 启动 xwayland-satellite，之后 runApp 自动带 DISPLAY
const display = await serverX.startXwayland();
if (display === undefined) {
    console.warn("xwayland-satellite 不可用，X11 应用将无法启动");
}

// Wayland / X11 应用都由 runApp 启动；有 xwayland 时会自动带 DISPLAY
serverX.runApp("weston-terminal");
serverX.runApp("chrome");

// 显式指定 display 仍然可以覆盖自动值
serverX.runApp("chrome", 0);

// 应用自带的环境变量（.desktop 里声明的）随启动传下去
serverX.runAppArgs(app.exec, expandDesktopExec(app, app)[0] ?? [], { env: app.env });

// 退出桌面时可选
serverX.stopXwayland();
```

`getDesktopEntries()` 会把 `Exec=env LIBVA_DRIVER_NAME=iHD mpv` 里的 `env A=1` 前缀解析到 `env` 上，并把 `Exec` 拆成程序 `exec` 和静态参数模板 `args`（保留字段码）。`expandDesktopExec()` 负责展开 `%f`/`%F`/`%u`/`%U`（本地路径按需转 `file://` URL）、`%i`/`%c`/`%k`、`%%`，并丢弃废弃字段码；`extraArgs` 追加在最后。`runAppArgs(program, args, { env })` 直接用参数数组启动，不经过 shell，也不按空格拆参数。`runApp(exec, { env })` 保留旧的命令字符串调用方式。`env` 把这些变量合并进子进程环境，放最后，同名变量以它为准。

`runApp()` 启动的子进程会带上 `USER`/`LOGNAME`/`HOME` 等身份变量。以哪个用户启动由桌面进程自身身份决定，不依赖启动环境里的 `USER`：这样在应用内再启动的桌面（例如从 myde 原生模式的终端里启动窗口模式桌面）也能继续启动应用，而不会因为缺少 `USER` 退化成 root 导致 `spawn EPERM`。

`startXwayland()` 会找一个空闲的 `:N`，启动 `xwayland-satellite :N`，等待 `/tmp/.X11-unix/XN` 出现；可用 `MYDE_XWAYLAND_SATELLITE` 指定 binary 路径。

`runApp()` 会读取应用的 stdout/stderr，写入 `$XDG_STATE_HOME/myde/logs/apps/<可执行名>-<pid>.log`，每行带时间和 `[out]`/`[err]` 来源。管道必须被读取：应用写满 64 KiB 后会阻塞在 `write()`，看起来像窗口画面卡死。日志文件超过 10 MiB 会轮转，最多保留最近 50 份。桌面模式下应用由 session helper 代启动（输出由 helper 写日志），返回的 `AppProcess` 只有 `pid`/`kill`/`exit`/`error`，没有 `stdout`/`stderr` 管道。

## 测试

桌面实现有两类测试，入口不同：

- 纯逻辑/组件单测：直接 `vitest`，不启动 Electron（例如 `desktop/official/test/registry`、`win_layout`、`scroll_list`）。
- 完整桌面端到端：`startDesktopRunner` / `testRunnerDesktop`（`src/test_runner/desktop_runner.ts`）。加载真实桌面包，用 CDP 操作 DOM、截图、输入、读日志：

```ts
import { startDesktopRunner } from "../../src/test_runner/desktop_runner";

const desktop = await startDesktopRunner({ desktop: "desktop/official" });
try {
    await desktop.waitFor("document.body.children.length > 2");
    await desktop.click(40, 40);
    const png = await desktop.screenshot();
    const logs = desktop.logs();
} finally {
    await desktop.close();
}
```

规则：

- 自动化测试不得直接使用宿主 `DISPLAY`/`WAYLAND_DISPLAY`，不得在宿主桌面开窗口。`startDesktopRunner` 会启动私有 weston headless + Xwayland，窗口在 weston 里且隐藏；没有 weston/Xwayland 时退回 Electron headless ozone。
- 临时 UI 检查用 `startDesktopRunner` 截图、无头浏览器或其他无头工具；不要用 `desktop:official`/`desktop:simpletest` 作为自动测试步骤。它们是开发预览脚本，会打开真实窗口。
- `desktop` 参数指向桌面包；`desktop/official` 读 `dist/index.js`，测试前先 `pnpm build:desktop`。没有构建时示例测试会跳过。
- 端到端测试只覆盖窗口模式（`displayType=window`）。原生模式（`runAsDesktop` + `myde-wrap` DRM）依赖真实 evdev/DRM，不在自动测试范围。三指手势在窗口模式下没有真实触摸板，用 testMode 的 `__mydeTest.touchpadFeed` 注入，状态断言用 `__mydeTest.state()`；窗口管理用例在 `desktop/official/test/window/`（键盘、鼠标、手势、打断）。应用列表用 `__mydeTest.setApps` 换成假应用，`exec` 指向 mock 客户端（`DECORATED=1` 可测标题栏按钮），见 `desktop/official/test/mock_apps.test.ts`。
- `startDesktopRunner` 默认使用私有 session bus，避免通知/托盘 watcher 注册到宿主会话；测试自己用 `DBusTestEnv` 时通过 `env` 覆盖。
- 截屏/输入/日志的分层见[测试 runner](../src/test_runner/readme.md)。

示例：`src/test_runner/desktop_runner.test.ts`、`desktop/official/test/desktop.e2e.test.ts`。

## 开发提示

使用不了`require`，应该使用打包器打包成一个js文件。如果有复杂计算任务，使用 woker+wasm，如果需要其他系统 api，需要修改引擎，请提交 issuse 或 pr。

不建议使用网络加载外部内容。

避免复杂循环导致页面卡死，必要时添加`await scheduler.yield()`。

禁止了浏览器光标显示，需要自己实现绘制光标

不使用 title 属性，或者借助 title 实现自己的 tooltip

## 参考

- [desktop 简单演示](./example)
