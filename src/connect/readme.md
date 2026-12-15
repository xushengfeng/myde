# 远程连接协议

利用`myde-remote-connect`库实现配对和端到端加密通信。这个文件夹旨在创建定义相关通信协议和方便使用的api

下面文本都是utf-8

头包为`[32包长][文本协议]`

文本协议首行规定后续协议使用的相关解析方式，默认为`myde-protocol-0.0.1`

## myde-protocol-0.0.1 定义如下：

下面表示长度的都是32位，内容都是小段序

`[总包长][json长][json文本][二进制长][二进制][第二个二进制长][二进制]`

二进制是为了补充json不足而有的，个数可选，看各个方法约定

不区分主从

现在在代码中添加从a节点到b节点的发送，在json中`_`记录相关数据。后面还有用一对多、多对一等方法，应用层添加回调等

其他详细协议开发中

## 持久化

`Connect` 通过 `ConnectStorage` 保存本机 id、连接配置和配对凭据：

```ts
interface ConnectStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}
```

- 桌面环境直接把 `localStorage` 作为 `storage` 传入。
- node 测试可使用 `FileConnectStorage(path)`，内容为明文 JSON key-value，仅用于测试或受信任环境。
- 不传 `storage` 时使用进程内实现，重启后不保留。

本机 id 由 `Connect` 内部管理：存储中没有时自动生成 8 位小写字母数字（`[a-z0-9]`）并保存，可通过 `getId()` 读取，`refreshId()` 重新生成。刷新 id 要求当前没有活动连接。

断开单个设备时保留同一条 `SConnect` 和信令连接，重连复用同一个 Peer ID，不会重新申请 ID。信令服务器返回 `unavailable-id` 时，`SConnect.init()` 会给出 `ID_TAKEN` 错误和可操作提示；通常是另一个实例还占用同一个配对连接，关闭旧实例后重试，或在互联设置里移除该设备并重新配对。

每条连接的被动端（用 `config.from` 作为 Peer ID 注册）由 `Connect` 统一管理：

- 同一个 `targetId` 的注册单飞，`init()`、`connect()` 和后台重试共用同一个进行中的注册任务，不会为同一条连接并发注册两个 Peer ID；
- 注册失败时立即销毁这次创建的 `SConnect`/适配器。PeerJS 适配器在 `init` 失败后会自己继续重试注册，不销毁会让一个没人持有的通道长期占住 ID；
- 注册失败后按指数退避重试（`new Connect({ retry: { baseDelayMs, maxDelayMs } })`，默认 1s 起、上限 30s），关闭互联或忘记设备时取消；
- 启动时只建立被动注册，不主动拨号；自动连接（`setAutoConnect`）才拨号，并在注册/拨号失败或连接断开后继续退避重试。

互联开启期间，PeerJS 适配器每 15 秒检查一次注册状态；信令连接被服务器断开或网络中断后自动重连，保持 Peer ID 注册和对端可连接。重连失败按指数退避继续重试。

网络切换、离线恢复和 VPN/漫游变化由 `SConnect`/PeerJS 适配器处理：适配器监听 `online`/`offline`，必要时重建 Peer 并重新注册。网络变化发生在握手/配对期间时，SConnect 会中止该次握手并断开，桌面只负责后续连接；不会在旧网络上继续未完成的安全握手。

## 心跳与断线检测

PeerJS/WebRTC 自己的断线检测依赖 ICE/DTLS 超时，通常要等几十秒。连接建立后，`Connect` 会在加密通道上额外做一层应用层心跳：

- 空闲 2 秒发一次 `connect.heartbeat`，对端回 `connect.heartbeatAck`；
- 收到对该连接的任何入站数据都算存活，持续有流量时不额外发心跳；
- 连续 8 秒没有任何入站数据就调用 `disconnect()`，复用正常的断开清理：保留 SConnect 和 Peer ID，之后可以再 `connect()` 重连；
- 心跳只走直连，不参与 `connect.globalMap` 的多跳转发。

测试或特殊环境可以通过 `new Connect({ heartbeat: { intervalMs, timeoutMs } })` 缩短间隔。

## 临时连接与记忆

`startPairing({ remember })`、`startPairing().connect(remoteId, { remember })` 和 `connect2({ targetId, remember })` 都可以选择是否持久化：

- `remember: true`（默认）：连接配置和配对凭据写入存储，重启后可免 PIN 重连。
- `remember: false`：只在当前进程内有效，重启后消失。

已有连接可通过 `setRemember(targetId, remember)` 调整。

## 桌面侧接口

`Connect` 提供类似 NetworkManager 的查询和操作：

```ts
const connect = myde.MConnect();
await connect.init();

const id = connect.getId();
const saved = connect.getSavedConnections();
const active = connect.getActiveConnections();
const all = connect.getConnections();
const map = connect.getGlobalMap();

// 整体互联开关：关闭时销毁所有 Peer/信令/配对临时通道，等同关闭网络运行时
await connect.setEnabled(false);
await connect.setEnabled(true);

// 单个设备
await connect.connect("peer-device-id");
// 自动维持连接：注册/拨号失败或断开后按退避重试，直到成功、手动 disconnect 或关闭互联。
// 桌面自动连接使用它；只有一侧负责拨号，见下方说明
connect.setAutoConnect("peer-device-id", true);
connect.setAutoConnect("peer-device-id", false);
// 只断数据，保留 PeerJS 注册，便于快速重连/被对方连入；同时停止自动重连
await connect.disconnect("peer-device-id");
// 彻底释放 PeerJS/信令；配置和凭据保留，下次 connect 重新注册
connect.release("peer-device-id");
// 忘记设备：先 release 再删除配置和凭据
connect.removeConnection("peer-device-id");

const pairing = await connect.startPairing();
// pairing.pin 展示给对端；这里输入对端展示的 PIN
const result = await pairing.connect("peer-device-id", { remember: true });
result.inputOtherPin(remotePin);
await result.waitForPair();
// 取消配对/关闭配对界面时释放临时 Peer；已配对的连接不受影响
pairing.cancel();

// 往返延迟：连续 ping 已建立的加密连接，返回每次采样和 min/avg/max/jitter
const latency = await connect.testLatency("peer-device-id", { samples: 5 });
console.log(latency.avg, latency.jitter);

// 网速：实际收发字节，默认每个方向 2 MiB，返回上下行 Mbps 和耗时
const speed = await connect.testSpeed("peer-device-id");
console.log(speed.download, speed.upload);

// 详细连接：两端环境、P2P/TURN、ICE 候选、RTT、上下行字节和数据通道统计
const details = await connect.getConnectionDetails("peer-device-id");
console.log(details.local.environment, details.remote?.environment);
console.log(details.local.transport?.mode); // p2p | relay | unknown

// 只取本机 WebRTC 统计，不请求远端；适合性能面板频繁刷新
const stats = await connect.getTransportStats("peer-device-id");
```

事件通过 `EventEmitter` 提供：`connection-added`、`connection-removed`、`connection-changed`、`connected`、`disconnected`、`id-changed`、`error`。

桌面侧使用 `Connect` 而不是内部的 `SConnect`：`SConnect` 只代表一条连接的安全通道。整体开关用 `connect.setEnabled()`；单设备 `disconnect()` 只断数据，`release()` 才释放 PeerJS 注册。

自动连接只由一侧拨号：官方桌面在启动时比较本机设备 id 和 `targetId`，较小的一侧调用 `setAutoConnect`，另一侧只保持注册等待入站。PeerJS 适配器同一时刻只保留一条数据连接，两端同时拨号会互相把对方的连接当成重复连接关掉；一侧拨号、另一侧被动接受可以避免这种冲突。

## 应用层

connect 之上的应用层封装在 `app/`：协议版本统一、send/request、可靠流、文件和视频接口。见 [`app/readme.md`](app/readme.md)。
