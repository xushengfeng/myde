import type { ElType } from "dkh-ui";
import type { BindingSource, Registry } from "./registry";
import type { UserRegistrySchema } from "./registry_schema";
import { sSize, uBatteryInfo, uBatteryRow, uChoiceRow, uScrollList, uSegmented, uSwitch } from "./ui";

/** registry 驱动的一个工具控件；toggle 供整行点击等场景切换 */
export interface ControlNode {
    id: string;
    type: string;
    el: ElType<HTMLElement>;
    toggle?(): void;
    unmount?(): void;
}

export function createToggle<K extends keyof UserRegistrySchema & string>(
    registry: Registry<UserRegistrySchema>,
    id: K,
): ControlNode {
    const source = registry.get(id) as unknown as BindingSource<boolean>;
    const sw = uSwitch(false, (value) => source.set?.(value));
    const unsub = source.getAndSubscribe((v) => sw.setValue(v));
    return { id, type: "toggle", el: sw.el, toggle: sw.toggle, unmount: unsub };
}

export interface ToolPoolOptions {
    /** 点击互联设备行的动作；main.ts 接真实 connect，预览里改成修改 mock 数据 */
    toggleConnectDevice?: (device: UserRegistrySchema["connect[].devices[]"]) => Promise<void>;
    /** 点击 Wi-Fi 接入点行的动作：已连接时断开，否则连接该 SSID */
    toggleWifiAccessPoint?: (ap: UserRegistrySchema["wifi[].accessPoints[]"]) => Promise<void>;
    /** 点击蓝牙设备行的动作：已连接时断开，否则连接 */
    toggleBlueDevice?: (device: UserRegistrySchema["blue[].devices[]"]) => Promise<void>;
    /** 本机设备 id；电量列表用它区分本机主电池和远端电池 */
    localDeviceId?: string;
}

/**
 * 网络 / 蓝牙 / 互联 / 电源弹窗里由 registry 驱动的控件。
 * `main.ts` 传真实 registry，`test/ui_example/ui_demo.ts` 传假数据，两边跑同一套订阅。
 */
export function createToolPool(registry: Registry<UserRegistrySchema>, op?: ToolPoolOptions) {
    const dev = op?.localDeviceId ?? "local";
    return {
        powerBattery: () => {
            const percentage = registry.get(registry.buildVarId("power.battery[]", [dev]));
            const charging = registry.get(registry.buildVarId("power.battery.charging[]", [dev]));
            const info = uBatteryInfo({ percentage: 0, charging: false });
            let percentageValue = 0;
            let chargingValue = false;
            const unsubPercentage = percentage.getAndSubscribe((v) => {
                percentageValue = v;
                info.setValue(percentageValue, chargingValue);
            });
            const unsubCharging = charging.getAndSubscribe((v) => {
                chargingValue = v;
                info.setValue(percentageValue, chargingValue);
            });
            return {
                id: "power.battery",
                type: "indicator",
                el: info.el,
                unmount: () => {
                    unsubPercentage();
                    unsubCharging();
                },
            };
        },
        powerDevices: () => {
            const source = registry.get(registry.buildVarId("power[].devices", ["*"]));
            const us: (() => void)[] = [];
            const container = uScrollList<string>({
                itemSize: sSize(1.5),
                containerSize: { min: sSize(1.5), max: sSize(1.5) * 4 },
                direction: "down",
                crossSize: sSize(6),
                keyExtractor: (x) => x,
                renderItem: (k) => {
                    const row = uBatteryRow("", 0);
                    const s = registry.get(registry.buildVarId("power[].devices[]", ["*", k])).getAndSubscribe((v) => {
                        if (!v) return;
                        const remote =
                            v.deviceId && (!op?.localDeviceId || v.deviceId !== op.localDeviceId)
                                ? `${v.deviceId.slice(0, 8)} · `
                                : "";
                        row.setValue(`${remote}${v.name}`, v.percentage);
                    });
                    us.push(s);
                    return row.el;
                },
                empty: "没有设备",
            });

            const unsub = source.getAndSubscribe((ids) => {
                const visible: string[] = [];
                for (const id of ids) {
                    const value = registry.peek(registry.buildVarId("power[].devices[]", ["*", id]));
                    if (!value) continue;
                    if (value.type === "Line Power") continue;
                    const typeUnknown = !value.type || value.type === "Unknown";
                    const nameUnknown = !value.name || value.name === "Unknown" || value.name === "未知设备";
                    if (typeUnknown && nameUnknown) {
                        const looksLikeBattery = value.percentage > 0 || (value.status && value.status !== "Unknown");
                        if (!looksLikeBattery) continue;
                    }
                    if (value.primary && (!op?.localDeviceId || value.deviceId === op.localDeviceId)) continue;
                    visible.push(id);
                }
                container.setList(visible);
            });
            return {
                id: "power.devices",
                type: "dynamic-list",
                el: container.el,
                unmount: () => {
                    unsub();
                    for (const s of us) s();
                },
            };
        },
        powerProfiles: () => {
            const source = registry.get(registry.buildVarId("power.profiles[]", [dev]));
            const activeSource = registry.get(registry.buildVarId("power.profile[]", [dev]));
            const activeKey = registry.buildVarId("power.profile[]", [dev]);
            const segments = uSegmented<string>({
                items: [],
                onChange: (name) => registry.get(activeKey).set?.(name),
            });
            const unsubActive = activeSource.getAndSubscribe((v) => segments.setValue(v));
            const unsubs: (() => void)[] = [];
            const unsub = source.getAndSubscribe((ids) => {
                for (const u of unsubs) u();
                unsubs.length = 0;
                const data = new Map<string, { name: string; label: string }>();
                const refresh = () => {
                    const items = ids
                        .map((id) => data.get(id))
                        .filter((v): v is { name: string; label: string } => !!v)
                        .map((v) => ({ label: v.label, value: v.name }));
                    segments.setItems(items);
                };
                for (const id of ids) {
                    const us = registry
                        .get(registry.buildVarId("power.profiles[][]", [dev, id]))
                        .getAndSubscribe((v) => {
                            data.set(id, { name: v.name, label: v.label });
                            refresh();
                        });
                    unsubs.push(us);
                }
            });
            return {
                id: "power.profiles",
                type: "dynamic-list",
                el: segments.el,
                unmount: () => {
                    unsub();
                    unsubActive();
                    for (const u of unsubs) u();
                },
            };
        },
        wifiToggle: () => createToggle(registry, registry.buildVarId("wifi[].enabled", [dev])),
        wifiAccessPoints: () => {
            const source = registry.get(registry.buildVarId("wifi[].accessPoints", [dev]));
            const enabledKey = registry.buildVarId("wifi[].enabled", [dev]);
            const us: (() => void)[] = [];
            let wifiEnabled = false;
            const unsubEnabled = registry.get(enabledKey).getAndSubscribe((v) => {
                wifiEnabled = v;
            });
            const container = uScrollList<string>({
                itemSize: sSize(1.5),
                containerSize: sSize(1.5) * 4,
                direction: "down",
                crossSize: sSize(6),
                empty: "没有已保存的网络",
                keyExtractor: (x) => x,
                renderItem: (k) => {
                    let canClick = false;
                    const row = uChoiceRow({
                        label: "",
                        detail: "",
                        onClick: async () => {
                            if (!canClick) return;
                            const ap = await registry.get(registry.buildVarId("wifi[].accessPoints[]", [dev, k])).get();
                            if (!ap || !(await registry.get(enabledKey).get())) return;
                            try {
                                await op?.toggleWifiAccessPoint?.(ap);
                            } catch (error) {
                                console.warn("wifi: toggle access point failed", ap.ssid, error);
                            }
                        },
                    });
                    const s = registry
                        .get(registry.buildVarId("wifi[].accessPoints[]", [dev, k]))
                        .getAndSubscribe((v) => {
                            canClick = v.connected || wifiEnabled;
                            row.setLabel(v.ssid);
                            row.setDetail(v.connected ? "已连接" : "");
                            row.setSelected(v.connected);
                            row.el.style({ cursor: canClick ? "pointer" : "default" });
                        });
                    us.push(s);
                    return row.el;
                },
            });

            const unsub = source.getAndSubscribe(async (ids) => {
                container.setList(ids);
            });
            return {
                id: "wifi.devices",
                type: "dynamic-list",
                el: container.el,
                unmount: () => {
                    unsub();
                    unsubEnabled();
                    for (const s of us) s();
                },
            };
        },
        connectToggle: () => createToggle(registry, registry.buildVarId("connect[].enabled", [dev])),
        connectDevices: () => {
            const source = registry.get(registry.buildVarId("connect[].devices", [dev]));
            const enabledKey = registry.buildVarId("connect[].enabled", [dev]);
            const us: (() => void)[] = [];
            let connectEnabled = false;
            const unsubEnabled = registry.get(enabledKey).getAndSubscribe((v) => {
                connectEnabled = v;
            });
            const container = uScrollList<string>({
                itemSize: sSize(1.5),
                containerSize: sSize(1.5) * 4,
                direction: "down",
                crossSize: sSize(6),
                empty: "没有设备",
                keyExtractor: (x) => x,
                renderItem: (k) => {
                    let canClick = false;
                    const row = uChoiceRow({
                        label: "",
                        detail: "",
                        onClick: async () => {
                            if (!canClick) return;
                            const device = await registry
                                .get(registry.buildVarId("connect[].devices[]", [dev, k]))
                                .get();
                            if (!device || !(await registry.get(enabledKey).get())) return;
                            try {
                                await op?.toggleConnectDevice?.(device);
                            } catch (error) {
                                console.warn("connect: toggle device failed", device.id, error);
                            }
                        },
                    });
                    const s = registry
                        .get(registry.buildVarId("connect[].devices[]", [dev, k]))
                        .getAndSubscribe((v) => {
                            canClick = v.connected || connectEnabled;
                            row.setLabel(v.name);
                            row.setDetail(v.connected ? "已连接" : v.remembered ? "已记忆" : "临时");
                            row.setSelected(v.connected);
                            row.el.style({ cursor: canClick ? "pointer" : "default" });
                        });
                    us.push(s);
                    return row.el;
                },
            });

            const unsub = source.getAndSubscribe(async (ids) => {
                container.setList(ids);
            });
            return {
                id: "connect.devices",
                type: "dynamic-list",
                el: container.el,
                unmount: () => {
                    unsub();
                    unsubEnabled();
                    for (const s of us) s();
                },
            };
        },
        blueToggle: () => createToggle(registry, registry.buildVarId("blue[].power", [dev])),
        blueDevices: () => {
            const source = registry.get(registry.buildVarId("blue[].devices", [dev]));
            const powerKey = registry.buildVarId("blue[].power", [dev]);
            const us: (() => void)[] = [];
            let powered = false;
            const unsubPowered = registry.get(powerKey).getAndSubscribe((v) => {
                powered = v;
            });
            const container = uScrollList<string>({
                itemSize: sSize(1.5),
                containerSize: sSize(1.5) * 4,
                direction: "down",
                crossSize: sSize(6),
                empty: "没有已配对的设备",
                keyExtractor: (x) => x,
                renderItem: (k) => {
                    let canClick = false;
                    const row = uChoiceRow({
                        label: "",
                        detail: "",
                        onClick: async () => {
                            if (!canClick) return;
                            const device = await registry.get(registry.buildVarId("blue[].devices[]", [dev, k])).get();
                            if (!device || !(await registry.get(powerKey).get())) return;
                            try {
                                await op?.toggleBlueDevice?.(device);
                            } catch (error) {
                                console.warn("blue: toggle device failed", device.address, error);
                            }
                        },
                    });
                    const s = registry.get(registry.buildVarId("blue[].devices[]", [dev, k])).getAndSubscribe((v) => {
                        canClick = v.connected || powered;
                        row.setLabel(v.name);
                        row.setDetail(v.connected ? "已连接" : "");
                        row.setSelected(v.connected);
                        row.el.style({ cursor: canClick ? "pointer" : "default" });
                    });
                    us.push(s);
                    return row.el;
                },
            });

            const unsub = source.getAndSubscribe(async (ids) => {
                container.setList(ids);
            });
            return {
                id: "blue.devices",
                type: "dynamic-list",
                el: container.el,
                unmount: () => {
                    unsub();
                    unsubPowered();
                    for (const s of us) s();
                },
            };
        },
    };
}
