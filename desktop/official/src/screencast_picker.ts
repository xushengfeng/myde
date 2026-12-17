/**
 * 录屏与远程控制的共享源选择器。
 *
 * 选择动作本身就是同意；选择器会被第一帧截入，所以调用方等它从画面消失后再启动抓帧。
 */

import { button, type ElType, txt, view } from "dkh-ui";
import type { PortalScreenCastSource, RemoteDesktopRequest, ScreenCastRequest } from "../../../src/desktop-api";
import type { WaylandServer } from "../../../src/wayland";
import type { renderToolsHtmlEl } from "../../../src/wayland/render_tools_el";
import { type Cancel, now as clockNow, nextFrame } from "./clock";
import { getIconXEl } from "./icon";
import { gGlassStyle, gRadius, gShadowStyle, gTextStyle, px, sSize2 } from "./ui";

/** 选择器从桌面拿到的宿主依赖。 */
export type SharePickerHost = {
    /** 桌面自己的 Wayland server：窗口列表、preview 帧和窗口请求 */
    server: WaylandServer;
    /** 渲染侧：从 renderId 取窗口内容元素和内容区矩形 */
    render: renderToolsHtmlEl;
    /** 遮罩挂载的元素（桌面主容器） */
    mount: ElType<HTMLElement>;
    /** 当前界面缩放；缩略图后备分辨率按它提高 */
    uiScale: number;
    /** 概览里窗口是缩放/错位的，取窗口矩形前先回到普通桌面 */
    leaveOverview(): void;
};

/** 一个可录制的窗口：portal 源 + 选择器展示用的标题。 */
type ScreenCastWindowCandidate = {
    source: PortalScreenCastSource;
    title: string;
    detail?: string;
};

/** 当前桌面上可以作为录屏源的窗口（顶层、未最小化、已布局）。 */
export function listScreenCastWindowCandidates(host: SharePickerHost): ScreenCastWindowCandidate[] {
    const out: ScreenCastWindowCandidate[] = [];
    for (const window of host.server.windows.list()) {
        if (window.parent !== null || window.states.minimized) continue;
        // 录屏取的是窗口内容（preview 会裁掉桌面画的标题栏），源矩形也要用内容区，
        // 否则 portal 报给应用的尺寸会多一条标题栏，绝对坐标就会往下偏。
        const element = host.render.getXdgSurfaceEle(window.renderId);
        const rect = element?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) continue;
        out.push({
            source: {
                type: "window",
                id: window.handle,
                rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
            },
            title: window.title || window.appid || window.handle,
            detail: window.appid && window.title ? window.appid : undefined,
        });
    }
    return out;
}

/**
 * 不弹选择器时的默认源。应用允许多选时给请求类型里的全部源
 * （整屏 + 所有窗口），否则只给整屏。
 */
export function automaticScreenCastSources(
    request: ScreenCastRequest,
    host: SharePickerHost,
): PortalScreenCastSource[] {
    if (!request.multiple) return [{ type: "monitor" }];
    const types = request.types.length > 0 ? request.types : (["monitor", "window"] as const);
    const sources: PortalScreenCastSource[] = [];
    if (types.includes("monitor")) sources.push({ type: "monitor" });
    if (types.includes("window")) {
        sources.push(...listScreenCastWindowCandidates(host).map((candidate) => candidate.source));
    }
    return sources.length > 0 ? sources : [{ type: "monitor" }];
}

/** 录屏源选择器里的一个可选源。 */
type ScreenCastPickerTile = {
    source: PortalScreenCastSource;
    el: ElType<HTMLElement>;
    setSelected: (selected: boolean) => void;
};

/**
 * 共享源选择：录屏可以整屏/多窗口，远程控制只选一个窗口。
 * 选择动作本身就是同意；选择器会被第一帧截入，所以等它从画面消失后再启动抓帧。
 */
export function chooseShareSources(
    request: ScreenCastRequest | RemoteDesktopRequest,
    mode: "screencast" | "remote",
    host: SharePickerHost,
): Promise<PortalScreenCastSource[] | undefined> {
    const remote = mode === "remote";
    const multiple = !remote && request.multiple;
    // 概览里窗口是缩放/错位的，先回到普通桌面再取窗口矩形。
    host.leaveOverview();
    return new Promise((resolve) => {
        let done = false;
        let previewFrame: Cancel | undefined;
        let lastPreviewDraw = 0;
        const cleanup: (() => void)[] = [];

        const overlay = view()
            .style({
                position: "fixed",
                inset: "0",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "24px",
                boxSizing: "border-box",
                background: "rgba(20, 22, 26, 0.32)",
                backdropFilter: "blur(8px)",
                zIndex: "28",
            })
            .data(remote ? { "remote-control-picker": "" } : { "screencast-picker": "" });

        // 选择器不是内部窗口，直接挂在桌面主容器里；自己跟随界面缩放，宽高先用视觉 px
        // 除掉缩放，zoom 之后才不会顶到屏幕外。
        const uiScaleVar = "var(--desktop-ui-scale, 1)";
        const dialog = view("y").style({
            ...gGlassStyle.bg,
            borderRadius: px(gRadius.container),
            boxShadow: gShadowStyle.window,
            padding: px(sSize2.padding + 8),
            gap: px(sSize2.padding + 4),
            width: `min(680px, calc((100vw - 48px) / ${uiScaleVar}))`,
            maxHeight: `calc((100vh - 48px) / ${uiScaleVar})`,
            boxSizing: "border-box",
            zoom: uiScaleVar,
        });

        const finish = (sources?: PortalScreenCastSource[]) => {
            if (done) return;
            done = true;
            previewFrame?.();
            previewFrame = undefined;
            for (const fn of cleanup) fn();
            overlay.remove();
            resolve(sources);
        };

        cleanup.push(request.onCancel(() => finish()));
        // 请求可能已经结束（应用在注册监听前关闭了它）；此时不要把选择器加到桌面。
        if (done) return;

        // 打开选择器的那一下可能还没抬起（例如应用在鼠标按下时就发起请求）：
        // 按下时弹窗还不存在，抬起后合成的 click 会落到刚出现的弹窗上。
        // 只响应按下也在弹窗里的 click，避免这次抬起被当成选择/取消。
        let pointerDownInPicker = false;
        const onPickerPointerDown = (event: PointerEvent) => {
            pointerDownInPicker = overlay.el.contains(event.target as Node);
        };
        window.addEventListener("pointerdown", onPickerPointerDown, true);
        cleanup.push(() => window.removeEventListener("pointerdown", onPickerPointerDown, true));
        const takeClick = () => {
            if (!pointerDownInPicker) return false;
            pointerDownInPicker = false;
            return true;
        };

        // 应用没带 appId 时，用请求方窗口的 appid/标题代替，避免只显示“应用”。
        const parentHandle = request.parentWindow ? host.server.windows.lookupExport(request.parentWindow) : undefined;
        const parentInfo = parentHandle ? host.server.windows.get(parentHandle) : undefined;
        const requesterName = request.appId || parentInfo?.appid || parentInfo?.title || "应用";

        const header = view("y").style({ gap: "2px" });
        header.add([
            txt(remote ? "远程控制" : "共享屏幕").style({
                ...gTextStyle.title,
                fontSize: "18px",
                color: gTextStyle.color.primary,
            }),
            txt(
                remote
                    ? `${requesterName} 想要控制你的屏幕；选择整块屏幕或一个窗口`
                    : `${requesterName} 想要录制你的屏幕，选择一个源开始共享`,
            ).style({
                ...gTextStyle.caption,
                color: gTextStyle.color.secondary,
            }),
        ]);

        /** 窗口缩略图：有合成帧就持续刷新，画不出时保留深色底板。 */
        const previews: { handle: string; canvas: HTMLCanvasElement }[] = [];
        const drawPreviews = () => {
            previewFrame = nextFrame(drawPreviews);
            const time = clockNow();
            if (time - lastPreviewDraw < 100) return;
            lastPreviewDraw = time;
            for (const item of previews) {
                const ctx = item.canvas.getContext("2d");
                if (!ctx) continue;
                const { width, height } = item.canvas;
                ctx.fillStyle = "#1b2028";
                ctx.fillRect(0, 0, width, height);
                const preview = host.server.windows.preview(item.handle, { contentOnly: true });
                if (!preview || preview.width <= 1 || preview.height <= 1) continue;
                const scale = Math.min(width / preview.width, height / preview.height);
                const w = preview.width * scale;
                const h = preview.height * scale;
                ctx.drawImage(preview, (width - w) / 2, (height - h) / 2, w, h);
            }
        };

        const selection = new Set<ScreenCastPickerTile>();
        const footerHint = txt("").style({
            ...gTextStyle.caption,
            color: gTextStyle.color.secondary,
            flexGrow: "1",
        });
        const confirmBtn = button(txt(remote ? "允许控制" : "共享")).style({
            padding: "6px 16px",
            borderRadius: "7px",
            border: "1px solid #0088dd",
            background: "#00aaff",
            color: "#fff",
            cursor: "pointer",
            fontSize: "12px",
        });
        if (remote) confirmBtn.data({ "remote-control-accept": "" });
        /** 当前选中的窗口是否只 bind 了 seat0（Chromium/Electron）；用于提示会占用本机焦点。 */
        let seatFallback = false;
        let seatQuery = 0;
        const refreshFooter = () => {
            if (remote) {
                const count = selection.size;
                const wholeScreen = [...selection][0]?.source.type === "monitor";
                footerHint.sv(
                    count === 0
                        ? "选择整块屏幕或一个窗口"
                        : wholeScreen
                          ? "控制整个屏幕：与本机共用鼠标和键盘"
                          : seatFallback
                            ? "此窗口只支持主 seat：远程控制会占用本机的鼠标和键盘焦点"
                            : "只共享并控制这个窗口，桌面和其他窗口不受影响",
                );
                confirmBtn.style({
                    opacity: count === 0 ? "0.45" : "1",
                    pointerEvents: count === 0 ? "none" : "auto",
                });
                return;
            }
            if (!multiple) return;
            const count = selection.size;
            footerHint.sv(count === 0 ? "选择要共享的内容" : `已选择 ${count} 个源`);
            confirmBtn.style({
                opacity: count === 0 ? "0.45" : "1",
                pointerEvents: count === 0 ? "none" : "auto",
            });
        };
        confirmBtn.on("click", () => {
            if (!takeClick()) return;
            if (selection.size === 0) return;
            if (remote) {
                const tile = [...selection][0];
                if (tile) finish([tile.source]);
                return;
            }
            finish([...selection].map((tile) => tile.source));
        });

        const activate = (tile: ScreenCastPickerTile) => {
            if (remote) {
                for (const item of selection) if (item !== tile) item.setSelected(false);
                selection.clear();
                selection.add(tile);
                tile.setSelected(true);
                seatFallback = false;
                const query = ++seatQuery;
                refreshFooter();
                const handle = tile.source.id;
                if (handle) {
                    void host.server
                        .request("window.inputSeats", handle)
                        .then((seats) => {
                            // 用户可能已经换了窗口，旧查询不能覆盖新的提示。
                            if (query !== seatQuery) return;
                            seatFallback = !seats.includes("seat1");
                            refreshFooter();
                        })
                        .catch(() => {});
                }
                return;
            }
            if (!multiple) {
                finish([tile.source]);
                return;
            }
            if (selection.has(tile)) selection.delete(tile);
            else selection.add(tile);
            tile.setSelected(selection.has(tile));
            refreshFooter();
        };

        const createTile = (op: {
            source: PortalScreenCastSource;
            title: string;
            detail?: string;
            preview: "monitor" | HTMLCanvasElement;
        }): ScreenCastPickerTile => {
            const tileEl = view("y")
                .style({
                    gap: "6px",
                    padding: px(sSize2.padding),
                    borderRadius: px(gRadius.item),
                    background: "#ffffff66",
                    border: "2px solid transparent",
                    boxSizing: "border-box",
                    cursor: "pointer",
                    transition: "background 120ms, border-color 120ms",
                })
                .data({
                    "screencast-source": op.source.type,
                    ...(op.source.type === "window" ? { "window-id": op.source.id } : {}),
                });

            const previewBox = view().style({
                position: "relative",
                width: "100%",
                aspectRatio: "16 / 9",
                borderRadius: px(gRadius.item - 2),
                overflow: "hidden",
                background: "linear-gradient(150deg, #e9eef4, #c4cdd9)",
                flexShrink: "0",
            });
            if (op.preview === "monitor") {
                previewBox.add([
                    view().style({
                        position: "absolute",
                        left: "17%",
                        top: "20%",
                        width: "66%",
                        height: "50%",
                        borderRadius: "7px",
                        background: "linear-gradient(150deg, #45505f, #222a35)",
                        boxShadow: "inset 0 0 0 2px #ffffff40",
                    }),
                    view().style({
                        position: "absolute",
                        left: "46%",
                        top: "70%",
                        width: "8%",
                        height: "7%",
                        background: "#7c8795",
                    }),
                    view().style({
                        position: "absolute",
                        left: "34%",
                        top: "77%",
                        width: "32%",
                        height: "5%",
                        borderRadius: "3px",
                        background: "#95a0ae",
                    }),
                ]);
            } else {
                op.preview.style.width = "100%";
                op.preview.style.height = "100%";
                op.preview.style.display = "block";
                previewBox.add(op.preview);
                previews.push({ handle: op.source.id ?? "", canvas: op.preview });
            }

            const badge = view()
                .style({
                    position: "absolute",
                    top: "6px",
                    right: "6px",
                    width: "18px",
                    height: "18px",
                    borderRadius: "9px",
                    background: "#00aaff",
                    color: "#fff",
                    display: "none",
                    alignItems: "center",
                    justifyContent: "center",
                })
                .add(getIconXEl("check", { size: 12 }));
            previewBox.add(badge);

            const text = view("y").style({ gap: "1px", padding: "0 2px", minWidth: "0" });
            text.add(
                txt(op.title).style({
                    ...gTextStyle.body,
                    fontWeight: gTextStyle.weight.medium,
                    color: gTextStyle.color.primary,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                }),
            );
            if (op.detail) {
                text.add(
                    txt(op.detail).style({
                        ...gTextStyle.micro,
                        color: gTextStyle.color.secondary,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                    }),
                );
            }
            tileEl.add([previewBox, text]);
            tileEl.on("click", () => {
                if (!takeClick()) return;
                activate(tile);
            });
            const tile: ScreenCastPickerTile = {
                source: op.source,
                el: tileEl,
                setSelected: (selected) => {
                    tileEl.style({
                        borderColor: selected ? "#00aaff" : "transparent",
                        background: selected ? "#ffffffcc" : "#ffffff66",
                    });
                    badge.style({ display: selected ? "flex" : "none" });
                },
            };
            return tile;
        };

        const content = view("y").style({
            gap: px(sSize2.padding + 2),
            overflow: "auto",
            minHeight: "0",
        });
        // 远程控制总能选整块屏幕：客户端通常按显示器坐标算指针，整屏流才能一一对应；
        // 窗口流仍保留给只需要单个窗口的场景。
        const types: readonly ("monitor" | "window")[] = remote
            ? ["monitor", "window"]
            : request.types.length > 0
              ? request.types
              : ["monitor", "window"];
        const grid = view().style({
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(190px, 230px))",
            justifyContent: "center",
            gap: px(sSize2.padding + 2),
        });

        if (types.includes("monitor")) {
            grid.add(
                createTile({
                    source: { type: "monitor" },
                    title: "整个屏幕",
                    detail: remote ? "可以操作面板、窗口和桌面" : "包含所有窗口、面板和桌面",
                    preview: "monitor",
                }).el,
            );
        }

        if (types.includes("window")) {
            let added = 0;
            for (const candidate of listScreenCastWindowCandidates(host)) {
                const canvas = document.createElement("canvas");
                // 选择器整体随界面缩放放大，缩略图的后备分辨率也跟着提高，避免放大后发虚。
                canvas.width = Math.round(384 * (host.uiScale > 0 ? host.uiScale : 1));
                canvas.height = Math.round(216 * (host.uiScale > 0 ? host.uiScale : 1));
                grid.add(
                    createTile({
                        source: candidate.source,
                        title: candidate.title,
                        detail: candidate.detail,
                        preview: canvas,
                    }).el,
                );
                added += 1;
            }
            if (added === 0 && !types.includes("monitor")) {
                content.add(
                    txt(remote ? "没有可控制的窗口" : "没有可共享的窗口").style({
                        ...gTextStyle.caption,
                        color: gTextStyle.color.secondary,
                    }),
                );
            }
        }
        if (grid.el.childElementCount > 0) content.add(grid);

        const footer = view("x").style({
            alignItems: "center",
            gap: px(sSize2.padding),
            paddingTop: px(2),
        });
        footer.add([
            footerHint,
            button(txt("取消"))
                .style({
                    padding: "6px 14px",
                    borderRadius: "7px",
                    border: "1px solid #00000020",
                    background: "#fff",
                    color: gTextStyle.color.primary,
                    cursor: "pointer",
                    fontSize: "12px",
                })
                .on("click", () => {
                    if (!takeClick()) return;
                    finish();
                }),
        ]);
        if (remote || multiple) footer.add(confirmBtn);

        dialog.add([header, content, footer]);
        overlay.add(dialog);
        // 点击遮罩空白处等同取消；对话框内部的点击会冒泡到这里，需要排除。
        overlay.on("click", (event) => {
            if (!takeClick()) return;
            if (event.target === overlay.el) finish();
        });
        host.mount.add(overlay);
        refreshFooter();

        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                finish();
            } else if (event.key === "Enter" && (remote || multiple) && selection.size > 0) {
                event.preventDefault();
                if (remote) {
                    const tile = [...selection][0];
                    if (tile) finish([tile.source]);
                } else {
                    finish([...selection].map((tile) => tile.source));
                }
            }
        };
        document.addEventListener("keydown", onKey, true);
        cleanup.push(() => document.removeEventListener("keydown", onKey, true));

        if (previews.length > 0) previewFrame = nextFrame(drawPreviews);
    });
}
