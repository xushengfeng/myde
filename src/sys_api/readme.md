使用`myde-dbus`库，应该只引入类型

参考`blue.ts`

`lid.ts` 通过 logind 读取并监听笔记本合盖状态（`LidClosed`）。

`login.ts` 用 `systemctl` 执行关机/重启/挂起，`setPowerState("logout")` 用 `loginctl terminate-session` 结束当前登录会话（只在 `runAsDesktop` 下生效），进程只负责发起，不等结果。

`brightness.ts` 控制屏幕亮度：内置屏读 `/sys/class/backlight/*`，写入优先直接写 sysfs、没有权限时走 logind 的 `org.freedesktop.login1.Session.SetBrightness`（目标取席位的当前前台会话 `Seat.ActiveSession`，切 VT 后自动跟随；logind 只放行前台会话，其他会话会返回 `NotYourDevice`）；外接屏调用 `ddcutil`（DDC/CI，VCP 0x10），需要 i2c 权限（udev `uaccess` 规则或 i2c 组），`ddcutil` 不可用时只影响外接屏。内置屏用 `fs.watch` 监听 sysfs，Fn 键或其他程序修改亮度也会发出 `changed`；外接屏不轮询，热插拔后调用 `refresh()`。

`display.ts` 同时是 wrap 的底层协议客户端和统一的屏幕颜色 API。屏幕操作包括分辨率/刷新率、DPMS，以及 `setScreenColor(screenIndex, { gamma, ctm, lut3d })`：按 **3D LUT → CTM → gamma LUT** 的顺序上屏，gamma/CTM 写 DRM 的 `GAMMA_LUT`/`CTM` 属性，3D LUT 由 wrap 渲染器实现；先看 `supports("screen-color")`（`MYDE_WRAP_SCREEN_COLOR=1` 才为真），旧版 wrap 不认识 `SetScreenColor`。

颜色接口直接挂在 `MSysApi.display` 上（`initColor()`、`getColorDisplays()`、`refreshColorDisplays()`、`setColorTemperature()`、`setRgbGain()`、`setColorPipeline()`）：每台物理显示器一条记录，底层把 DDC/CI 和 wrap 两条后端按 DRM connector 合并。`capabilities` 里 `colorTemperature`/`rgbGain` 优先走 DDC（VCP 0x0C、0x16/0x18/0x1A），没有 DDC 时由 wrap 生成 gamma LUT；`gamma`/`ctm`/`lut3d` 只走 wrap。窗口模式仍可用 DDC，wrap 相关能力只在 DRM 下出现。`initColor()` 会首次扫描 DDC，可能耗时几秒。

`fingerprint.ts` 封装 fprintd（`net.reactivated.Fprint`）：枚举设备、读取已录入手指、claim/release、验证（verify）和录入（enroll）。设备同一时间只能被一个客户端 claim，验证结束要 `verifyStop()` 并 `release()`；没有录入手指时 `listEnrolledFingers()` 返回空数组。`isAvailable()` 判断是否已初始化和有设备，`hasEnrolledFingers()` 查默认设备上当前用户是否录入。

需要把验证会话共享给多个消费者时用 `verifySession()`：`acquire(owner, { ttlMs })` 以命名空间申请并返回租约，同一 owner 重复申请只续租；`state` 事件带归一化的 `result`、原始 `rawResult`、`owners`/`active` 和 `reason`；最后一个 owner `release()` 或租约超时才 `VerifyStop`/`Release`。验证失败后仍有 owner 时自动快速重试，匹配成功后结束本次会话并清空所有 owner。

fprintd 没有设备热插拔信号，用 `refreshDevices()` 重新枚举。`fingerprintErrorName()` 从 myde-dbus 的错误信息里取出 fprintd 错误名（如 `AlreadyInUse`）。

`polkit.ts` 是 polkit 的认证前端 agent：在系统总线注册 logind session，接收 polkitd 的认证请求并通过事件交给桌面；PAM 由 polkit-agent-helper-1 完成。`init({ register: false })` 只连接总线，`start()`/`ready()` 才注册 agent。桌面模式下的 agent 跑在主进程最早启动的 `session_helper` 里（它在 Chromium 搬 cgroup 之前 fork，留在登录会话里），桌面报告认证 UI 就绪后才注册；helper 同时代 `runApp` 启动应用，应用及其子进程因此属于该会话，polkit 的会话级 agent 才能接住它们的认证。

`secret_storage.ts` 是 `org.freedesktop.secrets`（Secret Service）的客户端，不是实现方；gnome-keyring、KWallet/ksecretd 等都可以作为后端。`searchItems` / `getSecret` / `store` / `remove` / `unlock` 覆盖 keyring 的查询、读写和解锁，`OpenSession` 使用 plain 会话（同一用户的会话总线，不做 DH）。`secretStorageSet` 把多条会话总线按顺序组合：默认宿主总线优先，没有可用 Secret Service 或没有对应 item 时回退到内部总线上的复制钱包；`store` 优先写回找到 item 的那条总线。`init()` 只做首次连接，一条总线都没有时不抛错，查询/写入时会重试，适合 keyring 由 D-Bus 按需激活、晚于桌面启动的场景。collection 锁着时 `SearchItems` 可能直接返回空，交互请求会先解锁默认 collection；`Unlock` 的提示完成后会重新查询（提示前返回的已解锁列表通常为空），`GetSecrets` 返回空时会重开会话再读一次。

`network_secret_agent.ts` 是 NetworkManager secret agent：在系统总线实现 `org.freedesktop.NetworkManager.SecretAgent`，通过 `AgentManager.Register` 注册，不申请总线名（系统总线也不允许普通用户占名字）。`GetSecrets` 把 NM 的连接设置映射到 Secret Service item，沿用 KDE plasma-nm 的 `org.qt.keychain` 属性（`server=Network Management`、`user={uuid};{setting}`），从而兼容已有 KWallet 数据；没有已保存密码且 NM 允许交互时调用桌面设置的回调，保存后再返回。`SaveSecrets` / `DeleteSecrets` 负责其它程序修改密码和删除连接时的同步。

`script_runner.ts` 提供 `node:vm` 脚本沙箱：`loadScriptModule(code)` 编译 CommonJS 模块并检查导出/语法；`callScriptModule(module, name, input, options)` 每次调用创建独立上下文执行导出函数，输入/输出走 JSON，helper 也通过 JSON 字符串交换参数和返回值，支持总超时/同步执行超时和 AbortSignal。它通过 `MUtils.loadScriptModule` / `MUtils.callScriptModule` 暴露给桌面（renderer 内没有 node:vm），供自定义搜索 provider 等脚本运行时使用。

`exec.ts` 提供一次性命令执行：`MSysApi.exec(program, args, options)` 直接以参数数组启动、不经过 shell，收集 UTF-8 的 stdout/stderr 和退出状态。`options` 支持 `cwd`（缺省 HOME，支持 `~`）、`env`（合并到会话环境，值为 undefined 表示删除）、`input`（写入 stdin 后关闭）、`timeoutMs`（默认 10 秒，0 不限时）、`maxOutputBytes`（每个输出流默认保留 1 MiB，超出继续读取但丢弃并标记 truncated）和 `signal`（AbortSignal）。非零退出码、超时、取消通过 `ExecResult` 返回（`code`/`signal`/`stdout`/`stderr`/`stdoutTruncated`/`stderrTruncated`/`timedOut`/`aborted`/`ok`/`durationMs`）；超时或取消时先 SIGTERM，250ms 后 SIGKILL 整个进程组。只有参数非法或进程无法启动时 reject。

`run.ts` 负责启动应用。桌面模式下 `runApp()`/`runAppArgs()` 优先让 session helper 代启动（应用留在登录会话里，polkit 会话级 agent 才能接住它派生的 systemctl 等），helper 不可用时本地 spawn。应用输出必须被读取（否则写满 64 KiB 后应用阻塞），写到 `$XDG_STATE_HOME/myde/logs/apps/`；helper 代启动时由 helper 写。`runAppArgs(program, args, { env })` 以参数数组启动、不经过 shell，`runApp(exec, { env })` 兼容旧的命令字符串；`env` 可以把应用自带的环境变量合并进子进程环境（最后合并，优先级最高）。子进程会拿到 `USER`/`LOGNAME`/`HOME`；启动身份取桌面进程自身，不依赖启动环境里的 `USER`（应用内再启动的桌面可能没有这个变量，按 `USER` 兜底会变成 root 并 `spawn EPERM`）。

`application.ts` 解析 .desktop：除 Name/Comment/Icon/Exec 外，还会从 `Exec=env A=1 cmd` 的前缀取出环境变量放进 `DesktopEntry.env`，并把 `Exec` 拆成程序 `exec` 与静态参数模板 `args`（保留 `%f`/`%F`/`%u`/`%U` 等字段码），交给 `desktop_exec.ts` 的 `expandDesktopExec()` 展开后再用 `runAppArgs()` 启动。`Actions=NewWindow;Private;` 声明的快捷动作解析成 `DesktopEntry.actions`（每项含 `id`/`name`/`nameLocal`/`icon`/`exec`/`args`，同样拆出 `env`）；没有对应 `[Desktop Action <id>]` 分组或没有 `Exec` 的动作会被跳过。不传语言列表时按会话的 `LANGUAGE`/`LC_ALL`/`LC_MESSAGES`/`LANG` 匹配 `Name[zh_CN]` 这类本地化字段（`env.ts` 的 `getLanguages()`），也可以显式传入覆盖。.desktop 由自带的行解析器读取，不经过 ini，避免 `;` 被当成注释。

`app_control.ts` 提供进程树、进程控制和系统快照：`getPidTree()` 直接读 `/proc`；`getSystemSnapshot()` 读取整机 CPU/内存和所有进程（第一次采样 CPU 百分比为 null，第二次才有值），`watchSystem()` 周期性采样，`getProcessDetail()` 按需读取 cmdline/cgroup/affinity/PSS/IO；`getAffinity()` / `setAffinity()` 读写 CPU 亲和度，设置走 `taskset -apc`；`getCpuTopology()` 读取 CPU 型号和 P/E/LPE 核分类（优先 `cpu_core`/`cpu_atom`/`cpu_lowpower`，回退 `acpi_cppc`、`cpu_capacity`、最大频率）。进程 CPU 百分比是多线程累计值，可能超过 100；`nice` 等控制只对同 uid 进程有效。

`temperature.ts` 读 `/sys/class/hwmon` 和 `/sys/class/thermal` 的温度传感器，按 cpu/gpu/nvme/battery/wifi/acpi/other 归类；无需 root，没有内核事件，`init()` 后默认 5 秒轮询，变化时发出 `changed`。

`nativefs.ts` 提供原生文件系统接口：`list` 枚举目录和元数据，`readImage` 只读取图片文件并返回 data URL（默认上限 32MB），路径支持绝对路径和 `~`。`root(path)` 返回一个只能访问该目录的受限句柄，支持 `stat`/`list`/`open`/`read`/`write`/`create`/`rename`/`unlink` 等；路径相对根目录，符号链接解析到根外时按不存在处理，读写走 `open` 返回的句柄。文件选择器用 `list` 列目录，壁纸等只需要图片内容的场景用 `readImage`，共享目录等需要文件内容的场景用 `root`。

`fuse.ts` 是通用 FUSE 宿主：桌面或插件通过 `MSysApi.fuse.mount({ name, fs })` 注册异步文件系统回调（`getattr`/`readdir`/`read`/`write`/`create`/`setattr` 等），返回带 `mountpoint` 和 `unmount()` 的卷；不指定挂载点时在 `$XDG_RUNTIME_DIR/myde/fuse/<name>` 创建并负责清理；显式传 `mountpoint` 时会自动创建缺失的目录，卸载后保留；`reclaim: true` 会先强制卸载挂载点上的残留挂载。只支持 Linux，需要 `/dev/fuse` 与 `fusermount3`，`checkEnvironment()` 用于探测。原生实现位于 `packages/myde-fuse`（Rust neon，基于 `fuse3` 自己实现协议，用 `fusermount3` 无特权挂载，不依赖 libfuse）。回调在 FUSE 请求上下文执行，访问同一挂载点必须用异步 API；未实现的写操作返回 ENOSYS，`open` 带 `O_TRUNC` 时由文件系统自己截断。

`screenshot.ts` 截取桌面页面（整个输出或一块矩形），返回 PNG 字节并提供保存到图片目录的接口；主进程侧用 Electron `webContents.capturePage` 实现。portal 的 Screenshot 后端用它完成截图，沙箱应用通过 xdg-desktop-portal 请求。

`xdg_desktop_portal/` 是 xdg-desktop-portal 的 desktop 后端（当前实现 FileChooser、Screenshot、ScreenCast、RemoteDesktop、Access），前端由系统的 xdg-desktop-portal 提供。ScreenCast 的 Start 通过 `MSysApi.screencast` 创建 PipeWire 视频源；主进程负责 monitor/region 抓帧，渲染进程负责窗口 canvas，PipeWire 节点由 `packages/myde-screencast` 提供。RemoteDesktop 复用同一个 session 和抓帧，输入以归一化事件交给桌面：窗口会话路由到目标窗口的 `seat1`，整屏会话由桌面决定（官方桌面直接送进本地输入管线）。

`screencast.ts` 是按帧抓取桌面并创建 PipeWire 节点的 API：`start(sources)` 返回带 `streams`/`stop()` 的会话。`monitor`/`region` 走主进程 `webContents.capturePage()`（BGRA），`window` 走 `server.windows.preview()` 的窗口 canvas（RGBA）。`myde-screencast` 是 Rust neon 模块，链接系统 libpipewire，每个流导出 `Video/Source` 节点。

`compute/` 是算力共享服务：桌面在应用总线上注册 `org.myde.Compute`，应用通过 D-Bus 创建会话、代码/输入/输出资源并提交任务。v1 只执行 Wasm 和 WebGPU 纯计算，资源按调用者设置的 TTL 回收；本地执行器在 `src/renderer/compute/` 的 Worker 里，超时终止 Worker，按代码 hash 复用编译结果；远程通过 Connect 的 `compute` 协议在已配对设备上执行，provider 缓存代码后只传新输入。测试应用见 `test/compute_app`，分布式 WebBench 见 `test/webbench_app`。详见 `compute/design.md`。

## 测试

`src/sys_api/test` 下分两类：

- 可隔离的测试：默认跑。`DBusTestEnv`、`internal_portal`、`notification`/`notification_internal`、`tray_watcher`、`xdg_desktop_portal` 都在私有 bus 或私有内部 portal 上，不依赖宿主服务。
- 真实宿主服务冒烟：默认跳过，入口是 `host_services.ts` 的 `describeHost`。这些测试连接宿主 session/system bus、PipeWire、fcitx5、BlueZ、播放器或显示器，部分会修改系统状态（音量、亮度、播放/暂停、输入法），不应作为回归测试的必备项。需要人工确认时：

```bash
pnpm test:host-services
```

涉及文件：`appIndicator`、`blue`、`brightness`（硬件部分）、`input_method`、`lid`、`mpris`、`network`、`power`、`volume`。

系统 API 测试不要求统一的 dbus 隔离：能隔离的用 `DBusTestEnv` 或内部 portal，不能隔离的归到宿主服务冒烟，不要为了跑测试去改宿主 session。
