import { ComputeError } from "./errors";

/** 与 myde-dbus 的运行时 variant 一致：value 是尚未铺平的参数数组。 */
export interface WireVar {
    signature: string;
    value: unknown[];
}

/** myde-dbus 解码出来的 DbusVar 类型里 value 是 unknown，运行期仍是数组。 */
export interface WireVarLike {
    signature: string;
    value: unknown;
}

export type WireDict = [string, WireVar][];
export type WireDictLike = ReadonlyArray<[string, WireVarLike]>;

export function variant(signature: string, ...value: unknown[]): WireVar {
    return { signature, value };
}

export function bytesVar(data: Uint8Array): WireVar {
    return variant("ay", data);
}

export function dictVar(dict: WireDictLike): WireVar {
    return variant("a{sv}", dict);
}

export function optionValue(dict: WireDictLike, key: string): WireVarLike | undefined {
    return dict.find(([name]) => name === key)?.[1];
}

function invalid(key: string, expected: string, actual: string | undefined): never {
    throw new ComputeError("InvalidArgument", `${key} 需要 ${expected}，收到 ${actual ?? "空"}`);
}

export function getString(dict: WireDictLike, key: string, fallback?: string): string {
    const entry = optionValue(dict, key);
    if (!entry) {
        if (fallback !== undefined) return fallback;
        throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    }
    if (entry.signature !== "s") invalid(key, "s", entry.signature);
    return (entry.value as unknown[])[0] as string;
}

/** 对象路径既接受 o，也接受 s，方便客户端少写签名。 */
export function getObjectPath(dict: WireDictLike, key: string): string {
    const entry = optionValue(dict, key);
    if (!entry) throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    if (entry.signature !== "o" && entry.signature !== "s") invalid(key, "o", entry.signature);
    return (entry.value as unknown[])[0] as string;
}

export function getUint(dict: WireDictLike, key: string, fallback?: number): number {
    const entry = optionValue(dict, key);
    if (!entry) {
        if (fallback !== undefined) return fallback;
        throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    }
    if (entry.signature !== "u") invalid(key, "u", entry.signature);
    return (entry.value as unknown[])[0] as number;
}

export function getInt(dict: WireDictLike, key: string, fallback?: number): number {
    const entry = optionValue(dict, key);
    if (!entry) {
        if (fallback !== undefined) return fallback;
        throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    }
    if (entry.signature !== "i") invalid(key, "i", entry.signature);
    return (entry.value as unknown[])[0] as number;
}

export function getBool(dict: WireDictLike, key: string, fallback?: boolean): boolean {
    const entry = optionValue(dict, key);
    if (!entry) {
        if (fallback !== undefined) return fallback;
        throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    }
    if (entry.signature !== "b") invalid(key, "b", entry.signature);
    return (entry.value as unknown[])[0] as boolean;
}

export function getBigInt(dict: WireDictLike, key: string, fallback?: number): number {
    const entry = optionValue(dict, key);
    if (!entry) {
        if (fallback !== undefined) return fallback;
        throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    }
    if (entry.signature !== "t") invalid(key, "t", entry.signature);
    const value = (entry.value as unknown[])[0];
    const numberValue = typeof value === "bigint" ? Number(value) : Number(value);
    if (!Number.isSafeInteger(numberValue) || numberValue < 0) invalid(key, "非负安全整数", String(value));
    return numberValue;
}

export function getStringArray(dict: WireDictLike, key: string, fallback?: string[]): string[] {
    const entry = optionValue(dict, key);
    if (!entry) {
        if (fallback !== undefined) return fallback;
        throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    }
    if (entry.signature !== "as") invalid(key, "as", entry.signature);
    return (entry.value as unknown[])[0] as string[];
}

export function getUintArray(dict: WireDictLike, key: string): number[] | undefined {
    const entry = optionValue(dict, key);
    if (!entry) return undefined;
    if (entry.signature !== "au") invalid(key, "au", entry.signature);
    return (entry.value as unknown[])[0] as number[];
}

export function getDict(dict: WireDictLike, key: string): WireDict | undefined {
    const entry = optionValue(dict, key);
    if (!entry) return undefined;
    if (entry.signature !== "a{sv}") invalid(key, "a{sv}", entry.signature);
    return (entry.value as unknown[])[0] as WireDict;
}

export function getDictArray(dict: WireDictLike, key: string, fallback?: WireDict[]): WireDict[] {
    const entry = optionValue(dict, key);
    if (!entry) {
        if (fallback !== undefined) return fallback;
        throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    }
    if (entry.signature !== "aa{sv}") invalid(key, "aa{sv}", entry.signature);
    return (entry.value as unknown[])[0] as WireDict[];
}

export function asWireDict(value: unknown): WireDict {
    if (!Array.isArray(value)) {
        throw new ComputeError("InvalidArgument", "需要 a{sv} 字典");
    }
    return value as WireDict;
}

export function asWireDictArray(value: unknown): WireDict[] {
    if (!Array.isArray(value)) {
        throw new ComputeError("InvalidArgument", "需要 aa{sv} 数组");
    }
    return value as WireDict[];
}

export function wireBytes(varValue: WireVar, key: string): Uint8Array {
    if (varValue.signature !== "ay") invalid(key, "ay", varValue.signature);
    const value = varValue.value[0];
    if (value instanceof Uint8Array) return value;
    if (Array.isArray(value)) return Uint8Array.from(value as number[]);
    return invalid(key, "二进制字节", typeof value);
}

/** 方法体里的 ay 参数直接解成 number[]，这里转成 Uint8Array。 */
export function bodyBytes(value: unknown, key: string): Uint8Array {
    if (value instanceof Uint8Array) return value;
    if (Array.isArray(value)) return Uint8Array.from(value as number[]);
    throw new ComputeError("InvalidArgument", `${key} 需要 ay`);
}

export function bodyT(value: unknown, key: string): number {
    const numberValue = typeof value === "bigint" ? Number(value) : Number(value);
    if (!Number.isSafeInteger(numberValue) || numberValue < 0) {
        throw new ComputeError("InvalidArgument", `${key} 需要非负安全整数`);
    }
    return numberValue;
}
