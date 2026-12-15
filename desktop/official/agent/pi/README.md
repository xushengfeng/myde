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
- 桌面 `events.batch` 作为 `myde-events` 自定义消息以 `display: true` 加入 session，pi 中可见，包含状态变化、用户/AI 操作、执行结果和自动化文本描述。
- 事件行带桌面本地时间戳（含时区偏移，如 `+08:00`）、state 事件的 `sub=<subscriptionId>` 和 `[高频]` 标记；高频事件（如 `time.<dev>.second`、`media...currentTime`）会在事件消息末尾附加提醒，让模型在事件频繁且无需持续跟踪时调用 `hub_unsubscribe`。
- 短时间到达的多个事件批次会先在 extension 内聚合再发送：`state` 按 `(subscriptionId, key)` 只保留最终值，`operation` / `result` / `automation` 按顺序不丢弃。
- 模型文本回复、`hub_get` / `hub_set` 等工具调用及结果都在 pi 中可见；最终带文本的 assistant 消息同时通过 `message` 发回桌面。
- 完整的会话历史保存在 `--session-dir` 下的同一个 session 文件中，重新启动 pi 后可见。

## 工具与状态

- 连接后注册 `hub_get`、`hub_get_and_subscribe`、`hub_unsubscribe`、`hub_set` 工具，系统提示要求桌面状态和操作优先走这些工具。
- 系统提示包含统一 key 的构造规则和各 API 值的语义解释（电量、性能模式、媒体时间、音量 0-1、亮度 0-100、通知关闭原因等），并要求以 hub 返回值为准，不要用底层工具自行改写或推翻。
- 系统提示提醒模型：只有 hub 工具确实无法完成时才考虑底层工具（pi 内置的 `bash`、`read`、`edit`、`write` 等），调用前先用普通文本向用户说明需要做什么、为什么 hub 工具做不到并询问是否允许。这是提示词约束，不做运行时拦截。
- `input.user` 在 agent 运行中时用 `steer` 排队。
- pi 的 `agent_start` / `agent_end` 映射为桌面 `busy` / `idle`。
- 桌面断线时每 2 秒重试连接。模型要求订阅的 key 记在 session 的 `myde-pi-state` 自定义条目里，重连或重启 pi 后自动重新 `hub_getAndSubscribe`（桌面本身仍不重放旧事件）。
