/**
 * 可在并行 mock 桌面组里跑的测试：纯 `:desktop-mock` 页面 + 虚拟时钟，
 * 不包含真实渲染/截图、远端 loopback 或真实桌面/系统集成用例。
 */
export const desktopMockParallelTests = [
    "desktop/official/test/window/cursor.test.ts",
    "desktop/official/test/window/focus.test.ts",
    "desktop/official/test/window/fullscreen_animation.test.ts",
    "desktop/official/test/window/geometry.test.ts",
    "desktop/official/test/window/gesture.test.ts",
    "desktop/official/test/window/interrupt.test.ts",
    "desktop/official/test/window/launch.test.ts",
    "desktop/official/test/window/launcher.test.ts",
    "desktop/official/test/window/lock.test.ts",
    "desktop/official/test/window/overlay_focus.test.ts",
    "desktop/official/test/window/overview.test.ts",
    "desktop/official/test/window/pin.test.ts",
    "desktop/official/test/window/pointer.test.ts",
    "desktop/official/test/window/screens.test.ts",
    "desktop/official/test/window/settings.test.ts",
    "desktop/official/test/window/toolbar.test.ts",
    "desktop/official/test/color_ui.test.ts",
    "desktop/official/test/registry/registry_lists.test.ts",
    "desktop/official/test/mock_apps.test.ts",
    "desktop/official/test/file_share_dialog.test.ts",
];
