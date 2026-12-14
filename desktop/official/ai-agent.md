# 官方桌面 AI agent 接入协议

官方桌面把 AI 能力交给用户自己的 agent，桌面不持有模型配置、密钥和请求逻辑。

角色划分：

- **桌面**：提供系统状态、桌面动作执行和 IM 式的消息界面。桌面不管理对话上下文，不决定是否调用模型。状态和动作范围不限于本机，互联设备的聚合状态与操作也通过同一套 hub key 暴露。
- **adapter**：运行在用户的 agent 内部的插件或桥接进程（例如 opencode、dsh、hermes 等），由一个桌面同时只接受一个 adapter 连接。adapter 管理原生会话、上下文、记忆、模型、触发策略和状态订阅/过滤。
- 桌面不负责启动 agent；用户启动 agent 后，adapter 连接桌面。

## 连接

- 传输：Unix domain socket，NDJSON，每行一个 JSON-RPC 2.0 消息；请求与响应通过 JSON-RPC id 配对。
- 桌面在 `$XDG_RUNTIME_DIR/myde/agent/` 下创建 socket 并写入 `endpoint.json`（socket 路径、token、协议版本、pid），文件权限 0600。adapter 读取 endpoint 后连接，桌面校验同一用户（`SO_PEERCRED`）和 token。
- 同一桌面同一时间只接受一个 adapter 连接；已有连接时新连接返回 `busy`。连接断开时桌面清理该连接的订阅、把状态置为离线，adapter 重新连接按新实例处理。
- 握手：
  - adapter → 桌面：`register`，包含 `protocolVersion`、`adapter: { name, version }`、`pid`，可带展示用的 `workspace` 等附加信息。
  - 桌面 → adapter：`welcome`，包含 `connectionId`、`protocolVersion`、桌面信息。
  - 连接建立后 adapter 发送一次当前 `status`。

## 消息

### 桌面 → adapter

| 消息 | 类型 | 说明 |
| --- | --- | --- |
| `input.user` | notification | 用户在搜索框或消息界面的输入：`{ id, text, at, conversationId?, surface? }`。`conversationId` 用于在桌面界面中归到同一会话显示；不带时由 adapter 决定新会话还是沿用。 |
| `hub.changed` | notification | 仅推送 adapter 已通过 `hub.getAndSubscribe` 订阅的 key 的有效值变化：`{ subscriptionId, key, value, exists, seq? }`。 |
| `cancel` | request（可选） | 取消 adapter 当前正在处理的工作；adapter 收敛后回到 `idle` 并发 `response`。 |
| 各请求的响应 | response | 对 `hub.get`、`hub.getAndSubscribe`、`hub.unsubscribe`、`hub.set` 的响应或错误。 |

### adapter → 桌面

| 消息 | 类型 | 说明 |
| --- | --- | --- |
| `message` | notification | 普通回复或主动报告，完整消息一次发送：`{ id, kind: "reply" \| "report", text, format: "markdown", conversationId?, replyTo?, at }`。`reply` 用于回答用户输入，`report` 用于状态变化触发或后台完成后的主动汇报。桌面用自身组件渲染 markdown。 |
| `status` | notification | 实时状态：`{ state: "busy" \| "idle" }`。adapter 开始处理用户输入或订阅到的状态变化时置 `busy`，全部工作结束时置 `idle`。桌面只展示忙碌/空闲，不推断工作内容。 |
| `hub.get` | request | 按 key 读取桌面当前值：`{ key }` → `{ exists, value, seq? }`。不存在的 key 返回 `exists: false`，不阻塞等待。 |
| `hub.getAndSubscribe` | request | 读取当前值并订阅后续变化：`{ key }` → `{ subscriptionId, exists, value?, seq? }`；之后该 key 的有效值变化通过 `hub.changed` 推送。 |
| `hub.unsubscribe` | request（可选） | 结束订阅：`{ subscriptionId }` → `{}`。连接断开时所有订阅自动清理。 |
| `hub.set` | request | 设置桌面状态或执行桌面动作：`{ key, value }` → 成功返回动作结果或 `{}`，失败返回错误。由桌面内部分派到对应的动作或状态写入。 |

桌面不提供独立的数据获取通道；需要暴露给 AI 的系统数据（窗口、截图、文件、通知等）和操作都作为 hub 的 key/动作提供，按 `hub.get` / `hub.getAndSubscribe` / `hub.set` 使用。

`hub.get` / `hub.getAndSubscribe` 读写的是桌面的统一状态/动作 key 空间：

- `hub.get` 返回桌面当前有效值。
- `hub.getAndSubscribe` 订阅的是有效值，只有值实际变化时推送；值相等时去重。首次响应给出当前值（不存在时 `exists: false`），key 之后首次出现或变化时继续发 `hub.changed`。
- `hub.set` 是桌面状态与动作的统一入口：key 对应桌面已有动作时执行对应动作，否则写入桌面状态；系统观测值不能通过 `hub.set` 伪造，由桌面拒绝并返回错误。
- 桌面不主动推送全量状态；模型只在需要时 `hub.get` 或 `hub.getAndSubscribe`。

user key 的 id 规则：

- 跨设备共享集合（通知、媒体、应用、托盘、剪贴板、亮度、电源设备等）按设备放在顶层：`notification.<deviceId>.set`、`media.<deviceId>.set`、`app.<deviceId>.set`、`tray.<deviceId>.set`、`clipboard.<deviceId>.set`、`brightness.<deviceId>.displays`、`power.<deviceId>.devices`。集合值只表示成员集合，不约束顺序，UI 按自己需要排序。
- 集合项的 id 保持全网唯一 `<deviceId>/<localId>`，item 和动作挂在同一 id 下，设备段会重复，如 `notification.devA.set.devA/42`、`notification.devA.set.devA/42.delete`；不再有 `remote:` 前缀。
- `*` 作为设备段可只读聚合访问：`notification.*.set` 合并所有设备集合；`notification.*.set.devA/42`、`notification.*.set.devA/42.delete` 匹配具体设备的 item 和动作。list 顺序由使用方决定。
- 单设备命名空间把 `<deviceId>` 放在实体位置，子项不重复带 `<deviceId>/` 前缀：`power.profile.<deviceId>`、`power.battery.<deviceId>`、`wifi.<deviceId>.enabled`、`wifi.<deviceId>.accessPoints.<ssid>`（wifi ssid 是设备内连接语义，不跨设备全局化）。
- raw/store 和已有内部策略仍使用旧本地 key，由 hub 内部兼容映射到上述 user key。

桌面不单独发送事件消息；低电量、通知、媒体变化等事件都通过对应 hub key 的状态变化体现，adapter 按需 `hub.getAndSubscribe` 订阅，桌面只在有效值变化时推 `hub.changed`。没订阅不推，值不变不推。

## 交互语义

- 正常交互是 IM 式：桌面显示 adapter 发来的完整回复/报告消息；思考过程、工具调用步骤、中间工作流不在桌面展示。
- 桌面只维护连接状态和 `busy` / `idle` 两个工作状态。连接存在且 `idle` 表示空闲，`busy` 表示正在工作，连接断开表示离线。
- 由 hub 状态变化触发的工作没有过程展示；需要让用户知道的结论通过 `message(kind: "report")` 发出，不需要报告也可以只执行动作。
- AI 想追问用户时直接发送 `message`，用户在消息界面回复，桌面再把输入作为 `input.user` 发给 adapter；不需要单独的交互请求消息。
- 模型默认拥有桌面的完整访问权限，协议层不做授权、确认或订阅协商；桌面只保留结构性边界：
  - 系统观测值只读，动作/状态写通过 `hub.set` 进入桌面统一入口；
  - 桌面 UI 由桌面渲染，不接受 adapter 发送任意 HTML/脚本；
  - 消息大小有上限，大图片/文件通过句柄或分块传输；
  - socket 仅限当前用户访问。
- adapter 的过滤、上下文组装、触发策略由 adapter 自己决定，桌面不感知。AI 修改 adapter 后重新连接即可，协议不依赖 adapter 能力缓存。

## 场景举例

控制是异步的：`hub.set` 只确认桌面接受了动作或完成本地状态写入，跨设备同步、远端执行和最终收敛通过后续状态变化体现；AI 可以在后台处理，桌面只显示 `busy` / `idle`，不阻塞用户操作。

### 通知聚合与分析

1. 多台互联设备的通知在桌面上聚合为一个统一列表显示给 UI，同时作为 hub 通知状态暴露。adapter 按需 `hub.get` 或 `hub.getAndSubscribe` 订阅通知列表及条目，通知新增、关闭或远端状态变化通过 `hub.changed` 到达；聚合条目保留来源设备信息，便于区分本地与远端。
2. AI 收到通知后可以经过一段时间在后台分析，期间桌面状态为 `busy`，UI 照常交互，不展示思考和工作流程。
3. 分析完成后，AI 通过 `hub.set` 对通知状态执行动作，例如删除某条通知或新增通知。桌面执行变更并通过互联广播到其他设备，各设备更新自己的通知列表与 UI，聚合状态随后再次变化，订阅了通知 key 的 adapter 通过 `hub.changed` 看到最终结果。
4. 跨设备的删除/新增可能需要路由到条目所属设备执行，生效时间不在 `hub.set` 的响应里保证；如果目标设备离线或动作失败，桌面返回错误或保留原状态。最终一致性以 hub 状态和 `hub.changed` 为准。
5. 如果 AI 需要让用户知道处理结果，再发送一条 `message(kind: "report")`；通知本身的删除/新增直接通过 hub 状态体现，不需要额外的过程消息。

## 错误与限制

- JSON-RPC 标准错误，`error.data` 可带 `{ code, retryable }`；常用错误码：`busy`、`not-found`、`invalid-argument`、`denied`、`cancelled`、`timeout`、`too-large`、`unsupported`。
- 单条消息有大小上限；大图和文件不塞进状态变化消息，作为 hub key/动作按需读取或另走大内容通道。
- `hub.changed` 对高频 key 做基本的相等去重和合并；更细的业务过滤由 adapter 负责。
- 握手和连接错误要能区分版本不兼容、token 错误、已有连接（`busy`）。
