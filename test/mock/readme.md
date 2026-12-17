# MyDE Mock

提供myde全局变量的mock实现，用于桌面开发者快速开发参考界面，无需真实dbus/系统服务。

自动化 UI 检查用 `startDesktopRunner` 截图，或使用无头浏览器/无头工具；不要在测试流程里启动可见窗口，也不要直接连接宿主 `DISPLAY`/`WAYLAND_DISPLAY`。mock 页面仅用于开发时人工查看界面。

## 快速开始

```typescript
import { setupMydeMock, MockVfsStore } from "test/mock";

const vfsStore = new MockVfsStore();
vfsStore.addTextFile("/path/to/file", "content");

setupMydeMock({
    verbose: true,
    vfsStore,
    sysApi: {
        getDesktopEntries: async () => [{ name: "MyApp", exec: "myapp", icon: "icon" }],
        verifyUserPassword: async (pwd) => pwd === "123456",
    },
});

// 此时全局 myde 可用
const { MSysApi, MInputMap, MSetting } = myde;
```

## 时间驱动与启动 mock 软件

mock 应用默认用真实 `requestAnimationFrame` 动画。桌面 mock 可以把 frame 测试用的虚拟时钟注入进来，让 mock 软件的窗口创建和逐帧渲染都走同一个时钟：

```typescript
import { setMockAppFrameScheduler, setMockAppNow } from "test/mock/apps";
import { installVirtualClock, nextFrame } from "desktop/official/src/clock"; // 桌面实现自己的时钟

const clock = installVirtualClock(0);
setMockAppFrameScheduler(nextFrame);
setMockAppNow(() => clock.now());
```

之后 `clock.stepFrame()` 会驱动 mock 应用渲染；`runApp` 收到的 `MOCK_OPEN_DELAY_MS` 环境变量同样走 `clock.delay`，窗口创建时机由虚拟时间决定。

官方桌面 mock 页面（`desktop/official/test/mock`，`pnpm test:mock`）已接好这套时钟，并暴露 `window.__desktopMock`：

```typescript
__desktopMock.clock.pause();
__desktopMock.launch("bouncing-ball", { openDelayMs: 500 }); // 走真实启动路径，先只有启动面板
__desktopMock.clock.step(1000); // 500ms 时创建窗口，随后逐帧执行启动/窗口/mock 软件动画
```

页面默认跟随真实 rAF 播放，`?clock=paused` 可让它一开始就停住。页面还会设置 `__mydeTestMode=1`，让桌面挂出 `__mydeTest` 入口（浏览器构建里 `process.env` 会被 Vite 定死，不能靠 `testMode=on`）。环境变量 `MYDE_MOCK_QUIET=1`（经 `startDesktopRunner` 的 `env` 传入）会跳过示例通知/Mpris 和假远端自动连接，适合逐帧像素测试避免一次性浮层干扰。

| `__desktopMock` | 说明 |
|---|---|
| `clock.now()` | 当前虚拟时刻 |
| `clock.pause()` / `clock.resume()` | 暂停/恢复跟随真实 rAF |
| `clock.step(ms)` | 按 120Hz 推进虚拟时间，执行到期延迟和帧回调 |
| `clock.stepFrame(dt?)` | 只过一虚拟帧 |
| `clock.advance(ms)` | 只推进世界时间（到期 delay），不执行帧回调 |
| `defineApp(config)` | 注册 `custom` 外观的自定义 mock 软件并补进启动台 |
| `launch(exec, options?)` | 走桌面真实启动路径启动 mock 软件；`openDelayMs` 控制窗口创建时机 |
| `launchAt(exec, atMs, options?)` | 同上，窗口在虚拟时刻 `atMs` 创建 |
| `apps()` / `state()` | 可启动的应用列表 / 桌面状态快照 |
| `remote` | 假远端设备：`addWindow` / `updateWindow` / `removeWindow` / `inputs` |
| `remoteDesktop` | 整台远端桌面（`:desktop-peer`）：`launch` / `clock` / `state` / `inputs` |
| `lid.setClosed(bool)` | 模拟合盖/开盖，配合 `setAutoLock` 验证锁屏 |
| `setAutoLock(enabled)` | 开关自动锁屏（空闲/合盖/挂起/锁屏后自动息屏）；测试/mock 默认不因空闲自动锁屏，手动 Super+L 不受影响 |

`launch` 的 `options` 支持：

| 选项 | 说明 |
|---|---|
| `clientId` | Wayland 连接 id；不传自动生成，不能和已有客户端重复 |
| `appid` | 该窗口的 xdg app_id；和 `clientId` 分开 |
| `openDelayMs` | 启动后过多少虚拟毫秒创建窗口 |
| `name` / `title` | 启动面板和窗口标题 |
| `width` / `height` | 窗口内容尺寸 |
| `color` / `label` | `custom` mock 的背景色和标签 |
| `env` / `sourceRect` | 额外启动环境 / 启动动画起点 |

`clientId` 和 `appid` 会分别转成 `MOCK_CLIENT_ID` / `MOCK_APPID`，对应的窗口信息在 `__mydeTest.state()` 里可以分别看到。

自带的 `custom` mock 适合临时验证窗口管理：

```typescript
__desktopMock.launch("custom", {
    clientId: "my-client",
    appid: "my.app",
    name: "My App",
    width: 900,
    height: 600,
    color: "#7a4fb5",
    label: "Window A",
});
```

也可以注册自己的 mock 软件：

```typescript
import { registerCustomMockApp, registerMockApp, MockApp } from "test/mock/apps";

// 纯色 + 标签外观，之后 __desktopMock.launch("my-app") 或 __desktopMock.launch("custom", {...})
registerCustomMockApp({ id: "my-app", name: "My App", icon: "▦", width: 900, height: 600 });

// 完全自定义：继承 MockApp 实现 renderContent / handlePointerInContent / handleKey
class MyApp extends MockApp {
    init() {}
    renderContent() {
        this.ctx.fillStyle = "#222";
        this.ctx.fillRect(0, 0, this.width, this.height);
    }
    handlePointerInContent() {}
    handleKey() {}
}
registerMockApp({ id: "my-app-2", name: "My App 2", icon: "▦", width: 800, height: 600 }, (c) => new MyApp(c));
```

mock 页面里也可以直接 `__desktopMock.defineApp({ id, name, icon, width, height })`，会注册成 `custom` 外观并补进启动台。

桌面无输入达到空闲时间（默认 5 分钟，设置里可改）会自动锁屏，锁屏后 30 秒会自动息屏；`Super+L`、电源键、合盖、挂起也会进入锁屏。mock 调试/test 实例默认不因空闲自动锁屏（可用 `setAutoLock(true)` 打开空闲自动锁屏，`setAutoLock(false)` 关闭所有自动路径），合盖/挂起/锁屏自动息屏仍默认开启，手动 `Super+L` 始终可用。空闲订阅集合写入只读 `desktop.<dev>.idle`（item id 列表），项 key 为 `desktop.<dev>.idle.<itemId>`，值 `{time, id}`；可通过动作 `desktop.<dev>.idleTime` 注册任意秒数触发。

## 远程互联 mock

官方桌面 mock 页面会在同进程建立一个假远端设备（`desktop/official/test/mock/remote.ts`）：

- 桌面拿到的仍是普通 `Connect`（由 `MConnect` 返回），传输换成 loopback；
- 对端跑真实 `AppClient` / `WindowShareHub`，window 列表、输入、拉取、遮罩和视频订阅都走真实协议；
- 源窗口来自 mock Wayland server，帧由测试图案生成，不需要第二台机器或 WebRTC。

页面启动后自带两个远端窗口。也可以用 `window.__desktopMock.remote` 动态控制：

```typescript
const remote = __desktopMock.remote;

// 加一个源窗口（返回源端 handle）
const handle = remote.addWindow({
    clientId: "remote-notes",
    appid: "mock.remote.notes",
    title: "Remote Notes",
    width: 500,
    height: 360,
    decorated: true,
    color: "#6b4f8a",
    label: "Notes",
});

remote.updateWindow(handle, { title: "Renamed", width: 900, height: 600 });
remote.removeWindow(handle);

remote.listWindows();
remote.inputs; // 桌面发到源端的 pointer/key/text/close
remote.clearInputs();
```

远端窗口会以“待拉取”卡片出现在桌面上；点击“拉取窗口”后由真实 `WindowShareHub` 订阅视频并显示镜像。

自动化测试和 AI 可以直接把同一页面当内置桌面启动，通过 CDP 控制：

```typescript
import { startDesktopRunner } from "src/test_runner/desktop_runner";

const desktop = await startDesktopRunner({ desktop: ":desktop-mock", showWindow: true });
await desktop.waitFor("document.documentElement.dataset.desktopMockReady === '1'", 60000);

await desktop.evaluate(`__desktopMock.remote.addWindow({ id: "w", title: "Remote", width: 800, height: 600 })`);
await desktop.evaluate("__desktopMock.clock.step(2000)");
await desktop.screenshot();
```

`:desktop-mock` 默认 `?clock=paused`，测试用 `__desktopMock.clock.step/advance` 推进；远端列表、输入和视频帧按真实时间工作。示例见 `desktop/official/test/mock_remote.test.ts`。

### 整台远端桌面

假远端设备只有测试图案窗口；如果希望“被拉取窗口”里面也是 mock 软件的真实画面，可以用整台远端桌面：

- 手动页面在 `pnpm test:mock` 的 URL 上加 `?remote=peer`；
- 内置页面用 `startDesktopRunner({ desktop: ":desktop-peer" })`。

实现是在同一个页面里放一个隐藏 iframe，跑第二份官方桌面（自己的 myde mock、虚拟时钟、窗口管理和 `WindowShareHub`），通过 loopback `Connect` 连到本机。远端桌面启动后默认打开 `Remote Bouncing Ball` 和 `Remote Rotating Shape`；本机看到待拉取卡片，拉取后的视频源是远端 mock 软件 render 出来的真实帧，指针/按键会转发给远端应用（例如点击 Bouncing Ball 加球）。

控制面在 `__desktopMock.remoteDesktop`：

| 接口 | 说明 |
|---|---|
| `ready` | iframe 里的远端桌面是否初始化完成 |
| `api` | 远端桌面的 `__desktopMock`，可直接 `launch` / `defineApp` / `clock` / `state` |
| `launch(exec, options?)` / `launchAt(...)` | 在远端桌面启动 mock 软件 |
| `apps()` / `state()` | 远端应用列表 / 桌面状态 |
| `clock` | 远端虚拟时钟；本机 `clock.step/advance` 默认也会一起推进 |
| `inputs()` / `clearInputs()` | 远端桌面收到的 `input.*` 和关窗请求 |
| `setAutoLock` / `lid` | 透传到远端桌面 |
| `dispose()` | 移除 iframe、断开 loopback、清掉远端窗口；幂等，页面 `pagehide` 自动调用 |

```typescript
const desktop = await startDesktopRunner({ desktop: ":desktop-peer", showWindow: true });
await desktop.waitFor("document.documentElement.dataset.desktopMockReady === '1'", 60000);
await desktop.waitFor("__desktopMock.remoteDesktop.ready === true", 30000);

await desktop.evaluate(`
    __desktopMock.remoteDesktop.launch("custom", {
        name: "Remote Notes",
        width: 520,
        height: 360,
    })
`);
// 两边虚拟时钟一起推进：远端启动动画 + 本机待拉取卡片
await desktop.evaluate("__desktopMock.clock.step(2000)");
```

`:desktop-peer` 默认暂停双方虚拟时钟；远端列表、输入和视频编码仍按真实时间工作。页面关闭时通过 `pagehide` 释放 iframe、loopback 和假远端设备的定时器；窗口关闭会回发 `windowClosed`，mock 软件同时停掉帧循环。测试见 `desktop/official/test/mock_remote_peer.test.ts`。

## 动态设备管理

支持动态添加和删除蓝牙设备、网络设备、电源设备、通知、音乐播放器和屏幕亮度。

```typescript
import {
    setupMydeMock,
    MockBlueManager, MockBlueDevice,
    MockNetworkManager, MockWifiDevice, MockAccessPoint,
    MockPowerManager, MockPowerDevice,
    MockPowerProfilesManager,
    MockLidManager,
    MockNotificationManager,
    MockMprisManager, MockMprisPlayer,
    MockVolumeManager, MockAudioDevice, MockAudioStream,
    MockBrightnessManager, MockBrightnessDisplay,
} from "test/mock";

// 创建管理器
const blueManager = new MockBlueManager(console.log);
const networkManager = new MockNetworkManager(console.log);
const powerManager = new MockPowerManager(console.log);
const powerProfilesManager = new MockPowerProfilesManager(console.log);
const lidManager = new MockLidManager(console.log);
const notificationManager = new MockNotificationManager(console.log);
const mprisManager = new MockMprisManager(console.log);

// 设置mock
setupMydeMock({
    blueManager,
    networkManager,
    powerManager,
    powerProfilesManager,
    lidManager,
    notificationManager,
    mprisManager,
    volumeManager,
});

// 动态添加蓝牙设备
const device = new MockBlueDevice("/org/bluez/dev1", "MyHeadphones", "AA:BB:CC:DD:EE:FF");
blueManager.addDevice(device);

// 动态添加WiFi设备和接入点
const wifiDev = new MockWifiDevice("/org/freedesktop/NetworkManager/Devices/1");
const ap = new MockAccessPoint("/org/freedesktop/AccessPoint/1", "MyWiFi");
wifiDev.addAccessPoint(ap);
networkManager.addWifiDevice(wifiDev);

// 动态添加电源设备
const battery = new MockPowerDevice("/org/freedesktop/UPower/devices/battery1", 75, "Discharging", false, "Battery", "Laptop Battery");
powerManager.addDevice(battery);

// 模拟合盖/开盖
lidManager.setClosed(true);
lidManager.setClosed(false);

// 动态发送通知
notificationManager.sendNotification({
    app_name: "TestApp",
    replaces_id: 0,
    app_icon: "icon",
    summary: "Test Notification",
    body: "This is a test",
    actions: [],
    hints: {},
    expire_timeout: 5000,
});

// 动态添加音乐播放器
const player = new MockMprisPlayer("spotify", "Spotify");
player.setMetadata({
    "xesam:title": "Test Song",
    "xesam:artist": ["Test Artist"],
});
player.setPlaybackStatus("Playing");
mprisManager.addPlayer(player);

// 动态添加音频设备和流
const volumeManager = new MockVolumeManager(console.log);
const sink = new MockAudioDevice(51, "Speakers", "sink", true, 0.8, false);
const source = new MockAudioDevice(52, "Microphone", "source", false, 0.6, false);
volumeManager.addDevice(sink);
volumeManager.addDevice(source);

const stream = new MockAudioStream(81, "Firefox", "output", 1234, "Firefox", 0.7, false);
volumeManager.addStream(stream);

// 动态添加屏幕（内置屏 / 外接屏）
const brightnessManager = new MockBrightnessManager(console.log);
brightnessManager.addDisplay(new MockBrightnessDisplay("backlight:eDP-1", "backlight", "eDP-1", 60));
brightnessManager.addDisplay(new MockBrightnessDisplay("ddc:card0-DP-1", "ddc", "DEL U2720Q (DP-1)", 80));
brightnessManager.setBrightness("backlight:eDP-1", 40);
```

## 导出

| 名称 | 类型 | 说明 |
|------|------|------|
| `createMockMyde` | 函数 | 创建mock对象，不设置全局 |
| `setupMydeMock` | 函数 | 创建并设置全局myde |
| `clearMydeMock` | 函数 | 清除全局myde |
| `createObservableMock` | 函数 | 创建可观察mock，记录调用 |
| `createMockClient` | 函数 | 创建mock Wayland客户端 |
| `createMockServer` | 函数 | 创建mock Wayland服务端（与真实 server 同形） |
| `createMockWindow` | 函数 | 创建mock窗口 |
| `createMockApp` | 函数 | 按注册表创建 mock 软件实例，可覆盖 appid/标题/尺寸 |
| `registerMockApp` | 函数 | 注册自定义 mock 软件（配置 + 工厂） |
| `registerCustomMockApp` | 函数 | 注册 `custom` 外观的自定义 mock 软件 |
| `unregisterMockApp` | 函数 | 移除注册的 mock 软件 |
| `MockApp` | 类 | 自定义 mock 软件的基类 |
| `setMockAppFrameScheduler` | 函数 | 替换 mock 软件的帧调度器（如虚拟时钟） |
| `setMockAppNow` / `mockNow` | 函数 | 替换/读取 mock 软件的当前时间源（如虚拟时钟） |
| `MockAppLaunchOptions` / `MockAppFactory` | 类型 | 单次启动覆盖 / 自定义工厂 |
| `MockVfsStore` | 类 | 内存文件系统 |
| `MockBlueManager` | 类 | 蓝牙设备管理器 |
| `MockBlueDevice` | 类 | 蓝牙设备mock |
| `MockNetworkManager` | 类 | 网络管理器 |
| `MockWifiDevice` | 类 | WiFi设备mock |
| `MockAccessPoint` | 类 | WiFi接入点mock |
| `MockPowerManager` | 类 | 电源管理器 |
| `MockPowerDevice` | 类 | 电源设备mock |
| `MockNotificationManager` | 类 | 通知管理器 |
| `MockMprisManager` | 类 | MPRIS音乐播放器管理器 |
| `MockMprisPlayer` | 类 | MPRIS播放器mock |
| `MockVolumeManager` | 类 | 音量管理器 |
| `MockAudioDevice` | 类 | 音频设备mock |
| `MockAudioStream` | 类 | 音频流mock |
| `MockBrightnessManager` | 类 | 屏幕亮度管理器 |
| `MockBrightnessDisplay` | 类 | 屏幕亮度mock |
| `MockConfig` | 类型 | 配置选项 |

## MockConfig 配置

```typescript
interface MockConfig {
    verbose?: boolean;           // 打印调用日志
    vfsStore?: MockVfsStore;     // 自定义文件存储
    sysApi?: Partial<MSysApi>;   // 覆盖系统API
    inputMap?: Partial<MInputMap>; // 覆盖输入映射
    setting?: MSetting;          // 覆盖设置模块
    connect?: MConnect;          // 覆盖远程连接
    blueManager?: MockBlueManager;      // 蓝牙管理器
    networkManager?: MockNetworkManager; // 网络管理器
    powerManager?: MockPowerManager;    // 电源管理器
    powerProfilesManager?: MockPowerProfilesManager; // 性能模式管理器
    lidManager?: MockLidManager;        // 合盖状态管理器
    notificationManager?: MockNotificationManager; // 通知管理器
    mprisManager?: MockMprisManager;    // MPRIS管理器
    volumeManager?: MockVolumeManager;  // 音量管理器
    brightnessManager?: MockBrightnessManager; // 屏幕亮度管理器
}
```

## 已覆盖 API

### MSysApi

| API | 状态 | 说明 |
|-----|------|------|
| `getDesktopEntries` | ✅ | 可通过外部数据配置 |
| `getDesktopEntry` | ✅ | 可通过外部数据配置 |
| `getDesktopIcon` | ✅ | 返回icon字符串 |
| `refreshDesktopEntries` | ✅ | 空实现 |
| `getEnv` | ✅ | 返回mock环境变量，可扩展 |
| `exec` | ✅ | 空实现，返回 code 0 的空结果 |
| `server` | ✅ | 返回mock WaylandServer |
| `fs` | ✅ | MockVfsStore内存文件系统 |
| `nativefs` | ✅ | 内存命名空间，够 perf 日志等只写文件的功能跑通 |
| `login` | ✅ | 空实现 |
| `media` | ✅ | 支持动态添加/删除播放器 |
| `notification` | ✅ | 支持动态发送通知 |
| `tray` | ✅ | init/tarysService |
| `power` | ✅ | 支持动态添加/删除设备 |
| `temperature` | ✅ | 固定 cpu/gpu 两个 mock 传感器 |
| `lid` | ✅ | `setClosed()` 模拟合盖/开盖 |
| `blue` | ✅ | 支持动态添加/删除设备 |
| `network` | ✅ | 支持动态添加/删除WiFi设备和接入点 |
| `volume` | ✅ | 支持动态添加/删除音频设备和流 |
| `display` | ✅ | onMessage/send |
| `input` | ✅ | init/isInitialized/getDevices/getDevice/destroy（无设备模拟，`isInitialized()` 返回 false） |
| `inputSim` | ✅ | 真实实现（统一输入事件 → 模拟 DOM 事件） |
| `verifyUserPassword` | ✅ | 可配置密码验证 |
| `appControl` | ✅ | getPidTree/getPid/getAffinity/setAffinity/getCpuTopology/getSystemSnapshot/watchSystem/getProcessDetail |

### MInputMap

| API | 状态 | 说明 |
|-----|------|------|
| `mapKeyCode` | ✅ | 返回0 |
| `absRange` | ✅ | 真实实现（abs 轴量程，缺失时 MT 定位轴回退 touchInfo） |
| `absRatio` | ✅ | 真实实现（abs 值 → 小数） |
| `absPosMapping` | ✅ | 真实实现（触屏/数位板 X/Y 轴 → 小数转换） |

### MUtils

| API | 状态 | 说明 |
|-----|------|------|
| `renderToolsHtmlEl` | ✅ | 实现renderTools接口 |

### MSetting

| API | 状态 | 说明 |
|-----|------|------|
| `init` | ✅ | 返回get/set/nget/nset |

### MConnect

| API | 状态 | 说明 |
|-----|------|------|
| 工厂函数 | ✅ | 返回内存存储的 Connect，可读写 ID、设备列表和开关状态；不会真正建立网络连接 |

### WaylandServer

与 `src/wayland/host/server.ts` 同形（`createMockServer()` 返回）。

| API | 状态 | 说明 |
|-----|------|------|
| `windows.list/get/preview/hitTest/lookupExport` | ✅ | 全局 handle 表的快照查询；`hitTest` 按窗口几何判断（不模拟 popup）；`lookupExport` 是占位，永远返回 `undefined` |
| `cursor.get` | ✅ | 光标状态 |
| `on/off/emit` | ✅ | `window.*` / `cursor.*` / `clipboard.*` / `client.*` 域事件 |
| `notify` | ✅ | 窗口命令与输入注入（mock 不模拟客户端） |
| `respond/request` | ✅ | `surfaceBounds.request`、`window.get`、`window.getBounds` |
| `openWindow/closeWindow/touchAppid` | ✅ | mock 侧造窗口、关窗口、改 appid；`openWindow({ decorated })` 可模拟服务端装饰，`openWindow({ parent, modal })` 可造父子/模态窗口，`appid/title` 可按窗口设置，`minSize/maxSize` 可模拟尺寸限制 |
| `setWindowParent` | ✅ | 改父子关系并补发 `window.changed` |
| `setWindowAppid/setWindowTitle` | ✅ | 改单个窗口的 xdg app_id / 标题并补发 `window.changed` |
| `startXwayland` | ✅ | 返回 `undefined`，不启动真实 Xwayland |
| `clients` | ✅ | Map |
| `destroy` | ✅ | 清理 |

### WaylandClient

只在应用侧（被模拟的客户端）可见，桌面拿不到。

| API | 状态 | 说明 |
|-----|------|------|
| `getWindows` | ✅ | 返回窗口Map |
| `getAppid/setAppid` | ✅ | 连接级 appid（剪贴板/拖拽出口用）；变化会 fan-in 成该客户端所有窗口的 `window.changed` |
| `setLogConfig` | ✅ | 空实现 |
| `on/emit` | ✅ | `windowCreated/windowClosed/windowStartMove/windowMaximized/windowUnMaximized/close` 会 fan-in 成 server 的域事件；还有 `windowAppid/windowTitle` |
| `close` | ✅ | 触发 `close` |

每个 `MockWaylandWindow` 自带 `setAppid` / `setTitle`，和连接级 `clientId` 分开；`windowCreated` 时窗口值优先，之后变化也会发 `window.changed`。

用法：

```typescript
const server = createMockServer();
const client = createMockClient({ id: "c1", server });
server.clients.set("c1", client);
server.emit("client.opened", "c1");

server.on("window.created", (info) => console.log(info.handle, info.appid));
client.emit("windowCreated", "win-1", "render-1"); // → server 发 window.created
```

## MockVfsStore

内存文件系统，支持预置文件供桌面读取。

```typescript
const store = new MockVfsStore();

store.addTextFile("/path/file.txt", "content");
store.addBinaryFile("/path/image.png", arrayBuffer);
store.addDir("/path/");

store.removeFile("/path/file.txt");
store.clear();

// 传入mock配置
setupMydeMock({ vfsStore: store });
```

## 外部数据配置示例

```typescript
// desktop/official/test/mock/mock_demo.ts 提供了完整示例
import { setMockDesktopEntries, addMockValidPassword, getMockVfsStore } from "./mock_demo";

// 设置桌面应用列表
setMockDesktopEntries([
    { name: "Firefox", exec: "firefox", icon: "firefox" },
    { name: "Terminal", exec: "gnome-terminal", icon: "terminal" },
]);

// 添加有效密码
addMockValidPassword("myde123");

// 获取vfs存储并添加文件
const store = getMockVfsStore();
store.addTextFile("/home/mock/.config/app.conf", "key=value");
```

## 设备管理器 API

### MockBlueManager

```typescript
const manager = new MockBlueManager(log);

// 添加设备
const device = new MockBlueDevice(path, name, address, connected, trusted);
manager.addDevice(device);

// 移除设备
manager.removeDevice(path);

// 获取设备
const dev = manager.getDevice(path);

// 创建mock实例
const blueMock = manager.createMock();
```

### MockBlueDevice

```typescript
const device = new MockBlueDevice(
    "/org/bluez/dev1",  // path
    "MyDevice",         // name
    "AA:BB:CC:DD:EE",   // address
    false,              // connected
    false               // trusted
);

// 修改状态
device.setConnected(true);
device.setTrusted(true);
device.setName("NewName");
```

setter 会触发设备的 `changed` 事件；管理器添加/移除设备会触发 `device-added`/`device-removed`，`setPowered` 会触发 `adapter-changed`。

### MockNetworkManager

```typescript
const manager = new MockNetworkManager(log);

// 添加WiFi设备
const wifiDev = new MockWifiDevice(path, iface, state, deviceType);
manager.addWifiDevice(wifiDev);

// 添加接入点
const ap = new MockAccessPoint(path, ssid, strength, frequency, hwAddress, maxBitrate);
wifiDev.addAccessPoint(ap);

// 设置活跃接入点
wifiDev.setActiveAccessPoint(ap);

// 设置网络状态
manager.setState(70);  // 70 = connected
manager.setWirelessEnabled(true);
manager.setActiveConnection({
    path: "/conn/1",
    id: "MyWiFi",
    type: "802-11-wireless",
    state: 2,
    specificObject: "/ap/1",
    devicePath: "/dev/1",
});
```

网络状态变化会触发 `changed`；设备增减、接入点增减和接入点属性变化也会分别触发对应事件。

### MockPowerManager

```typescript
const manager = new MockPowerManager(log);

// 添加电源设备
const battery = new MockPowerDevice(
    "/org/freedesktop/UPower/devices/battery1",
    75,              // percentage
    "Discharging",   // state
    false,           // powerSupply
    "Battery",       // type
    "Laptop Battery" // model
);
manager.addDevice(battery);

// 修改设备状态
battery.setPercentage(50);
battery.setState("Charging");
battery.setEnergyRate(12.5);
```

`MockPowerDevice` 的 setter 会触发 `changed` 事件，`setEnergyRate` 还会触发 `energy-rate-changed`；`addDevice`/`removeDevice` 会触发 `device-added`/`device-removed` 事件，可用于调试桌面电量实时刷新。

### MockNotificationManager

```typescript
const manager = new MockNotificationManager(log);

// 发送通知
const id = manager.sendNotification({
    app_name: "TestApp",
    replaces_id: 0,
    app_icon: "icon",
    summary: "标题",
    body: "内容",
    actions: [],
    hints: {},
    expire_timeout: 5000,
});

// 删除通知
manager.removeNotification(id);

// 清空所有通知
manager.clearNotifications();

// 获取所有通知
const notifications = manager.getNotifications();

// 监听通知
const mock = manager.createMock();
mock.on("new", (data) => {
    console.log("新通知:", data);
});
mock.on("closed", (id, reason) => {
    console.log("通知关闭:", id, reason);
});
mock.on("action", (id, actionKey) => {
    console.log("通知操作:", id, actionKey);
});
```

### MockMprisManager

```typescript
const manager = new MockMprisManager(log);

// 创建播放器
const player = new MockMprisPlayer("spotify", "Spotify");

// 设置元数据
player.setMetadata({
    "xesam:title": "歌曲名",
    "xesam:artist": ["艺术家"],
    "mpris:artUrl": "file:///path/to/cover.jpg",
    "mpris:length": BigInt(300000000), // 300秒
});
player.setDuration(300);

// 设置播放状态
player.setPlaybackStatus("Playing"); // "Playing" | "Paused" | "Stopped"

// 添加到管理器
manager.addPlayer(player);

// 监听事件
const mock = manager.createMock();
mock.on("new-player", (p) => {
    console.log("新播放器:", p);
});
mock.on("remove-player", (name) => {
    console.log("播放器退出:", name);
});

// 移除播放器
manager.removePlayer("spotify");
```

### MockVolumeManager

```typescript
const manager = new MockVolumeManager(log);

// 添加音频设备
const sink = new MockAudioDevice(
    51,                // id
    "Speakers",        // name
    "sink",            // type: "sink" | "source" | "device"
    true,              // isDefault
    0.8,               // volume (0.0 - 1.0)
    false              // isMuted
);
manager.addDevice(sink);

const source = new MockAudioDevice(52, "Microphone", "source", false, 0.6, false);
manager.addDevice(source);

// 添加音频流（应用）
const stream = new MockAudioStream(
    81,                // id
    "Firefox",         // name
    "output",          // type: "input" | "output"
    1234,              // pid
    "Firefox",         // applicationName
    0.7,               // volume
    false              // isMuted
);
manager.addStream(stream);

// 修改设备状态
sink.setVolume(0.5);
sink.setMuted(true);

// 修改流状态
stream.setVolume(0.9);
stream.setMuted(false);

// 监听事件
const mock = manager.createMock();
mock.ev.on("deviceVolumeChange", (id, volume) => {
    console.log(`设备 ${id} 音量变为 ${volume}`);
});

mock.ev.on("streamVolumeChange", (id, volume) => {
    console.log(`流 ${id} 音量变为 ${volume}`);
});

// 移除设备/流
manager.removeDevice(51);
manager.removeStream(81);
```

### MockAudioDevice

```typescript
const device = new MockAudioDevice(
    51,                // id
    "Speakers",        // name
    "sink",            // type
    true,              // isDefault
    0.8,               // volume
    false              // isMuted
);

// 修改属性
device.setId(52);
device.setName("Headphones");
device.setType("sink");
device.setDefault(false);
device.setVolume(0.5);
device.setMuted(true);
device.setDescription("USB Audio Device");
```

### MockAudioStream

```typescript
const stream = new MockAudioStream(
    81,                // id
    "Firefox",         // name
    "output",          // type
    1234,              // pid
    "Firefox",         // applicationName
    0.7,               // volume
    false              // isMuted
);

// 修改属性
stream.setId(82);
stream.setName("Chrome");
stream.setType("output");
stream.setPid(5678);
stream.setApplicationName("Google Chrome");
stream.setMediaClass("Stream/Output/Audio");
stream.setVolume(0.9);
stream.setMuted(false);
```
