/**
 * InputManager - 设备管理器
 */

import { EventEmitter } from "node:events";
import { InputDevice } from "./device.ts";
import { convertDeviceInfo, type RustMessage } from "./protocol.ts";
import { type ErrorCode, err, okVoid, type Result } from "./result.ts";
import { RustBridge } from "./subprocess.ts";
import type {
  DeviceAccess,
  DeviceInfo,
  InputManagerEvents,
  InputManagerOptions,
  KeyboardLeds,
} from "./types.ts";

/** 输入设备管理器 */
export class InputManager extends EventEmitter {
  private bridge: RustBridge;
  private devices = new Map<string, InputDevice>();
  private initialized = false;
  private deviceAccess: DeviceAccess;
  /** Rust 侧实际生效的打开方式 */
  private accessMode: "logind" | "direct" | "none" = "none";
  private accessError: string | undefined;
  /** 首次 device_list 到达（init 等它，保证 getDevices/getAccessMode 可用） */
  private onFirstDeviceList: (() => void) | undefined;

  constructor(options: InputManagerOptions = {}) {
    super();
    this.deviceAccess = options.deviceAccess ?? "auto";
    this.bridge = new RustBridge(this.deviceAccess);
  }

  /** 构造时指定的设备打开方式 */
  getDeviceAccess(): DeviceAccess {
    return this.deviceAccess;
  }

  /** 实际生效的设备打开方式（device_list 后可用） */
  getAccessMode(): "logind" | "direct" | "none" {
    return this.accessMode;
  }

  /** 回退到 direct 时 logind 不可用的原因 */
  getAccessError(): string | undefined {
    return this.accessError;
  }

  /**
   * 初始化管理器，启动 Rust 子进程
   */
  async init(): Promise<Result<void>> {
    if (this.initialized) {
      return okVoid();
    }

    // 设置消息处理器
    this.bridge.onMessage((msg) => this.handleMessage(msg));

    // 启动子进程
    const spawnResult = this.bridge.spawn();
    if (!spawnResult.ok) {
      return spawnResult;
    }

    this.initialized = true;

    // 等初始设备列表（含 access_mode）到达再返回；读取失败时最多等 2s
    const firstList = new Promise<void>((resolve) => {
      this.onFirstDeviceList = resolve;
    });
    await Promise.race([
      firstList,
      new Promise<void>((resolve) => {
        setTimeout(resolve, 2000).unref?.();
      }),
    ]);
    return okVoid();
  }

  /**
   * 处理从 Rust 收到的消息
   */
  private handleMessage(msg: RustMessage) {
    switch (msg.type) {
      case "device_list": {
        this.onFirstDeviceList?.();
        this.onFirstDeviceList = undefined;
        this.accessMode = msg.access_mode;
        this.accessError = msg.access_error;
        // 设备列表是完整快照：补齐新增，清掉已经不存在的设备（避免漏掉移除事件）
        const listed = new Set<string>();
        for (const rustDevice of msg.devices) {
          if (!rustDevice.path) continue;
          const info = convertDeviceInfo(rustDevice);
          listed.add(info.path);
          this.addDevice(info);
        }
        // /proc 解析失败时会带一个 path 为空的错误项，此时不做删除
        if (msg.devices.every((device) => device.path)) {
          for (const path of this.devices.keys()) {
            if (!listed.has(path)) this.removeDevice(path);
          }
        }
        break;
      }

      case "device_added": {
        const info = convertDeviceInfo(msg.device);
        this.addDevice(info);
        break;
      }

      case "device_removed": {
        this.removeDevice(msg.path);
        break;
      }

      case "input_event": {
        const device = this.devices.get(msg.path);
        if (device) {
          device.handleRawEvent({
            devicePath: msg.path,
            type: msg.event_type,
            code: msg.code,
            value: msg.value,
            timestamp: BigInt(msg.timestamp_sec) * 1000000n + BigInt(msg.timestamp_usec),
          });
        }
        break;
      }

      case "error": {
        this.emit("error", {
          code: msg.code as ErrorCode,
          message: msg.message,
          detail: msg.detail,
        });
        break;
      }

      case "ok":
        // 命令成功响应，忽略
        break;
    }
  }

  /**
   * 添加设备
   */
  private addDevice(info: DeviceInfo) {
    if (this.devices.has(info.path)) {
      return; // 已存在
    }

    const device = new InputDevice(info, (cmd) => this.bridge.send(cmd));
    this.devices.set(info.path, device);
    this.emit("deviceAdded", info);
  }

  /**
   * 移除设备
   */
  private removeDevice(path: string) {
    const device = this.devices.get(path);
    if (device) {
      device.destroy();
      this.devices.delete(path);
      this.emit("deviceRemoved", path);
    }
  }

  /**
   * 设置物理键盘的 CapsLock / NumLock 指示灯。
   *
   * 只对正在读取的设备生效；`paths` 缺省为全部设备（不支持 LED 的设备会被内核忽略）。
   */
  setLeds(leds: KeyboardLeds, paths?: string[]): Result<void> {
    return this.bridge.send({
      type: "set_leds",
      caps_lock: leds.capsLock,
      num_lock: leds.numLock,
      ...(paths ? { paths } : {}),
    });
  }

  /**
   * 获取所有设备列表
   */
  getDevices(): DeviceInfo[] {
    return Array.from(this.devices.values()).map((d) => d.info);
  }

  /**
   * 获取单个设备
   */
  getDevice(path: string): InputDevice | undefined {
    return this.devices.get(path);
  }

  /**
   * 销毁管理器
   */
  async destroy(): Promise<void> {
    // 销毁所有设备
    for (const device of this.devices.values()) {
      device.destroy();
    }
    this.devices.clear();

    // 销毁子进程
    this.bridge.destroy();

    this.initialized = false;
    this.removeAllListeners();
  }

  /**
   * 检查是否已初始化
   */
  isInitialized(): boolean {
    return this.initialized;
  }

  // 类型安全的事件监听
  on<K extends keyof InputManagerEvents>(event: K, handler: InputManagerEvents[K]): this {
    return super.on(event, handler);
  }

  emit<K extends keyof InputManagerEvents>(
    event: K,
    ...args: Parameters<InputManagerEvents[K]>
  ): boolean {
    return super.emit(event, ...args);
  }
}
