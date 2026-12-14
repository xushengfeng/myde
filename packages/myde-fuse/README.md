# myde-fuse

通用 FUSE 虚拟文件系统宿主，供 myde 桌面在 Linux 上把 JS 回调挂载成普通目录。

- 基于 [`fuse3`](https://crates.io/crates/fuse3) 自己实现 FUSE 协议，不依赖 libfuse 运行库；
- 通过 `fusermount3` 无特权挂载，只需要 `/dev/fuse` 和 `fusermount3`；
- Node-API（neon）原生模块，同一份 prebuild 可用于 Node 和 Electron。

## 用法

```ts
import { FuseMode, checkEnvironment, mount } from "myde-fuse";

const hello = Buffer.from("hello world\n");

const volume = await mount("/tmp/demo", {
    async getattr(ctx, path) {
        if (path === "/") return { mode: FuseMode.Directory | 0o755, nlink: 2 };
        if (path === "/hello.txt") return { mode: FuseMode.File | 0o644, size: hello.length };
        return null; // ENOENT
    },
    async readdir(ctx, path) {
        return path === "/" ? ["hello.txt"] : [];
    },
    async read(ctx, path, fh, offset, size) {
        if (path !== "/hello.txt") throw new Error("ENOENT");
        return hello.subarray(offset, offset + size);
    },
});

console.log(volume.mountpoint);
await volume.unmount();
```

`mountpoint` 必须已存在且为空。`checkEnvironment()` 返回 `{ available, reason?, fusermount3? }`。

## 回调约定

- `getattr` 必需；不存在返回 `null`（映射为 `ENOENT`）。
- `mode` 是完整 POSIX mode；省略类型位时按普通文件处理。属主、时间、块数等可省略。
- `readdir` 返回名称数组或 `{ name, kind?, stat? }[]`。名称数组会对每项调用 `getattr` 获取类型；提供 `kind`/`stat` 可跳过。
- `open`/`opendir` 不实现时按无状态 IO 处理；`O_TRUNC`、`O_APPEND` 等语义由文件系统在 `open` 中处理。
- 未实现的写操作返回 `ENOSYS`；`create` 不实现时内核回退到 `mknod` + `open`。
- 错误用 `FuseError`（`errno`）或带 Node `code` 的错误抛出；其他错误映射为 `EIO`。
- 回调在 FUSE 请求上下文执行，不能同步访问同一个挂载点（会阻塞事件循环导致死锁），必须使用异步 API。
- 默认进程异常退出会留下不可访问的挂载；传 `autoUnmount: true` 可让 `fusermount3` 自动卸载（代价是挂载点可能突然变空）。在 Electron 渲染进程里 `autoUnmount` 可能让挂载调用卡住，桌面侧改用系统 API 的 `reclaim` 在下次启动时清理。

## 构建

```sh
pnpm build:native   # cargo build --release + 复制到 prebuilds/
pnpm build:ts
pnpm test           # 需要 /dev/fuse 和 fusermount3
```
