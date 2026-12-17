# 新增 registry schema / key 开发清单

官方桌面的状态、动作和 AI 统一 key 都走同一套 `RegistrySchema`（raw 观测、统一视图和动作 key 形状一致）。新增一个状态、集合、动作或共享能力时，按下面顺序确认要改哪些层。

## 1. 先确定 key 形状和同步范围

key 是扁平字符串，点号只是命名约定；`[]` 是模板占位符，由 `buildLocalKey` / `buildVarId` 填入设备 id 和项 id：

- 单设备状态：`<entity>.<deviceId>.<field>`，如 `wifi.<dev>.enabled`。
- 单设备状态兼动作：状态读取和 `set` 写同一个 key，如 `volume.<dev>.outputs.<id>.volume`、`power.profile.<dev>`。
- 单设备命令动作：独立动作 key，如 `app.<dev>.refresh`、`clipboard.<dev>.clear`、`fingerprint.<dev>.verify.request`、`notification.<dev>.send`。
- 跨设备共享集合：`<entity>.<deviceId>.<set>` 保存 item id 列表；item id 是全网唯一 `<deviceId>/<encodeURIComponent(localId)>`，item key 重复设备段，如 `notification.devA.set.devA/42`；item 动作直接追加后缀，如 `notification.devA.set.devA/42.delete`。

需要重点区分两件事：

1. **是否跨设备同步**：只有登记为共享集合的根 key（以及显式登记的共享设备级动作）会经互联广播/路由；其他 key 只留在本机。不要把只在本机有意义的状态放进共享集合根，也不要指望未登记的单设备 key 会自动同步到其他设备。
2. **谁拥有写权限**：状态由属主设备的 raw 适配器写；动作通过属主设备的 `userRegistry` 回调执行；UI、AI、策略只读统一视图并通过动作操作，不直接改 raw。

共享集合的 item id 用 `makeUserId(deviceId, localId)` 生成；拼物理 key 用 `sharedLocalItemKey` / `sharedItemKey`（见 `desktop/official/src/user_registry_keys.ts`）。

## 2. 底层 API 支持

只有需要新系统能力时才改这一层：

- 在 `src/sys_api/` 下实现类型和类（无 DOM；需要 D-Bus 的类从外部传入 dbus 或自行创建方式与现有 API 保持一致）。
- 在 `src/desktop-api.ts` 的 `_myde.MSysApi` 类型/默认对象中暴露。
- 在 `src/renderer/view/desktop-loader.ts` 中初始化并挂到 `myde.MSysApi`。
- 在 `test/mock/myde-mock.ts` 提供 mock 实现（`MockType<...>` 会检查接口完整性；需要演示的再加到 `test/mock` 和官方桌面的 mock demo）。
- 在 `desktop/readme.md` 添加该 API 的行为说明；新增系统 API 与修改已有 API（含修 bug）/删除的确认要求见根目录 `AGENTS.md`。

已有 API 能满足时不要为了 registry 去扩系统 API；在官方桌面 `src/main.ts` 里订阅 API 的事件、把观测写入 raw，并注册动作回调即可。

## 3. schema 与官方桌面接入

### schema 定义

在 `desktop/official/src/registry_schema.ts` 增加：

- 状态值 key（如 `"notification[].set"`、`"notification[].set[]"`）。
- 动作/伴随 key（如 `"notification[].set[].delete"`、`"notification[].send"`），动作入参可定义导出类型（如 `NotificationSendInput`）后写进 schema。
- 列表只放 id 时用 `id<...>` 品牌类型，让 UI/AI 明确这是要用 `buildVarId` 拼接的 item id 列表。
- 注释写清楚值的语义、字段单位、动作参数含义和只读/可写性质；这些描述是后续写 AI 文档和代码维护的依据。

`RegistrySchema` 和 `UserRegistrySchema` 当前是同一形状，新增后 `buildVarId`、`localKey` 和 `userRegistry` 的类型检查会覆盖到 key 拼写。

### 本机观测写 raw

- 在 `desktop/official/src/main.ts` 中，本机副作用/观测统一写 `rawRegistry`，key 用 `localKey(...)`（自动带本机 `localDeviceId`）。
- raw 只写本机设备段，不写远端设备前缀，也不在这里直接写用户动作结果；副作用完成后由真实观测事件更新 raw。
- 初始化时就写入初始值（例如列表写 `[]`），不要等第一条数据才创建 key。这样统一视图、远端动作路由和 AI 临时订阅从一开始就能看到目标 key。
- 删除项时同步维护列表 key 和 item key，并删除 item 上的伴随 key；监听器订阅要可清理，异步结果写入前确认条目仍是当前条目（例如 `replaces_id` 替换场景）。

### 动作回调写 userRegistry

- 动作在 `userRegistry.setSetCallback(...)` 注册，key 用 `userRegistry.buildVarId(template, ids)` 生成。
- 单设备动作：`buildVarId("notification[].send", [localDeviceId])` → `notification.<本机 id>.send`。
- 集合项动作：`buildVarId("notification[].set[].delete", [localDeviceId, makeUserId(localDeviceId, localId)])` → `notification.<本机 id>.set.<全局 item id>.delete`。
- 动作收到不可用参数时保持与现有动作一致：忽略或抛错，不让一次坏参数破坏后续动作队列；需要异步执行时返回 `Promise`。
- 同一 key 既读状态又作为动作时，若动作最终只是写回同一个状态 key，在动作匹配表里标记为 `mode: "set"`；独立命令保持默认队列模式。

### 纯桌面视图状态

`desktop.<dev>.virtualScreens`、`desktop.<dev>.windows`、`desktop.<dev>.state` 这类由官方桌面自己生产、不来自系统 API 的状态，按现有 `desktop_view.ts` 的发布方式写入统一视图并由互联广播；不要再额外造一套 raw 镜像。设备级只读标量在 `user_registry_keys.ts` 的 `SHARED_DEVICE_KEYS` 登记，设备级动作（如 `desktop.<dev>.idleTime`）在 `SHARED_DEVICE_ACTIONS` 登记，桌面直接写本机 raw，由互联按属主/设备校验后同步只读副本或路由回属主；需要跨设备共享的空闲订阅等 item 集合按共享集合登记（如 `desktop.idle` → `desktop.<dev>.idle.<itemId>`）。普通系统观测仍走 raw → hub → 视图。

## 4. 远程同步范围与过滤（互联）

互联层在 `desktop/official/src/interconnect.ts`，由 `desktop/official/src/user_registry_keys.ts` 的共享 key 规则驱动：

- **共享集合**：在 `SHARED_COLLECTIONS` 增加 `{ key, entity, name, suffixes }`。`SHARED_SETS`、`SHARED_KEY` 正则、桥的本地共享根 `roots`、`syncTo` 快照、`onWire` 校验和 `isSharedKeyForDevice` 都从它派生。只改 schema 不改这里，状态不会跨设备同步。
- **集合项动作**：item key 以集合根开头（如 `notification.<dev>.set.<itemId>.<suffix>`）时，远端动作按 key 属主路由；路由按根前缀匹配，`suffixes` 目前是集合规则的元数据，新增后缀时仍要补齐保持一致。
- **设备级共享动作**：不在集合根下的动作（如 `notification.<dev>.send`）需要在 `SHARED_DEVICE_ACTIONS` 登记 `{ key, entity, action }`，互联才会把显式 `<entity>.<dev>.<action>` 路由到活动连接的对端设备。回调仍注册在本机 `<entity>.<localDeviceId>.<action>`；AI/UI 使用远端具体设备 id，不用 `*` 写动作。
- **防回环和范围**：远端 `set`/`del` 只接受 `from` 设备自己的共享 key（`isSharedKeyForDevice(key, from)`），写入 `hub.applyRemote` 的视图副本，不进 raw、不再广播；本机 raw 广播只监听 `SHARED_KEY`。远端动作转发到属主执行，只有属主边界发布 `origin: remote` 意图，转发侧不发布本机意图。
- **只读聚合 `*`**：`*` 只用于读取/订阅聚合，禁止写状态；通配 item 动作的解析依赖已同步的 item key 归属，所以共享 item 必须按 `<deviceId>/<localId>` 的非空完整 id 写入列表。
- **值体积与图片**：registry 要能跨互联序列化，值里不要放函数、原始大块像素或构造器对象；函数字段会被传输时丢掉。大图/图标使用可传输来源：写 raw 前在官方桌面转换（`transferableImage` / `transferableCover`），互联自动按 `ICON_FIELDS`（`icon`、`appIcon`、`image`、`cover`）识别并用 `icon` 流拉取大值。新增其他图片字段要加入 `ICON_FIELDS` 或在写入前统一转换，否则会把本机路径/blob 或超大内容直接塞进 registry/互联消息。
- **特殊传输过滤**：剪贴板等需要按来源去重、替换虚拟路径或过滤 origin 的值在 `encodeLocalState` / `clipboard` 分支处理；不要把特例塞进通用路由。新增集合如果需要类似隐藏/转换逻辑，先明确其 wire 语义。
- **高频和体积控制**：不要无故把高频变化的 key 放进共享集合；确需同步时沿用现有键设计（状态和动作分 key、只同步必要字段），并在 AI 文档里标注高频属性，避免订阅和互联刷屏。
- **生命周期**：断开/遗忘设备时 `clearRemoteDevice` 会按 `keysByDevice` 清理该设备的远端副本和图标缓存；新共享集合只要通过正常 raw 广播进入 `keysByDevice` 就会自动被清理。不要在本地额外缓存远端引用而不清理。

## 5. 动作到 AI 临时订阅的映射

AI 调用 `hub.set` 后，桌面会根据 `desktop/official/src/agent_action_watch.ts` 的动作匹配表给相关 state key 建立短时临时订阅，否则模型只能自己 `hub.get` 或提前订阅：

- 为新增动作增加规则，返回真正会被动作影响的 state key（通常包括 item key 和集合列表 key；新增通知这类动作可映射到集合列表 key）。规则按顺序匹配，特定规则放在宽泛规则前面。
- 同一 key 的状态设置动作标记 `mode: "set"`（同 key 后来者覆盖挂起操作）；一次性命令默认按序执行。
- 临时订阅要求目标 state key 当前存在，所以确保该 key 有初始值。
- 新增规则后可在 `desktop/official/test/agent/pi_logic.test.ts` 检查 `resolveActionWatchKeys` 的映射；动作 key 必须能被 `hub.resolveActionKey` 解析到本地回调或远端路由，否则 `hub.set` 会返回 `read-only`。
- 依赖动作效果的确认以 state 订阅/`hub.get` 为准，动作回调内部异步失败不产生单独事件。

## 6. AI 文档与 adapter 提示

AI 只能通过统一 key 空间工作，新增 schema 需要同步让模型知道怎么读写：

- `desktop/official/ai-agent.md`：
  - 统一 key 空间/值语义里补充 key 形状、字段含义、只读/可写、动作参数和可传值范围；
  - 涉及跨设备时写明路由到属主、`*` 只读聚合、远端离线/失败以状态订阅为准；
  - 场景示例和错误限制如有新行为也补充。
- `desktop/official/agent/pi/index.ts` 的 `systemPrompt`：这里也维护一份给模型看的 key 规则和值语义，必须与 `ai-agent.md` 保持一致；写清楚动作示例和结果如何观察。
- `desktop/official/agent/pi/README.md`：adapter 的上下文/默认订阅/工具行为有变化时更新；只是普通 key/动作通常改上面的提示词和协议文档即可。
- `desktop/official/readme.md`：桌面行为、UI 呈现、动作入口或新的默认行为变化时补充对应章节；纯底层字段可只在 `desktop/readme.md` 和 `ai-agent.md` 描述。

不要只改 schema：AI 不知道新 key 时只能靠读源码或误用底层工具，模型会继续按旧语义操作。

## 7. UI 使用

- UI 只读 `userRegistry` 的统一视图和动作 key，用 `userRegistry.get(userRegistry.buildVarId(...))` 的 `getAndSubscribe` / `set` 绑定；订阅回调要处理条目被删除时的 `undefined`。
- 集合列表变化时先收列表再取 item；item 更新走 item key 订阅，避免每次全量读取。
- UI 删除/操作走动作 key（`.delete` 等），不要直接改 raw 或自行维护一份与 registry 冲突的状态。
- 需要图标/图片时沿用 `transferableImage`、`transferableCover`、`notificationArtwork` / `notificationAppIcon` 等现有转换，不要把本机路径直接写 registry。

## 8. 测试与检查

按需参考现有测试位置，改动尽量小：

- key 生成/共享规则：`desktop/official/test/hub/user_registry_keys.test.ts`、`desktop/official/test/hub/hub.test.ts`
- 远端同步、动作路由、图标流：`desktop/official/test/interconnect.test.ts`
- 动作关联临时订阅：`desktop/official/test/agent/pi_logic.test.ts`、`desktop/official/test/agent/agent_server.test.ts`
- 系统 API：`src/sys_api/test/` 下对应的私有总线/内部服务测试；桌面 UI/完整流程需要时用 `testRunnerApp` / `startDesktopRunner`，不要使用宿主 `DISPLAY` / `WAYLAND_DISPLAY`。

提交前至少运行 `pnpm typecheck`（或相关 `tsc --noEmit`）和 `pnpm biome check`，确认 `RegistrySchema`、mock 类型和文档链接都一致。
