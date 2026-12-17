/**
 * 统一时间源：齿轮动画、延迟、帧回调走同一个可换司机的时钟。
 *
 * 真实司机（生产）：齿轮吃「动画时间轴」（`setAnimationSpeed` 可加速，e2e 测试用）；
 * `now`/`delay` 是「世界时间」——等外部世界（客户端提交、进程）的超时不吃动画加速，
 * 否则加速测试会比真实应用更早走超时分支，行为失真。
 *
 * 虚拟司机（测试，`installVirtualClock`）：时间完全确定——`advance` 按时刻顺序触发到期
 * 延迟，`stepFrame` 过虚拟帧（120Hz 传 1000/120），逐帧断言没有真实 rAF 的抖动。
 */
import { AnimationGear, type Time, type TimeerHandler } from "myde-ui";

export type Cancel = () => void;

type ClockDriver = {
    /** 当前时刻（ms） */
    now(): number;
    /** 延迟触发，返回取消 */
    delay(ms: number, cb: () => void): Cancel;
    /** 下一帧回调，返回取消 */
    requestFrame(cb: () => void): Cancel;
};

/** 齿轮时间轴：真实司机下跟随动画速度倍率，虚拟司机下就是虚拟时刻 */
let gearTimeMs: () => number;

// ── 真实司机 ──
let animationSpeed = 1;
let realBase = Date.now();
let virtualBase = realBase;
const animNow = () => (animationSpeed === 1 ? Date.now() : virtualBase + (Date.now() - realBase) * animationSpeed);
gearTimeMs = animNow;

const realDriver: ClockDriver = {
    now: () => Date.now(),
    delay: (ms, cb) => {
        const id = setTimeout(cb, ms);
        return () => clearTimeout(id);
    },
    requestFrame: (cb) => {
        const id = requestAnimationFrame(cb);
        return () => cancelAnimationFrame(id);
    },
};

let driver: ClockDriver = realDriver;

/** 世界时间：真实司机=墙钟（不吃动画加速）；虚拟司机=虚拟时刻 */
export function now(): number {
    return driver.now();
}

/** 延迟触发，返回取消。真实司机下不吃动画加速：等外部世界的超时要保持真时间 */
export function delay(ms: number, cb: () => void): Cancel {
    return driver.delay(ms, cb);
}

/** 下一帧回调：真实司机=rAF；虚拟司机=下一次 stepFrame */
export function nextFrame(cb: () => void): Cancel {
    return driver.requestFrame(cb);
}

/** 测试加速：倍率作用于齿轮时间轴（动画时间），不影响 now/delay 的世界时间 */
export function setAnimationSpeed(next: number) {
    const value = Number.isFinite(next) && next >= 1 ? next : 1;
    virtualBase = animNow();
    realBase = Date.now();
    animationSpeed = value;
}

type GearOptions = NonNullable<ConstructorParameters<typeof AnimationGear>[1]>;

/**
 * 始终使用共享时钟；测试设置倍率后所有齿轮一起加速。
 *
 * 注意：`AnimationGear.moveTo` 会把 `onComplete` 直接写到传入的 transition 对象上。
 * 共享的 transition 常量要传克隆（`{ ...TRANSITION, onComplete }`），否则下一次
 * 无回调的 moveTo 会继承上一次的完成回调。
 */
export function createAnimationGear<T extends Record<string, number> = Record<string, number>>(
    initial: T,
    op?: Omit<GearOptions, "time">,
) {
    return new AnimationGear(initial, { ...op, time });
}

// ── 齿轮的 Time：getTimeMs 走齿轮时间轴，其余走当前司机 ──
const timerCancels = new Map<number, Cancel>();
let timerSeq = 0;

export const time: Time = {
    getTimeMs: () => gearTimeMs(),
    setTimeOut: (ms, callback) => {
        const id = ++timerSeq;
        timerCancels.set(
            id,
            driver.delay(ms, () => {
                timerCancels.delete(id);
                callback();
            }),
        );
        return id as unknown as TimeerHandler;
    },
    clearTimeOut: (handler) => {
        const id = handler as unknown as number;
        timerCancels.get(id)?.();
        timerCancels.delete(id);
    },
    reqNextFrame: (callback) => driver.requestFrame(callback),
};

// ── 虚拟司机 ──
export type VirtualClock = {
    /** 当前虚拟时刻 */
    now(): number;
    /** 推进虚拟时间：按时刻顺序触发到期的延迟（含回调里新排且同窗口内到期的） */
    advance(ms: number): void;
    /** 过一虚拟帧：先 advance(dtMs，缺省 1000/60)，再执行挂起的帧回调 */
    stepFrame(dtMs?: number): void;
    /** 卸载虚拟司机恢复真实司机；未触发的延迟和帧回调全部丢弃 */
    uninstall(): void;
};

/** 装虚拟司机：时间完全由 advance/stepFrame 推进，齿轮和延迟一起确定化 */
export function installVirtualClock(startMs = 0): VirtualClock {
    let virtualNow = startMs;
    let seq = 0;
    type VirtualTimer = { at: number; seq: number; cb: () => void; done: boolean };
    const timers: VirtualTimer[] = [];
    type VirtualFrame = { cb: () => void; done: boolean };
    let frameQueue: VirtualFrame[] = [];

    driver = {
        now: () => virtualNow,
        delay: (ms, cb) => {
            const timer: VirtualTimer = { at: virtualNow + Math.max(0, ms), seq: seq++, cb, done: false };
            timers.push(timer);
            return () => {
                timer.done = true;
            };
        },
        requestFrame: (cb) => {
            const frame: VirtualFrame = { cb, done: false };
            frameQueue.push(frame);
            return () => {
                frame.done = true;
            };
        },
    };
    gearTimeMs = () => virtualNow;

    /** 推进到 target：按（时刻，排程序）顺序触发到期延迟，最后对齐 target */
    const fireDue = (target: number) => {
        let fired = 0;
        for (;;) {
            let next: VirtualTimer | undefined;
            for (const timer of timers) {
                if (timer.done || timer.at > target) continue;
                if (!next || timer.at < next.at || (timer.at === next.at && timer.seq < next.seq)) next = timer;
            }
            if (!next) break;
            if (++fired > 10000) throw new Error("虚拟时钟一次推进触发了过多延迟：疑似 delay(0) 自我续排死循环");
            next.done = true;
            virtualNow = next.at;
            next.cb();
        }
        for (let i = timers.length - 1; i >= 0; i--) if (timers[i].done) timers.splice(i, 1);
        virtualNow = target;
    };

    return {
        now: () => virtualNow,
        advance: (ms) => fireDue(virtualNow + Math.max(0, ms)),
        stepFrame: (dtMs = 1000 / 60) => {
            fireDue(virtualNow + Math.max(0, dtMs));
            const queue = frameQueue;
            frameQueue = [];
            for (const frame of queue) if (!frame.done) frame.cb();
        },
        uninstall: () => {
            driver = realDriver;
            gearTimeMs = animNow;
            timers.length = 0;
            frameQueue = [];
        },
    };
}
