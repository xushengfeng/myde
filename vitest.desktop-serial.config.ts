import { configDefaults, defineConfig } from "vitest/config";
import { desktopMockParallelTests } from "./vitest.desktop-tests";

const buildOnce = process.env.MYDE_TEST_BUILD_ONCE === "1";

export default defineConfig({
    test: {
        include: [
            "desktop/official/test/**/*.test.ts",
            "src/test_runner/desktop_runner.test.ts",
            "src/test_runner/smoothness.test.ts",
        ],
        exclude: [...configDefaults.exclude, ...desktopMockParallelTests],
        fileParallelism: false,
        hookTimeout: 120000,
        globalSetup: buildOnce ? ["./src/test_runner/global_setup.ts"] : [],
    },
});
