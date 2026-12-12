// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDropdown } from "../src/dropdown";

function mount(options: { name: string; value: string }[], value: string, set = vi.fn()) {
    const dropdown = createDropdown(options, () => value, set);
    document.body.appendChild(dropdown.el.el);
    const trigger = dropdown.el.el.querySelector<HTMLElement>("[data-dropdown-trigger]");
    const list = dropdown.el.el.querySelector<HTMLElement>("[data-dropdown-list]");
    if (!trigger || !list) throw new Error("dropdown parts missing");
    return { dropdown, trigger, list, set };
}

describe("自绘下拉框", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
    });

    it("展开列表，选择后回写并收起", () => {
        const { trigger, list, set, dropdown } = mount(
            [
                { name: "1280 × 720", value: "1280x720" },
                { name: "1920 × 1080", value: "1920x1080" },
            ],
            "1280x720",
        );
        expect(list.style.display).toBe("none");
        trigger.click();
        expect(list.style.display).toBe("flex");
        const items = [...list.querySelectorAll<HTMLElement>("[data-dropdown-item]")];
        expect(items.length).toBe(2);

        items[1].click();
        expect(set).toHaveBeenCalledWith("1920x1080");
        expect(list.style.display).toBe("none");
        expect(trigger.textContent).toContain("1920 × 1080");
        dropdown.dispose();
    });

    it("setOptions / setValue 更新标签和已展开的列表", () => {
        const { trigger, list, dropdown } = mount([{ name: "60 Hz", value: "60" }], "60");
        trigger.click();
        dropdown.setOptions([
            { name: "60 Hz", value: "60" },
            { name: "120 Hz", value: "120" },
        ]);
        dropdown.setValue("120");
        const items = [...list.querySelectorAll<HTMLElement>("[data-dropdown-item]")];
        expect(items.map((item) => item.textContent)).toEqual(["60 Hz", "120 Hz"]);
        expect(trigger.textContent).toContain("120 Hz");
        dropdown.dispose();
    });

    it("点击外部收起，已经展开时再点按钮也收起", () => {
        const { trigger, list, dropdown } = mount([{ name: "A", value: "a" }], "a");
        trigger.click();
        expect(list.style.display).toBe("flex");
        document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        expect(list.style.display).toBe("none");

        trigger.click();
        expect(list.style.display).toBe("flex");
        trigger.click();
        expect(list.style.display).toBe("none");
        dropdown.dispose();
    });

    it("空选项显示占位", () => {
        const { trigger, list, dropdown } = mount([], "");
        trigger.click();
        expect(list.textContent).toContain("没有可选项");
        dropdown.dispose();
    });
});
