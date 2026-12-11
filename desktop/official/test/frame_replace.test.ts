// @vitest-environment happy-dom
/**
 * frame 替换核心确定性测试：全套替换（mask↔本地↔任意内容）走同一条 `setFrameContent`
 * 换入换出，跟盒方式随内容声明。真实几何轴/拉伸/淡化（createFrameGeometry），
 * fake FrameHost + 虚拟司机。
 */
import { view } from "dkh-ui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installVirtualClock, type VirtualClock } from "../src/clock";
import type { GhostFadeLayer } from "../src/content_transition";
import { currentFrameBox, setFrameContent, writeFrameBox } from "../src/frame";
import type { ClientFrameContent } from "../src/window_frame";
import { initFakeFrameHost, makeFakeFrame } from "./launch_harness";

let clock: VirtualClock;

beforeEach(() => {
    clock = installVirtualClock(0);
});

afterEach(() => {
    clock.uninstall();
});

function step(ms: number): void {
    for (let done = 0; done < ms; done += DT) clock.stepFrame(DT);
}

const DT = 1000 / 60;

function makeContent(name: string, decorated?: boolean): ClientFrameContent {
    const el = view().data({ content: name });
    const decor = view().data({ decor: name });
    const body = document.createElement("div");
    body.setAttribute("data-content", name);
    return { el, decor, body, decorated };
}

function makeGhost() {
    const ghost = { removed: false, opacity: 1 };
    const layer: GhostFadeLayer = {
        // 半透明快照：内容淡化才有可断言的中间值（全不透明时内容恒 1 不用淡）
        alpha: 0.8,
        setOpacity: (opacity) => {
            ghost.opacity = opacity;
        },
        remove: () => {
            ghost.removed = true;
        },
    };
    return { ghost, layer };
}

describe("frame 替换核心", () => {
    it("换内容：快捷字段/装饰归属同步，keepOld 留兄弟、否则摘除", () => {
        initFakeFrameHost();
        const frame = makeFakeFrame();
        const a = makeContent("a", true);
        setFrameContent(frame, a);
        expect(frame.body).toBe(a.body);
        expect(frame.content).toBe(a);
        expect(frame.semantic.contentDecorated).toBe(true);
        expect(a.el.el.parentElement).toBe(frame.el.el);

        // keepOld：旧内容从内容槽退位但留在 frame 里当兄弟（远端 mask 之后恢复）
        const b = makeContent("b");
        setFrameContent(frame, b, true);
        expect(frame.body).toBe(b.body);
        expect(frame.semantic.contentDecorated).toBeUndefined();
        expect(a.el.el.parentElement).toBe(frame.el.el);

        // 不 keepOld：旧内容从 DOM 摘掉
        setFrameContent(frame, makeContent("c"));
        expect(b.el.el.parentElement).toBeNull();
    });

    it("跟盒方式随内容切换：像素拉伸 ↔ mask 重排", () => {
        initFakeFrameHost();
        const frame = makeFakeFrame();
        frame.semantic.appDecorated = true;
        frame.surfaceWidth = 800;
        frame.surfaceHeight = 600;
        frame.semantic.paintedSize = { width: 800, height: 600 };

        const local = makeContent("local");
        setFrameContent(frame, local);
        // 盒缩一半：像素内容按已画尺寸非等比拉伸铺满
        writeFrameBox(frame, 0, 0, 400, 338);
        expect(local.body.style.transform).toContain("scale");

        // 换 mask 内容：订阅换成重排——body 按请求尺寸摆放、不拉伸、顶边在标题栏下
        const mask = makeContent("mask", true);
        setFrameContent(frame, mask, false, "mask");
        writeFrameBox(frame, 0, 0, 400, 338);
        expect(mask.body.style.transform).toBe("");
        expect(mask.body.style.width).toBe("800px");
        expect(mask.body.style.height).toBe("600px");
        expect(mask.body.style.top).toBe("38px");
    });

    it("淡化生命周期：等待首帧 → 交叉淡化 → ghost 移除、var 撤掉", () => {
        initFakeFrameHost();
        const frame = makeFakeFrame();
        frame.surfaceWidth = 800;
        frame.surfaceHeight = 600;
        // 还没画到目标尺寸：先等 buffer（最多 120ms）
        frame.semantic.paintedSize = { width: 1, height: 1 };
        setFrameContent(frame, makeContent("a"));
        const { ghost, layer } = makeGhost();
        frame.fade.start(layer);
        expect(frame.fade.waiting).toBe(true);

        // 等待超时 → 淡化开始：body 挂淡化 var
        step(130);
        expect(frame.fade.active).toBe(true);
        expect(frame.body.getAttribute("data-content-fade")).toBe("");
        expect(frame.body.style.getPropertyValue("--content-fade-opacity")).not.toBe("");

        // 淡化 160ms 结束：ghost 撤掉、var 撤掉
        step(220);
        expect(frame.fade.active).toBe(false);
        expect(ghost.removed).toBe(true);
        expect(frame.body.hasAttribute("data-content-fade")).toBe(false);
    });

    it("换内容取消进行中的淡化：ghost 撤掉，淡化不打到新内容（review#1 防回归）", () => {
        initFakeFrameHost();
        const frame = makeFakeFrame();
        frame.surfaceWidth = 800;
        frame.surfaceHeight = 600;
        frame.semantic.paintedSize = { width: 1, height: 1 };
        setFrameContent(frame, makeContent("a"));
        const { ghost, layer } = makeGhost();
        frame.fade.start(layer);
        step(130);
        expect(frame.fade.active).toBe(true);

        // 中途换内容：fade 立即取消
        const next = makeContent("b");
        setFrameContent(frame, next);
        expect(frame.fade.active).toBe(false);
        expect(ghost.removed).toBe(true);
        expect(next.body.hasAttribute("data-content-fade")).toBe(false);
    });

    it("回流阻断：mask 替换期间客户端盒写入不进", () => {
        const { blocked } = initFakeFrameHost();
        const frame = makeFakeFrame();
        writeFrameBox(frame, 10, 10, 100, 100);
        blocked.add(frame.handle);
        writeFrameBox(frame, 50, 50, 200, 200);
        expect(currentFrameBox(frame)).toMatchObject({ left: 10, top: 10, width: 100, height: 100 });
    });
});
