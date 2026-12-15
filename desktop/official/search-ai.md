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
- 当前已实现优先级规则、搜索别名、provider 注册表与跨设备聚合、结果动态子键/invoke、selection 事件默认订阅、搜索 API 和命令执行 API（`MSysApi.exec`）；自定义搜索提供器的脚本/命令运行时后续再做。

## 已接入的搜索配置与事件

- **搜索项身份**：`{ provider, device, localId, variant? }`，本机与远端应用都带设备 id，同一 `localId` 在不同设备可被规则区分。
- **优先级规则**：共享集合 `search.<dev>.priority`，项字段 `{id, match:{provider?,device?,localId?,variant?}, boost, enabled, createdAt, updatedAt}`；支持 `device: "$local"`、`*` 通配、`localId` 通配；多条命中规则 `boost` 相加。AI 用 `search.<dev>.priority.create`、规则项 `.update` / `.delete` 修改；本机规则保存在桌面设置并随互联同步，远端修改转发回属主设备。
- **别名**：共享集合 `search.<dev>.alias`，项字段 `{id, match, replace, enabled, createdAt, updatedAt}`；AI 用 `search.<dev>.alias.create`、项 `.update` / `.delete` 修改；搜索前完全匹配 `match` 时替换为 `replace`。
- **selection 事件**：写入 `search.<dev>.selection` 并随互联广播，包含手写 `actor` 字符串、`query/resolvedQuery`、`selected` 和从首项到选择项的 `results` 摘要（超长截断但 `selected` 始终保留）。用户选择和 AI 触发都会产生事件；桌面 pi adapter 默认订阅 selection 和 `search.<dev>.results`，分别作为 `[selection]` / `[search-results]` 上下文事件送给 AI。
- **provider 注册表**：共享集合 `search.<dev>.provider`，项字段 `{id, name, description?, kind, enabled, order?, limit?, createdAt, updatedAt}`；内置 `apps`/`windows`/`screens` 只搜本机数据，provider 在属主设备本地执行；项动作 `.search` 传 `{requestId, query}`。项下动态子键：`.results` 是结果 id 列表（`<ownerDev>/<sid>`），`.results.<ownerDev>/<sid>` 是 meta（`label/subtitle/badge/score/localId/variant`），`.results.<ownerDev>/<sid>.icon` 是图标，`.results.<ownerDev>/<sid>.invoke` 是触发动作（值 `devid` 或 `true`（结果所属设备），具体行为由 provider 内部处理）。
- **搜索 API**：`search.<dev>.search` 接收自定义字符串或 `{content, actor?}`，用独立搜索引擎聚合并写入本机 `search.<dev>.results`（不互联广播）；用户搜索栏输入只在 UI 内部显示，不写/广播 results，只有 selection 会发给 AI 和广播。`search.<dev>.select` 按下标/ref/id 触发上次 API 搜索结果，产生 selection 事件；`actor` 均为调用方手写的任意字符串。

## 后续待补充（自定义提供器）

- 自定义搜索提供器的脚本/命令运行时及执行隔离/权限；注册表定义、创建/更新/删除、结果动态子键和 invoke 入口已接入。
- 自定义提供器可用的底层能力已补齐 `MSysApi.exec`、`runAppArgs` 与 `.desktop` `Exec` 字段码展开；后续接入 provider 运行时和提供器结果动作时复用即可。
- AI 键发送搜索现场上下文（搜索上下文）如后续需要可在 `input.user` 中补充。
