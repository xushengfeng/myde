/**
 * WebCodecs 视频 codec 能力探测与协商。
 *
 * 两端各自探测自己“能编/能解”的 codec，并按硬件加速优先排序；
 * 订阅时接收方把自己的解码列表发给源端，源端再和编码列表求交。
 *
 * 注意：这里只使用 WebCodecs 的 isConfigSupported + hardwareAcceleration 提示。
 * Chromium 把 "prefer-hardware" 当作硬性要求，不支持硬件时返回 false，
 * 因此可以用它区分硬件和软件实现。
 */

import type { VideoCodecCapability } from "./protocol";

export interface VideoCodecQuery {
    width: number;
    height: number;
    bitrate?: number;
    framerate?: number;
}

type CodecFamily = "av1" | "hevc" | "avc" | "vp9" | "vp8";

type Candidate = {
    codec: string;
    family: CodecFamily;
};

/**
 * 同一 family 内高等级在前，探测时会按实际分辨率过滤不支持的等级。
 * family 顺序也是同等硬件条件下的画质/压缩率顺序。
 */
const CANDIDATES: Candidate[] = [
    { codec: "av01.0.12M.08", family: "av1" },
    { codec: "av01.0.08M.08", family: "av1" },
    { codec: "av01.0.05M.08", family: "av1" },
    { codec: "hvc1.1.6.L150.B0", family: "hevc" },
    { codec: "hvc1.1.6.L120.B0", family: "hevc" },
    { codec: "avc1.640033", family: "avc" },
    { codec: "avc1.640028", family: "avc" },
    { codec: "avc1.42001f", family: "avc" },
    { codec: "vp09.00.62.08", family: "vp9" },
    { codec: "vp09.00.61.08", family: "vp9" },
    { codec: "vp09.00.60.08", family: "vp9" },
    { codec: "vp09.00.51.08", family: "vp9" },
    { codec: "vp09.00.50.08", family: "vp9" },
    { codec: "vp09.00.40.08", family: "vp9" },
    { codec: "vp09.00.10.08", family: "vp9" },
    { codec: "vp8", family: "vp8" },
];

const encoderCache = new Map<string, Promise<VideoCodecCapability[]>>();
const decoderCache = new Map<string, Promise<VideoCodecCapability[]>>();

const FAMILY_BY_CODEC = new Map(CANDIDATES.map((candidate) => [candidate.codec, candidate.family]));

/** 没有硬件编码时优先用单位像素更省的 VP9，其次 VP8；H.264 软件编码在大分辨率下更慢。 */
const SOFTWARE_ENCODER_RANK: Record<CodecFamily, number> = {
    vp9: 0,
    vp8: 1,
    avc: 2,
    av1: 3,
    hevc: 4,
};

function queryKey(prefix: string, q: VideoCodecQuery): string {
    return [
        prefix,
        Math.max(1, Math.round(q.width)),
        Math.max(1, Math.round(q.height)),
        Math.max(0, Math.round(q.bitrate ?? 0)),
        Math.max(0, Math.round(q.framerate ?? 0)),
    ].join(":");
}

/** H.264/HEVC 默认用 Annex B；如果硬件只支持 AVC/HEVC 格式，则返回空附加项，由帧携带 description。 */
export function encoderCodecExtras(codec: string, bitstream?: "annexb" | "avc" | "hevc"): Record<string, unknown> {
    if (codec.startsWith("avc1") || codec.startsWith("avc3")) {
        return bitstream === "avc" ? {} : { avc: { format: "annexb" } };
    }
    if (codec.startsWith("hvc1") || codec.startsWith("hev1")) {
        return bitstream === "hevc" ? {} : { hevc: { format: "annexb" } };
    }
    return {};
}

function isHardware(support: { supported?: boolean } | null | undefined): boolean {
    return support?.supported === true;
}

async function probeEncoder(candidate: Candidate, q: VideoCodecQuery): Promise<VideoCodecCapability | undefined> {
    if (typeof VideoEncoder === "undefined") return undefined;
    const base = {
        codec: candidate.codec,
        width: Math.max(1, Math.round(q.width)),
        height: Math.max(1, Math.round(q.height)),
        bitrate: Math.max(1, q.bitrate ?? 2_000_000),
        framerate: Math.max(1, q.framerate ?? 30),
    };
    const formats: Array<"annexb" | "avc" | "hevc"> =
        candidate.family === "avc" ? ["annexb", "avc"] : candidate.family === "hevc" ? ["annexb", "hevc"] : [];
    const supported = async (config: Record<string, unknown>): Promise<boolean> => {
        try {
            return isHardware(await VideoEncoder.isConfigSupported(config as unknown as VideoEncoderConfig));
        } catch {
            return false;
        }
    };
    // 有些硬件编码器只接受默认 quality，不接受 realtime；两种都探测，选中后按实际支持的配置初始化
    for (const latencyMode of ["realtime", "quality"] as const) {
        for (const bitstream of formats.length > 0 ? formats : [undefined]) {
            const hardware = await supported({
                ...base,
                hardwareAcceleration: "prefer-hardware",
                ...(latencyMode === "realtime" ? { latencyMode } : {}),
                ...(bitstream ? encoderCodecExtras(candidate.codec, bitstream) : {}),
            });
            if (hardware) return { codec: candidate.codec, hardware: true, latencyMode, bitstream };
        }
    }
    if (candidate.family === "av1" || candidate.family === "hevc") return undefined;
    for (const latencyMode of ["realtime", "quality"] as const) {
        for (const bitstream of formats.length > 0 ? formats : [undefined]) {
            const software = await supported({
                ...base,
                hardwareAcceleration: "no-preference",
                ...(latencyMode === "realtime" ? { latencyMode } : {}),
                ...(bitstream ? encoderCodecExtras(candidate.codec, bitstream) : {}),
            });
            if (software) return { codec: candidate.codec, hardware: false, latencyMode, bitstream };
        }
    }
    return undefined;
}

async function probeDecoder(candidate: Candidate, q: VideoCodecQuery): Promise<VideoCodecCapability | undefined> {
    if (typeof VideoDecoder === "undefined") return undefined;
    const base = {
        codec: candidate.codec,
        codedWidth: Math.max(1, Math.round(q.width)),
        codedHeight: Math.max(1, Math.round(q.height)),
        optimizeForLatency: true,
    };
    try {
        const hardware = await VideoDecoder.isConfigSupported({
            ...base,
            hardwareAcceleration: "prefer-hardware",
        });
        if (isHardware(hardware)) return { codec: candidate.codec, hardware: true };
        const software = await VideoDecoder.isConfigSupported({
            ...base,
            hardwareAcceleration: "no-preference",
        });
        if (isHardware(software)) return { codec: candidate.codec, hardware: false };
    } catch {
        // 无效 codec 字符串或平台不支持
    }
    return undefined;
}

function hardwareFirst(
    entries: Array<{ capability: VideoCodecCapability; order: number }>,
    kind: "encoder" | "decoder",
): VideoCodecCapability[] {
    const softwareRank = (codec: string) => {
        if (kind !== "encoder") return 0;
        const family = FAMILY_BY_CODEC.get(codec);
        return family ? SOFTWARE_ENCODER_RANK[family] : 0;
    };
    return entries
        .sort((a, b) => {
            const hardware = Number(b.capability.hardware === true) - Number(a.capability.hardware === true);
            if (hardware !== 0) return hardware;
            if (a.capability.hardware !== true) {
                const software = softwareRank(a.capability.codec) - softwareRank(b.capability.codec);
                if (software !== 0) return software;
            }
            return a.order - b.order;
        })
        .map((entry) => entry.capability);
}

async function rank(
    cache: Map<string, Promise<VideoCodecCapability[]>>,
    key: string,
    kind: "encoder" | "decoder",
    probe: (candidate: Candidate) => Promise<VideoCodecCapability | undefined>,
): Promise<VideoCodecCapability[]> {
    const cached = cache.get(key);
    if (cached) return cached;
    const task = (async () => {
        const results = await Promise.all(CANDIDATES.map(probe));
        const entries: Array<{ capability: VideoCodecCapability; order: number }> = [];
        results.forEach((capability, order) => {
            if (capability) entries.push({ capability, order });
        });
        return hardwareFirst(entries, kind);
    })();
    cache.set(key, task);
    return task;
}

/** 本机可编码的 codec：硬件优先；纯软件时优先单位像素更省的 VP9/VP8。 */
export function encoderCodecsFor(q: VideoCodecQuery): Promise<VideoCodecCapability[]> {
    return rank(encoderCache, queryKey("enc", q), "encoder", (candidate) => probeEncoder(candidate, q));
}

/** 本机可解码的 codec：硬件优先，其次按压缩率/画质顺序。 */
export function decoderCodecsFor(q: VideoCodecQuery): Promise<VideoCodecCapability[]> {
    return rank(decoderCache, queryKey("dec", q), "decoder", (candidate) => probeDecoder(candidate, q));
}

/**
 * 从两端列表里选共同 codec：
 * 先比硬件层级（两端都硬件 > 只有编码硬件 > 只有解码硬件 > 都软件），
 * 同层再比两端各自的排序位置之和。
 */
export function selectVideoCodec(
    encoders: VideoCodecCapability[],
    decoders: VideoCodecCapability[],
): VideoCodecCapability | undefined {
    if (encoders.length === 0 || decoders.length === 0) return undefined;
    const decoderIndex = new Map<string, number>();
    const decoderHardware = new Map<string, boolean>();
    decoders.forEach((entry, index) => {
        if (decoderIndex.has(entry.codec)) return;
        decoderIndex.set(entry.codec, index);
        decoderHardware.set(entry.codec, entry.hardware === true);
    });

    let best:
        | {
              capability: VideoCodecCapability;
              tier: number;
              score: number;
          }
        | undefined;
    encoders.forEach((encoder, encoderIndex) => {
        const index = decoderIndex.get(encoder.codec);
        if (index === undefined) return;
        const bothHardware = encoder.hardware === true && decoderHardware.get(encoder.codec) === true;
        // 层级：两端都硬件 > 只有编码硬件 > 只有解码硬件 > 都软件。
        // 源端要同时采集/编码，硬件编码对发送端卡顿更关键，所以排在解码硬件之前。
        const tier = bothHardware
            ? 0
            : encoder.hardware === true
              ? 1
              : decoderHardware.get(encoder.codec) === true
                ? 2
                : 3;
        const score = encoderIndex + index;
        if (!best || tier < best.tier || (tier === best.tier && score < best.score)) {
            best = { capability: encoder, tier, score };
        }
    });
    return best?.capability;
}

/** 测试用：清空按尺寸/码率缓存的能力探测结果。 */
export function clearVideoCodecCache(): void {
    encoderCache.clear();
    decoderCache.clear();
}
