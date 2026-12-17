import { defineConfig } from "vitest/config";
import { desktopMockParallelTests } from "./vitest.desktop-tests";

const buildOnce = process.env.MYDE_TEST_BUILD_ONCE === "1";
const requestedWorkers = Number(process.env.MYDE_TEST_WORKERS ?? 2);
const maxWorkers = Number.isFinite(requestedWorkers) ? Math.min(4, Math.max(1, Math.trunc(requestedWorkers))) : 2;

export default defineConfig({
    test: {
        include: desktopMockParallelTests,
        fileParallelism: true,
        maxWorkers,
        hookTimeout: 120000,
        globalSetup: buildOnce ? ["./src/test_runner/global_setup.ts"] : [],
    },
});
