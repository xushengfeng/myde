import type { ProtocolModule } from "../module";
import { waylandCoreModule } from "./core/wayland";
import { backgroundEffectModule } from "./ext/background_effect";
import { cursorShapeModule } from "./ext/cursor_shape";
import { dmabufModule } from "./ext/dmabuf";
import { fractionalScaleModule } from "./ext/fractional_scale";
import { idleInhibitModule } from "./ext/idle_inhibit";
import { pointerGesturesModule } from "./ext/pointer_gestures";
import { presentationModule } from "./ext/presentation";
import { textInputV1Module } from "./ext/text_input_v1";
import { textInputV3Module } from "./ext/text_input_v3";
import { viewporterModule } from "./ext/viewporter";
import { xdgDecorationModule } from "./ext/xdg_decoration";
import { xdgDialogModule } from "./ext/xdg_dialog";
import { xdgForeignModule } from "./ext/xdg_foreign";
import { xdgOutputModule } from "./ext/xdg_output";
import { xdgShellModule } from "./ext/xdg_shell";

/**
 * 全部协议模块清单（运行期聚合）。
 *
 * 新增协议：实现一个 `defineModule(...)`，在这里加一行即可。
 * 装配时会校验同一 `接口.请求` 被两个模块声明——现在 `Map.set` 会静默覆盖。
 */
export const protocolModules: readonly ProtocolModule[] = [
    // 输出变化钩子按本数组顺序执行：xdg-output 要在 core 的 onOutput（发 wl_output.done）之前
    // 发逻辑尺寸，客户端才会把两者当成同一次原子更新。
    xdgOutputModule,
    waylandCoreModule,
    backgroundEffectModule,
    viewporterModule,
    fractionalScaleModule,
    cursorShapeModule,
    dmabufModule,
    presentationModule,
    xdgShellModule,
    xdgDecorationModule,
    xdgDialogModule,
    xdgForeignModule,
    textInputV1Module,
    textInputV3Module,
    pointerGesturesModule,
    idleInhibitModule,
];

/** 启动时校验请求键与命令键冲突，重复即抛 */
export function assertModuleConflicts(): void {
    const seen = new Map<string, string>();
    for (const mod of protocolModules) {
        for (const key of mod.requests.keys()) {
            const prev = seen.get(key);
            if (prev) {
                throw new Error(`wayland 请求 ${key} 同时由 ${prev} 与 ${mod.name} 声明`);
            }
            seen.set(key, mod.name);
        }
    }
    const actions = new Map<string, string>();
    for (const mod of protocolModules) {
        for (const key of mod.actions.keys()) {
            const prev = actions.get(key);
            if (prev) {
                throw new Error(`桌面命令 ${key} 同时由 ${prev} 与 ${mod.name} 声明`);
            }
            actions.set(key, mod.name);
        }
    }
    /** 域状态 key（`ctx.domain.*`）是装配期静默覆盖的第三类，一并查 */
    const domains = new Map<string, string>();
    for (const mod of protocolModules) {
        for (const key of Object.keys(mod.domain)) {
            const prev = domains.get(key);
            if (prev) {
                throw new Error(`域状态 ${key} 同时由 ${prev} 与 ${mod.name} 声明`);
            }
            domains.set(key, mod.name);
        }
    }
}
