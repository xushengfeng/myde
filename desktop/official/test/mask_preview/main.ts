import { addStyle, type ElType, initDKH, txt, view } from "dkh-ui";
import { getIconXEl } from "../../src/icon";
import { createPendingMaskPanel, createRemoteMaskPanel } from "../../src/remote_mask";

initDKH({ pureStyle: true });

addStyle({
    body: {
        margin: "0",
        minHeight: "100vh",
        fontFamily: "sans-serif",
        background: "radial-gradient(1200px 800px at 20% 0%, #5b6f8f, #232a36 60%, #14181f)",
        color: "#ffffff",
    },
    ".page": {
        padding: "40px",
        boxSizing: "border-box",
    },
    ".heading": {
        fontSize: "26px",
        fontWeight: "600",
        lineHeight: "34px",
        marginBottom: "6px",
    },
    ".subheading": {
        fontSize: "13px",
        lineHeight: "20px",
        color: "#aeb8c8",
        marginBottom: "32px",
    },
    ".grid": {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(380px, 1fr))",
        gap: "36px",
    },
    ".tile": {
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        minWidth: "0",
    },
    ".label": {
        fontSize: "12px",
        lineHeight: "18px",
        color: "#aeb8c8",
    },
    ".window": {
        position: "relative",
        borderRadius: "18px",
        overflow: "hidden",
        background: "#ffffff",
        boxShadow: "0 24px 80px #00000066",
    },
    ".titlebar": {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        height: "38px",
        padding: "0 14px",
        boxSizing: "border-box",
        background: "rgba(245, 245, 245, 0.97)",
        borderBottom: "1px solid #00000012",
        color: "#111111",
        fontSize: "13px",
        flexShrink: "0",
    },
    ".titlebar-title": {
        flex: "1",
        minWidth: "0",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    ".control": {
        width: "22px",
        height: "22px",
        borderRadius: "50%",
        background: "#ffffff",
        boxShadow: "0 1px 3px #00000033",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "#555555",
        fontSize: "11px",
        lineHeight: "1",
    },
    ".mask-body": {
        position: "relative",
        height: "360px",
        overflow: "hidden",
        // 窗口缩放时让纯白背景露出的比例更接近真实窗口
        containerType: "size",
    },
});

function icon() {
    return view()
        .style({ width: "18px", height: "18px", flexShrink: "0", display: "flex", alignItems: "center" })
        .add(getIconXEl("connect", { size: 18, width: 20, height: 20 }));
}

function control(glyph: string) {
    return view().class("control").add(txt(glyph));
}

function windowTile(label: string, title: string, body: ElType<HTMLElement>, controls: "window" | "none") {
    const bar = view("x")
        .class("titlebar")
        .add([
            icon(),
            txt(title).class("titlebar-title"),
            ...(controls === "window" ? [control("□"), control("×")] : []),
        ]);
    const frame = view("y")
        .class("window")
        .add([bar, view().class("mask-body").add(body)]);
    return view("y")
        .class("tile")
        .add([txt(label).class("label"), frame]);
}

const page = view("y")
    .class("page")
    .add([
        txt("远端 mask 预览").class("heading"),
        txt("纯白整块 + 居中信息：窗口被远端占用（源端）和未拉取（接收方待拉取）").class("subheading"),
    ]);

const grid = view().class("grid");

// 1. 源端：窗口被远端占用
{
    const panel = createRemoteMaskPanel(
        {
            video: {
                codec: "vp09.00.10.08",
                width: 2560,
                height: 1440,
                fps: 60,
                bitrate: 12_000_000,
                hardware: true,
            },
            perf: {
                mode: "p2p",
                rtt: 8.4,
                fps: 59.8,
                bitrate: 11_800_000,
                encodeMs: 3.2,
                decodeMs: 2.1,
                decoded: 3572,
            },
        },
        () => {},
    );
    panel.detail.sv("Dell U2723QE · 2560 × 1440");
    grid.add(windowTile("源端远端 mask · 窗口被远端占用", "", panel.body, "window"));
}

// 2. 源端：最大化（标题栏仍保留，卡片居中）
{
    const panel = createRemoteMaskPanel(
        {
            video: {
                codec: "avc1.640033",
                width: 3840,
                height: 2160,
                fps: 30,
                bitrate: 18_000_000,
                hardware: false,
                hardwareUnavailable: true,
            },
            perf: {
                mode: "relay",
                rtt: 42.7,
                fps: 29.9,
                bitrate: 15_200_000,
                encodeMs: 11.4,
                decodeMs: 6.8,
                decodeQueue: 1,
                decoded: 1280,
            },
        },
        () => {},
    );
    panel.detail.sv("Studio Display · 3840 × 2160");
    grid.add(windowTile("源端远端 mask · 最大化", "", panel.body, "window"));
}

// 3. 接收方：未拉取的远端窗口
{
    const panel = createPendingMaskPanel(
        { deviceName: "书房笔记本", window: { title: "未命名窗口", width: 1920, height: 1080 } },
        () => {},
    );
    panel.size.sv("1920 × 1080 · 待拉取");
    grid.add(windowTile("待拉取 mask · 未拉取", "书房笔记本 · 未命名窗口", panel.body, "none"));
}

// 4. 接收方：待拉取（全屏状态也保持同样的纯白背景）
{
    const panel = createPendingMaskPanel(
        { deviceName: "会议大屏", window: { title: "幻灯片", width: 3840, height: 2160 } },
        () => {},
    );
    panel.size.sv("3840 × 2160 · 待拉取");
    grid.add(windowTile("待拉取 mask · 大尺寸", "会议大屏 · 幻灯片", panel.body, "none"));
}

page.add(grid);
page.addInto(document.body);
