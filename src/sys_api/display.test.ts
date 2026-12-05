import { describe, expect, it } from "vitest";
import { display, type Screen } from "./display";

function createDisplay() {
    const sent: Buffer[] = [];
    const instance = new display();
    instance.setType("desktop");
    // 只测消息匹配，不需要真的建连
    (instance as unknown as { socket: { write(chunk: Buffer): boolean } }).socket = {
        write(chunk) {
            sent.push(chunk);
            return true;
        },
    };
    return {
        instance,
        sent,
        receive(message: object) {
            (instance as unknown as { handleMessage(message: object): void }).handleMessage(message);
        },
    };
}

const firstScreens: Screen[] = [{ name: "first", width: 1920, height: 1080, refresh_rate: 60 }];
const secondScreens: Screen[] = [{ name: "second", width: 2560, height: 1440, refresh_rate: 120 }];

describe("display", () => {
    it("按请求顺序匹配同类型响应，不互相覆盖", async () => {
        const { instance, sent, receive } = createDisplay();

        const first = instance.getScreens();
        const second = instance.getScreens();
        expect(sent).toHaveLength(2);

        // 先到的响应属于先发出的请求
        receive({ type: "Screens", screens: firstScreens });
        await expect(first).resolves.toEqual(firstScreens);

        let secondResolved = false;
        void second.then(() => {
            secondResolved = true;
        });
        await Promise.resolve();
        expect(secondResolved).toBe(false);

        receive({ type: "Screens", screens: secondScreens });
        await expect(second).resolves.toEqual(secondScreens);
    });

    it("renderToScreen 使用 wrap 的 transform 字段", async () => {
        const { instance, sent, receive } = createDisplay();

        const rendered = instance.renderToScreen(0, { x: 0, y: 0, width: 800, height: 600 }, { rotation: 90 });
        const message = JSON.parse(sent[0].subarray(4).toString("utf8"));
        expect(message).toMatchObject({
            type: "RenderToScreen",
            screen_index: 0,
            rect: { x: 0, y: 0, width: 800, height: 600 },
            transform: { rotation: 90 },
        });
        expect(message).not.toHaveProperty("transforms");

        receive({ type: "RenderedToScreen", screen_index: 0 });
        await expect(rendered).resolves.toBeUndefined();
    });

    it("Error 会拒绝所有等待中的请求", async () => {
        const { instance, receive } = createDisplay();

        const first = instance.getScreens();
        const second = instance.getScreens();
        receive({ type: "Error", message: "boom" });

        await expect(first).rejects.toThrow("boom");
        await expect(second).rejects.toThrow("boom");
    });
});
