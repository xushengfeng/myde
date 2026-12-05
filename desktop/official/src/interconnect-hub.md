# 互联与 hub 的职责整理

目标是把互联同步接回桌面状态总线，恢复：

```text
raw（本地观测）
  ↓
hub（策略、互联、合并）
  ↓
user（UI 统一读取）
```

互联不再直接往 `raw` 写远端条目，本地 publisher 也不需要保留远端 id。

## 1. 角色划分

### raw

- 只放本地 adapter 的观测值。
- 只由本地 publisher 写。
- 不包含远端条目，不包含 `remote:` 前缀。
- 列表就是本地列表，publisher 不需要 `mergeRemoteIds`。

### hub

- 读取 `raw` 的本地变化，做 diff，向其他设备广播。
- 接收远端消息，应用到 `user`。
- 维护每个同步 collection 的本地 shadow、远端条目和版本信息。
- 不直接给 UI 提供数据；UI 读 `user`。

### user

- UI 统一读取的展示层。
- 包含本地镜像和远端合并结果。
- 同步 collection 的列表项是本地 + 远端合并后的列表。
- 动作回调仍按现有方式通过 set callback / bridge action 路由，不与展示数据混用。

## 2. Hub scope

```ts
const interconnect = hub.scope("interconnect", {
    reads: [
        /^raw\.(notification\.list|media\.list|clipboard\.list|brightness\.displays|power\.devices)/,
    ],
    writes: ["user.*"],
});
```

职责：

- 监听本地 raw 的 collection 事件。
- 每个 collection 维护 `shadow`，计算 add/update/remove。
- 通过 AppClient 广播。
- 收到远端 collection 事件后写 `user`。
- 首次 peer 就绪时发送 collection snapshot。

注意：

- 只监听共享 collection，不监听 `time.second` 之类高频键。
- scope 写 `user` 时不触发自己，避免回环。
- 远端写入必须带 `remote:<deviceId>/<uid>` id。

本地 UI 仍需要的非同步键由 `hub.scope("ui.mirror")` 从 `raw` 镜像到 `user`：时间、托盘、电源电量/性能模式、Wi-Fi、互联设备、蓝牙、音量默认值。它不处理五个同步 collection，避免覆盖远端条目。

## 3. Collection adapter

每个同步列表的差异集中在 adapter，不再散落在桥里：

```ts
interface CollectionAdapter {
    key: SharedListKey;
    /** 本地 list 项 → uid */
    uidOf(entry: string): string;
    /** uid → 本地 list 项 */
    entryOf(uid: string): string;
    /** uid → 本地 item key */
    itemKey(uid: string): string;
    /** item key → 本地 uid；不是本 collection item 时返回 undefined */
    matchItem(key: string): string | undefined;
    /** 需要随 item 一起同步的伴随键 */
    companions?: {
        key(uid: string): string;
        field: string;
        delay: number;
    }[];
    /** 排序/时间字段 */
    order(value: unknown): number | undefined;
}
```

当前各 collection 的约定：

| collection | list 项 | item key | 备注 |
| --- | --- | --- | --- |
| `notification.list` | 裸 id | `notification.list.<id>` | hints 需要 JSON-safe |
| `media.list` | serverName | `media.list.<uid>` | 伴随 `play`、`currentTime` |
| `clipboard.list` | 裸 id | `clipboard.list.<id>` | bytes 走 stream |
| `brightness.displays` | display id | `brightness.displays.<id>` | 伴随 `brightness` |
| `power.devices` | 完整 item key | 同 list 项 | 读-only |

power 的完整 key 约定保留，但由 adapter 统一处理，桥不再判断具体列表。

## 4. 本地 → hub → user

本地 publisher 只写 `raw`：

```ts
rawRegistry.setData("power.devices", localIds);
```

hub scope 收到 raw 事件后：

1. 用 adapter 把 list 项转成 uid。
2. 和 shadow 比较，得到 add / remove / update。
3. 广播。
4. 把本地变化合并进 `user`。

合并规则：

- 本地 item：复制到 `user` 的本地 key。
- 本地 list：`user` 列表 = 本地列表 + 当前 `user` 里的远端项。
- 不覆盖 `user` 中的 `remote:` 项。

这样本地 publisher 永远不需要知道远端。

## 5. 远端 → hub → user

收到远端 `add`：

- 在 `user` 写 `remote:` item。
- 在 `user` list 中追加 remote entry（power 为完整 key）。
- 注册动作路由。

收到 `update`：

- 更新 `user` item 和 companion。
- 不改变 list 成员。

收到 `remove`：

- 从 `user` list 移除 remote entry。
- 删除 `user` item 和 companion。
- 删除动作路由。

首次同步：

- 每个 collection 发 snapshot。
- snapshot 逐项 `add`，不写整表。
- 接收方可以按 `version/ts` 忽略过期项。

## 6. 动作

动作和展示分离：

- 本地条目动作：调用本机 raw 的 set callback 或对应 API。
- 远端条目动作：桥发送 `action` 到 owner。
- UI 不应在绑定创建时捕获最终回调；需要时在点击时解析。
- 动作目标按 item owner 决定，不广播。

## 7. UI 迁移

所有 UI 展示读 `user`，不再读 `raw`。

同步 collection：

- 媒体面板：`user.media.list`、`user.media.list.<id>.play/currentTime`
- 亮度：`user.brightness.displays`、companion
- 电源设备：`user.power.devices`
- 通知：`user.notification.list`
- 剪贴板：`user.clipboard.list`

本地非同步键由 `ui.mirror` 镜像：

- 时间：`user.time.*`
- 托盘：`user.tray.list`
- 电源电量与性能模式：`user.power.battery*`、`user.power.profile*`
- Wi-Fi：`user.wifi.enabled`、`user.wifi.accessPoints`
- 互联设备：`user.connect.id/enabled/devices`
- 蓝牙：`user.blue.power/devices`
- 音量默认设备：`user.volume.*.default.*`

电源性能模式仍用同一个 `user.power.profile`：

- `ui.mirror` 写的是展示值，来源为 `ui.mirror`；
- 用户操作也写这个键，来源为 `user`；
- 合盖策略忽略 `origin === UI_MIRROR_SCOPE` 的事件，只把用户来源当作手动修改。

剪贴板面板直接使用本地 `clipboard` 站，不读 registry。

UI 列表过滤使用同步 `peek`，不要 `await get`，避免一个缺失 item 卡住整个列表更新。

## 8. 不变量

- `raw` 里没有 `remote:` 条目，本地 publisher 不合并远端 id。
- 远端条目只写 `user`，不反写 `raw`。
- list 的 id 规则只由 adapter 决定，桥不按具体列表写特判。
- 本地动作回调注册在 `user` 上；远端动作回调也在 `user` 上，按 item owner 路由。
- 动作回调在读取绑定之前注册；UI 不需要在点击时重新解析回调。
- 列表移除由 list 事件驱动，item 删除单独触发的移除也会被桥收敛。

## 9. 实现位置

- `interconnect.ts`：`CollectionAdapter`、五个 collection 的 adapter、`InterconnectBridge`。
- `main.ts`：
  - 创建 `createInterconnectBridge`，内部建立 `hub.scope("interconnect")`；
  - 建立 `ui.mirror`，把 UI 仍需要的本地 raw 键镜像到 user；
  - 本地 publisher 只写 `raw`；
  - 所有 UI 展示读 `user`；
  - 本地动作回调注册在 `user`。
- `tool_pool.ts`：电源弹窗从传入的 `user` 读取电量和性能模式，设备列表同样读 `user`。
- `test/interconnect.test.ts`：验证 raw → hub → user、远端 add/update/remove、动作和 stream。

## 10. 测试

hub / collection：

- 本地 add/update/remove diff 正确。
- 远端 add/update/remove 写入 user。
- 本地 publisher 写 raw 不会冲掉 user 远端项。
- power 完整 key 和裸 uid 都由 adapter 正确处理。
- 重连后 snapshot 恢复。

功能：

- 媒体：本地/远端播放、暂停、下一首、进度。
- 亮度：初始值、变化、远端控制。
- 电源：本地和远端电池/耳机等设备显示与移除。
- 通知：BigInt hints、关闭、删除。
- 剪贴板：metadata、bytes、删除、防回环。

## 11. 风险

- `ui.mirror` 只镜像 UI 需要的本地键，不要把全部 raw 复制进 user。
- `ui.mirror` 不处理五个同步 collection，否则会覆盖互联合并后的远端条目。
- 依赖 `event.origin` 判断是否为展示镜像时，必须使用共享的 `UI_MIRROR_SCOPE`，不要散落字符串。
- hub scope 只监听共享 collection，避免高频 raw 事件进入事务。
- 远端 id 和本地 id 必须始终由 adapter 统一，不在 UI 或 publisher 里判断。
