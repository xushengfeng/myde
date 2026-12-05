import type { AppClient, AppTarget } from "./client";

/** 临时消息：不持久化、不补发，连接断开即丢。 */
export interface AppTextMessage {
    text: string;
    time: number;
}

export interface IncomingTextMessage extends AppTextMessage {
    /** connect 路由里的原始发送设备 id */
    from: string;
}

/** 互联设备之间的轻量临时消息；只负责文本，不涉及聊天记录。 */
export class MsgProtocol {
    constructor(private readonly app: AppClient) {}

    async send(target: AppTarget, text: string, op?: { time?: number }): Promise<void> {
        await this.app.send(target, "msg", "text", {
            text,
            time: op?.time ?? Date.now(),
        } satisfies AppTextMessage);
    }

    onText(handler: (message: IncomingTextMessage) => void): () => void {
        return this.app.on<Partial<AppTextMessage>>("msg", "text", (event) => {
            const text = event.data?.text;
            if (typeof text !== "string" || text.length === 0) return;
            handler({
                from: event.from,
                text,
                time: typeof event.data?.time === "number" ? event.data.time : Date.now(),
            });
        });
    }
}
