import { button, type ElType, txt, view } from "dkh-ui";
import { gRadius, gSurfaceStyle, gTextStyle, px, sSize, sSize2 } from "./ui";
import type { SourceWindowMaskPerformance, SourceWindowMaskVideo } from "./window_share";

/**
 * 远端 mask（源端被占用 / 接收方待拉取）的可见内容。
 * 两边都是纯白整块 + 居中信息，只有文案和按钮不同。
 */

export function maskCodecName(codec: string): string {
    if (codec === "raw") return "raw";
    if (codec.startsWith("av01")) return "AV1";
    if (codec.startsWith("hvc1") || codec.startsWith("hev1")) return "HEVC";
    if (codec.startsWith("avc1") || codec.startsWith("avc3")) return "H.264";
    if (codec.startsWith("vp09")) return "VP9";
    if (codec === "vp8") return "VP8";
    return codec;
}

export function formatMaskVideo(video?: SourceWindowMaskVideo): string {
    if (!video) return "视频参数准备中…";
    const bitrate = video.bitrate > 0 ? `${(video.bitrate / 1_000_000).toFixed(1)} Mbps` : "无损";
    const backend = video.hardware ? "硬件编码" : video.hardwareUnavailable ? "软件编码（硬件不可用）" : "软件编码";
    return `${maskCodecName(video.codec)} · ${video.width}×${video.height} · ${video.fps} fps · ${bitrate} · ${backend}`;
}

export function formatMaskPerf(perf?: SourceWindowMaskPerformance): string {
    if (!perf) return "等待性能数据…";
    const parts: string[] = [];
    if (perf.mode) parts.push(perf.mode === "p2p" ? "P2P" : perf.mode === "relay" ? "TURN" : "未知链路");
    if (perf.rtt !== undefined) parts.push(`RTT ${perf.rtt.toFixed(1)} ms`);
    if (perf.fps !== undefined) parts.push(`实际 ${perf.fps.toFixed(1)} fps`);
    if (perf.bitrate !== undefined) parts.push(`${(perf.bitrate / 1_000_000).toFixed(2)} Mbps`);
    if (perf.encodeMs !== undefined) parts.push(`编码 ${perf.encodeMs.toFixed(1)} ms`);
    if (perf.decodeMs !== undefined) parts.push(`解码 ${perf.decodeMs.toFixed(1)} ms`);
    if (perf.decodeQueue !== undefined) parts.push(`队列 ${perf.decodeQueue}`);
    if (perf.decoded !== undefined) parts.push(`已解码 ${perf.decoded} 帧`);
    return parts.join(" · ") || "等待性能数据…";
}

export type RemoteMaskPanel = {
    body: ElType<HTMLElement>;
    card: ElType<HTMLElement>;
    detail: ElType<HTMLElement>;
    video: ElType<HTMLElement>;
    perf: ElType<HTMLElement>;
};

/** 源窗口被远端占用时，本地替换内容里的居中信息 */
export function createRemoteMaskPanel(
    state: { video?: SourceWindowMaskVideo; perf?: SourceWindowMaskPerformance },
    onTakeBack: () => void,
): RemoteMaskPanel {
    const heading = txt("窗口已移到新显示器").style({
        ...gTextStyle.display,
        color: gTextStyle.color.primary,
    });
    const detail = txt("").style({
        ...gTextStyle.caption,
        color: gTextStyle.color.secondary,
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    });
    const video = txt(formatMaskVideo(state.video)).style({
        ...gTextStyle.micro,
        fontFamily: gTextStyle.monoFamily,
        color: gTextStyle.color.secondary,
        maxWidth: "100%",
        overflowWrap: "anywhere",
    });
    const perf = txt(formatMaskPerf(state.perf)).style({
        ...gTextStyle.micro,
        fontFamily: gTextStyle.monoFamily,
        color: gTextStyle.color.muted,
        maxWidth: "100%",
        overflowWrap: "anywhere",
    });
    const note = txt("源窗口已按远端显示器的尺寸和缩放重绘，本地画面暂时替换；断开后窗口会回到这里。").style({
        ...gTextStyle.caption,
        color: gTextStyle.color.muted,
    });
    const takeBack = button("断开并取回窗口").style({
        marginTop: px(sSize2.padding),
        height: px(sSize(1)),
        padding: `0 ${px(sSize2.paddingx * 2)}`,
        border: "none",
        borderRadius: px(gRadius.item),
        background: "#00aaff",
        color: gTextStyle.color.inverse,
        fontSize: gTextStyle.subtitle.fontSize,
        cursor: "pointer",
    });
    takeBack.on("click", (e) => {
        e.stopPropagation();
        onTakeBack();
    });
    const card = view("y")
        .data({ "desktop-ui": "remote-source-mask-card" })
        .style({
            width: "min(420px, calc((100% - 48px) / var(--desktop-ui-scale, 1)))",
            zoom: "var(--desktop-ui-scale, 1)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: px(sSize2.padding),
            textAlign: "center",
            boxSizing: "border-box",
        })
        .add([heading, detail, video, perf, note, takeBack]);
    const body = view()
        .style({
            position: "absolute",
            inset: "0",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxSizing: "border-box",
            padding: "24px",
            background: gSurfaceStyle.solid.backgroundColor,
        })
        .add(card);
    return { body, card, detail, video, perf };
}

/** 接收方拉取等待页：和待拉取 mask 同构的浅色信息卡，状态行替代拉取按钮 */
export function createPullWaitingPanel(remote: { deviceName: string; window: { title: string } }): {
    body: ElType<HTMLElement>;
} {
    const device = txt(remote.deviceName).style({
        ...gTextStyle.micro,
        color: gTextStyle.color.secondary,
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    });
    const title = txt(remote.window.title).style({
        ...gTextStyle.display,
        color: gTextStyle.color.primary,
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    });
    const status = txt("正在拉取窗口…").style({
        ...gTextStyle.caption,
        color: gTextStyle.color.muted,
    });
    const card = view("y")
        .style({
            width: "min(360px, 100%)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: px(sSize2.padding / 2),
            textAlign: "center",
            boxSizing: "border-box",
        })
        .add([device, title, status]);
    const body = view()
        .style({
            position: "absolute",
            inset: "0",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxSizing: "border-box",
            padding: "24px",
            overflow: "hidden",
            background: gSurfaceStyle.solid.backgroundColor,
        })
        .add(card);
    return { body };
}

export type PendingMaskPanel = {
    body: ElType<HTMLElement>;
    card: ElType<HTMLElement>;
    device: ElType<HTMLElement>;
    title: ElType<HTMLElement>;
    size: ElType<HTMLElement>;
};

/** 接收方未拉取的远端窗口：纯白整块 + 设备/标题/尺寸信息和操作按钮（拉取 / 取消启动） */
export function createPendingMaskPanel(
    remote: { deviceName: string; window: { title: string; width: number; height: number } },
    onAction: () => void,
    actionLabel = "拉取窗口",
): PendingMaskPanel {
    const device = txt(remote.deviceName).style({
        ...gTextStyle.micro,
        color: gTextStyle.color.secondary,
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    });
    const title = txt(remote.window.title).style({
        ...gTextStyle.display,
        color: gTextStyle.color.primary,
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    });
    const size = txt("").style({
        ...gTextStyle.micro,
        fontFamily: gTextStyle.monoFamily,
        color: gTextStyle.color.secondary,
    });
    const pull = button(actionLabel)
        .data({ "desktop-ui": "pending-pull" })
        .style({
            marginTop: px(sSize2.padding),
            height: px(sSize(1)),
            padding: `0 ${px(sSize2.paddingx * 2)}`,
            border: "none",
            borderRadius: px(gRadius.item),
            background: "#00aaff",
            color: gTextStyle.color.inverse,
            fontSize: gTextStyle.subtitle.fontSize,
            cursor: "pointer",
        });
    pull.on("click", (e) => {
        e.stopPropagation();
        onAction();
    });
    const card = view("y")
        .style({
            width: "min(360px, 100%)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: px(sSize2.padding / 2),
            textAlign: "center",
            boxSizing: "border-box",
        })
        .add([device, title, size, pull]);
    const body = view()
        .style({
            position: "absolute",
            inset: "0",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxSizing: "border-box",
            padding: "24px",
            overflow: "hidden",
            background: gSurfaceStyle.solid.backgroundColor,
        })
        .add(card);
    return { body, card, device, title, size };
}
