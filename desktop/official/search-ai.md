# 搜索栏 AI 优化与自定义搜索提供器

## 需求

希望搜索栏支持 AI 优化搜索结果并提供搜索器，主要包括：

- AI 可以调整搜索提供器的优先级。
  - 例如发现用户在搜索目录时，提高 `z`（Linux 常用目录搜索工具）对应提供器的优先级。
  - 例如发现用户在输入计算算式时，提供计算器。
- 支持自定义搜索提供器，由 AI 根据使用场景新增或补充。
- **不是实时检测**：搜索栏每次输入时不调用 AI，也不让 AI 持续分析输入。
- 触发方式是通过 AI 键显式交给 AI 分析。
  - 例如用户输入“目录”后发现没有结果，再补充“帮我用 xx 软件打开”，按下 AI 键发给 AI。
  - AI 根据当前查询、搜索结果和现有提供器，分析得出需要新增某个搜索提供器（例如用指定软件打开目录的提供器），并完成配置。

## 边界

- 搜索栏的日常输入仍由本地搜索提供器处理，不因每次输入触发模型。
- AI 只在用户显式触发（AI 键）时分析本次搜索请求，并修改搜索配置。
- 当前已实现优先级规则、搜索别名、provider 注册表与跨设备聚合、结果动态子键/invoke、selection 事件默认订阅、搜索 API、命令执行 API（`MSysApi.exec`）和 AI 创建自定义搜索 provider 的脚本运行时。

## 已接入的搜索配置与事件

- **搜索项身份**：`{ provider, device, localId, variant? }`，本机与远端应用都带设备 id，同一 `localId` 在不同设备可被规则区分。
- **优先级规则**：共享集合 `search.<dev>.priority`，项字段 `{id, match:{provider?,device?,localId?,variant?}, boost, enabled, createdAt, updatedAt}`；支持 `device: "$local"`、`*` 通配、`localId` 通配；多条命中规则 `boost` 相加。AI 用 `search.<dev>.priority.create`、规则项 `.update` / `.delete` 修改；本机规则保存在桌面设置并随互联同步，远端修改转发回属主设备。
- **别名**：共享集合 `search.<dev>.alias`，项字段 `{id, match, replace, enabled, createdAt, updatedAt}`；AI 用 `search.<dev>.alias.create`、项 `.update` / `.delete` 修改；搜索前完全匹配 `match` 时替换为 `replace`。
- **selection 事件**：写入 `search.<dev>.selection` 并随互联广播，包含手写 `actor` 字符串、`query/resolvedQuery`、`selected` 和从首项到选择项的 `results` 摘要（超长截断但 `selected` 始终保留）。用户选择和 AI 触发都会产生事件；桌面 pi adapter 默认订阅 selection 和 `search.<dev>.results`，分别作为 `[selection]` / `[search-results]` 上下文事件送给 AI。
- **provider 注册表**：共享集合 `search.<dev>.provider`，项字段 `{id, name, description?, kind, enabled, order?, limit?, filter?, code?, createdAt, updatedAt}`；内置 `apps`/`windows`/`screens` 只搜本机数据，provider 在属主设备本地执行；项动作 `.search` 传 `{requestId, query}`。项下动态子键：`.results` 是结果 id 列表（`<ownerDev>/<sid>`），`.results.<ownerDev>/<sid>` 是 meta（`label/subtitle/badge/score/localId/variant`），`.results.<ownerDev>/<sid>.icon` 是图标，`.results.<ownerDev>/<sid>.invoke` 是触发动作（值 `devid` 或 `true`（结果所属设备），具体行为由 provider 内部处理）。
- **provider 输入过滤**：`filter` 可选，是正则表达式字符串或 `{pattern, flags?}`（flags 支持 `i/m/s/d/u`，不支持 `g/y`）；对最终搜索词（别名替换后）做 `RegExp.test`，不匹配就不触发该 provider。例如 `filter: "^>"` 只在用户输入以 `>` 开头时触发，`filter: "@"` 在包含 `@` 时触发；创建/更新时校验正则，`.update` 传 `filter: null` 或空字符串清除。本机/远端包装和属主设备 `.search` 都会检查过滤，未命中时不执行 provider 脚本。
- **自定义 provider 脚本**：AI 用 `search.<dev>.provider.create` 创建（传 `code`），或对 provider 项 `.update` 更新 `code`。`code` 支持 CommonJS（`module.exports`）或简单 ESM 导出（`export function/const`、`export default { search, invoke }`，不支持 `import`/re-export），创建/更新时立即编译校验，必须导出 `search(ctx)`，可选导出 `invoke(ctx)`；每次调用使用独立 `node:vm` 上下文重新加载模块，脚本不能访问 `require`/`window`/`process`/`fs`/网络，能力统一注入在 `ctx.api` 对象里，便于以后扩展（如 `api.copy`）；搜索时提供 `api.exec(program, args?, options?)`（等价于 `MSysApi.exec`），invoke 时提供 `api.exec` 与 `api.launchapp`。
  - `search({ query, api })` 可同步或 async，`api.exec` 是命令执行，返回结果数组；每项 `{title, subtitle?, badge?, score?, localId?, variant?, icon?, ...自定义字段}`，`title` 必填，`localId` 省略时用 `id` 或下标；展示/身份字段会进入结果 meta 并随互联同步，额外字段只保留在属主设备，`invoke` 时通过 `ctx.result` 原样回传。
  - `invoke({ result, query, api })` 可同步或 async，处理启动应用、打开目录、复制文本等具体动作；没有导出 `invoke` 时点击结果为只读。自定义 provider 收到非本机 devid 的 invoke 会报错。`api.launchapp(app, options?)` 用于在属主设备启动应用（`app` 是该设备的 desktopFile，`options` 支持 `{actionId?, args?, title?}`），默认复用内置 `apps` provider 的“启动拉取”流程：发起设备点击远端结果时先准备启动占位卡并 `markAutoPull`，属主设备启动应用后窗口自动拉取到发起设备；本地触发时直接本地启动，不需要传 devid 等目标设备参数。
  - 搜索总超时 1500ms，超时会取消本次正在执行的 `exec` 并丢弃结果；invoke 总超时 10000ms。实例：`module.exports = { async search({ query, api }) { const r = await api.exec("z", ["-l", query]); return r.stdout.trim().split("\n").filter(Boolean).map((p, i) => ({ title: p, subtitle: "目录", badge: "目录", score: 700, localId: p, path: p })); }, async invoke({ result, api }) { await api.exec("xdg-open", [result.path]); } };`
- **搜索 API**：`search.<dev>.search` 接收自定义字符串或 `{content, actor?}`，用独立搜索引擎聚合并写入本机 `search.<dev>.results`（不互联广播）；用户搜索栏输入只在 UI 内部显示，不写/广播 results，只有 selection 会发给 AI 和广播。`search.<dev>.select` 按下标/ref/id 触发上次 API 搜索结果，产生 selection 事件；`actor` 均为调用方手写的任意字符串。

## 后续待补充

- 自定义 provider 的持久化状态、细粒度权限/确认策略（当前与 AI 其他桌面操作一样由模型判断，脚本侧只做 vm 沙箱和 exec 注入隔离）。
- AI 键发送搜索现场上下文（搜索上下文）如后续需要可在 `input.user` 中补充。
