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
- AI 只在用户显式触发（AI 键）时分析本次搜索请求，并修改提供器配置。
- 当前只记录需求与待补充的 API，具体提供器运行时、脚本形式、优先级计算规则和持久化设计后续再定。

## 需要补充的 API（待实现）

后续实现时至少需要考虑以下接口补充：

- **搜索配置的 hub key / action**
  - 让 AI 通过统一 key 空间读取搜索提供器列表、优先级、启用状态及错误信息。
  - 允许 AI 修改提供器优先级/启用状态，以及创建、更新、删除自定义搜索提供器。
  - 按现有单设备命名空间约定使用 `search.<dev>.*`（具体 schema 待定）。
- **AI 键上下文**
  - 在 `input.user` 中增加可选的搜索上下文，例如当前查询、当前结果摘要和现有提供器配置。
  - 用于用户按 AI 键时把本次搜索现场交给 AI，避免 AI 只能拿到文本而不知道当前是否无结果、有哪些提供器。
- **系统 API：执行命令并获取输出**
  - 自定义提供器可能需要调用 `zoxide` 等外部程序并读取其输出（如搜索目录）。
  - 需要新增受控的命令执行能力，按 `program + args` 传参，不使用 shell 拼接，并支持超时、取消和输出大小限制。
  - 候选接口（待确认）：
    ```ts
    type RunCommandOptions = {
        cwd?: string;
        timeoutMs?: number;
        maxOutputBytes?: number;
        signal?: AbortSignal;
    };
    type RunCommandResult = {
        code: number | null;
        signal?: string;
        stdout: string;
        stderr: string;
        truncated: boolean;
    };
    // MSysApi.command.run(program: string, args: string[], options?: RunCommandOptions): Promise<RunCommandResult>
    ```
- **系统 API / 桌面启动：带参数启动应用**
  - 自定义提供器结果需要支持“用指定软件打开路径”，例如用文件管理器、编辑器或终端打开目录。
  - 需要支持以参数数组启动应用，避免路径含空格时拼接 `exec` 字符串；桌面解析 `.desktop` 的 `Exec` 时也需要保留并支持 `%f` / `%u` / `%F` / `%U` 目标参数。
  - 候选接口（待确认）：
    ```ts
    // MSysApi.server.runAppArgs(program: string, args: string[], options?: RunAppOptions): AppProcess
    ```
- **搜索提供器内部接口**
  - 需要为提供器增加优先级配置，并让自定义提供器的结果可以用声明式动作描述执行操作（打开路径、带参数启动应用、复制文本等），而不是让提供器脚本直接操作桌面。
