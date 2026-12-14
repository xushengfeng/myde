import { LoopbackAdapterManager } from "myde-remote-connect/loopback_adapter_manager";
import { describe, expect, it } from "vitest";
import { Connect } from "../connect";
import { createConnectPair, waitFor } from "../test_utils";
import type { EncodedFrame, FileSink, FileSource, VideoQuality, VideoSink, VideoSource } from "./index";
import { createAppClient } from "./index";
import { fail, ok, PROTOCOL_VERSIONS } from "./protocol";

async function createPair() {
    const { a, b } = await createConnectPair();
    const appA = createAppClient(a);
    const appB = createAppClient(b);

    const connected = (connect: Connect, targetId: string) =>
        new Promise<void>((resolve) => {
            if (connect.isConnected(targetId)) {
                resolve();
                return;
            }
            const off = connect.on("connected", (id) => {
                if (id !== targetId) return;
                off();
                resolve();
            });
        });

    await Promise.all([connected(a, "B"), connected(b, "A")]);
    await Promise.all([appA.ensurePeer("B"), appB.ensurePeer("A")]);

    return { a, b, appA, appB };
}

function pattern(size: number): Uint8Array {
    const data = new Uint8Array(size);
    for (let i = 0; i < size; i++) data[i] = i % 251;
    return data;
}

describe("connect app", () => {
    it("hello 统一协议版本", async () => {
        const { appA, appB } = await createPair();
        expect(appA.supports("B", "reg")).toBe(true);
        expect(appA.supports("B", "file")).toBe(true);
        expect(appA.supports("B", "video")).toBe(true);
        expect(appB.supports("A", "reg")).toBe(true);
        expect(appA.getPeer("B")?.versions).toEqual(PROTOCOL_VERSIONS);
    });

    it("icon 协议按块流式拉取图标", async () => {
        const { appA, appB } = await createPair();
        const bytes = pattern(700 * 1024);
        const readOffsets: number[] = [];
        appB.icon.setResolver((id) =>
            id === "big"
                ? {
                      mime: "image/png",
                      size: bytes.length,
                      read: async (offset, length) => {
                          readOffsets.push(offset);
                          return bytes.slice(offset, Math.min(bytes.length, offset + length));
                      },
                  }
                : undefined,
        );

        expect(appA.supports("B", "icon")).toBe(true);
        const result = await appA.icon.pull("B", "big");
        expect(result.mime).toBe("image/png");
        expect(result.size).toBe(bytes.length);
        const pulled = new Uint8Array(await result.blob.arrayBuffer());
        expect(Buffer.from(pulled).equals(Buffer.from(bytes))).toBe(true);
        expect(readOffsets.length).toBeGreaterThan(1);

        await expect(appA.icon.pull("B", "missing")).rejects.toThrow();
        await expect(appA.icon.pull("B", "big", { maxBytes: 1024 })).rejects.toThrow();
    });

    it("send 和 request 带协议版本", async () => {
        const { appA, appB } = await createPair();

        const got = Promise.withResolvers<unknown>();
        appB.on("reg", "ping", (event) => got.resolve(event.data));
        await appA.send("B", "reg", "ping", { value: 1 });
        expect(await got.promise).toEqual({ value: 1 });

        appB.onRequest("reg", "add", (request) => {
            const data = request.data as { a: number; b: number };
            return ok(data.a + data.b);
        });
        const result = await appA.request<number>("B", "reg", "add", { a: 2, b: 3 });
        expect(result).toEqual({ ok: true, data: 5 });

        appB.onRequest("reg", "deny", () => fail("DENIED", "no"));
        const denied = await appA.request("B", "reg", "deny");
        expect(denied.ok).toBe(false);
        expect(denied.error?.code).toBe("DENIED");
    });

    it("临时消息只转发文本", async () => {
        const { appA, appB } = await createPair();
        const got = Promise.withResolvers<{ from: string; text: string; time: number }>();
        appB.msg.onText((message) => got.resolve(message));
        await appA.msg.send("B", "hello");
        const message = await got.promise;
        expect(message.from).toBe("A");
        expect(message.text).toBe("hello");
        expect(typeof message.time).toBe("number");
        expect(appA.supports("B", "msg")).toBe(true);
    });

    it("文件按 offset 拉取并支持续传", async () => {
        const { appA, appB } = await createPair();
        const data = pattern(300 * 1024);
        const source: FileSource = {
            transferId: "file-1",
            size: data.byteLength,
            async read(offset, length) {
                return data.subarray(offset, offset + length);
            },
        };
        appB.file.register(source);

        const offers: Array<{ from: string; transferId: string }> = [];
        appA.file.onOffer((from, meta) => offers.push({ from, transferId: meta.transferId }));
        await appB.file.offer("A", { transferId: "file-1", name: "data.bin", size: data.byteLength });
        await waitFor(() => offers.length === 1);
        expect(offers[0]).toEqual({ from: "B", transferId: "file-1" });

        const received = new Uint8Array(data.byteLength);
        const sink: FileSink = {
            async open() {},
            async write(offset, chunk) {
                received.set(chunk, offset);
            },
            async close() {},
            abort() {},
        };
        const result = await appA.file.pull("B", { transferId: "file-1" }, sink);
        expect(result.received).toBe(data.byteLength);
        expect(received).toEqual(data);

        const resumed = new Uint8Array(data.byteLength);
        const resumeSink: FileSink = {
            async open(meta) {
                expect(meta.offset).toBe(100 * 1024);
                expect(meta.resume).toBe(true);
            },
            async write(offset, chunk) {
                resumed.set(chunk, offset);
            },
            async close() {},
            abort() {},
        };
        const resumedResult = await appA.file.pull("B", { transferId: "file-1", offset: 100 * 1024 }, resumeSink);
        expect(resumedResult.received).toBe(data.byteLength);
        expect(resumed.subarray(100 * 1024)).toEqual(data.subarray(100 * 1024));
    });

    it("视频订阅、关键帧和画质控制", async () => {
        const { appA, appB } = await createPair();

        let keyframes = 0;
        let quality: VideoQuality | undefined;
        let paused = false;
        const frames: EncodedFrame[] = [];

        const source: VideoSource = {
            accept(options) {
                return {
                    codec: options.codec,
                    width: 640,
                    height: 480,
                    fps: 30,
                    bitrate: 1_000_000,
                    epoch: 1,
                };
            },
            start(options, sink) {
                void (async () => {
                    for (let i = 0; i < 3; i++) {
                        await sink.write({
                            data: new Uint8Array([i, i + 1, i + 2]),
                            pts: i * 1000,
                            keyframe: i === 0,
                            codec: options.codec,
                            epoch: 1,
                            description: i === 0 ? "AQID" : undefined,
                        });
                    }
                })();
                return () => {
                    paused = true;
                };
            },
            requestKeyframe() {
                keyframes += 1;
            },
            setQuality(op) {
                quality = op;
            },
            pause() {
                paused = true;
            },
            resume() {
                paused = false;
            },
        };
        appB.video.onRequest(async () => source);

        const sink: VideoSink = {
            configure(meta) {
                expect(meta.codec).toBe("raw");
                expect(meta.width).toBe(640);
            },
            async write(frame) {
                frames.push(frame);
            },
            close() {},
        };
        const subscription = await appA.video.subscribe(
            "B",
            { windowId: "w1", codec: "raw", maxFps: 30, maxBitrate: 1_000_000 },
            sink,
        );
        await waitFor(() => frames.length === 3);
        expect(frames[0].keyframe).toBe(true);
        expect(frames[0].description).toBe("AQID");
        expect(frames[2].pts).toBe(2000);

        subscription.requestKeyframe();
        await waitFor(() => keyframes === 1);

        subscription.setQuality({ maxFps: 15, maxBitrate: 500_000 });
        await waitFor(() => quality?.maxFps === 15);
        expect(quality?.maxBitrate).toBe(500_000);

        subscription.pause();
        await waitFor(() => paused);
        subscription.resume();
        await waitFor(() => !paused);

        subscription.close();
        await waitFor(() => paused);
    });

    it("视频 backpressure 不会丢已编码帧", async () => {
        const { appA, appB } = await createPair();
        const received: number[] = [];
        let release: (() => void) | undefined;
        let sourceStarted = false;
        let sourceStopped = false;

        const source: VideoSource = {
            accept(options) {
                return {
                    codec: options.codec,
                    width: 16,
                    height: 16,
                    fps: 30,
                    bitrate: 1000,
                    epoch: 1,
                };
            },
            start(_options, sink) {
                sourceStarted = true;
                void (async () => {
                    for (let i = 0; i < 4; i++) {
                        await sink.write({
                            data: new Uint8Array([i]),
                            pts: i,
                            keyframe: i === 0,
                            codec: "raw",
                            epoch: 1,
                        });
                    }
                })().catch(() => {});
                return () => {
                    sourceStopped = true;
                };
            },
        };
        appB.video.onRequest(async () => source);

        const sink: VideoSink = {
            configure() {},
            async write(frame) {
                received.push(frame.data[0]);
                await new Promise<void>((resolve) => {
                    release = resolve;
                });
            },
            close() {},
        };
        const subscription = await appA.video.subscribe(
            "B",
            { windowId: "w1", codec: "raw", maxFps: 30, maxBitrate: 1000 },
            sink,
        );
        await waitFor(() => sourceStarted);
        await waitFor(() => received.length === 1);
        expect(received).toEqual([0]);
        release?.();
        await waitFor(() => received.length === 2);
        release?.();
        await waitFor(() => received.length === 3);
        release?.();
        await waitFor(() => received.length === 4);
        release?.();
        subscription.close();
        await waitFor(() => sourceStopped);
    });
});

describe("connect app multi-hop", () => {
    it("通过中间节点完成 hello 和 request", async () => {
        const manager = new LoopbackAdapterManager();
        const a = new Connect({ id: "A", adapter: () => manager.newAdapter() });
        const b = new Connect({ id: "B", adapter: () => manager.newAdapter() });
        const c = new Connect({ id: "C", adapter: () => manager.newAdapter() });

        a.setConnectionConfig({
            targetId: Connect.pointDeviceId("B"),
            from: Connect.pointId("A-B"),
            to: Connect.pointId("B-A"),
            remoteDeviceName: "B",
            cert: "",
        });
        b.setConnectionConfig({
            targetId: Connect.pointDeviceId("A"),
            from: Connect.pointId("B-A"),
            to: Connect.pointId("A-B"),
            remoteDeviceName: "A",
            cert: "",
        });
        b.setConnectionConfig({
            targetId: Connect.pointDeviceId("C"),
            from: Connect.pointId("B-C"),
            to: Connect.pointId("C-B"),
            remoteDeviceName: "C",
            cert: "",
        });
        c.setConnectionConfig({
            targetId: Connect.pointDeviceId("B"),
            from: Connect.pointId("C-B"),
            to: Connect.pointId("B-C"),
            remoteDeviceName: "B",
            cert: "",
        });

        const appA = createAppClient(a);
        const appC = createAppClient(c);
        await Promise.all([a.init(), b.init(), c.init()]);

        const connected = (connect: Connect, targetId: string) =>
            new Promise<void>((resolve) => {
                if (connect.isConnected(targetId)) {
                    resolve();
                    return;
                }
                const off = connect.on("connected", (id) => {
                    if (id !== targetId) return;
                    off();
                    resolve();
                });
            });

        await a.connect({ targetId: "B" });
        await b.connect({ targetId: "C" });
        await Promise.all([connected(a, "B"), connected(b, "A"), connected(b, "C"), connected(c, "B")]);
        await waitFor(() => a.getGlobalMap().some(([x, y]) => x === "B" && y === "C"));

        appC.onRequest("reg", "echo", (request) => ok(request.data));
        const result = await appA.request("C", "reg", "echo", { hello: "multi-hop" });
        expect(result).toEqual({ ok: true, data: { hello: "multi-hop" } });
    });

    it("同一个 Connect 共享 AppClient，并按引用计数释放", async () => {
        const { a } = await createConnectPair();
        const one = createAppClient(a);
        const two = createAppClient(a);
        expect(two).toBe(one);
        one.dispose();
        expect(one.isDisposed()).toBe(false);
        two.dispose();
        expect(one.isDisposed()).toBe(true);
    });
});
