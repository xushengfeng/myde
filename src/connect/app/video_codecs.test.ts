import { afterEach, describe, expect, it, vi } from "vitest";
import { clearVideoCodecCache, decoderCodecsFor, encoderCodecsFor, selectVideoCodec } from "./video_codecs";

afterEach(() => {
    vi.unstubAllGlobals();
    clearVideoCodecCache();
});

describe("video codec negotiation", () => {
    it("优先选择两端都能硬件的共同 codec", () => {
        const encoders = [
            { codec: "av01.0.12M.08", hardware: false },
            { codec: "avc1.640028", hardware: true },
        ];
        const decoders = [
            { codec: "av01.0.12M.08", hardware: true },
            { codec: "avc1.640028", hardware: true },
        ];
        expect(selectVideoCodec(encoders, decoders)?.codec).toBe("avc1.640028");
    });

    it("都硬件时按两端排序之和选择共同项", () => {
        const encoders = [
            { codec: "av01.0.12M.08", hardware: true },
            { codec: "avc1.640028", hardware: true },
        ];
        const decoders = [
            { codec: "avc1.640028", hardware: true },
            { codec: "vp8", hardware: false },
            { codec: "av01.0.12M.08", hardware: true },
        ];
        // AV1: 编码第 0、解码第 2；H.264: 编码第 1、解码第 0，排序和更小
        expect(selectVideoCodec(encoders, decoders)?.codec).toBe("avc1.640028");
    });

    it("只有编码硬件优先于只有解码硬件", () => {
        const encoders = [
            { codec: "vp8", hardware: true },
            { codec: "avc1.640028", hardware: false },
        ];
        const decoders = [
            { codec: "avc1.640028", hardware: true },
            { codec: "vp8", hardware: false },
        ];
        expect(selectVideoCodec(encoders, decoders)?.codec).toBe("vp8");
    });

    it("没有共同 codec 时返回 undefined", () => {
        expect(selectVideoCodec([{ codec: "vp8", hardware: false }], [{ codec: "avc1.640028" }])).toBeUndefined();
    });

    it("探测编码能力时硬件优先，并缓存同尺寸结果", async () => {
        const calls: string[] = [];
        vi.stubGlobal("VideoEncoder", {
            isConfigSupported: async (config: { codec: string; hardwareAcceleration?: string }) => {
                calls.push(`${config.codec}:${config.hardwareAcceleration}`);
                return {
                    supported:
                        (config.codec === "vp8" && config.hardwareAcceleration === "no-preference") ||
                        (config.codec === "avc1.640028" && config.hardwareAcceleration === "prefer-hardware"),
                };
            },
        });

        const query = { width: 1920, height: 1080, bitrate: 4_000_000, framerate: 30 };
        const encoders = await encoderCodecsFor(query);
        expect(encoders.map((entry) => entry.codec)).toEqual(["avc1.640028", "vp8"]);
        expect(encoders[0].hardware).toBe(true);
        expect(encoders[1].hardware).toBe(false);

        const before = calls.length;
        await encoderCodecsFor(query);
        expect(calls.length).toBe(before);
    });

    it("AV1/HEVC 软件编码不进入实时列表，硬件可用时才入选", async () => {
        vi.stubGlobal("VideoEncoder", {
            isConfigSupported: async (config: { codec: string; hardwareAcceleration?: string }) => ({
                supported:
                    config.hardwareAcceleration === "no-preference" &&
                    (config.codec === "av01.0.12M.08" || config.codec === "hvc1.1.6.L150.B0" || config.codec === "vp8"),
            }),
        });

        const encoders = await encoderCodecsFor({ width: 1280, height: 720 });
        expect(encoders.map((entry) => entry.codec)).toEqual(["vp8"]);
    });

    it("没有硬件时软件编码优先 VP9/VP8，而不是 OpenH264", async () => {
        vi.stubGlobal("VideoEncoder", {
            isConfigSupported: async (config: { codec: string; hardwareAcceleration?: string }) => ({
                supported:
                    config.hardwareAcceleration === "no-preference" &&
                    (config.codec === "vp8" || config.codec.startsWith("vp09") || config.codec.startsWith("avc1")),
            }),
        });

        const encoders = await encoderCodecsFor({ width: 1280, height: 720 });
        expect(encoders[0].codec.startsWith("vp09")).toBe(true);
        const vp8 = encoders.findIndex((entry) => entry.codec === "vp8");
        const avc = encoders.findIndex((entry) => entry.codec.startsWith("avc1"));
        expect(vp8).toBeGreaterThanOrEqual(0);
        expect(avc).toBeGreaterThan(vp8);
    });

    it("探测解码能力时同样按硬件优先排序", async () => {
        vi.stubGlobal("VideoDecoder", {
            isConfigSupported: async (config: { codec: string; hardwareAcceleration?: string }) => ({
                supported:
                    (config.codec === "vp8" && config.hardwareAcceleration === "no-preference") ||
                    (config.codec === "hvc1.1.6.L120.B0" && config.hardwareAcceleration === "prefer-hardware"),
            }),
        });

        const decoders = await decoderCodecsFor({ width: 1280, height: 720 });
        expect(decoders.map((entry) => entry.codec)).toEqual(["hvc1.1.6.L120.B0", "vp8"]);
        expect(decoders[0].hardware).toBe(true);
        expect(decoders[1].hardware).toBe(false);
    });
});
