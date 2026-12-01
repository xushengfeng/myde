import type { ScrollCommand, WaylandServer, WinHandle } from "../wayland";

/** 远程会话能使用的输入设备，对应 xdg RemoteDesktop 的 device 位。 */
export type RemoteDevice = "keyboard" | "pointer" | "touchscreen";

/**
 * 归一化后的远程输入。
 *
 * 坐标和具体流解耦，桌面始终按目标窗口**当前**的内容尺寸换算：
 * - `absolute` 的 `x`/`y` 是 0..1；
 * - `relative` 的 `dx`/`dy` 和 `pointerAxis` 的 `dx`/`dy` 也是相对尺寸的比例；
 * - 窗口被本机移动、缩放或 resize 后，ratio 仍然指向画面里的同一位置。
 *
 * `key` 的 `keycode` 是 Linux evdev keycode；`pointerButton` 的 `button` 也是 evdev
 * 按钮码（BTN_LEFT 等），由路由层换成 wayland 的 DOM 按钮号。
 */
export type RemoteInputEvent =
    | { kind: "pointerMove"; space: "relative"; dx: number; dy: number }
    | { kind: "pointerMove"; space: "absolute"; target: number; x: number; y: number }
    | { kind: "pointerButton"; button: number; state: "pressed" | "released" }
    | { kind: "pointerAxis"; dx: number; dy: number; finish?: boolean }
    | { kind: "pointerAxisDiscrete"; axis: "vertical" | "horizontal"; steps: number }
    | { kind: "key"; keycode: number; state: "pressed" | "released" }
    | { kind: "text"; text: string; preedit: boolean }
    | { kind: "touch"; phase: "down" | "move" | "up"; target: number; slot: number; x?: number; y?: number };

/** 输入事件需要的设备权限。 */
export function remoteDeviceForEvent(event: RemoteInputEvent): RemoteDevice {
    switch (event.kind) {
        case "pointerMove":
        case "pointerButton":
        case "pointerAxis":
        case "pointerAxisDiscrete":
            return "pointer";
        case "touch":
            return "touchscreen";
        case "key":
        case "text":
            return "keyboard";
    }
}

/** 一个可以被远程控制的目标窗口。 */
export interface RemoteInputTarget {
    readonly handle: WinHandle;
    /** 当前内容区的 surface-local 逻辑尺寸；窗口已关闭/未布局时返回 undefined */
    size(): { width: number; height: number } | undefined;
}

export interface RemoteInputRouterOptions {
    /** 缺省 `"seat1"`：和本机光标 seat0 隔离，不抢本机的 pointer/keyboard 焦点。 */
    seat?: string;
}

export interface RemoteInputRouter {
    handle(event: RemoteInputEvent): void;
    /** 会话结束或窗口关闭时释放仍按着的键/鼠标，避免客户端停在按住状态。 */
    release(): void;
}

/**
 * 整屏控制需要的桌面能力，坐标都是桌面页面的 CSS px。
 *
 * 应用送来的绝对坐标按整块输出换算，不绑定某个窗口；桌面负责命中当前指针下的
 * 客户端窗口并换成 surface-local 坐标，所以鼠标移动、窗口缩放/层级变化都能跟得上。
 */
export interface RemoteInputScreenTarget {
    /** 整块输出的逻辑尺寸 */
    size(): { width: number; height: number } | undefined;
    /** 命中的客户端窗口；桌面 UI、空桌面或没有窗口时返回 undefined */
    hitTest(x: number, y: number): WinHandle | undefined;
    /** 屏幕坐标 → 窗口 surface-local 逻辑坐标；窗口已关闭/未布局时返回 undefined */
    local(handle: WinHandle, x: number, y: number): { x: number; y: number; scale: number } | undefined;
    /** 当前键盘焦点窗口；桌面内部窗口返回 undefined */
    focused(): WinHandle | undefined;
    /** 该窗口应该用哪把 seat；桌面按 `window.inputSeats` 的结果决定 */
    seatFor(handle: WinHandle): string;
    /** 指针按下时让桌面切换焦点和窗口层级 */
    focus?(handle: WinHandle): void;
}

const BTN_TO_DOM_BUTTON: Record<number, number> = {
    272: 0, // BTN_LEFT
    273: 2, // BTN_RIGHT
    274: 1, // BTN_MIDDLE
    275: 3, // BTN_SIDE
    276: 4, // BTN_EXTRA
};

/** 滚轮一格按 100 桌面 px 约定，与桌面既有滚轮换算一致。 */
const WHEEL_STEP_PX = 100;

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
}

/**
 * 把归一化的远程输入写到某个窗口。
 *
 * 只调用 `server.notify`，不碰桌面 DOM、不经过桌面的输入聚合层，所以：
 * - 指针/键盘/触摸都只落到 `target.handle`，不会透到其他窗口；
 * - 键盘直接用 `input.key` 在 `seat` 上聚焦该窗口；缺省 `seat1`，不抢本机 seat0 的焦点，
 *   调用方对只 bind 了 seat0 的客户端回退时才会共享本机焦点；
 * - 目标窗口的 popup 仍由 server 的 hitTest 处理，菜单和下拉框可以正常点。
 */
export function createRemoteInputRouter(
    server: WaylandServer,
    target: RemoteInputTarget,
    options?: RemoteInputRouterOptions,
): RemoteInputRouter {
    const seat = options?.seat ?? "seat1";
    const handle = target.handle;
    const buttons = new Set<number>();
    const keys = new Set<number>();
    const touches = new Map<number, { x: number; y: number }>();
    let x = 0.5;
    let y = 0.5;

    const surfacePos = (nx: number, ny: number) => {
        const size = target.size();
        if (!size || size.width <= 0 || size.height <= 0) return undefined;
        return { x: clamp01(nx) * size.width, y: clamp01(ny) * size.height };
    };

    const moveTo = (nx: number, ny: number) => {
        const pos = surfacePos(nx, ny);
        if (!pos) return undefined;
        server.notify("input.pointer", handle, { type: "move", x: pos.x, y: pos.y, button: 0 }, seat);
        return pos;
    };

    const pointerButton = (button: number, state: "pressed" | "released") => {
        const domButton = BTN_TO_DOM_BUTTON[button];
        if (domButton === undefined) return;
        if (state === "pressed") {
            if (buttons.has(domButton)) return;
            const pos = surfacePos(x, y);
            if (!pos) return;
            buttons.add(domButton);
            server.notify("input.pointer", handle, { type: "down", x: pos.x, y: pos.y, button: domButton }, seat);
        } else {
            if (!buttons.delete(domButton)) return;
            const pos = surfacePos(x, y);
            if (!pos) return;
            server.notify("input.pointer", handle, { type: "up", x: pos.x, y: pos.y, button: domButton }, seat);
        }
    };

    const axis = (event: Extract<RemoteInputEvent, { kind: "pointerAxis" }>) => {
        const size = target.size();
        if (!size || size.width <= 0 || size.height <= 0) return;
        const command: ScrollCommand = {
            deltaX: event.dx * size.width,
            deltaY: event.dy * size.height,
            deltaZ: 0,
            source: "continuous",
            stop: event.finish === true,
            // 远程端已经按自己的自然滚动设置算过方向，这里不能再按本机设置翻一次。
            relativeDirection: "identical",
        };
        server.notify("input.scroll", handle, command, seat);
    };

    const axisDiscrete = (event: Extract<RemoteInputEvent, { kind: "pointerAxisDiscrete" }>) => {
        const delta = event.steps * WHEEL_STEP_PX;
        const value120 = event.steps * 120;
        const command: ScrollCommand =
            event.axis === "vertical"
                ? {
                      deltaX: 0,
                      deltaY: delta,
                      deltaZ: 0,
                      source: "wheel",
                      value120Y: value120,
                      relativeDirection: "identical",
                  }
                : {
                      deltaX: delta,
                      deltaY: 0,
                      deltaZ: 0,
                      source: "wheel",
                      value120X: value120,
                      relativeDirection: "identical",
                  };
        server.notify("input.scroll", handle, command, seat);
    };

    const touch = (event: Extract<RemoteInputEvent, { kind: "touch" }>) => {
        if (event.phase === "up") {
            touches.delete(event.slot);
            server.notify("input.touch", handle, { type: "up", id: event.slot }, seat);
            return;
        }
        const pos = surfacePos(event.x ?? x, event.y ?? y);
        if (!pos) return;
        touches.set(event.slot, pos);
        server.notify("input.touch", handle, { type: event.phase, id: event.slot, x: pos.x, y: pos.y }, seat);
    };

    return {
        handle(event) {
            switch (event.kind) {
                case "pointerMove": {
                    if (event.space === "absolute") {
                        x = clamp01(event.x);
                        y = clamp01(event.y);
                        moveTo(x, y);
                    } else {
                        x = clamp01(x + event.dx);
                        y = clamp01(y + event.dy);
                        moveTo(x, y);
                    }
                    return;
                }
                case "pointerButton":
                    pointerButton(event.button, event.state);
                    return;
                case "pointerAxis":
                    axis(event);
                    return;
                case "pointerAxisDiscrete":
                    axisDiscrete(event);
                    return;
                case "key": {
                    if (event.state === "pressed") keys.add(event.keycode);
                    else keys.delete(event.keycode);
                    server.notify("input.key", handle, event.keycode, event.state, seat);
                    return;
                }
                case "text":
                    server.notify("input.text", handle, event.text, event.preedit, seat);
                    return;
                case "touch":
                    touch(event);
                    return;
            }
        },
        release() {
            const pos = surfacePos(x, y);
            for (const button of [...buttons]) {
                if (pos) server.notify("input.pointer", handle, { type: "up", x: pos.x, y: pos.y, button }, seat);
            }
            buttons.clear();
            for (const keycode of [...keys]) {
                server.notify("input.key", handle, keycode, "released", seat);
            }
            keys.clear();
            if (touches.size > 0) {
                touches.clear();
                server.notify("input.touch", handle, { type: "cancel" }, seat);
            }
        },
    };
}

/**
 * 把整屏远程输入落到当前指针下的窗口。
 *
 * 和应用共享整屏一致：绝对坐标先换算成桌面页面的 CSS px，再由桌面命中窗口并转成
 * surface-local 坐标；桌面 UI / 空桌面上的输入丢弃。按键送到指针所在窗口，指针还没
 * 进过任何窗口时退回桌面当前焦点窗口。
 *
 * 只覆盖客户端窗口。桌面如果有自己的本地输入管线（官方桌面就是直接复用
 * `dispatchInput`），优先走管线，面板、窗口装饰和快捷键才会一起生效。
 */
export function createRemoteScreenInputRouter(
    server: WaylandServer,
    screen: RemoteInputScreenTarget,
): RemoteInputRouter {
    const buttons = new Map<number, WinHandle>();
    const keys = new Map<number, WinHandle>();
    const touches = new Map<number, WinHandle>();
    let handle: WinHandle | undefined;
    let x = 0;
    let y = 0;
    let hasPoint = false;

    const screenPoint = (nx: number, ny: number) => {
        const size = screen.size();
        if (!size || size.width <= 0 || size.height <= 0) return undefined;
        return { x: clamp01(nx) * size.width, y: clamp01(ny) * size.height };
    };

    /** 指针目标优先；还没命中窗口时用桌面焦点，键盘仍有落点。 */
    const target = () => handle ?? screen.focused();

    const moveTo = (point: { x: number; y: number }) => {
        x = point.x;
        y = point.y;
        hasPoint = true;
        const hit = screen.hitTest(x, y);
        handle = hit;
        if (!hit) return;
        const local = screen.local(hit, x, y);
        if (!local) return;
        server.notify("input.pointer", hit, { type: "move", x: local.x, y: local.y, button: 0 }, screen.seatFor(hit));
    };

    const pointerButton = (button: number, state: "pressed" | "released") => {
        const domButton = BTN_TO_DOM_BUTTON[button];
        if (domButton === undefined) return;
        if (state === "pressed") {
            if (buttons.has(domButton)) return;
            const hit = target();
            if (!hit) return;
            const local = screen.local(hit, x, y);
            if (!local) return;
            buttons.set(domButton, hit);
            server.notify(
                "input.pointer",
                hit,
                { type: "down", x: local.x, y: local.y, button: domButton },
                screen.seatFor(hit),
            );
            screen.focus?.(hit);
            return;
        }
        const hit = buttons.get(domButton);
        if (hit === undefined) return;
        buttons.delete(domButton);
        const local = screen.local(hit, x, y);
        if (!local) return;
        server.notify(
            "input.pointer",
            hit,
            { type: "up", x: local.x, y: local.y, button: domButton },
            screen.seatFor(hit),
        );
    };

    const axis = (event: Extract<RemoteInputEvent, { kind: "pointerAxis" }>) => {
        const hit = target();
        const size = screen.size();
        if (!hit || !size) return;
        const local = screen.local(hit, x, y);
        if (!local || local.scale <= 0) return;
        // 应用按整块输出的尺寸归一化过；桌面滚轮是 CSS px，Wayland 要 surface-local。
        const command: ScrollCommand = {
            deltaX: (event.dx * size.width) / local.scale,
            deltaY: (event.dy * size.height) / local.scale,
            deltaZ: 0,
            source: "continuous",
            stop: event.finish === true,
            relativeDirection: "identical",
        };
        server.notify("input.scroll", hit, command, screen.seatFor(hit));
    };

    const axisDiscrete = (event: Extract<RemoteInputEvent, { kind: "pointerAxisDiscrete" }>) => {
        const hit = target();
        if (!hit) return;
        const delta = event.steps * WHEEL_STEP_PX;
        const value120 = event.steps * 120;
        const command: ScrollCommand =
            event.axis === "vertical"
                ? {
                      deltaX: 0,
                      deltaY: delta,
                      deltaZ: 0,
                      source: "wheel",
                      value120Y: value120,
                      relativeDirection: "identical",
                  }
                : {
                      deltaX: delta,
                      deltaY: 0,
                      deltaZ: 0,
                      source: "wheel",
                      value120X: value120,
                      relativeDirection: "identical",
                  };
        server.notify("input.scroll", hit, command, screen.seatFor(hit));
    };

    const touch = (event: Extract<RemoteInputEvent, { kind: "touch" }>) => {
        if (event.phase === "up") {
            const hit = touches.get(event.slot);
            touches.delete(event.slot);
            if (hit !== undefined) {
                server.notify("input.touch", hit, { type: "up", id: event.slot }, screen.seatFor(hit));
            }
            return;
        }
        if (event.x === undefined || event.y === undefined) return;
        const point = screenPoint(event.x, event.y);
        if (!point) return;
        const hit = event.phase === "down" ? screen.hitTest(point.x, point.y) : touches.get(event.slot);
        if (!hit) return;
        x = point.x;
        y = point.y;
        hasPoint = true;
        const local = screen.local(hit, x, y);
        if (!local) return;
        handle = hit;
        touches.set(event.slot, hit);
        server.notify(
            "input.touch",
            hit,
            { type: event.phase, id: event.slot, x: local.x, y: local.y },
            screen.seatFor(hit),
        );
        if (event.phase === "down") screen.focus?.(hit);
    };

    return {
        handle(event) {
            switch (event.kind) {
                case "pointerMove": {
                    if (event.space === "absolute") {
                        const point = screenPoint(event.x, event.y);
                        if (point) moveTo(point);
                        return;
                    }
                    const size = screen.size();
                    if (!size) return;
                    // 相对移动按整块输出归一化；第一次事件从屏幕中心开始。
                    const base = hasPoint ? { x, y } : { x: size.width / 2, y: size.height / 2 };
                    moveTo({
                        x: Math.min(size.width, Math.max(0, base.x + event.dx * size.width)),
                        y: Math.min(size.height, Math.max(0, base.y + event.dy * size.height)),
                    });
                    return;
                }
                case "pointerButton":
                    pointerButton(event.button, event.state);
                    return;
                case "pointerAxis":
                    axis(event);
                    return;
                case "pointerAxisDiscrete":
                    axisDiscrete(event);
                    return;
                case "key": {
                    const hit = target();
                    if (!hit) return;
                    if (event.state === "pressed") keys.set(event.keycode, hit);
                    else keys.delete(event.keycode);
                    server.notify("input.key", hit, event.keycode, event.state, screen.seatFor(hit));
                    return;
                }
                case "text": {
                    const hit = target();
                    if (hit) server.notify("input.text", hit, event.text, event.preedit, screen.seatFor(hit));
                    return;
                }
                case "touch":
                    touch(event);
                    return;
            }
        },
        release() {
            for (const [button, hit] of buttons) {
                const local = screen.local(hit, x, y);
                if (local) {
                    server.notify(
                        "input.pointer",
                        hit,
                        { type: "up", x: local.x, y: local.y, button },
                        screen.seatFor(hit),
                    );
                }
            }
            buttons.clear();
            for (const [keycode, hit] of keys) {
                server.notify("input.key", hit, keycode, "released", screen.seatFor(hit));
            }
            keys.clear();
            for (const [slot, hit] of touches) {
                server.notify("input.touch", hit, { type: "up", id: slot }, screen.seatFor(hit));
            }
            touches.clear();
        },
    };
}
