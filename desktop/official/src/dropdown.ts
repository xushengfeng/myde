// 设置/桌面自绘下拉框：原生 <select> 的弹出层由浏览器绘制，桌面合成输入点不到，
// 这里用普通 DOM 列表实现，打开时向右下展开，空间不够时向上翻。
import { txt, view } from "dkh-ui";

export type DropdownOption = { name: string; value: string };

export type Dropdown = {
    el: ReturnType<typeof view>;
    setOptions(options: DropdownOption[]): void;
    setValue(value: string): void;
    dispose(): void;
};

export function createDropdown(
    options: DropdownOption[],
    get: () => string,
    set: (value: string) => void,
    width = "190px",
): Dropdown {
    let items = options;
    let value = get();
    let open = false;
    let outside: ((e: PointerEvent) => void) | undefined;

    const label = txt("").style({
        minWidth: "0",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        flexGrow: "1",
    });
    const chevron = view().style({
        width: "0",
        height: "0",
        borderLeft: "4px solid transparent",
        borderRight: "4px solid transparent",
        borderTop: "5px solid #00000066",
        flexShrink: "0",
        transition: "transform 0.15s ease",
    });
    const buttonEl = view("x")
        .style({
            width: "100%",
            height: "32px",
            padding: "0 10px",
            boxSizing: "border-box",
            borderRadius: "8px",
            border: "1px solid #00000024",
            background: "#fff",
            cursor: "pointer",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            fontSize: "12px",
        })
        .data({ "dropdown-trigger": "1" })
        .add([label, chevron]);

    const list = view("y")
        .style({
            position: "absolute",
            left: "0",
            right: "0",
            padding: "4px",
            borderRadius: "8px",
            border: "1px solid #0000001f",
            background: "#fff",
            boxShadow: "0 8px 24px #00000029",
            zIndex: "30",
            maxHeight: "220px",
            overflowY: "auto",
            display: "none",
            gap: "1px",
        })
        .data({ "dropdown-list": "1" });

    const root = view()
        .style({ position: "relative", width, flexShrink: "0" })
        .data({ dropdown: "1" })
        .add([buttonEl, list]);

    const renderLabel = () => {
        const item = items.find((i) => i.value === value);
        label.sv(item?.name ?? value);
    };

    const renderList = () => {
        list.clear();
        if (items.length === 0) {
            list.add(txt("没有可选项").style({ padding: "6px 8px", fontSize: "12px", opacity: "0.5" }));
            return;
        }
        for (const item of items) {
            const selected = item.value === value;
            list.add(
                view("x")
                    .style({
                        padding: "6px 8px",
                        borderRadius: "6px",
                        cursor: "pointer",
                        alignItems: "center",
                        fontSize: "12px",
                        whiteSpace: "nowrap",
                        background: selected ? "#00aaff14" : "transparent",
                        fontWeight: selected ? "600" : "400",
                    })
                    .data({ "dropdown-item": "1" })
                    .add(txt(item.name))
                    .on("click", () => {
                        value = item.value;
                        renderLabel();
                        close();
                        set(value);
                    }),
            );
        }
    };

    function close() {
        if (!open) return;
        open = false;
        list.style({ display: "none" });
        chevron.style({ transform: "none" });
        if (outside) {
            window.removeEventListener("pointerdown", outside, true);
            outside = undefined;
        }
    }

    function openList() {
        if (open) return;
        value = get();
        renderLabel();
        renderList();
        open = true;
        const rect = buttonEl.el.getBoundingClientRect();
        // 用标记的容器（设置内容区/文件选择器）判断空间，窗口本身可能比视口小
        const boundary = root.el.closest<HTMLElement>("[data-dropdown-boundary]");
        const bounds = boundary?.getBoundingClientRect();
        const top = bounds?.top ?? 0;
        const bottom = bounds?.bottom ?? window.innerHeight;
        const below = bottom - rect.bottom;
        const above = rect.top - top;
        const flipUp = below < 200 && above > below;
        const space = flipUp ? above : below;
        list.style({
            display: "flex",
            top: flipUp ? "auto" : "calc(100% + 4px)",
            bottom: flipUp ? "calc(100% + 4px)" : "auto",
            maxHeight: `${Math.max(80, Math.min(220, space - 8))}px`,
        });
        chevron.style({ transform: flipUp ? "rotate(180deg)" : "none" });
        outside = (e) => {
            if (!root.el.contains(e.target as Node)) close();
        };
        window.addEventListener("pointerdown", outside, true);
    }

    buttonEl.on("click", () => {
        if (open) close();
        else openList();
    });
    renderLabel();

    return {
        el: root,
        setOptions(next: DropdownOption[]) {
            items = next;
            renderLabel();
            if (open) renderList();
        },
        setValue(next: string) {
            value = next;
            renderLabel();
            if (open) renderList();
        },
        dispose: close,
    };
}
