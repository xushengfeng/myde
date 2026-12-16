/**
 * myde pi adapter 的本地过滤规则引擎。
 *
 * 规则由模型通过 filter_* 工具写入，每条规则一个 JSON 文件（定义 + 脚本内部状态）：
 * - 规则在 adapter 进程内用 node:vm 沙箱执行，纯同步 reducer，不能访问网络/文件/定时器；
 * - 只有规则 return emit 时才回调 onTrigger 通知模型，原始 state 事件不进入模型上下文；
 * - 规则状态与定义一起原子落盘，重启/重连后按当前值发 initial 事件，由规则状态自行去重。
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";
import { matchesKeyPattern } from "../../src/key_pattern";

const MAX_CODE_BYTES = 64 * 1024;
const MAX_STATE_BYTES = 64 * 1024;
const MAX_EMIT_DATA_BYTES = 8 * 1024;
const MAX_EMIT_TEXT_LENGTH = 4000;
const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_WATCH_KEYS = 64;
const MAX_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
const COMPILE_TIMEOUT_MS = 200;
const EXEC_TIMEOUT_MS = 50;
const SAVE_DEBOUNCE_MS = 1000;

export interface FilterRule {
    id: string;
    name: string;
    description?: string;
    enabled: boolean;
    watch: string[];
    cooldownMs: number;
    code: string;
    state: unknown;
    createdAt: number;
    updatedAt: number;
    lastFiredAt?: number;
    lastError?: string;
}

export interface FilterRuleSummary {
    id: string;
    name: string;
    description?: string;
    enabled: boolean;
    watch: string[];
    cooldownMs: number;
    createdAt: number;
    updatedAt: number;
    lastFiredAt?: number;
    lastError?: string;
}

export interface FilterTrigger {
    ruleId: string;
    ruleName: string;
    text: string;
    data?: unknown;
    values: Record<string, unknown>;
    at: number;
}

export interface FilterWriteInput {
    id?: string;
    name: string;
    description?: string;
    enabled?: boolean;
    watch: string[];
    cooldownMs?: number;
    code: string;
    resetState?: boolean;
}

export interface FilterTestEventInput {
    key: string;
    exists?: boolean;
    value?: unknown;
    initial?: boolean;
    at?: number;
}

export interface FilterTestInput {
    watch: string[];
    code: string;
    state?: unknown;
    events?: FilterTestEventInput[];
}

export interface FilterTestResult {
    state: unknown;
    emits: Array<{ text: string; data?: unknown; at: number }>;
}

export interface FilterEngineOptions {
    dir: string;
    now?: () => number;
    onTrigger: (trigger: FilterTrigger) => void;
    onError?: (rule: FilterRule, error: string) => void;
}

interface CompiledFilter {
    code: string;
    script: vm.Script;
    context: vm.Context;
    sandbox: Record<string, unknown>;
}

interface FilterValue {
    exists: boolean;
    value?: unknown;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function jsonText(value: unknown, label: string, maxBytes?: number): string {
    let text: string | undefined;
    try {
        text = JSON.stringify(value);
    } catch (error) {
        throw new Error(`${label} 不能 JSON 序列化：${errorMessage(error)}`);
    }
    if (typeof text !== "string") throw new Error(`${label} 必须是 JSON 可序列化的值`);
    if (maxBytes !== undefined && Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new Error(`${label} 超过大小限制 ${maxBytes} 字节`);
    }
    return text;
}

function jsonClone<T>(value: T): T {
    const text = JSON.stringify(value);
    return (text === undefined ? undefined : JSON.parse(text)) as T;
}

function normalizeWatch(watch: unknown): string[] {
    if (!Array.isArray(watch)) throw new Error("watch 必须是字符串数组");
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of watch) {
        if (typeof item !== "string") throw new Error("watch 只能包含字符串");
        const key = item.trim();
        if (!key) throw new Error("watch 不能包含空 key");
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(key);
        if (result.length > MAX_WATCH_KEYS) throw new Error(`watch 最多 ${MAX_WATCH_KEYS} 个 key`);
    }
    if (result.length === 0) throw new Error("watch 至少需要一个 key");
    return result;
}

function compileFilter(code: string, filename: string): CompiledFilter {
    if (typeof code !== "string" || !code.trim()) throw new Error("code 不能为空");
    if (Buffer.byteLength(code, "utf8") > MAX_CODE_BYTES) {
        throw new Error(`code 超过大小限制 ${MAX_CODE_BYTES} 字节`);
    }
    const moduleObject = { exports: {} as unknown };
    const sandbox: Record<string, unknown> = {
        module: moduleObject,
        exports: moduleObject.exports,
    };
    const context = vm.createContext(sandbox, {
        codeGeneration: { strings: false, wasm: false },
    });
    try {
        const moduleScript = new vm.Script(`"use strict";\n${code}\n;`, { filename });
        moduleScript.runInContext(context, { timeout: COMPILE_TIMEOUT_MS });
    } catch (error) {
        throw new Error(`code 加载失败：${errorMessage(error)}`);
    }
    const exported = (sandbox.module as { exports: unknown }).exports;
    if (!exported || typeof exported !== "object") {
        throw new Error("code 必须通过 module.exports 导出 { handle(...) }");
    }
    const handle = (exported as { handle?: unknown }).handle;
    if (typeof handle !== "function") {
        throw new Error("code 必须通过 module.exports 导出 handle 函数");
    }
    sandbox.__myde_handler__ = handle;
    let script: vm.Script;
    try {
        script = new vm.Script(
            `(() => {
                const input = JSON.parse(__myde_input__);
                const output = __myde_handler__(input);
                if (output && typeof output.then === "function") {
                    throw new Error("handle 必须是同步函数，不能返回 Promise");
                }
                if (output === undefined) return "null";
                const text = JSON.stringify(output);
                if (typeof text !== "string") {
                    throw new Error("handle 返回值必须是 JSON 可序列化对象");
                }
                return text;
            })()`,
            { filename: `${filename}#invoke` },
        );
    } catch (error) {
        throw new Error(`code 包装失败：${errorMessage(error)}`);
    }
    return { code, script, context, sandbox };
}

function validateEmit(value: unknown): { text: string; data?: unknown } | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "object" || Array.isArray(value)) throw new Error("emit 必须是对象");
    const emit = value as { text?: unknown; data?: unknown };
    if (typeof emit.text !== "string" || !emit.text.trim()) throw new Error("emit.text 必须是非空字符串");
    if (emit.text.length > MAX_EMIT_TEXT_LENGTH) {
        throw new Error(`emit.text 超过 ${MAX_EMIT_TEXT_LENGTH} 字符`);
    }
    let data: unknown;
    if (emit.data !== undefined) {
        data = JSON.parse(jsonText(emit.data, "emit.data", MAX_EMIT_DATA_BYTES));
    }
    return { text: emit.text, ...(data !== undefined ? { data } : {}) };
}

export class FilterEngine {
    private readonly dir: string;
    private readonly now: () => number;
    private readonly onTrigger: (trigger: FilterTrigger) => void;
    private readonly onError?: (rule: FilterRule, error: string) => void;
    private readonly rules = new Map<string, FilterRule>();
    private readonly compiled = new Map<string, CompiledFilter>();
    private readonly values = new Map<string, FilterValue>();
    private readonly dirty = new Set<string>();
    private readonly saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(options: FilterEngineOptions) {
        this.dir = options.dir;
        this.now = options.now ?? Date.now;
        this.onTrigger = options.onTrigger;
        this.onError = options.onError;
    }

    load(): void {
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        let names: string[];
        try {
            names = fs.readdirSync(this.dir);
        } catch (error) {
            console.warn(`[myde-pi] 读取过滤规则目录失败: ${errorMessage(error)}`);
            return;
        }
        for (const name of names) {
            if (!name.endsWith(".json") || name.startsWith(".")) continue;
            const file = path.join(this.dir, name);
            try {
                const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<FilterRule>;
                if (!raw || typeof raw !== "object") throw new Error("不是对象");
                if (typeof raw.id !== "string" || !raw.id) throw new Error("缺少 id");
                if (typeof raw.name !== "string") throw new Error("缺少 name");
                if (typeof raw.code !== "string") throw new Error("缺少 code");
                if (!Array.isArray(raw.watch)) throw new Error("缺少 watch");
                const created = typeof raw.createdAt === "number" ? raw.createdAt : this.now();
                const rule: FilterRule = {
                    id: raw.id,
                    name: raw.name,
                    description: typeof raw.description === "string" ? raw.description : undefined,
                    enabled: raw.enabled !== false,
                    watch: normalizeWatch(raw.watch),
                    cooldownMs:
                        typeof raw.cooldownMs === "number" && Number.isFinite(raw.cooldownMs) && raw.cooldownMs >= 0
                            ? Math.min(Math.floor(raw.cooldownMs), MAX_COOLDOWN_MS)
                            : 0,
                    code: raw.code,
                    state: raw.state === undefined ? {} : jsonClone(raw.state),
                    createdAt: created,
                    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : created,
                    lastFiredAt: typeof raw.lastFiredAt === "number" ? raw.lastFiredAt : undefined,
                    lastError: typeof raw.lastError === "string" ? raw.lastError : undefined,
                };
                try {
                    const compiled = compileFilter(rule.code, `myde-filter-${rule.id}.js`);
                    this.compiled.set(rule.id, compiled);
                } catch (error) {
                    rule.enabled = false;
                    rule.lastError = errorMessage(error);
                }
                this.rules.set(rule.id, rule);
            } catch (error) {
                console.warn(`[myde-pi] 跳过无效过滤规则 ${name}: ${errorMessage(error)}`);
            }
        }
    }

    list(): FilterRuleSummary[] {
        return [...this.rules.values()].sort((a, b) => a.createdAt - b.createdAt).map((rule) => this.summary(rule));
    }

    get(id: string): FilterRule | undefined {
        return this.rules.get(id);
    }

    activeWatches(): Map<string, string[]> {
        const result = new Map<string, string[]>();
        for (const rule of this.rules.values()) {
            if (rule.enabled) result.set(rule.id, [...rule.watch]);
        }
        return result;
    }

    /** 当前是否有启用规则监听这个 key（用于拦截临时订阅的原始 state） */
    watchesKey(key: string): boolean {
        for (const rule of this.rules.values()) {
            if (rule.enabled && rule.watch.some((pattern) => matchesKeyPattern(pattern, key))) return true;
        }
        return false;
    }

    writeRule(input: FilterWriteInput): FilterRule {
        const id = input.id?.trim();
        const existing = id ? this.rules.get(id) : undefined;
        if (id && !existing) throw new Error(`过滤规则不存在: ${id}`);
        const name = input.name.trim();
        if (!name) throw new Error("name 不能为空");
        if (name.length > MAX_NAME_LENGTH) throw new Error(`name 超过 ${MAX_NAME_LENGTH} 字符`);
        const description = input.description?.trim();
        if (description && description.length > MAX_DESCRIPTION_LENGTH) {
            throw new Error(`description 超过 ${MAX_DESCRIPTION_LENGTH} 字符`);
        }
        const watch = normalizeWatch(input.watch);
        const cooldownMs =
            input.cooldownMs === undefined
                ? (existing?.cooldownMs ?? 0)
                : typeof input.cooldownMs === "number" && Number.isFinite(input.cooldownMs) && input.cooldownMs >= 0
                  ? Math.min(Math.floor(input.cooldownMs), MAX_COOLDOWN_MS)
                  : Number.NaN;
        if (!Number.isFinite(cooldownMs)) throw new Error("cooldownMs 必须是非负数字");
        const compiled = compileFilter(input.code, `myde-filter-${id ?? "new"}.js`);
        const state =
            input.resetState || !existing ? {} : JSON.parse(jsonText(existing.state, "state", MAX_STATE_BYTES));
        const now = this.now();
        const ruleId = existing?.id ?? `f_${crypto.randomUUID().slice(0, 8)}`;
        const enabled = input.enabled ?? (existing?.lastError ? true : (existing?.enabled ?? true));
        const rule: FilterRule = {
            id: ruleId,
            name,
            ...(description ? { description } : {}),
            enabled,
            watch,
            cooldownMs,
            code: input.code,
            state,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            ...(input.resetState
                ? {}
                : existing?.lastFiredAt !== undefined
                  ? { lastFiredAt: existing.lastFiredAt }
                  : {}),
        };
        this.saveRuleNow(rule);
        this.rules.set(ruleId, rule);
        this.compiled.set(ruleId, compiled);
        return rule;
    }

    deleteRule(id: string): boolean {
        if (!this.rules.has(id)) return false;
        this.clearSaveTimer(id);
        this.rules.delete(id);
        this.compiled.delete(id);
        this.dirty.delete(id);
        try {
            fs.unlinkSync(path.join(this.dir, `${id}.json`));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        return true;
    }

    setValue(key: string, exists: boolean, value?: unknown): void {
        this.values.set(key, exists ? { exists: true, value: jsonClone(value) } : { exists: false });
    }

    /** 订阅初始快照：更新缓存并按 initial 事件评估监听 key 的规则；ruleIds 可限定只评估新加入的规则 */
    handleInitial(key: string, exists: boolean, value: unknown, at = this.now(), ruleIds?: string[]): void {
        this.setValue(key, exists, value);
        this.evaluateWatchers(key, exists, value, at, true, ruleIds ? new Set(ruleIds) : undefined);
    }

    /** 状态变化事件：在进入模型事件聚合前调用 */
    handleValue(key: string, exists: boolean, value: unknown, at = this.now(), initial = false): void {
        this.setValue(key, exists, value);
        this.evaluateWatchers(key, exists, value, at, initial);
    }

    testRule(input: FilterTestInput): FilterTestResult {
        const watch = normalizeWatch(input.watch);
        const compiled = compileFilter(input.code, "myde-filter-test.js");
        const values = new Map<string, FilterValue>();
        for (const key of watch) {
            const current = this.values.get(key);
            if (current) values.set(key, current);
        }
        let state: unknown =
            input.state === undefined ? {} : JSON.parse(jsonText(input.state, "state", MAX_STATE_BYTES));
        const events: FilterTestEventInput[] =
            input.events && input.events.length > 0
                ? input.events
                : watch
                      .filter((key) => values.has(key))
                      .map((key, index) => {
                          const current = values.get(key) as FilterValue;
                          return {
                              key,
                              exists: current.exists,
                              value: current.value,
                              initial: true,
                              at: this.now() + index,
                          };
                      });
        const emits: FilterTestResult["emits"] = [];
        for (const event of events) {
            if (typeof event.key !== "string" || !event.key) throw new Error("events[].key 必须是非空字符串");
            const exists = event.exists ?? event.value !== undefined;
            values.set(event.key, exists ? { exists: true, value: event.value } : { exists: false });
            const at = event.at ?? this.now();
            const inputValues = this.snapshotValues(watch, values, event.key, exists, event.value);
            const inputEvent = {
                key: event.key,
                exists,
                value: exists ? (event.value ?? null) : null,
                at,
                ...(event.initial ? { initial: true } : {}),
            };
            const result = this.invoke(compiled, { event: inputEvent, values: inputValues, state, now: at });
            if (!result) continue;
            if (result.state !== undefined) {
                state = JSON.parse(jsonText(result.state, "state", MAX_STATE_BYTES));
            }
            const emit = validateEmit(result.emit);
            if (emit) emits.push({ ...emit, at });
        }
        return { state, emits };
    }

    close(): void {
        for (const [id, timer] of this.saveTimers) {
            clearTimeout(timer);
            const rule = this.rules.get(id);
            if (rule && this.dirty.has(id)) this.safeSaveNow(rule);
        }
        this.saveTimers.clear();
        for (const id of [...this.dirty]) {
            const rule = this.rules.get(id);
            if (rule) this.safeSaveNow(rule);
        }
        this.dirty.clear();
    }

    private summary(rule: FilterRule): FilterRuleSummary {
        return {
            id: rule.id,
            name: rule.name,
            ...(rule.description ? { description: rule.description } : {}),
            enabled: rule.enabled,
            watch: [...rule.watch],
            cooldownMs: rule.cooldownMs,
            createdAt: rule.createdAt,
            updatedAt: rule.updatedAt,
            ...(rule.lastFiredAt !== undefined ? { lastFiredAt: rule.lastFiredAt } : {}),
            ...(rule.lastError ? { lastError: rule.lastError } : {}),
        };
    }

    private snapshotValues(
        watch: readonly string[],
        values: Map<string, FilterValue>,
        eventKey: string,
        eventExists: boolean,
        eventValue: unknown,
    ): Record<string, unknown> {
        const result: Record<string, unknown> = {};
        for (const watchKey of watch) {
            const entry = values.get(watchKey);
            if (entry) {
                result[watchKey] = entry.exists ? entry.value : null;
            } else if (matchesKeyPattern(watchKey, eventKey)) {
                result[watchKey] = eventExists ? (eventValue ?? null) : null;
            } else {
                result[watchKey] = null;
            }
        }
        return result;
    }

    private evaluateWatchers(
        key: string,
        exists: boolean,
        value: unknown,
        at: number,
        initial: boolean,
        onlyRuleIds?: Set<string>,
    ): void {
        for (const rule of [...this.rules.values()]) {
            if (!rule.enabled || !rule.watch.some((pattern) => matchesKeyPattern(pattern, key))) continue;
            if (onlyRuleIds && !onlyRuleIds.has(rule.id)) continue;
            this.evaluateRule(rule, key, exists, value, at, initial);
        }
    }

    private evaluateRule(
        rule: FilterRule,
        key: string,
        exists: boolean,
        value: unknown,
        at: number,
        initial: boolean,
    ): void {
        const compiled = this.compiled.get(rule.id);
        if (!compiled) {
            this.failRule(rule, "规则未编译");
            return;
        }
        const values = this.snapshotValues(rule.watch, this.values, key, exists, value);
        const event = {
            key,
            exists,
            value: exists ? (value ?? null) : null,
            at,
            ...(initial ? { initial: true } : {}),
        };
        let raw: { state?: unknown; emit?: unknown } | null;
        try {
            raw = this.invoke(compiled, { event, values, state: rule.state, now: at });
        } catch (error) {
            this.failRule(rule, errorMessage(error));
            return;
        }
        if (!raw) return;
        try {
            const nextStateText =
                raw.state === undefined
                    ? jsonText(rule.state, "state", MAX_STATE_BYTES)
                    : jsonText(raw.state, "state", MAX_STATE_BYTES);
            const emit = validateEmit(raw.emit);
            const stateChanged = nextStateText !== jsonText(rule.state, "state", MAX_STATE_BYTES);
            let shouldTrigger = false;
            if (emit) {
                const last = rule.lastFiredAt;
                shouldTrigger = rule.cooldownMs <= 0 || last === undefined || at - last >= rule.cooldownMs;
            }
            if (stateChanged) {
                rule.state = JSON.parse(nextStateText);
            }
            if (emit && shouldTrigger) {
                rule.lastFiredAt = at;
                // 触发前先落盘 state/lastFiredAt，重启后不会因为丢失状态重复提醒
                this.saveRuleNow(rule);
                this.dirty.delete(rule.id);
                this.clearSaveTimer(rule.id);
                try {
                    this.onTrigger({
                        ruleId: rule.id,
                        ruleName: rule.name,
                        text: emit.text,
                        ...(emit.data !== undefined ? { data: emit.data } : {}),
                        values: jsonClone(values),
                        at,
                    });
                } catch (error) {
                    console.warn(`[myde-pi] 过滤规则触发回调失败: ${errorMessage(error)}`);
                }
            } else if (stateChanged) {
                this.scheduleSave(rule);
            }
        } catch (error) {
            this.failRule(rule, errorMessage(error));
        }
    }

    private invoke(compiled: CompiledFilter, input: unknown): { state?: unknown; emit?: unknown } | null {
        const inputText = jsonText(input, "input");
        compiled.sandbox.__myde_input__ = inputText;
        const outputText = compiled.script.runInContext(compiled.context, { timeout: EXEC_TIMEOUT_MS });
        if (typeof outputText !== "string") throw new Error("规则执行结果异常");
        const output = JSON.parse(outputText) as unknown;
        if (output === null || output === undefined) return null;
        if (typeof output !== "object" || Array.isArray(output)) {
            throw new Error("handle 必须返回 { state?, emit? } 对象或 undefined");
        }
        const result = output as { state?: unknown; emit?: unknown };
        return { state: result.state, emit: result.emit };
    }

    private failRule(rule: FilterRule, error: string): void {
        const message = error.slice(0, 1000);
        rule.enabled = false;
        rule.lastError = message;
        rule.updatedAt = this.now();
        this.safeSaveNow(rule);
        this.clearSaveTimer(rule.id);
        this.dirty.delete(rule.id);
        try {
            this.onError?.(rule, message);
        } catch (callbackError) {
            console.warn(`[myde-pi] 过滤规则错误回调失败: ${errorMessage(callbackError)}`);
        }
    }

    private scheduleSave(rule: FilterRule): void {
        this.dirty.add(rule.id);
        if (this.saveTimers.has(rule.id)) return;
        const timer = setTimeout(() => {
            this.saveTimers.delete(rule.id);
            if (!this.dirty.has(rule.id)) return;
            this.dirty.delete(rule.id);
            const current = this.rules.get(rule.id);
            if (current) this.safeSaveNow(current);
        }, SAVE_DEBOUNCE_MS);
        this.saveTimers.set(rule.id, timer);
        timer.unref?.();
    }

    private clearSaveTimer(id: string): void {
        const timer = this.saveTimers.get(id);
        if (timer !== undefined) clearTimeout(timer);
        this.saveTimers.delete(id);
    }

    private safeSaveNow(rule: FilterRule): void {
        try {
            this.saveRuleNow(rule);
        } catch (error) {
            console.warn(`[myde-pi] 保存过滤规则 ${rule.id} 失败: ${errorMessage(error)}`);
        }
    }

    private saveRuleNow(rule: FilterRule): void {
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        const target = path.join(this.dir, `${rule.id}.json`);
        const temp = path.join(this.dir, `.${rule.id}.${process.pid}.${Date.now()}.tmp`);
        const content = `${JSON.stringify(rule, null, 2)}\n`;
        try {
            fs.writeFileSync(temp, content, { mode: 0o600 });
            fs.renameSync(temp, target);
        } catch (error) {
            try {
                fs.unlinkSync(temp);
            } catch {
                // ignore cleanup failure
            }
            throw error;
        }
    }
}
