# frame 测试方案：确定性核心 + 可控事件源 + 保真渲染

目标：frame（启动、内容替换、过渡动画）的**逻辑正确性**脱离整桌面、确定性验证——不启动 weston/整桌面/真实应用，事件时刻可控、时间可步进（如 120Hz 逐帧断言）；**视觉正确性**保留截图级验证。

## 原则

- mock 只切在「窗口事件/内容源」：假 toplevel 产**真 buffer 格式数据**，buffer→canvas 渲染管线（`render_tools_el`）、拉伸全部保真——看渲染视觉变化是目的，mock 掉渲染就没了。
- 一切时间走统一时钟（`src/clock.ts`），司机可换：生产真实司机，测试虚拟司机。
- 真实应用只留 2~3 个冒烟用例互证 mock 语义不漂移，其余断言全部下沉。

## 注入点（接口草案）

抽取启动/替换编排（`main.ts` 的 PendingLaunch 状态机、mask↔内容替换时序）时依赖注入四个点：

### Clock（时间源）— 已落地

见「时间源」一节。`src/clock.ts`：`now` / `delay` / `nextFrame` / `createAnimationGear` 同一司机，`installVirtualClock` 换虚拟司机。

### WindowEventSource（假 toplevel）— 已落地

实现为 `test/mock_window.ts`（`MockWindowSource`/`MockToplevel`/`MockBuffer`）。时序不内置 schedule——**调用时机就是事件时机**：测试在虚拟司机推进到想要的时刻调用 `create/configure/commit/close`，控制粒度到帧。buffer 是真像素数据（`MockBuffer.draw` 把棋盘/纯色/渐变/标签图案画进调用方的 canvas），真渲染管线照常消费。

窗口事件与内容的可控源，替代真实应用：

```ts
type WindowEventSource = {
    /** 排程事件：相对虚拟时刻触发（也可手动 trigger） */
    schedule(atMs: number, event: WindowEvent): void;
    /** buffer 内容：图案（棋盘/纯色/渐变）、尺寸、提交时刻都由测试给 */
    commitBuffer(toplevel: FakeToplevel, buffer: FakeBuffer): void;
};
type WindowEvent =
    | { type: "created"; toplevel: FakeToplevel }        // window.created
    | { type: "configure"; width: number; height: number }
    | { type: "firstBuffer" }                            // 首帧（mask 替换触发点）
    | { type: "closed" };
```

覆盖现在靠真实应用 env 时间戳（`CREATE_AT`/`BUFFER_AT`）模拟的场景：永不建窗、永不首帧、晚建、尺寸追赶（buffer 落后盒子几帧）、替换中途来新 buffer。

### ScreenPort（屏幕语义）— 已落地（frame 几何面）

frame 与启动动画向屏幕语义要的**几何查询**，`src/screen_port.ts`。只收 frame 相关的只读查询和接管判定；屏幕生命周期（占屏、窗口绑定、回收、切屏命令）暂不在这层，编排抽取需要时再扩。生产实现是 `main.ts` 的 `ViewDataScreenPort` 适配器（ViewScreen 渲染对象收在适配器里），测试注入自己的实现（固定落点、可控行停稳）：

```ts
export interface ScreenPort {
    screenIdOf(winid): ScreenId | undefined;
    /** 屏停稳后的落点变换：启动飞行的目标位置（总览时是 grid 落点） */
    committedTransform(screenId): ScreenTransform | undefined;
    /** 布局落点缓存：落点缺时的兜底 */
    layoutTarget(screenId): ScreenTransform | undefined;
    /** 屏当前变换（渲染缓存只读）：槽嵌入、镜像内容换算 */
    visualTransform(screenId): ScreenTransform | undefined;
    /** 屏与两轴都停稳：启动支配权交接的门槛 */
    isScreenSettled(screenId): boolean;
    /** 手势/总览接管了虚拟屏：启动盒改为跟屏 */
    viewTakeoverActive(): boolean;
}
```

注意：`isScreenSettled` 现状是「齿轮收敛 + visual≈target 缓存比较」的混合判定，与 readme「target/visual 只是渲染缓存」的句子有冲突（见 todo：收敛到动画 gear 状态改代码，或收窄文档句子，待定夺）。

### FrameHost（桌面副作用面）

```ts
type FrameHost = {
    isBackflowBlocked(handle: string): boolean;  // mask 替换后本地 frame 回流阻断
    isResizing(handle: string): boolean;         // 手动 resize 中跳过拉伸收尾
    windowRadius(): number;                      // 窗口圆角（标题栏按钮对齐）
};
```

## 启动/过渡语义（frame 启动合并）

- **盒 = 两轴合成**：中心 = 启动飞行轨迹（from→to，全程在轨道上不突变）；尺寸 = 统一盒动画（`frame_box.ts` 的 `startWindowBoxTransition`，`frame.box` 是唯一动画载体，出生生长 64×64→默认/真实目标、飞行中 resize、落定后 auto-resize、最大化/恢复/全屏全部共用）。
- **统一打断语义**：目标变了就从当前动画值向新目标重开一段恒定时长（`BOX_ANIM` 180ms easeInOut），**结束时刻 = 最后一次 resize + 180ms**，没有 retime/剩余时间概念；打断不丢收尾钩子（onFinish 链式合并），收尾只认自己那台齿轮（换轨/取消后旧时间线的 onComplete 不打新状态，`cancelWindowBoxTransition` 会真正停线）。飞行期间位置由 `frame.box.positionOf`（中心轨道）覆盖；**支配交接不随 resize**——落定只是位置所有权交接，轨道冻结在目标中心，`positionOf` 到 `releaseFrameBox` 才摘。定位：launcher 从图标/from；**无来源直建**——可用中心 64×64 起飞 + 空 mask 白面板（首帧后渐隐），落点=自动居中；**子窗口**——父窗中心 64×64 起飞（空 mask 同直建），落点=placeChildWindow（父心对齐+舞台 clamp），尺寸晚到/父窗移动经 `retargetLanding` 重瞄（飞行中轨迹终点 live 跟随落点，落定后挪冻结点，都不碰尺寸动画）。
- **内部窗口**：与普通窗口同一入口——**设置这类顶层**从来源矩形（面板/搜索图标位）或可用中心 64×64 起飞、落点=自动居中；**文件选择器等带 parent 的**（文件选择器/壁纸选择器）按子窗口入口从父窗中心起飞、落点=placeChildWindow。唯一与客户端窗口的差别：内容是自绘 DOM（`painted` 一开始就置位，无首帧等待，空 mask 在支配交接时直接开替换）。远程镜像等自带出场的传 `launch: false` 不进启动（`InternalWindowOptions`）。
- **认领隔离（claim）**：`window.created` 的启动认领只匹配「还没有窗口」的占位启动（`launchApp` 的图标启动）。直建/子窗口的 frame 启动状态生来就带着真实窗口（`winHandle` 已填、`state.frame` 是那个窗口的 frame），**不参与认领**——否则同应用近同时开的第二个窗口（如 electron devtools）会认领到第一个窗口的启动状态，被 `attachWindowToLaunch` 塞进同一个 frame：两套标题栏/内容/手柄叠放、两个 handle 共 frame 共屏（总览一卡、拖动整体走）。竞态窗口 = 第一个窗口启动收尾（落定+mask 替换完、状态出池）之前。
- **晚到 parent 改判**：`info.parent` 可能晚于 `window.created`（`window.changed` 差分才到），启动中认出是子窗口时**换轨**——`dropAsChild` 作废直建飞行、拆 mask、盒落回真实尺寸，随即 `beginChildLaunch` 从父窗中心重新起飞；已落定的窗口只重摆不重飞。首帧早已画过的窗口（换轨/重开）不等 `notifySized`，支配时直接开 mask 替换。
- **内容过渡两线解耦**：
  1. **mask 渐隐**：首帧 commit 后自管渐隐（固定 `LAUNCH_REVEAL` 180ms），盖在首帧上；不受 resize 影响，也不拖住它；
  2. **resize 硬切**：盒动画只拉伸实时内容，新 buffer 到了直接换，没有快照/交叉淡化。
- 首帧到达但尺寸≠当前盒：盒走统一盒动画到真实外框；永不出首帧 mask 一直盖着（取消按钮照旧）。
- 目标来源单一：`frame.boxTarget`（`applyFrameSurfaceSize` 写入）。
- 跟盒（拉伸/重排）由 `FrameBoxSource.subscribe` 订阅兜住，见 frame_replace「跟盒切换」。
- 确定性断言：`frame_box.test.ts`「换轨（rebase）：旧时间线不打新状态」「打断不丢收尾钩子」「打断=恒定时长」；`launch_flow.test.ts`「飞行中 resize：打断=换方向重开恒定时长，中心留在轨道上不突变」「支配交接不随 resize」「mask 渐隐独立：飞行中 resize 不打断、不回弹」。

## 时间源（已实现）

`src/clock.ts` 一个司机管三样：`now()`（世界时间）、`delay(ms)`（超时/延迟）、`nextFrame()`（帧回调）；齿轮（`createAnimationGear`）吃同一个司机。

两种时间语义，**故意分开**：

| 语义 | 例 | 真实司机 | 虚拟司机 |
|---|---|---|---|
| 动画时间轴（齿轮） | 盒动画、飞行、淡化 | `setAnimationSpeed` 可加速（e2e 测试用） | = 虚拟时间，步进即确定 |
| 世界时间（delay/now） | 等客户端提交（`IMAGE_FRAME_WAIT_MS`）、resize 收尾、认领时效 | **不吃加速**：外部世界不加速，超时分支不能比真实应用更早走到 | = 虚拟时间，完全确定 |

虚拟司机 API：

```ts
const clock = installVirtualClock(0);
clock.advance(ms);          // 推进时间，按时刻顺序触发到期 delay
clock.stepFrame(1000 / 120); // 过一虚拟帧：先 advance(dt) 再执行帧回调（120Hz）
clock.uninstall();
```

断言从「wall-clock 采样撞运气」变成「第 N 帧盒是多少/opacity 是多少」，回弹曲线、飞行轨迹可逐采样点断言。

## 断言分层

1. **DOM 几何/transform/opacity**（最便宜、逐虚拟帧断言）：盒、拉伸比例、mask 存废。
2. **截图形状 diff**（阈值/感知比较，不逐像素——字体抗锯齿是噪声源）：拉伸不变形、圆角裁剪。
3. **真应用冒烟**（2~3 个）：window_open 精简版，防 mock 语义漂移。

## 路线

1. **时间源**：`src/clock.ts` 统一司机 + 虚拟司机 + frame 路径定时器迁移。✅
2. **纯单测补面**：✅ `frame_box.ts` 打断/换轨/收尾已落地（`test/frame_box.test.ts` 3 条，含「旧时间线不打新状态」回归）。待补：订阅广播/phase。
3. **编排抽取**：✅ 启动状态机已迁出——`src/launch_controller.ts`（`LaunchController` + `PendingLaunch` + `LaunchHost`），依赖注入 Clock/ScreenPort/LaunchHost，虚拟时钟 + 假 host 可脱离桌面驱动整条启动链；`ViewData` 经「启动槽投影」（`setLaunchProjection`）拿启动槽视图，解开与控制器的双向引用。WindowFrame 类型簇已外提 `src/window_frame.ts`。✅ 替换核心已迁出——`src/frame.ts`（`setFrameContent` 全套换入换出、跟盒方式、盒读写、chrome，`FrameHost` 注入回流阻断/resize 状态/圆角）。✅ 内容构建器已迁出——`src/frame_content.ts`（`createClientTitlebar`/`createClientFrameContent`/`createLocalFrameContent`，标题栏 chrome + 内容组装 + 本地内容策略，桌面行为经 `LocalFrameContentDeps` 注入）。剩余：applyFrameSurfaceSize/恢复状态/盒动画胶水仍在 main.ts。
4. **事件 mock harness**：✅ mock 窗口已落地——`test/mock_window.ts`（假 toplevel：`WindowInfo` 事件 + `MockBuffer` 真像素图案，`create/configure/commit/close` 时机由调用方控制）；确定性测试 `test/launch_flow.test.ts`（启动链 10 条：intro 按压帧序列/飞行逐帧连续/飞行落点/飞行中 resize/mask 渐隐独立/支配交接不随 resize/窗口晚到认领/直建状态认领隔离/永不首帧取消/接管跟屏）与 `test/frame_replace.test.ts`（替换 3 条：换内容/跟盒切换/回流阻断），happy-dom + 虚拟司机 + `test/launch_harness.ts`。✅ 真渲染层喂 buffer + 浏览器截图已落地——`:frame-harness` 裸页面（`src/renderer/frame_harness.html` + `view/frame-harness.ts`，不注入 myde/dbus/wayland/系统 api）挂 frame 机器 + `renderToolsHtmlEl` + mock 窗口，`test/frame_visual.test.ts` 经 CDP 驱动、虚拟司机定死动画时刻、截图像素断言（首帧替换白底/棋盘拉伸与非等比/resize 硬切）。harness 用真内容构建器（`createLocalFrameContent` + 假 `LocalFrameContentDeps`），chrome/装饰层/popup 宿主与生产同源。
5. **断言下沉与 e2e 收敛**：✅ window_open 已收敛到「结构 + 事件存在性 + 像素」（截图像素断言用 `desktop.screenshot()` + `decodePng/toLuma`），运动/时序采样断言全部下沉确定性测试（飞行逐帧连续、intro 按压在 launch_flow；换内容在 frame_replace；像素保真在 frame_visual）。待补：切全屏过渡的确定性断言（动画中间帧/单帧跳变暂无替身）。

后续：其余 UI 定时器（toast/媒体/网络/输入路径）与 `performance.now()` 启发式逐步迁入时钟，让交互类断言也能确定化。

## 现有断言去向（window_open 为例）

e2e（整桌面）只留结构、事件存在性与像素；运动/时序断言在确定性测试里。

| 断言 | 去向 |
|---|---|
| 启动动画帧数/跨度/飞行段无停顿 | ✅ `launch_flow.test.ts`「飞行逐帧连续」：逐帧盒采样，单调逼近落点、中间帧不冻结、单帧位移有界 |
| intro 按压有可见运动帧 | ✅ `launch_flow.test.ts`「intro 按压」：帧序列非零、压下/回弹到位 |
| 首帧出现时机、mask 替换 | ✅ `launch_flow.test.ts`「窗口晚到」+ `frame_replace.test.ts`：mock 事件 + 虚拟时刻断言 |
| 永不建窗/永不首帧/晚建/尺寸追赶 | e2e 留事件存在性与最终结构（用例矩阵由真实应用 env 排程）；确定性场景半覆盖（永不首帧取消、窗口晚到），其余待 mock 排程补 |
| 首帧亮度（棋盘格替换白底） | ✅ `frame_visual.test.ts` 截图像素；window_open 冒烟留一份 |
| 拉伸不变形、resize 硬切无新旧合成 | ✅ `frame_visual.test.ts`（棋盘游程量格子尺寸、切换后直接是新内容） |
| 虚拟屏只增一个、应用屏创建时刻 | window_open 留集成断言（数量口径）；创建时刻采样断言删除，ScreenPort 桩测试随编排抽取补 |
| 切全屏过渡动画（中间帧/单帧跳变） | ✅ `window/fullscreen_animation.test.ts`：虚拟时钟逐帧断言内容和外框贴合、无快照/淡化 |
| 响应延迟 ≤500ms（输入→画面变化） | 留 e2e：真实链路延迟，mock 无意义 |

## 窗口管理与交互测试（浏览器 + 桌面 mock）

`test/window/*.test.ts`、`test/child_window.test.ts`、`test/overview_move.test.ts`、`test/color_ui.test.ts`、`test/registry/registry_lists.test.ts`、`test/mock_apps.test.ts` 使用 `:desktop-mock` 页面和虚拟时钟，不启动 weston 或 Rust 测试应用：

- `test/window/helpers.ts` 提供 `startMockDesktop()`、`launchMock()`、`pauseClock()`、`stepClock()`、`waitVirtual()`；reset、动画等待和原真实 `sleep` 走桌面 mock 虚拟时钟，`waitState()` 在时钟 live 时逐帧步进推进状态。
- 触控板测试模式把 `now`/`delay` 注入到虚拟时钟（tap/hold/多指手势状态机都跟虚拟时间）；mock 页面的示例通知/Mpris、loopback 连接超时、假远端窗口帧循环和 mock 软件时间源也接入同一个 clock。真实跨 frame 的 iframe 加载轮询和 live 模式的 rAF 泵保留真实时间。
- `test/mock/test-window.ts` 的 `test-window`/`test-window-blur` 与 `test/mock/test-child-window.ts` 的 `test-child-window` 模拟 `window_open`、`background_effect`、`child_window` 的延迟建窗/首帧、服务端装饰、configure 重绘、半透明、模糊区域、父子窗口和着色内容。
- 时序敏感断言暂停虚拟时钟后逐帧步进、在页内同步读取 DOM/state，例如启动动画（`launch.test.ts`）、全屏过渡（`fullscreen_animation.test.ts`）、几何跟随（`geometry.test.ts`）、设置窗口最大化（`settings.test.ts`）、预览采样（`overview.test.ts`）、置顶 mask 模糊（`pin.test.ts`）、交互打断（`interrupt.test.ts`）。
- `test/smoothness.test.ts` 也改为 mock 桌面 + 虚拟时钟：`smoothness_virtual.ts` 的 `VirtualFrameRecorder` 每推一虚拟帧就截图并采样，用同一套像素分析断言动画分散、响应延迟、方向和打断；用 `startMockDesktop({ quiet: true })` 关掉 mock 示例通知/互联浮层。真实合成帧率/推流链路由 `src/test_runner/smoothness.test.ts` 验证。
- 保留真实链路验证：`test/window_open.test.ts`（真实 Rust 客户端与像素）、`test/screencast_portal.test.ts`、`test/agent.test.ts`、`test/file_share_ui.test.ts` 等系统集成用例仍使用 `desktop/official`。
- 并行运行用 `pnpm test:desktop:mock`（默认 2 worker）；截图/逐帧采集（含虚拟时钟 `smoothness`）、远端 loopback 和真实链路用例留在 `pnpm test:desktop:serial`，`pnpm test:desktop` 依次执行两段。
