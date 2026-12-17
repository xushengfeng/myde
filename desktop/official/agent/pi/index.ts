/**
 * myde 官方桌面 pi adapter（以 pi extension 形式加载）。
 *
 * 用法（推荐固定 session 的启动脚本）：
 *   ./desktop/official/agent/pi/start.sh
 *
 * extension 直接连接桌面的 agent socket；模型通过 hub_get / hub_set 等工具读写统一 key，
 * 桌面推送的订阅状态变化和与放行值相关的自动策略描述会作为可见上下文送给模型。
 * 这是单 session 的 personal AI 式 adapter：固定 session 目录、禁止运行中新建/切换/分叉会话，
 * 订阅的 key 随 session 保存，断线重连或重启后自动恢复订阅。
 */

import * as path from "node:path";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { type AgentClient, connectAgentClient, readAgentEndpoint } from "../../src/agent_client";
import type {
    AgentEndpoint,
    AgentEvent,
    AgentEventsBatch,
    AgentMessageNotification,
    AgentStatusState,
} from "../../src/agent_protocol";
import { AutomationGate } from "./automation_gate";
import {
    FilterEngine,
    type FilterRule,
    type FilterTestInput,
    type FilterTrigger,
    type FilterWriteInput,
} from "./filter_engine";
import { HubSubscriptions } from "./subscriptions";

const RECONNECT_MS = 2000;
const TEMPORARY_LABEL = "[短期自动提醒]";
const STATE_ENTRY = "myde-pi-state";
const EVENT_FLUSH_URGENT_MS = 32;
const EVENT_FLUSH_IDLE_MS = 120;
const EVENT_FLUSH_BUSY_MS = 500;
const HIGH_FREQUENCY_KEY_PATTERNS = [/^time\.[^.]+\.second$/, /^media\.[^.]+\.set\..+\.currentTime$/];

function formatEventTime(at: number): string {
    const date = new Date(at);
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    const offsetMinutes = -date.getTimezoneOffset();
    const sign = offsetMinutes >= 0 ? "+" : "-";
    const absOffset = Math.abs(offsetMinutes);
    const timezone = `${sign}${pad(Math.floor(absOffset / 60))}:${pad(absOffset % 60)}`;
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${timezone}`;
}

function isHighFrequencyKey(key: string): boolean {
    return HIGH_FREQUENCY_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function formatBatch(events: AgentEvent[], batchIds: number[]): string {
    let hasHighFrequency = false;
    const lines = events.map((event) => {
        const time = `[${formatEventTime(event.at)}]`;
        if (event.kind === "state") {
            const high = isHighFrequencyKey(event.key);
            if (high) hasHighFrequency = true;
            const temporary = event.temporary ? TEMPORARY_LABEL : "";
            if (event.exists && event.value && typeof event.value === "object") {
                const value = event.value as Record<string, unknown>;
                const resolved =
                    typeof value.resolvedQuery === "string" && value.resolvedQuery !== value.query
                        ? ` resolvedQuery=${JSON.stringify(value.resolvedQuery)}`
                        : "";
                if (/^search\.[^.]+\.selection$/.test(event.key)) {
                    return `${time}[selection]${temporary} sub=${event.subscriptionId} key=${event.key} device=${JSON.stringify(value.device ?? "")} actor=${JSON.stringify(value.actor ?? "")} query=${JSON.stringify(value.query ?? "")}${resolved} selectedIndex=${String(value.selectedIndex ?? 0)} totalResults=${String(value.totalResults ?? 0)}${value.truncated ? " truncated=true" : ""} selected=${JSON.stringify(value.selected)} results=${JSON.stringify(value.results ?? [])}`;
                }
                if (/^search\.[^.]+\.results$/.test(event.key)) {
                    return `${time}[search-results]${temporary} sub=${event.subscriptionId} key=${event.key} actor=${JSON.stringify(value.actor ?? "")} query=${JSON.stringify(value.query ?? "")}${resolved} results=${JSON.stringify(value.results ?? [])}`;
                }
            }
            return `${time}[state]${temporary}${high ? "[高频]" : ""} sub=${event.subscriptionId} key=${event.key} exists=${event.exists} value=${JSON.stringify(event.value)}`;
        }
        return `${time}[automation] keys=${JSON.stringify(event.keys)} ${event.text}`;
    });
    const batchLabel =
        batchIds.length === 0
            ? ""
            : batchIds.length === 1
              ? ` #${batchIds[0]}`
              : ` #${batchIds[0]}..${batchIds[batchIds.length - 1]}`;
    const hint = hasHighFrequency
        ? "\n提示：本次包含高频事件（time.<dev>.second 每秒更新，media...currentTime 播放时约 10Hz 更新）。若当前任务不需要持续跟踪，优先调用 hub_unsubscribe(subscriptionId) 取消对应订阅；需要长期监控阈值或跨 key 条件时，改用 filter_write 创建过滤规则。"
        : "";
    return `myde 桌面事件批次${batchLabel}（行首为桌面本地时间；无因果关系保证，结合当前状态自行判断）：\n${lines.join("\n")}${hint}`;
}

function systemPrompt(deviceId: string): string {
    return `你正在连接 myde 官方桌面。桌面已经把本机和互联设备聚合为统一的 key 空间（当前本机 deviceId: ${deviceId || "未知"}）：
- 使用工具 hub_get(key) 读取当前状态；hub_get_and_subscribe(key) 读取并订阅变化；hub_unsubscribe(subscriptionId) 取消订阅。
- 使用工具 hub_set(key, value) 提交动作/操作。工具返回 accepted 只表示桌面收到了操作，不代表执行成功，也不保证最终状态与操作一致。同步调用失败（例如只读 key、参数或连接问题）会直接作为工具错误返回；动作回调内部的异步失败不会另行通知，效果以 state 事件和 hub_get 为准。
- 事件只会作为 user 触发的上下文消息到达，只有 state 和 automation：state 是合并后的当前状态变化（同一窗口内的中间状态已合并），automation 是自动策略运行过的文字描述并带它影响的 key。没有 operation/result 事件，也没有 opId；请结合上下文和当前状态判断变化原因。
- AI 调用 hub_set 后，桌面会为这次操作关联的状态 key 建立短时临时订阅（默认 3s 且次数有限），把期间的变化作为 state 事件送达并在行首标 [短期自动提醒]；若这个 key 已被 filter 规则 watch，原始 state 只进入规则，规则不 emit 就看不到，此时想了解结果只能用 hub_get 读取当前值。临时订阅不保证覆盖异步操作的全部后续变化，长期观察请用 hub_get_and_subscribe 或 filter_write。
- automation 不保证与某条 state 一一对应；adapter 只在相关值最近确实给你看过时，才把附近时间的 automation 一起送达。收到 automation 时仍应结合 state 和 hub_get 自行判断，不要假定它由你的某次操作触发。
- 搜索选择事件已经由 adapter 默认订阅并以上下文事件送达，无需你手动订阅；事件标为 [selection]，字段包含 device（产生选择的设备）、actor（调用方手写的任意字符串，不自动推断）、query/resolvedQuery、selected、results（首项到选择项，超长会截断但 selected 始终有）。用户每次选择搜索项和 AI 自己触发都会产生该事件。
- 搜索 API 的结果状态 search.<dev>.results 也已由 adapter 默认订阅：调用 search.<dev>.search 后结果会作为 [search-results] 上下文事件自动送达，不需要先手动订阅或轮询 hub_get；然后可用 search.<dev>.select 触发某一项。
- 每条事件行首带桌面本地时间戳 [YYYY-MM-DD HH:mm:ss.SSS±HH:MM]（含本地时区偏移）；state 事件带 sub=<subscriptionId>；临时自动订阅的 state 标 [短期自动提醒]，高频 key 标 [高频]。
- 高频 key：time.<dev>.second（每秒更新）、media.<dev>.set.<id>.currentTime（播放时约每 100ms 更新）、system.<dev>.cpu/memory/processes（本机监控默认约每秒采样，活跃进程项随之更新）。订阅前确认确有需要；如果事件频繁出现且当前任务不需要持续跟踪，直接调用 hub_unsubscribe(subscriptionId) 取消对应订阅，不要被高频事件拖入重复回合或反复回复。需要长期监控阈值或跨 key 条件（如电量降到某值且未充电、CPU 占用过高等）时，用 filter_* 工具创建过滤规则，由规则在 adapter 本地筛选后只把命中结果发给你，不要直接订阅每秒/每 1% 变化的 key 来自己判断。
- key 中设备段可以用 * 只读聚合访问整个网络，例如 notification.*.set、media.*.set；* 只能用于读取/订阅，不能用 hub_set 写。
- 只有需要回应/报告用户时才调用 reply 工具发送回复；直接输出的普通文本不会显示在桌面，必须通过 reply 工具回复。执行桌面操作通过 hub_set，不要假定操作会立刻在状态里体现。不需要为了查 key 去读 myde 源码或调用系统命令，下面的 key 规则已经足够。
- 必须优先使用 myde 工具（hub_get / hub_get_and_subscribe / hub_unsubscribe / hub_set）完成桌面状态读取和操作。只有这些工具确实无法完成、或缺少对应 key/能力时，才考虑底层系统能力；调用 bash/read/edit/write 等 pi 底层工具前，必须先调用 reply 工具向用户说明需要做什么、为什么 hub 工具做不到并询问是否允许，等待用户明确同意后再调用。不要直接调用 gdbus、shell 或读取系统文件。

统一 key 规则：
1. 共享集合按设备放在顶层：<entity>.<dev>.<set>（notification/media/app/tray/clipboard 的 set；brightness 的 displays；power 的 devices）。
   - hub_get("notification.<dev>.set") 返回该集合的 item id 列表；item id 是全局 <deviceId>/<encodeURIComponent(localId)>，包含斜杠是正常的。
   - 集合项数据 key 是 <entity>.<dev>.<set>.<itemId>，设备段会重复，例如 power.<dev>.devices.<dev>/%2Forg%2F...%2Fbattery_BAT0。
   - 先用 hub_get("power.*.devices")、hub_get("brightness.*.displays") 等取 id 列表，再用列表里的完整 id 拼 item key。
2. 单设备命名空间在实体后插入设备段：<entity>.<dev>.<field>，列表项 key 以列表返回的 item id 拼在列表 key 后（如 wifi.<dev>.accessPoints.<ssid>、display.<dev>.screens.<id>、volume.<dev>.outputs.<id>）。
3. 集合项的动作挂在 item key 后：<itemKey><动作后缀>，用 hub_set 传参数；动作参数语义见下方值语义。

值语义（都是桌面直接提供给 UI 的当前有效值，按字面语义使用，不要自行用其他数据改写或推翻；即使认为与底层系统状态不一致，也以 hub 返回值为准；缺少所需信息时说明限制并按规则询问用户是否允许调用底层）：
- time.<dev>.hour/minute/second（0-23/0-59/0-59）、year/month(1-12)/day/weekday(0=周日) 为本地时间，只读；其中 time.<dev>.second 每秒变化，属于高频 key。
- power.battery.<dev> 是主电池电量百分比 0-100；power.battery.present.<dev> 表示是否存在主电池；power.battery.charging.<dev> 表示是否正在充电（true=充电中，false=未充电，含已充满、未接电源等，与桌面电池弹窗的“充电中/未充电”一致）。
- power.profile.<dev> 是当前性能模式 id，值见 power.profiles.<dev>（如 power-saver / balanced / performance，对应静音/平衡/性能）；hub_set 该 key 为目标模式 id。power.profiles.<dev> 返回可用模式 item id 列表，项为 {name,label}。
- power.<dev>.devices 是设备 item id 列表；项为 {name, percentage(0-100), status(Charging/Discharging/Empty/Fully charged/Pending charge/Pending discharge/Unknown), type(Battery/Line Power/UPS 等), online(仅 Line Power：是否接通市电), path, primary(是否主电池), deviceId}；非电池设备 percentage 可能为 0、status 可能为 Unknown；该列表只读。
- wifi.<dev>.enabled 为 Wi-Fi 开关 bool，hub_set bool 切换；wifi.<dev>.accessPoints 为已保存/当前连接的网络 item id 列表，项为 {ssid, connected}，只读。
- connect.<dev>.enabled 为互联总开关 bool，hub_set 切换；connect.<dev>.id 是本机互联 id；connect.<dev>.devices 项为 {id, name, connected, remembered}，只读。
- blue.<dev>.power 为蓝牙开关 bool，hub_set 切换；blue.<dev>.devices 项为 {address, name, connected}，只读。
- notification.<dev>.set 项字段 title/content 文本、id 全局 id/sourceId、appName、appIcon/image 可直接显示的图片、actions 动作名列表、expireTimeout、replacesId、closed、reason（0 活动/1 超时/2 用户关闭/3 CloseNotification）、time(毫秒时间戳)；动作 .delete 传 true 删除（活动通知先按原因 2 关闭，历史项直接移出）。发送新通知用 hub_set("notification.<dev>.send", {title, content?, appName?, appIcon?, image?, expireTimeout?})：title 必填，appName 默认 "MyDE"，expireTimeout 毫秒（-1 用默认超时，0 不自动过期），appIcon/image 支持图标名、本地路径/URI、URL 或 data URL；新通知会出现在 notification.<dev>.set 并同步到互联设备。移除垃圾通知后可再用 .send 发整理后的新通知。
- media.<dev>.set 项字段 title、artist 字符串数组、cover 图片 URL/data URL、duration 时长秒；动作 .play 传 true 播放/false 暂停，.next/.previous 传 true，.currentTime 传跳转秒数；<itemKey>.currentTime 同时是当前播放进度状态（播放时约每 100ms 更新，属于高频 key）。
- app.<dev>.set 项字段 desktopFile/name/nameLocal/comment/commentLocal/icon/exec/env/actions 快捷动作列表；动作 .launch 传 true 启动应用本身，传字符串启动 actions 中对应 id 的动作；app.<dev>.refresh 传 true 重新扫描应用列表。
- tray.<dev>.set 项字段 icon/title/itemIsMenu；.menu 是只读菜单项数组（id/type/label/enabled/visible/shortcut/toggleType/toggleState/children）；动作 .active 传 true 触发点击，.menuClick 传菜单项数字 id 点击该菜单项。
- clipboard.<dev>.set 项字段 id/mimes/text/appid/seat/time/kind(clipboard 或 drag)/size/origin；动作 .copy 传 true 复制该项，.delete 传 true 删除该项；clipboard.<dev>.clear 传 clipboard/drag/all 清空对应历史。
- brightness.<dev>.displays 项为 {name, kind(backlight 或 ddc), writable}；item key + .brightness 是 0-100 亮度百分比（读值），动作 key 同样是 <itemKey>.brightness，传 0-100 数值设置亮度。
- display.<dev>.screens 项为 {id, index, name, modes:[{width,height,refreshRate}], primary} 元数据；当前分辨率在 <itemKey>.mode（{width,height}，同一 key hub.set 传 {width,height,refreshRate?} 设置模式），当前刷新率在 <itemKey>.refreshRate（同一 key hub.set 传 Hz 数值）。
- volume.<dev>.outputs/inputs/streams 项为 {id,name,description?,isDefault}（streams 另有 type、pid、applicationName、mediaClass 等）；音量状态和动作在同一 key：<itemKey>.volume 是 0-1 归一化值，<itemKey>.muted 是 bool，对同一 key hub.set 即设置。默认设备同样是 volume.<dev>.output.default.volume/muted、volume.<dev>.input.default.volume/muted，读写同一个 key。
- fingerprint.<dev>.devices 项为 {id,path,name,scanType,numEnrollStages,enrolledFingers,fingerPresent,fingerNeeded,claimed,default}；fingerprint.<dev>.verify 为当前验证会话 {state, match, done, hint, error?, active, owners, reason?, ...}，state 为 idle/starting/verifying/matched/failed/done/unavailable；动作 .verify.request/.verify.stop 传命名空间字符串（申请/释放验证租约，同名重复申请只续期），.refresh 传 true 重新枚举设备。
- desktop.<dev>.idleTime 是动作：传 {t, promptId} 注册任意空闲秒数触发（t 正秒数，promptId 非空字符串；同 promptId 覆盖阈值，t<=0 取消该注册，null 清空全部），注册持久保留，每次空闲达到阈值触发一次。desktop.<dev>.idle 是只读空闲订阅集合：值为 item id 列表（<dev>/<encodeURIComponent(promptId)>）；订阅项 key 为 desktop.<dev>.idle.<itemId>，值 {time, id}，非空闲 time 为 0，空闲达到阈值写入 time（空闲整秒数）和 id（promptId），有输入后归零。订阅任意时长空闲时先 hub_set("desktop.<dev>.idleTime", {t, promptId}) 再直接订阅对应订阅项 key 即可，无需按 id 过滤；无输入达到空闲自动锁屏时间仍会锁屏（状态见 desktop.<dev>.state.locked）。其他设备上的 idle 集合是只读副本。
- system.<dev>.* 是本机系统监控，不参与互联（只有本机 deviceId 有值）：system.<dev>.time 是快照时间毫秒，uptime 是秒，cpu 为 {usage, perCpu, load:[1m,5m,15m], breakdown}（首次采样 usage/perCpu/breakdown 可为 null），memory 为 {total, free, available, used, buffers, cached, swapTotal, swapFree, swapUsed}（字节），topology 为 {model, hybrid, performance, efficiency, lowPowerEfficiency, unknown, cores}（CPU 型号、P/E/LPE 核分类和物理核信息），均只读。system.<dev>.processes 是进程 item id 列表，item id 为 <pid>-<startTime>（startTime 区分 PID 复用）；进程项为 {pid, ppid, startTime, uid, name, state, cpu, cpuTime, memory, nice, threads}，cpu 为多线程累计百分比（可超过 100，首次可为 null），cpuTime 毫秒，memory 为 RSS 字节；进程退出后 item 和 detail 被删除。<processKey>.detail 是补充信息 {pid, cmdline, cgroup, affinity, exe?, pss?, io?}（初始 null）；动作 .inspect 传 true 读取详情写入 .detail；.kill/.killTree/.suspend/.resume 传 true（killTree 同时结束子进程）；.priority 传 -20..19 设置 nice；.affinity 传 CPU 编号数组设置亲和度（成功后自动刷新 .detail）；system.<dev>.refresh 传 true 立即刷新快照和拓扑。动作结果通过订阅进程项、列表和 .detail 观察。

搜索结果优先级规则：
- 搜索结果项由 provider（apps/windows/screens）+ deviceId + localId（快捷动作另带 variant）标识；本机和远端应用都会带自己的 deviceId，localId 是设备内稳定 id（例如应用用 desktopFile）。
- 优先级规则是互联共享集合：search.<dev>.priority 是规则 id 列表，规则项 key 为 search.<ownerDev>.priority.<ownerDev>/<encodedRuleId>，字段 {id, match:{provider?,device?,localId?,variant?}, boost, enabled, createdAt, updatedAt}。所有设备的规则都会同步到统一 key 空间。
- 在本机创建规则用 hub_set("search.<dev>.priority.create", {id?, match:{...}, boost, enabled?})；修改规则用规则项 key + ".update" 传 patch {match?, boost?, enabled?}；删除用规则项 key + ".delete" 传 true。修改远端规则会自动路由回属主设备；规则列表和动作都经互联共享。
- match 省略或 "*" 匹配任意；device 支持 "$local"（搜索时解析为当前设备）、"*" 或具体 deviceId；provider/localId/variant 支持精确值或 "*" 通配（如 localId: "org.mozilla.*"）。boost 为可正可负的加权分，最终结果分 = 原始匹配分 + 所有命中规则 boost 之和，可叠加多条规则。
- 例：优先当前设备的应用用 {device:"$local"}；无论在哪台设备都优先 devB 上的 QQ 用 {device:"devB", localId:"qq.desktop"}。
- 搜索别名同样是互联共享集合 search.<dev>.alias，项字段 {id, match, replace, enabled, createdAt, updatedAt}；创建用 search.<dev>.alias.create 传 {id?, match, replace, enabled?}，更新/删除规则项 .update/.delete。搜索前输入完全匹配 match 时替换为 replace 再搜索。
- 搜索提供器定义是共享集合 search.<dev>.provider，项字段 {id, name, description?, kind("builtin"|"custom"), enabled, order?, limit?, filter?, code?, createdAt, updatedAt}；内置 provider 有 apps/windows/screens。filter 可选，是正则字符串或 {pattern, flags?}（flags 支持 i/m/s/d/u，不支持 g/y），对最终搜索词（别名替换后）做 RegExp.test，不匹配就不触发该 provider（比如 filter:"^>" 只在输入以 > 开头时触发、filter:"@" 在包含 @ 时触发）；更新项时传 filter:null 或空字符串清除。项下动态结果 key：...provider.<id>.results 是结果 id 列表（<dev>/<sid>），...results.<dev>/<sid> 是结果 meta（label/subtitle/badge/score/localId/variant），...results.<dev>/<sid>.icon 是图标，...results.<dev>/<sid>.invoke 是触发动作，传目标设备 id（devid）或 true（结果所属设备），具体行为由 provider 内部处理。
- 你可以创建自定义搜索 provider：hub_set("search.<dev>.provider.create", {id?, name, description?, enabled?, order?, limit?, filter?, code})；修改项用 ...provider.<ownerDev>/<encodedProviderId>.update（可更新 code 等），删除用 .delete，内置项不能删除也不能改 code；远端修改会回到属主设备。code 支持 CommonJS（module.exports）或简单 ESM 导出（export function/const、export default { search, invoke }，不支持 import/re-export），必须导出 search(ctx)，可选导出 invoke(ctx)；每次调用在独立沙箱（无 require/window/process/fs/网络）中执行，宿主能力统一放在注入的 api 对象里（便于以后扩展如 api.copy）：search 可同步或 async，接收 {query, api}，api.exec(program, args?, options?) 等同 MSysApi.exec（参数数组、不经过 shell、支持 cwd/env/input/timeoutMs/maxOutputBytes，返回 {ok, code, signal, stdout, stderr, timedOut, aborted, ...}），返回结果数组；每项 {title, subtitle?, badge?, score?, localId?, variant?, icon?, ...自定义字段}，localId 省略时用 id 或下标，额外字段不同步，只在属主设备 invoke 时通过 result 原样返回。invoke 接收 {result, query, api}，可同步或 async，用于启动应用/复制文本/打开目录等具体行为，没有 invoke 时点击结果为只读；除 api.exec 外还提供 api.launchapp(app, options?)，默认复用内置 apps provider 的启动拉取流程：app 是属主设备上的 desktopFile，options 支持 {actionId?, args?, title?}；远端结果点击时先在发起设备准备启动占位并 markAutoPull、再在属主设备启动应用并自动拉取窗口到发起设备，本地触发直接启动，不需要传 devid。搜索总超时 1.5 秒、invoke 总超时 10 秒；创建/更新会立即编译校验，语法或导出错误会返回失败 result。创建后用 hub_set("search.<dev>.search", {content, actor?}) 或 provider 项 .search 测试结果；示例 code：module.exports = { async search({ query, api }) { const r = await api.exec("z", ["-l", query]); return r.stdout.trim().split("\\n").filter(Boolean).map((p, i) => ({ title: p, subtitle: "目录", badge: "目录", score: 700, localId: p, path: p })); }, async invoke({ result, api }) { await api.exec("xdg-open", [result.path]); } };。
- 搜索 API：hub_set("search.<dev>.search", {content, actor?}) 或直接传字符串，执行搜索（聚合本机和远端 provider 结果）并把本机结果摘要写到 search.<dev>.results（字段 {query, resolvedQuery?, actor, at, results}），结果会作为 [search-results] 自动送达；hub_set("search.<dev>.select", {index?/ref?/id?, actor?}) 触发上次 API 搜索中的某一项并产生 selection 事件，actor 是调用方任意字符串。AI 自己触发的 selection 事件也会默认送达，属于预期行为。

过滤规则（长期/复杂条件监控）：
- 需要长期监听阈值、边沿或跨 key 条件时，使用 filter_write 创建规则，不要用 hub_get_and_subscribe 直接盯频繁变化的 key。规则在 adapter 本地运行，原始 state 事件不会进入上下文；只有 handle 返回 emit 时才会作为 myde-filter 消息送达并触发回合。
- filter_write 参数：name、description?、watch（要监听的 hub key 列表，支持 hub 支持的 * 设备通配）、code、cooldownMs?（命中后最短触发间隔毫秒）、enabled?、resetState?。更新已有规则时传 id。
- code 是 CommonJS 模块，必须导出 { handle({ event, values, state, now }) { ... } }。handle 必须是同步纯计算，不能使用 require、异步 Promise、定时器、网络或文件系统。event 是本次发生的状态事件 { key, exists, value, at, initial? }；values 是 watch 中各 key 当前值快照（不存在或尚未订阅为 null）；state 是该规则上次保存的 JSON（初始 {}）；now 是事件时间戳毫秒。返回 { state?, emit?: { text, data? } }，state 必须 JSON 可序列化且不超过 64KB，emit.text 是简短说明。用 state 记录边沿/迟滞，避免同一条件反复触发。
- 首次订阅或重连会以 initial:true 用当前值调用 handle；不希望在创建规则时立即触发就忽略 initial 事件或先建立基线。
- filter_list / filter_get 查看规则、订阅、状态和错误；filter_test 用当前值或 events 数组 dry-run；filter_delete 删除不需要的规则。规则运行错误会自动停用并发出一条错误消息，修正后用 filter_write 更新（默认保留 state，resetState=true 重置）。
- 规则只看到 watch key 的 state 变化，不接收 automation，也不能在脚本里调用 hub 工具；需要其他 key 时加入 watch，需要执行动作时在收到触发后自己调用 hub_set。Adapter 会在规则命中后根据放行的值补充附近相关的 automation 上下文。
- 当规则 watch 某个 key 时，会拦截该 key 的原始 state（包括短期自动提醒）；被拦下后想确认当前结果只能用 hub_get，不要用 hub_get_and_subscribe 试图绕过过滤。

桌面是 key 的权威来源，不确定时先用 hub_get 读取（不存在返回 exists=false）；动作效果以 state 事件和 hub_get 为准，hub_set 同步失败会直接返回错误。
`;
}

export default function (pi: ExtensionAPI) {
    let client: AgentClient | undefined;
    let endpoint: AgentEndpoint | undefined;
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let agentBusy = false;
    let lastTrigger: "reply" | "report" = "reply";
    let sessionStarted = false;
    /** 模型要求订阅的 key；按 session 持久化，重连/重启后自动恢复 */
    const desiredKeys = new Set<string>();
    /** 暂存待发送事件：state 按 (subscriptionId,key) 只留最终值，其他事件按顺序保留 */
    let pendingEvents: AgentEvent[] = [];
    let pendingBatchIds: number[] = [];
    let pendingEventTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingFilterTriggers: FilterTrigger[] = [];
    let filterTriggerTimer: ReturnType<typeof setTimeout> | undefined;
    let filterEngine: FilterEngine | undefined;
    const subscriptions = new HubSubscriptions(() => client, {
        onInitial: (key, result, ruleIds) => {
            filterEngine?.handleInitial(key, result.exists, result.value, Date.now(), ruleIds);
        },
    });
    const automationGate = new AutomationGate({
        onRelease: (event) => {
            pendingEvents.push(event);
            schedulePendingFlush();
        },
    });

    function defaultSessionDir(): string {
        const configured = process.env.MYDE_PI_SESSION_DIR;
        if (configured) return configured;
        const stateHome = process.env.XDG_STATE_HOME || path.join(process.env.HOME || ".", ".local/state");
        return path.join(stateHome, "myde", "agent", "pi-session");
    }

    function initFilters(dir: string) {
        if (filterEngine) return;
        filterEngine = new FilterEngine({
            dir,
            onTrigger: (trigger) => queueFilterTrigger(trigger),
            onError: (rule, error) => handleFilterError(rule, error),
        });
        filterEngine.load();
    }

    function getFilterEngine(): FilterEngine {
        if (!filterEngine) initFilters(path.join(defaultSessionDir(), "filters"));
        return filterEngine as FilterEngine;
    }

    async function syncRuleWatches(): Promise<Array<{ key: string; error: string }>> {
        const engine = filterEngine;
        if (!engine) return [];
        const errors = await subscriptions.syncRuleWatches(engine.activeWatches());
        if (client) {
            for (const item of errors) {
                console.warn(`[myde-pi] 过滤规则订阅 ${item.key} 失败: ${item.error}`);
            }
        }
        return errors;
    }

    function clearPendingFilterTriggers() {
        if (filterTriggerTimer !== undefined) clearTimeout(filterTriggerTimer);
        filterTriggerTimer = undefined;
        pendingFilterTriggers = [];
    }

    function flushFilterTriggers() {
        if (pendingFilterTriggers.length === 0) return;
        const triggers = pendingFilterTriggers;
        pendingFilterTriggers = [];
        const lines = triggers.map((trigger) => {
            const time = `[${formatEventTime(trigger.at)}]`;
            const data = trigger.data !== undefined ? ` data=${JSON.stringify(trigger.data)}` : "";
            return `${time}[filter] rule=${trigger.ruleId} name=${JSON.stringify(trigger.ruleName)} text=${JSON.stringify(trigger.text)}${data} values=${JSON.stringify(trigger.values)}`;
        });
        lastTrigger = "report";
        notifyModel(
            `myde 过滤规则触发（无因果关系保证，结合当前状态和 hub_get 判断）：\n${lines.join("\n")}`,
            "myde-filter",
        );
    }

    function queueFilterTrigger(trigger: FilterTrigger) {
        const releasedKeys = Object.entries(trigger.values)
            .filter(([, value]) => value !== null && value !== undefined)
            .map(([key]) => key);
        automationGate.recordRelease(releasedKeys, trigger.at);
        pendingFilterTriggers.push(trigger);
        if (filterTriggerTimer !== undefined) return;
        filterTriggerTimer = setTimeout(() => {
            filterTriggerTimer = undefined;
            flushFilterTriggers();
        }, EVENT_FLUSH_URGENT_MS);
    }

    function handleFilterError(rule: FilterRule, error: string) {
        void syncRuleWatches();
        lastTrigger = "report";
        notifyModel(
            `myde 过滤规则失败并已自动停用：rule=${rule.id} name=${JSON.stringify(rule.name)} error=${JSON.stringify(error)}`,
            "myde-filter",
        );
    }

    function clearPendingEvents() {
        if (pendingEventTimer !== undefined) clearTimeout(pendingEventTimer);
        pendingEventTimer = undefined;
        pendingEvents = [];
        pendingBatchIds = [];
    }

    function mergePendingEvent(event: AgentEvent) {
        if (event.kind === "state") {
            const index = pendingEvents.findIndex(
                (existing) =>
                    existing.kind === "state" &&
                    existing.subscriptionId === event.subscriptionId &&
                    existing.key === event.key,
            );
            if (index >= 0) pendingEvents.splice(index, 1);
        }
        pendingEvents.push(event);
    }

    function flushPendingEvents() {
        if (pendingEvents.length === 0) return;
        const events = pendingEvents;
        const batchIds = pendingBatchIds;
        pendingEvents = [];
        pendingBatchIds = [];
        lastTrigger = "report";
        notifyModel(formatBatch(events, batchIds));
    }

    function schedulePendingFlush() {
        const urgent = pendingEvents.some((event) => event.kind !== "state");
        if (pendingEventTimer !== undefined) {
            if (!urgent) return;
            clearTimeout(pendingEventTimer);
            pendingEventTimer = setTimeout(() => {
                pendingEventTimer = undefined;
                flushPendingEvents();
            }, EVENT_FLUSH_URGENT_MS);
            return;
        }
        const delay = urgent ? EVENT_FLUSH_URGENT_MS : agentBusy ? EVENT_FLUSH_BUSY_MS : EVENT_FLUSH_IDLE_MS;
        pendingEventTimer = setTimeout(() => {
            pendingEventTimer = undefined;
            flushPendingEvents();
        }, delay);
    }

    function persistState() {
        try {
            pi.appendEntry(STATE_ENTRY, { keys: [...desiredKeys] });
        } catch (error) {
            console.warn("[myde-pi] 保存订阅状态失败:", error);
        }
    }

    async function resubscribeAll() {
        const active = client;
        if (!active || !sessionStarted) return;
        const deviceId = active.registration.desktop.deviceId || endpoint?.deviceId || "";
        subscriptions.setDefaultKeys(deviceId ? [`search.${deviceId}.selection`, `search.${deviceId}.results`] : []);
        subscriptions.setModelKeys(desiredKeys);
        await syncRuleWatches();
        if (client !== active) return;
    }

    function snapshot(): AgentClient | undefined {
        if (!client) {
            console.warn("[myde-pi] 未连接桌面 agent socket，请先启动 myde 官方桌面");
        }
        return client;
    }

    function notifyModel(text: string, customType = "myde-events") {
        if (!client) return;
        try {
            pi.sendMessage(
                {
                    customType,
                    content: text,
                    display: true,
                },
                {
                    triggerTurn: true,
                    deliverAs: agentBusy ? "steer" : "followUp",
                },
            );
        } catch (error) {
            console.warn("[myde-pi] 发送事件上下文失败:", error);
        }
    }

    function handleEvents(batch: AgentEventsBatch) {
        if (!batch.events.length) return;
        const modelEvents: AgentEvent[] = [];
        for (const event of batch.events) {
            if (event.kind === "state") {
                const routed = subscriptions.handleStateEvent(event);
                // 规则在模型事件聚合之前消费每个桌面 state 事件，避免忙时合并吞掉穿越阈值的变化
                filterEngine?.handleValue(routed.key, event.exists, event.value, event.at, false);
                const watched = filterEngine?.watchesKey(routed.key) ?? false;
                const deliver = !watched && (routed.known ? routed.model : true);
                if (!deliver) continue;
                modelEvents.push(event);
                automationGate.recordRelease([routed.key], event.at);
                continue;
            }
            automationGate.handleAutomation(event);
        }
        if (modelEvents.length === 0) return;
        pendingBatchIds.push(batch.batchId);
        for (const event of modelEvents) mergePendingEvent(event);
        schedulePendingFlush();
    }

    function handleInput(text: string) {
        lastTrigger = "reply";
        try {
            if (agentBusy) pi.sendUserMessage(text, { deliverAs: "steer" });
            else pi.sendUserMessage(text);
        } catch (error) {
            console.warn("[myde-pi] 转发用户输入失败:", error);
        }
    }

    function updateStatus(state: AgentStatusState) {
        client?.status(state);
    }

    async function connectOnce(): Promise<boolean> {
        if (closed || client) return Boolean(client);
        const ep = readAgentEndpoint();
        if (!ep) return false;
        try {
            const connected = await connectAgentClient({
                endpoint: ep,
                adapter: { name: "pi", version: "0.1.0" },
                workspace: process.cwd(),
            });
            if (closed) {
                connected.close();
                return false;
            }
            client = connected;
            endpoint = ep;
            connected.onInputUser((input) => handleInput(input.text));
            connected.onEventsBatch(handleEvents);
            connected.onClose(() => {
                if (client !== connected) return;
                client = undefined;
                agentBusy = false;
                clearPendingEvents();
                clearPendingFilterTriggers();
                automationGate.clear();
                subscriptions.disconnect();
                scheduleReconnect();
            });
            connected.status(agentBusy ? "busy" : "idle");
            void resubscribeAll();
            return true;
        } catch (error) {
            console.warn("[myde-pi] 连接桌面失败:", error instanceof Error ? error.message : String(error));
            return false;
        }
    }

    function scheduleReconnect() {
        if (closed || client || reconnectTimer !== undefined) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            void connectOnce().then((connected) => {
                if (!connected) scheduleReconnect();
            });
        }, RECONNECT_MS);
    }

    void connectOnce().then((connected) => {
        if (!connected) scheduleReconnect();
    });

    pi.on("before_agent_start", async (event) => {
        const deviceId = client?.registration.desktop.deviceId ?? endpoint?.deviceId ?? "";
        // 放进独立结构化 section：pi 按 section 做 diff 并追加 system 补丁，改提示词不会重写整段前缀
        event.systemPromptOptions.sections.myde = systemPrompt(deviceId);
    });

    pi.on("agent_start", () => {
        agentBusy = true;
        updateStatus("busy");
    });

    pi.on("agent_end", () => {
        agentBusy = false;
        updateStatus("idle");
    });

    pi.on("session_start", (_event, ctx) => {
        sessionStarted = true;
        initFilters(path.join(ctx.sessionManager.getSessionDir(), "filters"));
        const entries = ctx.sessionManager.getEntries() as Array<{
            type?: string;
            customType?: string;
            data?: unknown;
        }>;
        for (let i = entries.length - 1; i >= 0; i--) {
            const entry = entries[i];
            if (entry?.type !== "custom" || entry.customType !== STATE_ENTRY) continue;
            const keys = (entry.data as { keys?: unknown } | undefined)?.keys;
            if (Array.isArray(keys)) {
                desiredKeys.clear();
                for (const key of keys) {
                    if (typeof key === "string" && key) desiredKeys.add(key);
                }
            }
            break;
        }
        void resubscribeAll();
    });

    // 单 session：桌面 AI 的上下文只有一个线性会话；新建、切换、分叉、树导航都拒绝。
    // 上下文压缩仍允许，因为还是同一个 session。
    pi.on("session_before_switch", (_event, ctx) => {
        if (ctx.hasUI) ctx.ui.notify("myde 单会话模式不允许新建或切换会话", "warning");
        return { cancel: true };
    });

    pi.on("session_before_fork", (_event, ctx) => {
        if (ctx.hasUI) ctx.ui.notify("myde 单会话模式不允许分叉或克隆会话", "warning");
        return { cancel: true };
    });

    pi.on("session_before_tree", (_event, ctx) => {
        if (ctx.hasUI) ctx.ui.notify("myde 单会话模式不允许切换会话树", "warning");
        return { cancel: true };
    });

    pi.on("session_shutdown", () => {
        closed = true;
        sessionStarted = false;
        if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
        clearPendingEvents();
        clearPendingFilterTriggers();
        automationGate.dispose();
        subscriptions.dispose();
        filterEngine?.close();
        filterEngine = undefined;
        client?.close();
        client = undefined;
    });

    pi.registerTool({
        name: "reply",
        label: "MyDE Reply",
        description: "向桌面用户发送回复/报告。必须用此工具回复用户，直接输出的普通文本不会显示在桌面。",
        promptSnippet: "向桌面用户发送回复/报告",
        promptGuidelines: [
            "需要回应或报告用户时必须调用 reply 工具，直接输出文本不会显示在桌面。",
            "reply 只发送最终给用户看的内容；桌面不展示思考过程和工具步骤。",
        ],
        parameters: Type.Object({
            text: Type.String({ description: "发送给用户的完整 Markdown 回复/报告" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接桌面" }], details: { ok: false } };
            }
            try {
                const notification: AgentMessageNotification = {
                    id: `pi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    kind: lastTrigger,
                    text: params.text,
                    format: "markdown",
                    at: Date.now(),
                };
                active.message(notification);
                return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }], details: { ok: true } };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `reply 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "hub_get",
        label: "MyDE Hub Get",
        description: "读取 myde 桌面统一 key 空间的当前值。支持设备通配符聚合，例如 notification.*.set。",
        promptSnippet: "读取 myde 桌面状态 key 的当前值",
        promptGuidelines: ["使用 hub_get 读取 myde 桌面的状态；key 不存在时返回 exists=false。"],
        parameters: Type.Object({
            key: Type.String({ description: "myde 统一 key，例如 power.profile.<deviceId> 或 notification.*.set" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接 myde 桌面" }], details: { ok: false } };
            }
            try {
                const result = await active.hubGet(params.key);
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `hub_get 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "hub_get_and_subscribe",
        label: "MyDE Hub Subscribe",
        description: "读取 myde 桌面 key 当前值并订阅后续状态变化；变化会以事件上下文消息送达。",
        promptSnippet: "订阅 myde 桌面状态 key 的变化",
        promptGuidelines: [
            "需要短期接收某个状态的原始变化事件时使用 hub_get_and_subscribe；长期阈值/跨 key 条件监控使用 filter_write 创建过滤规则。",
            "订阅 key 支持 notification.*.set 这类跨设备聚合通配符。",
            "避免订阅 time.<dev>.second、media.<dev>.set.<id>.currentTime 等高频 key；若必须订阅且事件频繁出现，及时用 hub_unsubscribe 取消。",
        ],
        parameters: Type.Object({
            key: Type.String({ description: "要订阅的 myde 统一 key" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接 myde 桌面" }], details: { ok: false } };
            }
            try {
                const result = await subscriptions.subscribeModel(params.key);
                desiredKeys.add(params.key);
                persistState();
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `hub_get_and_subscribe 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "hub_unsubscribe",
        label: "MyDE Hub Unsubscribe",
        description: "取消一个 myde 状态订阅。",
        promptSnippet: "取消 myde 状态订阅",
        promptGuidelines: [
            "不再需要某个状态事件时，或高频事件持续触发且当前任务不需要时，使用 hub_unsubscribe 取消订阅；不再需要的长期规则用 filter_delete 删除。",
        ],
        parameters: Type.Object({
            subscriptionId: Type.String({ description: "hub_get_and_subscribe 返回的 subscriptionId" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接 myde 桌面" }], details: { ok: false } };
            }
            try {
                const key = await subscriptions.unsubscribeModel(params.subscriptionId);
                if (key) {
                    desiredKeys.delete(key);
                    persistState();
                }
                return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }], details: { ok: true } };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `hub_unsubscribe 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "hub_set",
        label: "MyDE Hub Set",
        description:
            "向 myde 桌面提交一个动作/意图。返回 accepted 只表示桌面收到操作，效果通过 state 事件和 hub_get 观察，不保证与操作一一对应。",
        promptSnippet: "提交 myde 桌面动作或意图",
        promptGuidelines: [
            "执行桌面动作（如打开应用、删除通知、播放控制、设置性能模式）使用 hub_set。",
            "hub_set 返回 accepted 不代表成功；同步错误会直接返回，异步失败不会另行通知。相关 state 可能以 [短期自动提醒] 到达，被 filter 拦截或超出短窗口时用 hub_get 查当前值。",
        ],
        parameters: Type.Object({
            key: Type.String({ description: "动作或意图 key，例如 notification.<dev>.set.<id>.delete" }),
            value: Type.Any({ description: "动作参数，例如 true、字符串、数字或对象" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接 myde 桌面" }], details: { ok: false } };
            }
            try {
                const result = await active.hubSet(params.key, params.value);
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `hub_set 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "filter_list",
        label: "MyDE Filter List",
        description: "列出在 adapter 本地运行的 myde 过滤规则及其状态摘要。",
        promptSnippet: "列出 myde 过滤规则",
        promptGuidelines: ["查看已创建的长期监控规则时使用 filter_list；需要代码和内部状态用 filter_get。"],
        parameters: Type.Object({}),
        async execute() {
            try {
                const rules = getFilterEngine().list();
                return { content: [{ type: "text", text: JSON.stringify({ rules }) }], details: { rules } };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `filter_list 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "filter_get",
        label: "MyDE Filter Get",
        description: "读取单条过滤规则的完整定义（包含 code）和脚本内部状态。",
        promptSnippet: "读取 myde 过滤规则详情",
        promptGuidelines: ["调试或修改过滤规则前，用 filter_get 查看当前 code 和 state。"],
        parameters: Type.Object({
            id: Type.String({ description: "规则 id，来自 filter_list 或 filter_write 返回值" }),
        }),
        async execute(_toolCallId, params) {
            try {
                const rule = getFilterEngine().get(params.id);
                if (!rule) {
                    return {
                        content: [{ type: "text", text: `filter_get 失败：过滤规则不存在: ${params.id}` }],
                        details: { ok: false },
                    };
                }
                return { content: [{ type: "text", text: JSON.stringify(rule) }], details: rule };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `filter_get 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "filter_write",
        label: "MyDE Filter Write",
        description:
            "创建或更新一条本地过滤规则。规则只监听 watch 中 key 的 state 变化，脚本同步返回 state 和可选 emit；只有 emit 会作为消息通知模型，原始 state 事件不进入上下文。",
        promptSnippet: "创建或更新 myde 过滤规则",
        promptGuidelines: [
            "长期监控阈值/跨 key 条件使用 filter_write，不要直接订阅频繁变化的 key。",
            "code 是 CommonJS 模块，导出 { handle({ event, values, state, now }) }，同步纯计算，返回 { state?, emit?: { text, data? } }。",
            "首次订阅/重连会以 initial:true 调用 handle；用 state 做边沿/迟滞，避免同一条件重复提醒。cooldownMs 是命中后的最短触发间隔。",
            "更新已有规则传 id；默认保留上次 state 和 lastFiredAt，resetState=true 才重置。",
        ],
        parameters: Type.Object({
            id: Type.Optional(Type.String({ description: "更新已有规则时传规则 id；不传则新建" })),
            name: Type.String({ description: "规则名称" }),
            description: Type.Optional(Type.String({ description: "规则用途说明" })),
            enabled: Type.Optional(Type.Boolean({ description: "是否启用，默认 true" })),
            watch: Type.Array(Type.String(), {
                description: "监听的 hub key 列表，支持 * 设备通配，例如 power.battery.<deviceId>",
            }),
            cooldownMs: Type.Optional(Type.Number({ description: "命中后的最短触发间隔毫秒，默认 0" })),
            code: Type.String({ description: "CommonJS 规则脚本，导出 { handle({ event, values, state, now }) }" }),
            resetState: Type.Optional(Type.Boolean({ description: "更新时重置脚本状态和上次触发时间" })),
        }),
        async execute(_toolCallId, params) {
            const engine = getFilterEngine();
            try {
                const input: FilterWriteInput = {
                    name: params.name,
                    watch: params.watch,
                    code: params.code,
                    ...(params.id !== undefined ? { id: params.id } : {}),
                    ...(params.description !== undefined ? { description: params.description } : {}),
                    ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
                    ...(params.cooldownMs !== undefined ? { cooldownMs: params.cooldownMs } : {}),
                    ...(params.resetState !== undefined ? { resetState: params.resetState } : {}),
                };
                const rule = engine.writeRule(input);
                const subscriptionErrors = await syncRuleWatches();
                const result = {
                    ok: true,
                    rule: {
                        id: rule.id,
                        name: rule.name,
                        enabled: rule.enabled,
                        watch: rule.watch,
                        cooldownMs: rule.cooldownMs,
                    },
                    subscriptionErrors,
                };
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `filter_write 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "filter_delete",
        label: "MyDE Filter Delete",
        description: "删除一条过滤规则并释放它独占的桌面订阅。",
        promptSnippet: "删除 myde 过滤规则",
        promptGuidelines: ["不再需要的长期监控规则及时用 filter_delete 删除。"],
        parameters: Type.Object({
            id: Type.String({ description: "要删除的规则 id" }),
        }),
        async execute(_toolCallId, params) {
            const engine = getFilterEngine();
            try {
                if (!engine.deleteRule(params.id)) {
                    return {
                        content: [{ type: "text", text: `filter_delete 失败：过滤规则不存在: ${params.id}` }],
                        details: { ok: false },
                    };
                }
                const subscriptionErrors = await syncRuleWatches();
                const result = { ok: true, id: params.id, subscriptionErrors };
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `filter_delete 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "filter_test",
        label: "MyDE Filter Test",
        description: "用当前已订阅值或提供的事件序列 dry-run 一段过滤规则脚本，不保存规则、不改变状态、不触发消息。",
        promptSnippet: "试运行 myde 过滤规则",
        promptGuidelines: [
            "写完或修改规则后可用 filter_test 验证脚本逻辑和 emit 结果；不提供 events 时用 watch key 的当前值发 initial 事件。",
        ],
        parameters: Type.Object({
            watch: Type.Array(Type.String(), { description: "模拟监听的 hub key 列表" }),
            code: Type.String({ description: "要测试的 CommonJS 规则脚本" }),
            state: Type.Optional(Type.Any({ description: "初始规则状态，默认 {}" })),
            events: Type.Optional(
                Type.Array(
                    Type.Object({
                        key: Type.String({ description: "事件对应的 watch key" }),
                        exists: Type.Optional(
                            Type.Boolean({ description: "value 是否存在，默认 value 非 undefined 时 true" }),
                        ),
                        value: Type.Optional(Type.Any({ description: "事件值" })),
                        initial: Type.Optional(Type.Boolean({ description: "是否为订阅初始事件" })),
                        at: Type.Optional(Type.Number({ description: "事件时间戳毫秒，默认当前时间" })),
                    }),
                ),
            ),
        }),
        async execute(_toolCallId, params) {
            try {
                const input: FilterTestInput = {
                    watch: params.watch,
                    code: params.code,
                    ...(params.state !== undefined ? { state: params.state } : {}),
                    ...(params.events !== undefined ? { events: params.events } : {}),
                };
                const result = getFilterEngine().testRule(input);
                const details = { ok: true, ...result };
                return { content: [{ type: "text", text: JSON.stringify(details) }], details };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `filter_test 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });
}
