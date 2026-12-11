import { describe, expect, it } from "vitest";
import { parseDdcDetectOutput, parseDdcVcp } from "../ddc";

describe("parseDdcVcp", () => {
    it("解析连续型特性", () => {
        expect(
            parseDdcVcp(
                "VCP code 0x0c (Color temperature request): continuous, current value = 6500, max value = 10000",
                0x0c,
            ),
        ).toEqual({ current: 6500, max: 10000 });
    });

    it("解析 RGB gain 并忽略其他 VCP", () => {
        const text = [
            "VCP code 0x10 (Brightness): current value = 50, max value = 100",
            "VCP code 0x16 (Video gain: Red): current value = 80, max value = 100",
        ].join("\n");
        expect(parseDdcVcp(text, 0x16)).toEqual({ current: 80, max: 100 });
        expect(parseDdcVcp(text, 0x0c)).toBeUndefined();
    });

    it("不支持的特性返回 undefined", () => {
        expect(
            parseDdcVcp("VCP code 0x0c (Color temperature request): Unsupported feature code", 0x0c),
        ).toBeUndefined();
    });
});

describe("parseDdcDetectOutput", () => {
    it("解析 DRM connector id，用于和 wrap 合并", () => {
        const [entry] = parseDdcDetectOutput(`Display 1
   I2C bus:          /dev/i2c-11
   DRM connector:    card0-eDP-1
   drm_connector_id: 516
   Monitor:          CSW:MNE007ZA3-5:
`);
        expect(entry).toMatchObject({
            bus: 11,
            connector: "card0-eDP-1",
            connectorId: 516,
            monitor: "CSW:MNE007ZA3-5:",
        });
    });
});
