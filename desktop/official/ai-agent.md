# 官方桌面 AI agent 接入协议

官方桌面把 AI 能力交给用户自己的 agent，桌面不持有模型配置、密钥和请求逻辑。

角色划分：

- **桌面**：提供统一状态视图、动作执行、订阅状态变化和自动化影响 key 的事件观察，以及 IM 式消息界面。桌面不管理对话上下文，不决定是否调用模型。
- **adapter**：运行在用户的 agent 内部的插件或桥接进程（例如 pi、opencode、dsh、hermes 等）。adapter 管理原生会话、上下文、记忆、模型、触发策略和状态订阅/过滤。
- **全局只有一个活跃 AI**：整个互联网络同时只有一个 adapter 连接某个桌面；这个桌面通过互联同步网络状态、转发操作，对 AI 呈现为一套统一设备/key 空间。AI 不需要感知本地/远程、配对或路由。
- 桌面不负责启动 agent；用户启动 agent 后，adapter 连接桌面。

## 连接

- 传输：Unix domain socket，NDJSON，每行一个 JSON-RPC 2.0 消息；请求与响应通过 JSON-RPC id 配对。
- 桌面在 `$XDG_RUNTIME_DIR/myde/agent/`（测试或隔离环境可用 `MYDE_AGENT_DIR` 覆盖）下创建唯一 socket，并写入 `endpoint.json`：`{ protocolVersion, socketPath, token, pid, deviceId, createdAt }`。目录权限 0700，endpoint 和 socket 权限 0600。
- adapter 读取 `endpoint.json` 后连接 socket。`register` 必须带 `token`，桌面校验 token 和协议版本。
- 同一桌面同一时间只接受一个 adapter 连接；已有连接时新连接收到 `busy` 错误并断开。
- 握手：
  - adapter → 桌面（request）：`register`，参数 `{ protocolVersion, token, adapter: { name, version? }, pid?, workspace? }`。
  - 桌面 → adapter（response）：`{ connectionId, protocolVersion, desktop: { deviceId } }`。
  - 连接建立后 adapter 发送一次当前 `status`。
- 连接断开时桌面清理该连接的订阅和未发送队列，状态置为离线；adapter 重连按新实例处理，不重放旧事件。

## 消息

### 桌面 → adapter

| 消息 | 类型 | 说明 |
| --- | --- | --- |
| `input.user` | notification | 用户在搜索框或消息界面的输入：`{ id, text, at, conversationId?, surface? }`。 |
| `events.batch` | notification | 按时间窗口批量发送的事件观察：`{ batchId, events: AgentEvent[] }`。 |
| 各请求的响应 | response | 对 `register`、`hub.get`、`hub.getAndSubscribe`、`hub.unsubscribe`、`hub.set` 的响应或错误。 |

### adapter → 桌面

| 消息 | 类型 | 说明 |
| --- | --- | --- |
| `message` | notification | 完整回复或主动报告：`{ id, kind: "reply" \| "report", text, format: "markdown", conversationId?, replyTo?, at }`。桌面用自身组件渲染 markdown，不展示思考过程、工具步骤和中间工作流。 |
| `status` | notification | 实时状态：`{ state: "busy" \| "idle" }`。桌面只展示忙碌/空闲/离线，不推断工作内容。 |
| `hub.get` | request | 按 key 读取桌面当前有效值：`{ key }` → `{ exists, value? }`。不存在返回 `exists: false`，不阻塞等待。 |
| `hub.getAndSubscribe` | request | 读取当前值并订阅后续状态变化：`{ key }` → `{ subscriptionId, exists, value? }`。 |
| `hub.unsubscribe` | request | 结束订阅：`{ subscriptionId }` → `{}`。连接断开时订阅自动清理。 |
| `hub.set` | request | 提交桌面动作：`{ key, value }` → `{ accepted: true }`。只表示操作被桌面接收，不代表最终结果。 |

## 事件模型

桌面只提供事件观察，不提供可靠因果、操作与结果配对或 opId。一次操作可能成功、变成别的值、没有可见结果或异步延迟；用户操作、AI 操作和自动策略可能交错，时序不保证等于因果。

`events.batch` 里的 `AgentEvent` 只有两类：

| kind | 字段 | 含义 |
| --- | --- | --- |
| `state` | `subscriptionId, key, exists, value?, temporary?, seq, at` | 已订阅 key 的有效值变化。`state` 只说明当前是什么，不说明为什么。`temporary: true` 表示是 AI 操作后短时临时订阅产生的提醒。 |
| `automation` | `text, keys, seq, at` | 自动策略运行过的文字描述，`keys` 是它影响的 state key 列表。 |

状态订阅语义：

- `hub.getAndSubscribe` 的响应给出当前值；之后只在有效值实际变化时产生 `state` 事件，值相等不推。
- 桌面按短时间窗口（默认约 32ms）累积事件后批量发送：
  - `state` 按 `(subscriptionId, key)` 合并，只保留窗口结束时的最终有效值；窗口内变化回到上次发送值时抵消，不产生事件；通配 key 按最终状态重新计算聚合值。
  - `automation` 不合并、不丢弃，保留发生顺序。
- 桌面只在自动化影响的 key 命中当前任一有效订阅（含模型显式订阅、filter/default 订阅和临时订阅）时推送 `automation`；adapter 再根据附近是否有最终给模型的值决定是否放行。
- 每个事件带 `at`（Unix 毫秒时间戳）；adapter 展示给模型时可格式化为带时区的本地时间（如 `2026-12-15 14:23:05.123+08:00`）。
- 高频 key 例如 `time.<deviceId>.second`（每秒更新）、`media.<deviceId>.set.<id>.currentTime`（播放时约每 100ms 更新）和本机系统监控的 `system.<deviceId>.cpu`/`memory`/`processes`（默认约每秒采样，活跃进程项随之更新）。adapter 应在事件上下文中标出高频事件，并提醒模型事件频繁时先 `hub.unsubscribe` 取消订阅。长期阈值/跨 key 条件监控由 adapter 本地过滤规则负责：原始 state 事件只进入规则脚本，只有规则命中 emit 时才作为 adapter 给模型的触发消息（pi adapter 使用 `myde-filter`）进入上下文，桌面不参与规则执行，也不感知规则定义。
- 桌面不主动推送全量状态；没订阅不推。重连不重放历史事件。
- AI 需要结合当前状态（`hub.get`）和收到的事件自行判断操作与结果之间的关系。

## 统一 key 空间

`hub.get` / `hub.getAndSubscribe` / `hub.set` 使用桌面统一后的 user key 空间。新增 key、集合或动作时的实现与同步清单见 [registry schema 开发指南](registry-schema.md)。

key 是**扁平字符串**（Registry 内部就是按完整字符串存取的 Map key），不是 JS 对象路径；点号只是借用 JS 点语法方便阅读的命名约定，整串换成 UUID 语义也一样。`volume.<dev>.outputs.<id>` 本身是一个完整 key，它的值可以是 JS 对象，对象里的字段（如 `name`、`id`）只是这个值内部的结构，不是独立的 registry key；`volume.<dev>.outputs.<id>.volume` 是另一个扁平 key，和对象前缀相同只是命名上的约定。`hub.get("volume.<dev>.outputs.<id>.volume")` 查的是这个完整字符串，不会去遍历 `volume.<dev>.outputs.<id>` 对应对象的属性；反过来，查 `volume.<dev>.outputs.<id>` 得到的对象的字段也不能用子 key 单独读取或写入。

- 跨设备共享集合按设备放在顶层：`notification.<deviceId>.set`、`media.<deviceId>.set`、`app.<deviceId>.set`、`tray.<deviceId>.set`、`clipboard.<deviceId>.set`、`brightness.<deviceId>.displays`、`power.<deviceId>.devices`。集合值表示成员集合，不约束顺序。
- 集合项的 id 保持全网唯一 `<deviceId>/<localId>`，item 和动作挂在同一 id 下，设备段会重复，如 `notification.devA.set.devA/42`、`notification.devA.set.devA/42.delete`。
- `*` 作为设备段可只读聚合访问：`notification.*.set` 合并所有设备集合；`notification.*.set.devA/42`、`notification.*.set.devA/42.delete` 匹配具体设备的 item 和动作。`*` 禁止直接写状态。
- 单设备命名空间把 `<deviceId>` 放在实体位置，子项不重复带 `<deviceId>/` 前缀：`power.profile.<deviceId>`、`power.battery.<deviceId>`、`wifi.<deviceId>.enabled`、`wifi.<deviceId>.accessPoints.<ssid>`。
- `hub.get` 与状态订阅读取统一观测视图：本机 raw 观测镜像加上 remote 层写入的远端只读副本；操作意图不是状态，失败或尚未生效的操作不会改变读取结果。
- raw/视图/动作 key 使用同一套带设备 id 的形状；AI 只接触统一 key 空间，不直接接触 raw、远端路由或动作回调。AI 操作经属主操作边界进入，和其他来源一样先发布带 origin 的操作意图（可取消本机策略生命周期），再调用 raw 执行。

### 值语义

AI 使用统一 key 时，值直接对应桌面 UI 的语义，不是对底层系统状态的二次推断。即使认为值与底层系统不一致，也应遵循 hub 返回值；缺少所需信息时说明限制并询问用户是否允许调用底层工具。

- `time.<dev>.*`：本地时间数值。
- `power.battery.<dev>` 是主电池电量百分比 0-100；`power.battery.present.<dev>` 是有无主电池；`power.battery.charging.<dev>` 是“是否正在充电”bool（true=充电中，false=未充电，含已充满、未接电源等，与桌面电池弹窗/通知一致）。
- `power.profile.<dev>` 是当前性能模式 id（如 `power-saver` / `balanced` / `performance`，对应静音/平衡/性能），可 `hub.set` 切换；`power.profiles.<dev>` 是可用模式列表，项为 `{name,label}`。
- `power.<dev>.devices` 是只读设备列表，项为 `{name, percentage, status, type, online?, path, primary, deviceId}`；`status` 取 `Charging` / `Discharging` / `Empty` / `Fully charged` / `Pending charge` / `Pending discharge` / `Unknown`，非电池设备可能为 `Unknown`；`online` 仅对 `Line Power` 提供，表示是否接通市电。
- `wifi.<dev>.enabled` 是 Wi-Fi 开关；`wifi.<dev>.accessPoints` 是已保存/当前连接网络列表，项为 `{ssid, connected}`，只读。
- `connect.<dev>.enabled` 是互联开关，`connect.<dev>.id` 是本机 id，`connect.<dev>.devices` 是只读 `{id, name, connected, remembered}` 列表。
- `blue.<dev>.power` 是蓝牙开关；`blue.<dev>.devices` 是只读 `{address, name, connected}` 列表。
- `notification.<dev>.set` 项是通知文本、图片、`actions`、关闭状态 `closed/reason`（0 活动/1 超时/2 用户关闭/3 CloseNotification）等；`.delete=true` 从列表删除（活动通知先按原因 2 关闭，历史项直接移出）。发送新通知用动作 `notification.<dev>.send`，传 `{title, content?, appName?, appIcon?, image?, expireTimeout?}`：`title` 必填，`appName` 默认 `"MyDE"`，`expireTimeout` 为毫秒（-1 用默认超时，0 不自动过期），`appIcon`/`image` 支持图标名、本地路径/URI、`http(s)` URL 或 data URL。动作在属主设备创建一条普通通知并同步到所有设备，新 item 通过 `notification.<dev>.set` 观察；删除旧通知后再发送整理后的通知就用这两个动作。
- `media.<dev>.set` 项是播放器 `{title, cover, artist, duration 秒}`；`play` 传 true 播放/false 暂停，`next`/`previous` 传 true，`currentTime` 传秒数。
- `app.<dev>.set` 项是应用条目；`launch` 传 true 启动应用本身，传字符串启动 `actions` 中对应 id 的快捷动作；`app.<dev>.refresh=true` 重新扫描。
- `tray.<dev>.set` 项是托盘项；`menu` 是只读菜单项数组；`active=true` 触发点击，`menuClick` 传数字菜单 id。
- `clipboard.<dev>.set` 项是剪贴板/拖拽项；`copy=true` 复制、`delete=true` 删除；`clipboard.<dev>.clear` 传 `clipboard` / `drag` / `all`。
- `brightness.<dev>.displays` 项为 `{name, kind, writable}`；`<itemKey>.brightness` 是 0-100 当前亮度，同一 key 用 `hub.set` 传 0-100 设置。
- `display.<dev>.screens` 项为 `{id,index,name,modes:[{width,height,refreshRate}],primary}` 元数据；当前分辨率在 `<itemKey>.mode`（`{width,height}`，同一 key 作为动作传 `{width,height,refreshRate?}` 设置模式），当前刷新率在 `<itemKey>.refreshRate`（同一 key 传 Hz 设置）。
- `desktop.<ownerDev>.virtualScreens` 是某台桌面的虚拟屏集合，项 key 为 `desktop.<ownerDev>.virtualScreens.<ownerDev>/<localScreenId>`，值 `{id,index,kind,windowIds}`：`id` 带属主设备前缀，`index` 是从左到右的空间顺序，`kind` 为 `workspace`（普通应用屏，含待拉取/自动拉取窗口屏）/`empty`（空桌面）/`launchpad`（启动台）/`pinned`（置顶屏）；`windowIds` 从底到顶，只含占虚拟屏的顶层窗口，不含子对话框。`desktop.<ownerDev>.windows` 是窗口清单，项 key 为 `desktop.<ownerDev>.windows.<ownerDev>/<localWindowId>`，值 `{id,title,appId,kind,pid?,frameRate?}`，`kind` 为 `wayland`/`internal`（设置、文件选择器等桌面内部窗口）/`remote`（拉到本机的远端窗口镜像）/`pending-remote`（待拉取占位，不可聚焦）；`pid` 是本机进程 pid，可与 `system.<ownerDev>.processes.*` 的 `pid` 字段关联（Wayland 窗口来自连接进程，内部窗口是桌面自身进程；远端/待拉取窗口没有；xwayland-satellite 连接下为 satellite 进程 pid）；`frameRate` 是 Wayland 窗口当前帧率上限（Hz，`null` 表示跟随输出刷新率，非当前屏窗口通常压到约 30Hz，共享窗口按串流帧率；内部/远端/待拉取窗口没有该字段）。窗口属于哪张屏及层序以虚拟屏项的 `windowIds` 为准；窗口清单只用于发现和读取信息。
- `desktop.<ownerDev>.state` 是该桌面的导航和锁屏状态 `{currentScreen, focusedWindow, locked}`：当前虚拟屏、持有键盘焦点的顶层窗口（焦点在子对话框时归到所属顶层窗口）以及是否处于锁屏界面（`locked` 包含时钟、密码输入和息屏等锁屏子状态）；搜索/总览接管键盘或锁屏时 `focusedWindow` 可为 `null`，置顶窗口获得焦点时 `currentScreen` 不变。锁屏和解除锁屏都会更新该 key 并产生 `state` 事件。屏、窗口和状态都由属主设备写入，其他设备只拿到只读副本；`desktop.*.virtualScreens` 可聚合所有设备的屏，按 id 前缀区分属主。本机镜像窗口是本机桌面的 `remote` 窗口（id 属主为本机），远端原来的窗口属于远端桌面，二者是不同的窗口。
- `desktop.<ownerDev>.idleTime` 是动作：传 `{t, promptId}` 注册任意空闲秒数的触发（`t` 为正秒数，`promptId` 非空字符串；同一 `promptId` 重复注册覆盖阈值，`t<=0` 取消该注册，传 `null` 清空全部）。注册持久保留，每次空闲达到阈值都会触发一次。`desktop.<ownerDev>.idle` 是只读空闲订阅集合：值为已注册的全局 item id 列表（`<ownerDev>/<encodeURIComponent(promptId)>`，与共享集合 item id 规则一致），每个订阅项 key 为 `desktop.<ownerDev>.idle.<itemId>`，值 `{time, id}`：非空闲时 `time` 为 `0`，空闲达到阈值时写入 `time`（空闲整秒数）和 `id`（`promptId`），有输入后归零。AI 先 `hub_set("desktop.<dev>.idleTime", {t, promptId})`，再直接 `hub_get_and_subscribe("desktop.<dev>.idle.<dev>/<encodedPromptId>")`（或按集合列表拼 key）即可接收该时长的空闲事件，无需再用过滤规则按 id 筛选；无输入达到空闲自动锁屏时间仍会触发自动锁屏（锁屏状态见 `desktop.<ownerDev>.state.locked`）。属主设备写入并同步到互联设备，其他设备只拿到只读副本。
- `desktop.<ownerDev>.windows.<ownerDev>/<localWindowId>.focus` 是动作，传 `true`：路由回属主设备，关闭总览/搜索，切到窗口所在虚拟屏并聚焦（置顶屏窗口不切换当前屏）；锁屏和 `pending-remote` 窗口会失败。对远端窗口执行聚焦只操作远端桌面、切换远端的当前屏，不会切换本机屏或把窗口内容拉到本机。动作被接受不代表已完成，通过 `desktop.<ownerDev>.state` 和虚拟屏项观察结果；远端设备离线时只保留最后一次同步的快照。
- `volume.<dev>.outputs/inputs/streams` 项本身是 `{id, name, description?, isDefault}`（streams 另有 `type`、`pid`、`applicationName`、`mediaClass` 等）元数据；音量状态和动作在同一 key：`...<item>.volume`（0-1 归一化）与 `...<item>.muted`（bool）。默认设备同样是 `volume.<dev>.output.default.volume` / `.muted`、`volume.<dev>.input.default.volume` / `.muted`，读当前值和对该 key `hub.set` 写目标值用同一个 key。
- `fingerprint.<dev>.verify` 是验证会话状态（`idle/starting/verifying/matched/failed/done/unavailable` 等）；`verify.request` / `verify.stop` 传命名空间字符串申请或释放租约，`refresh=true` 重新枚举设备。
- `system.<dev>.*` 是本机系统监控，不参与互联（只有本机 deviceId 有这些 key）：`time`（快照时间毫秒）、`uptime`（秒）、`cpu`（`{usage, perCpu, load:[1m,5m,15m], breakdown}`，首次采样 `usage`/`perCpu`/`breakdown` 可为 `null`）、`memory`（`{total, free, available, used, buffers, cached, swapTotal, swapFree, swapUsed}`，字节）、`topology`（`{model, hybrid, performance, efficiency, lowPowerEfficiency, unknown, cores}`，CPU 型号、P/E/LPE 核分类和物理核信息）都是只读状态。`system.<dev>.processes` 是进程 item id 列表，item id 为 `<pid>-<startTime>`（`startTime` 区分 PID 复用），进程项为 `{pid, ppid, startTime, uid, name, state, cpu, cpuTime, memory, nice, threads}`：`cpu` 为多线程累计百分比（可超过 100，首次采样可为 `null`），`cpuTime` 毫秒，`memory` RSS 字节；进程项和列表随采样更新，进程退出后对应 item 和 detail 被删除。`<processKey>.detail` 是该进程的补充信息 `{pid, cmdline, cgroup, affinity, exe?, pss?, io?}`（初始 `null`）；动作 `.inspect` 传 `true` 读取详情并写入 `.detail`；`.kill`/`.killTree`/`.suspend`/`.resume` 传 `true`（`killTree` 同时结束该进程和所有子进程）；`.priority` 传 -20..19 设置 nice 优先级；`.affinity` 传允许的 CPU 编号数组设置亲和度（成功后自动刷新 `.detail`）；`system.<dev>.refresh` 传 `true` 立即刷新快照和拓扑。动作结果通过订阅进程项、列表和 `.detail` 观察，不能对已退出的进程执行控制。
- `search.<ownerDev>.priority` 是共享的搜索优先级规则列表，项为 `search.<ownerDev>.priority.<ownerDev>/<encodedRuleId>`，字段 `{id, match:{provider?,device?,localId?,variant?}, boost, enabled, createdAt, updatedAt}`。本机创建用 `search.<dev>.priority.create`（传规则对象），修改/删除用规则项的 `.update`（传部分字段）/`.delete`（传 true）；规则经互联同步，修改远端规则转发回属主设备。`match` 省略或 `*` 匹配任意；`device` 可为 `"$local"`（当前搜索设备）、`"*"` 或具体 deviceId；`localId`/`provider`/`variant` 支持 `*` 通配。多条匹配规则 `boost` 相加，作用于搜索结果匹配分；搜索项身份为 `{provider, device, localId, variant?}`。
- `search.<ownerDev>.alias` 是共享的搜索别名列表，项字段 `{id, match, replace, enabled, createdAt, updatedAt}`；本机创建用 `search.<dev>.alias.create`（`{id?, match, replace, enabled?}`），修改/删除用项 `.update`/`.delete`。搜索前输入与 `match` 完全匹配（trim 后）时替换为 `replace` 再搜索，搜索 `query` 保留原输入并带 `resolvedQuery`。
- `search.<ownerDev>.provider` 是共享的搜索提供器列表，项 key 为 `search.<ownerDev>.provider.<ownerDev>/<encodedProviderId>`，字段 `{id, name, description?, kind:"builtin"|"custom", enabled, order?, limit?, filter?, code?, createdAt, updatedAt}`；`filter` 可选，是正则表达式字符串或 `{pattern, flags?}`（flags 支持 `i/m/s/d/u`，不支持 `g/y`），只对匹配最终搜索词（别名替换后，`RegExp.test`）的输入触发该 provider，例如 `filter: "^>"` 只在输入以 `>` 开头时触发、`filter: "@"` 在包含 `@` 时触发；修改项 `.update` 传 `filter: null` 或空字符串清除。内置 provider 有 `apps`（本机应用和快捷动作）、`windows`（本机窗口）、`screens`（本机空桌面/启动台）；每个 provider 只在属主设备本地执行，搜索结果不依赖同步远端应用列表。本机创建自定义定义用 `search.<dev>.provider.create`（`{id?, name, description?, enabled?, order?, limit?, filter?, code?}`），修改/删除项用 `.update`/`.delete`（内置项不能删除或改 `code`）；修改远端 provider 会转发回属主设备。项动作 `.search` 传 `{requestId, query}` 让属主设备本地搜索。
- 自定义 provider 的 `code` 可以是 CommonJS（`module.exports`）或简单 ESM 导出（`export function/const`、`export default { search, invoke }`，不支持 `import`/re-export），只在属主设备执行并在创建/更新时立即编译校验：必须导出 `search(ctx)`（可同步或 async），可选导出 `invoke(ctx)`。每次调用都在独立 `node:vm` 沙箱里重新加载模块，不能使用 `require`/`window`/`process`/`fs`/网络；宿主能力统一放在注入的 `api` 对象里（便于以后扩展如 `api.copy`）：`search({query, api})` 提供 `api.exec(program, args?, options?)`；`invoke({result, query, api})` 提供 `api.exec` 和 `api.launchapp`。`api.exec` 等价于 `MSysApi.exec`（参数数组、不经过 shell，支持 `cwd`/`env`/`input`/`timeoutMs`/`maxOutputBytes`，返回 `{ok, code, signal, stdout, stderr, stdoutTruncated, stderrTruncated, timedOut, aborted, durationMs}`）。`search` 返回结果数组，每项 `{title, subtitle?, badge?, score?, localId?, variant?, icon?, ...自定义字段}`：`title` 必填，`localId` 省略时用 `id` 或下标；展示/身份字段会进入结果 meta 并同步给其他设备，额外字段只留在属主设备，用于 `invoke` 的 `result` 原样读取；没有导出 `invoke` 时点击结果为只读。`api.launchapp(app, options?)` 默认走内置 `apps` provider 的启动拉取流程：`app` 是属主设备上的 desktopFile，`options` 支持 `{actionId?, args?, title?}`；远端结果点击时会在发起设备先准备启动占位卡并 `markAutoPull`，再在属主设备启动应用并自动拉取窗口到发起设备；本地触发直接启动，不需要传 devid。搜索总超时 1.5 秒（到时会 abort 正在执行的 exec 并丢弃结果），invoke 总超时 10 秒。
- provider 项下的动态结果 key：`search.<ownerDev>.provider.<ownerDev>/<id>.results` 是该 provider 最近搜索的结果 id 列表（`<ownerDev>/<sid>`）；`...results.<ownerDev>/<sid>` 是结果 meta `{label, subtitle?, badge?, score?, localId, variant?, requestId?}`；`...results.<ownerDev>/<sid>.icon` 是可显示图标；`...results.<ownerDev>/<sid>.invoke` 是动作，传目标设备 id（devid）或 `true`（结果所属设备），具体行为由 provider 内部处理。内置 `apps` provider 的结果 `localId` 是 desktopFile，请求端据此对启动结果做占位和自动拉取；`windows` 结果的 `localId` 是窗口 id，点击端优先跳本地镜像/待拉取窗口；其它行为由 provider 内部的 invoke 代码处理。搜索请求另外在 `...provider.<id>.requests.<requestId>` 写入完成状态 `{query, at, count}`。
- `search.<dev>.selection` 是最近一次搜索选择事件状态（本机及互联接收的最近事件），payload 包含 `{id, seq, at, device, actor, query, resolvedQuery?, selectedIndex, totalResults, truncated, selected, results}`；`results` 是从首项到选择项的摘要（超长截断但 `selected` 始终保留）；桌面 UI 触发时 `actor` 默认为 `"user"`，AI 调用搜索 API 时手写任意字符串。用户选择或 AI 通过搜索 API 触发都产生该事件；本地写入会互联广播到其他设备。桌面 pi adapter 默认订阅本机 selection 和 `search.<dev>.results`，分别作为 `[selection]` / `[search-results]` 上下文事件送给 AI，无需模型手动订阅。
- 搜索 API：`search.<dev>.search` 动作接收自定义字符串或 `{content, actor?}`，使用独立的 AI 搜索执行（不与搜索栏 UI 输入互相取消），会聚合本机 provider 和远端设备 provider 的结果，再把摘要写入本机 `search.<dev>.results`（`{query, resolvedQuery?, actor, at, results}`，不参与互联广播）；用户搜索栏输入只在 UI 内部显示，不写/广播 `search.<dev>.results`，只有 selection 事件会发给 AI 和广播。`search.<dev>.select` 动作接收下标、result id 或 `{index?, ref?, id?, actor?}`，触发上次搜索 API 结果中的一项并产生 selection 事件（`actor` 手写，省略时沿用上次搜索请求的 actor）；远端结果触发时通过 provider 的动态 invoke 动作回到属主设备执行。

## `hub.set` 语义

- `hub.set` 是统一操作入口：key 对应已注册的动作回调时调用它，支持通配 key 匹配具体设备/条目的动作。
- 不产生 `operation` 或 `result` 事件。请求同步失败（只读、无动作、参数或连接问题）直接以调用错误返回；成功只返回 `{ accepted: true }` 确认，不等待动作完成，也不保证最终状态；动作回调内部的异步失败不另行通知。
- 桌面侧维护动作 key → 关联 state key 匹配表；AI 调用 `hub.set` 时，只为尚未订阅、当前存在且有关联的 state key 建立短时临时订阅，再执行动作。临时订阅默认 3s TTL、单次最多推送 8 条 state、同一 key 60s 滑动窗口最多 16 条推送/6 次临时订阅；超限静默失效。没有匹配或目标 key 不存在的动作不建立临时订阅。
- 临时订阅推送的 `state` 带 `temporary: true`；adapter 最终给模型时加 `[短期自动提醒]` 标签。临时订阅事件和普通 state 一样会经过 adapter 的 filter 规则，被规则拦截后 AI 想确认结果只能调用 `hub.get`。
- 系统观测值或其他没有动作回调的 key 不能通过 `hub.set` 伪造，桌面返回 `error.data.code = "read-only"` 的错误。
- 跨设备动作由互联转发到属主设备执行；AI 只使用统一 key，不需要知道远程细节。

## 交互语义

- 正常交互是 IM 式：桌面显示 adapter 发来的完整回复/报告消息；思考过程、工具调用步骤、中间工作流不在桌面展示。
- 桌面只维护连接状态和 `busy` / `idle` 两个工作状态。连接存在且 `idle` 表示空闲，`busy` 表示正在工作，连接断开表示离线。
- 由事件触发的工作没有过程展示；需要让用户知道的结论通过 `message(kind: "report")` 发出；回答用户输入用 `kind: "reply"`。
- AI 想追问用户时直接发送 `message`，用户在消息界面回复，桌面再把输入作为 `input.user` 发给 adapter；不需要单独的交互请求消息。
- 模型默认拥有桌面的完整访问权限，协议层不做授权、确认或订阅协商；桌面只保留结构性边界：
  - 系统观测值只读，动作通过 `hub.set` 进入桌面统一入口；
  - 桌面 UI 由桌面渲染，不接受 adapter 发送任意 HTML/脚本；
  - 消息大小和 socket 仅限当前用户访问；
  - 自动化/用户/AI 操作都在统一事件流里，模型智力负责判断，不靠协议防呆。
- adapter 的过滤、上下文组装、触发策略由 adapter 自己决定，桌面不感知。AI 修改 adapter 后重新连接即可，协议不依赖 adapter 能力缓存。
- 用户操作和 AI 操作优先级高于自动策略；自动策略运行后的 `automation` 以带 key 的文本上下文形式在相关值放行时补充给 AI，减少状态变化的困惑。

## 场景举例

控制是异步的：`hub.set` 只确认桌面接受了动作；成功效果通过后续 `state` 事件或 `hub.get` 观察，同步错误直接由调用返回。

### 通知聚合与分析

1. 多台互联设备的通知在桌面上聚合为一个统一集合视图，同时作为 hub key 暴露。adapter 按需 `hub.get` 或 `hub.getAndSubscribe("notification.*.set")`，通知新增、关闭、远端变化通过合并后的 `state` 事件到达。
2. AI 收到通知后可以在后台分析，期间桌面状态为 `busy`，UI 照常交互，不展示思考和工作流程。
3. 分析完成后，AI 通过 `hub.set` 对具体通知执行动作，例如用 `notification.*.set.<id>.delete` 移除垃圾通知；桌面执行变更并通过互联广播到其他设备，关联状态变化可能以 `[短期自动提醒]` 的 `state` 事件回来，AI 也可结合 `hub.get` 判断。
4. 整理结果需要以通知形式告诉用户时，AI 用 `notification.<dev>.send` 发送新通知，例如 `{title: "通知摘要", content: "..."}`；新通知同样出现在统一集合中并同步到互联设备。
5. 跨设备删除/新增可能需要路由到属主设备执行，生效时间不在 `hub.set` 响应里保证；目标设备离线或动作失败时可能保留原状态或没有可见结果。最终一致性以状态订阅为准。
6. 如果 AI 需要让用户知道处理结果，再发送 `message(kind: "report")`；通知本身的删除/新增直接通过状态体现，不需要过程消息。

## 错误与限制

- JSON-RPC 标准错误，`error.data` 可带 `{ code, retryable? }`；常用 `data.code`：`busy`、`auth`、`version`、`not-registered`、`invalid-argument`、`read-only`、`too-large`、`not-found`、`unsupported`、`timeout`。
- JSON-RPC 方法错误码：`-32700` parse error、`-32600` invalid request、`-32601` method not found、`-32602` invalid params、`-32603` internal error；协议业务错误使用 `-320xx` 并在 `data.code` 给出语义码。
- 单条输入行上限约 2 MiB；`message.text` 桌面会截断到 100,000 字符。
- `events.batch` 对状态做相等去重和窗口合并；更细的业务过滤和触发策略由 adapter 负责。

## 参考 adapter

- pi extension：`agent/pi/index.ts`，推荐用 `agent/pi/start.sh` 启动固定 session 的单 session 模式；提供 `reply`、`hub_get`、`hub_get_and_subscribe`、`hub_unsubscribe`、`hub_set` 工具，模型必须通过 `reply` 工具向桌面发送回复（直接输出不显示在桌面），把 `input.user` 转成 pi 用户消息，把事件批次作为可见上下文消息送入会话。事件行带本地时间戳、`sub=<subscriptionId>`、临时提醒标签 `[短期自动提醒]` 和高频标记 `[高频]`，并提示 AI 在事件频繁时先取消订阅。extension 会完全接收桌面推送的事件，把短时间到达的多个事件批次再聚合：`state` 按 `(subscriptionId,key)` 只保留最终值，`automation` 按顺序保留，再作为一条上下文消息发给模型。订阅 key 随 session 保存，重连/重启后自动恢复订阅。adapter 还会默认订阅本机 `search.<dev>.selection` 和 `search.<dev>.results`（不依赖模型 `hub_get_and_subscribe`，模型 `hub_unsubscribe` 也不能退掉），把 selection / 搜索结果作为 `[selection]` / `[search-results]` 上下文事件送给 AI；`actor` 原样透传。系统提示要求优先使用这些 hub 工具；只有 hub 工具无法完成时才考虑 pi 内置的 `bash`/`read`/`edit`/`write` 等底层工具，并需先用 `reply` 工具向用户说明和征得同意（提示词约束，不做运行时拦截）。
  - 本地过滤规则：`agent/pi/filter_engine.ts` + `agent/pi/subscriptions.ts` + `agent/pi/automation_gate.ts`。模型通过 `filter_list`、`filter_get`、`filter_write`、`filter_test`、`filter_delete` 管理规则；规则定义和脚本状态保存在固定 session 目录的 `filters/<ruleId>.json`。规则用 CommonJS 脚本导出同步纯函数 `handle({ event, values, state, now })`，返回 `{ state?, emit?: { text, data? } }`，在 `node:vm` 中带超时执行；只接收 watch key 的 `state` 事件，不接收 automation。规则会拦截被 watch key 的原始 state（含临时提醒），命中 emit 才作为 `myde-filter` 消息触发模型；被拦截后 AI 只能 `hub.get` 当前值。Adapter 用 automation 时间窗口（默认 3s）仅在相关 value 最终给到模型时补充放行附近 `automation`，规则本身不处理 automation。桌面订阅按 key 引用计数，模型直接订阅和规则监听共享同一订阅，重连后重新订阅并用当前值发 `initial` 事件。规则状态在触发前立即落盘，普通变化防抖写盘；运行错误自动停用规则并发出错误消息。
