import { defineConfig } from "vitest/config";

// 测试文件默认串行：dma-buf GPU 内存、逐帧流畅度这类用例会被其他 Electron 实例
// 干扰。`pnpm test` 用 MYDE_TEST_BUILD_ONCE 让 globalSetup 只构建一次 out/，
// 各 runner 直接 --skipBuild 启动，省掉每个文件重复构建。
// 纯桌面 mock 用例用 `vitest.desktop-mock.config.ts` 单独并行（默认 2 个 worker，见 test:desktop:mock）。
const buildOnce = process.env.MYDE_TEST_BUILD_ONCE === "1";

export default defineConfig({
    test: {
        fileParallelism: false,
        // 起 Electron runner 的 beforeAll 在并行/高负载下启动可能远超 10s 默认值；
        // hook 超时给足，真正卡死由各用例自己的 timeout 兜
        hookTimeout: 120000,
        globalSetup: buildOnce ? ["./src/test_runner/global_setup.ts"] : [],
    },
});
