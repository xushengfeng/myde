# pi adapter

myde 官方桌面的 pi extension，直接连接桌面的 agent Unix socket。按 personal AI 的单 session 方式使用：所有桌面输入和事件都进入同一个持久 session。

## 使用

1. 启动官方桌面。
2. 安装并启动 pi（`pi` 可由 `npm install -g @mariozechner/pi-coding-agent` 安装）。
3. 用固定 session 的启动脚本启动：

```bash
./desktop/official/agent/pi/start.sh
```

脚本等价于：

```bash
pi --session-dir <固定目录> --continue \
  --extension ./desktop/official/agent/pi/index.ts
```

固定 session 目录默认是 `${XDG_STATE_HOME:-~/.local/state}/myde/agent/pi-session`，可用 `MYDE_PI_SESSION_DIR` 覆盖。首次启动会新建 session，之后每次启动都续接同一 session。

桌面运行环境和 pi 需要在同一个 `XDG_RUNTIME_DIR` 下；测试或多实例可把 `MYDE_AGENT_DIR` 同时指向同一个 agent 目录（目录里的 `endpoint.json` 指定实际 socket 和 token）。

## 单 session 约束

- extension 拒绝 `/new`、`/resume`、`/fork`、`/clone`、`/tree` 等会话新建/切换/分叉操作，所有桌面输入、事件触发和工具调用都留在同一个线性 session 中。
- 上下文压缩（compaction）仍允许，不改变 session。
- 需要显式重置 personal AI 记忆时，停止 pi 后删除 `MYDE_PI_SESSION_DIR` 目录（或换一个目录）再启动。

## 上下文

- 桌面 `input.user` 通过 `pi.sendUserMessage` 作为用户消息进入 session，pi 中可见。
- 桌面 `events.batch` 作为 `myde-events` 自定义消息以 `display: true` 加入 session，pi 中可见，只有状态变化（含 `[短期自动提醒]`）和带 key 的自动化文本描述。
- 事件行带桌面本地时间戳（含时区偏移，如 `+08:00`）、state 事件的 `sub=<subscriptionId>`、临时提醒标签 `[短期自动提醒]` 和 `[高频]` 标记；高频事件（如 `time.<dev>.second`、`media...currentTime`、`system.<dev>.cpu/memory/processes`）会在事件消息末尾附加提醒，让模型在事件频繁且无需持续跟踪时调用 `hub_unsubscribe`，或对长期阈值/跨 key 条件改用过滤规则。
- 短时间到达的多个事件批次会先在 extension 内聚合再发送：`state` 按 `(subscriptionId, key)` 只保留最终值，`automation` 按顺序不丢弃。
- AI 调用 `hub.set` 后，桌面按动作匹配表为关联 state key 建立短时临时订阅（默认 3s、单次最多 8 条、同一 key 60s 内最多 16 条/6 次），推来的 state 在给模型时标 `[短期自动提醒]`；已有订阅或没有匹配/镜像时不建，被 filter 规则 watch 的 key 只进规则，想确认结果用 `hub.get`。
- `automation` 带受影响 key，只在该 key 附近有 value 最终给到模型时（默认双向 3s 窗口）才补充给模型；规则脚本本身不接收 automation。
- 过滤规则命中时，触发内容以 `myde-filter` 自定义消息以 `display: true` 加入 session，包含规则 id/name、emit 文本、可选 data 和 watch key 当前值快照；规则的原始 state 事件不进入模型上下文。
- myde 相关系统提示作为结构化 `myde` section 注入（`before_agent_start` 修改 `systemPromptOptions.sections`），由 pi 按 section diff 成追加的 system 补丁；修改提示词只影响该 section，不重写已有上下文前缀。
- adapter 默认订阅本机 `search.<dev>.selection` 和 `search.<dev>.results`（与模型订阅共用引用计数，不写入模型订阅列表，模型 `hub_unsubscribe` 不能移除）；用户或 AI 触发搜索项后的 selection 作为 `[selection]` 上下文事件送达，AI 调用 `search.<dev>.search` 后的结果摘要作为 `[search-results]` 自动送达，不需要模型提前订阅或轮询。selection 包含 query、手写 actor、选中项及首项到选择项的摘要（超长截断但选择项始终保留）。
- 模型文本回复、`hub_get` / `hub_set` 等工具调用及结果都在 pi 中可见；桌面只显示通过 `reply` 工具发送的回复，直接输出的普通文本不会通过 `message` 发回桌面。
- 完整的会话历史保存在 `--session-dir` 下的同一个 session 文件中，重新启动 pi 后可见。

## 过滤规则

- 模型通过 `filter_list`、`filter_get`、`filter_write`、`filter_test`、`filter_delete` 管理规则；规则定义（名称、watch、cooldownMs、code）和脚本内部状态保存在 session 目录下 `filters/<ruleId>.json`，不写入会话上下文记录。
- 规则脚本是 CommonJS 模块，导出同步函数 `handle({ event, values, state, now })`，返回 `{ state?, emit?: { text, data? } }`。脚本在 `node:vm` 沙箱中带超时执行，不能 `require`、使用异步/定时器/网络/文件系统；`state` 是上次保存的 JSON（上限 64KB）。
- `watch` 中的 key 由 extension 订阅（支持 hub 的 `*` 设备通配），规则只接收这些 key 的 `state` 事件，不接收 `automation`。被规则 watch 的 key 的原始 state（包括短期自动提醒）只更新规则和缓存，不发给模型，只有规则返回 `emit` 才生成 `myde-filter` 触发消息；被拦截后模型只能用 `hub.get` 查当前值。Adapter 在规则触发后按最终给到模型的值放行附近相关 automation。
- 规则首次订阅/重连时会以 `initial: true` 用当前值调用 `handle`，模型可用 `state` 做边沿/迟滞避免重复提醒；`cooldownMs` 限制同一规则的最短触发间隔。触发前会先落盘 `state` 和 `lastFiredAt`，普通状态变化防抖写盘。
- 规则运行错误会自动停用、记录 `lastError` 并发出错误消息，等待模型用 `filter_write` 修正。`filter_test` 可用当前值或 events 数组 dry-run，不改状态也不触发消息。

## 工具与状态

- 连接后注册 `reply`、`hub_get`、`hub_get_and_subscribe`、`hub_unsubscribe`、`hub_set` 和 `filter_list`、`filter_get`、`filter_write`、`filter_delete`、`filter_test` 工具，系统提示要求桌面状态和操作优先走这些工具，回复用户必须调用 `reply` 工具。
- 系统提示包含统一 key 的构造规则和各 API 值的语义解释（电量、性能模式、媒体时间、音量 0-1、亮度 0-100、通知关闭原因与发送等），并要求以 hub 返回值为准，不要用底层工具自行改写或推翻。
- 系统提示提醒模型：只有 hub 工具确实无法完成时才考虑底层工具（pi 内置的 `bash`、`read`、`edit`、`write` 等），调用前先用 `reply` 工具向用户说明需要做什么、为什么 hub 工具做不到并询问是否允许。这是提示词约束，不做运行时拦截。
- `input.user` 在 agent 运行中时用 `steer` 排队。
- pi 的 `agent_start` / `agent_end` 映射为桌面 `busy` / `idle`。
- 桌面断线时每 2 秒重试连接。模型要求订阅的 key 记在 session 的 `myde-pi-state` 自定义条目里，重连或重启 pi 后自动重新 `hub_getAndSubscribe`（桌面本身仍不重放旧事件）。模型直接订阅和过滤规则监听共用按 key 引用计数的订阅表：同一 key 只向桌面订阅一次；模型取消订阅时若仍有规则监听则保留桌面订阅；规则停用/删除时释放它独占的订阅。桌面侧临时订阅由桌面建立，adapter 直接接收事件并交给 filter 路由。
