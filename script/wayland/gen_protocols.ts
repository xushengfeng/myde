import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as xml2js from "xml2js";
import type { WaylandArgType, WaylandProtocol } from "../../src/wayland/utils/wayland-binary";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const supportedProtocols: Array<{
    name: string;
    interfaces: Array<{ name: string; version: number }>;
    developing?: true;
}> = [
    {
        name: "wayland",
        interfaces: [
            { name: "wl_display", version: 1 },
            { name: "wl_registry", version: 1 },
            { name: "wl_callback", version: 1 },
            { name: "wl_compositor", version: 6 },
            { name: "wl_shm_pool", version: 2 },
            { name: "wl_shm", version: 2 },
            { name: "wl_buffer", version: 1 },
            { name: "wl_surface", version: 6 },
            { name: "wl_seat", version: 10 },
            { name: "wl_pointer", version: 10 },
            { name: "wl_keyboard", version: 10 },
            { name: "wl_touch", version: 10 },
            { name: "wl_output", version: 4 },
            { name: "wl_region", version: 1 },
            { name: "wl_data_device", version: 3 },
            { name: "wl_data_device_manager", version: 3 },
            { name: "wl_data_offer", version: 3 },
            { name: "wl_data_source", version: 3 },
            { name: "wl_subcompositor", version: 1 },
            { name: "wl_subsurface", version: 1 },
        ],
    },
    {
        name: "xdg-shell",
        interfaces: [
            { name: "xdg_wm_base", version: 7 },
            { name: "xdg_surface", version: 7 },
            { name: "xdg_toplevel", version: 7 },
            { name: "xdg_popup", version: 7 },
            { name: "xdg_positioner", version: 7 },
        ],
    },
    {
        name: "viewporter",
        interfaces: [
            { name: "wp_viewporter", version: 1 },
            { name: "wp_viewport", version: 1 },
        ],
    },
    {
        name: "fractional-scale-v1",
        interfaces: [
            { name: "wp_fractional_scale_manager_v1", version: 1 },
            { name: "wp_fractional_scale_v1", version: 1 },
        ],
    },
    {
        name: "xdg-output-unstable-v1",
        interfaces: [
            { name: "zxdg_output_manager_v1", version: 3 },
            { name: "zxdg_output_v1", version: 3 },
        ],
    },
    {
        name: "presentation-time",
        interfaces: [
            { name: "wp_presentation", version: 2 },
            { name: "wp_presentation_feedback", version: 2 },
        ],
    },
    {
        name: "ext-background-effect-v1",
        interfaces: [
            { name: "ext_background_effect_manager_v1", version: 1 },
            { name: "ext_background_effect_surface_v1", version: 1 },
        ],
    },
    {
        name: "linux-dmabuf-v1",
        interfaces: [
            { name: "zwp_linux_dmabuf_v1", version: 5 },
            { name: "zwp_linux_buffer_params_v1", version: 5 },
            { name: "zwp_linux_dmabuf_feedback_v1", version: 5 },
        ],
    },
    {
        name: "text-input-unstable-v3",
        interfaces: [
            { name: "zwp_text_input_v3", version: 1 },
            { name: "zwp_text_input_manager_v3", version: 1 },
        ],
    },
    {
        name: "text-input-unstable-v1",
        interfaces: [
            { name: "zwp_text_input_v1", version: 1 },
            { name: "zwp_text_input_manager_v1", version: 1 },
        ],
    },
    {
        name: "cursor-shape-v1",
        interfaces: [
            { name: "wp_cursor_shape_manager_v1", version: 2 },
            { name: "wp_cursor_shape_device_v1", version: 2 },
        ],
    },
    {
        name: "xdg-decoration-unstable-v1",
        interfaces: [
            { name: "zxdg_decoration_manager_v1", version: 1 },
            { name: "zxdg_toplevel_decoration_v1", version: 1 },
        ],
    },
    {
        name: "idle-inhibit-unstable-v1",
        interfaces: [
            { name: "zwp_idle_inhibit_manager_v1", version: 1 },
            { name: "zwp_idle_inhibitor_v1", version: 1 },
        ],
    },
    {
        name: "pointer-gestures-unstable-v1",
        interfaces: [
            { name: "zwp_pointer_gestures_v1", version: 3 },
            { name: "zwp_pointer_gesture_swipe_v1", version: 3 },
            { name: "zwp_pointer_gesture_pinch_v1", version: 3 },
            { name: "zwp_pointer_gesture_hold_v1", version: 3 },
        ],
    },
    {
        name: "xdg-dialog-v1",
        interfaces: [
            { name: "xdg_wm_dialog_v1", version: 1 },
            { name: "xdg_dialog_v1", version: 1 },
        ],
    },
    {
        // 只实现导出侧：portal 的 parent_window 就是 zxdg_exported_*.handle
        name: "xdg-foreign-unstable-v1",
        interfaces: [
            { name: "zxdg_exporter_v1", version: 1 },
            { name: "zxdg_exported_v1", version: 1 },
        ],
    },
    {
        name: "xdg-foreign-unstable-v2",
        interfaces: [
            { name: "zxdg_exporter_v2", version: 1 },
            { name: "zxdg_exported_v2", version: 1 },
        ],
    },
];

// 支持遍历 supportedProtocols，按 name 读取对应 xml 文件并处理
const xmlDir = path.resolve(__dirname, "xml");
const outputPath = path.resolve(__dirname, "../../src/wayland/protocols/protocols.json");
const outputTypesPath = path.resolve(__dirname, "../../src/wayland/protocols/wayland-types.ts");

// 先读取已有 JSON 内容
const allResults: Record<string, WaylandProtocol[]> = {};

supportedProtocols.forEach((proto) => {
    const xmlFile = path.join(xmlDir, `${proto.name}.xml`);
    if (!fs.existsSync(xmlFile)) {
        console.warn(`未找到协议文件: ${xmlFile}`);
        return;
    }
    const unOk: string[] = [];
    const overVersion: string[] = [];
    const xmlData = fs.readFileSync(xmlFile, "utf-8");
    xml2js.parseString(xmlData, (err, result) => {
        if (err) throw err;
        const protocol = result.protocol;
        const interfaces = protocol.interface || [];
        const filterList = proto.interfaces;
        const protocols: WaylandProtocol[] = [];
        interfaces.forEach((iface: any) => {
            const name = iface.$.name;
            const version = parseInt(iface.$.version || "1", 10);
            const match = filterList.find((i) => i.name === name);
            if (!match) {
                unOk.push(JSON.stringify({ name, version }));
                return;
            }
            if (match.version !== version) {
                overVersion.push(`${name} ${version} > ${match.version}`);
                return;
            }
            const request = (iface.request || []).map((req: any) => ({
                name: req.$.name,
                args: (req.arg || []).map((arg: any) => ({
                    name: arg.$.name,
                    type: arg.$.type as WaylandArgType,
                    interface: arg.$.interface,
                    ...(arg.$["allow-null"] === "true" && { allowNull: true }),
                    ...(arg.$.summary && { summary: arg.$.summary }),
                })),
                ...(req.$.since && { since: parseInt(req.$.since, 10) }),
                ...(req.$.type === "destructor" && { isDestructor: true }),
            }));
            const event = (iface.event || []).map((evt: any) => ({
                name: evt.$.name,
                args: (evt.arg || []).map((arg: any) => ({
                    name: arg.$.name,
                    type: arg.$.type as WaylandArgType,
                    interface: arg.$.interface,
                    ...(arg.$["allow-null"] === "true" && { allowNull: true }),
                    ...(arg.$.summary && { summary: arg.$.summary }),
                })),
                ...(evt.$.since && { since: parseInt(evt.$.since, 10) }),
                ...(evt.$.type === "destructor" && { isDestructor: true }),
            }));
            const enums = (iface.enum || []).map((enm: any) => ({
                name: enm.$.name,
                enum: Object.fromEntries(
                    // biome-ignore lint/correctness/useParseIntRadix: 像0x开头的字符串需要parseInt自动识别为16进制
                    (enm.entry || []).map((entry: any) => [entry.$.name, parseInt(entry.$.value)]),
                ),
                ...(enm.$.bitfield && { bitfield: true }),
            }));
            protocols.push({ name, version: proto.developing ? 0 : version, request, event, enum: enums });
        });
        allResults[proto.name] = protocols;

        if (unOk.length > 0) {
            console.warn(`协议 ${proto.name} 存在不支持的接口:\n\n`, unOk.join("\n"), "\n");
        }
        if (overVersion.length > 0) {
            console.warn(`协议 ${proto.name} 存在版本过高的接口:\n\n`, overVersion.join("\n"), "\n");
        }
    });
});

fs.writeFileSync(outputPath, JSON.stringify(allResults, null, 2), "utf-8");
console.log(`已生成协议文件: ${outputPath}`);

// 自动生成事件类型枚举
const waylandTypeLines: string[] = [];
waylandTypeLines.push("// 自动生成，勿手动编辑");
waylandTypeLines.push('import type { WaylandObjectId } from "../utils/wayland-binary";');
waylandTypeLines.push("type WaylandObjectId2<T extends string> = WaylandObjectId & { __interface: T };");
waylandTypeLines.push("");

waylandTypeLines.push(
    `export type WaylandInterfaces = ${supportedProtocols.flatMap((i) => i.interfaces.map((x) => x.name).map((i) => `"${i}"`)).join(" | ")};`,
);

waylandTypeLines.push("");

waylandTypeLines.push("export enum WaylandEventOpcode {");
for (const protos of Object.values(allResults)) {
    for (const proto of protos) {
        if (!proto.event) continue;
        for (const [i, evt] of proto.event.entries()) {
            waylandTypeLines.push(`    ${proto.name}__${evt.name} = ${i},`);
        }
    }
}
waylandTypeLines.push("}");

waylandTypeLines.push("");
waylandTypeLines.push("export type WaylandEventObj = {");

function argsMap(
    args: Array<{ name: string; type: WaylandArgType; interface?: string; allowNull?: boolean; summary?: string }>,
): string {
    const map: Record<WaylandArgType, string> = {
        int: "number",
        uint: "number",
        string: "string",
        array: "ArrayBufferView",
        fixed: "number",
        fd: "number",
        object: "number",
        new_id: "WaylandObjectId2",
    };
    return args
        .map(
            (arg) =>
                `${arg.summary ? `        /** ${arg.summary}*/\n` : ""}        ${arg.name}${arg.allowNull ? "?" : ""}: ${
                    arg.type === "new_id" || arg.type === "object"
                        ? `${arg.interface ? `WaylandObjectId2<"${arg.interface}">` : "WaylandObjectId2<string>"}`
                        : map[arg.type] || "any"
                };`,
        )
        .join("\n");
}

for (const protos of Object.values(allResults)) {
    for (const proto of protos) {
        if (!proto.event) continue;
        for (const evt of proto.event) {
            const key = `"${proto.name}.${evt.name}"`;
            if (!evt.args || evt.args.length === 0) {
                waylandTypeLines.push(`    ${key}: {};`);
                continue;
            }
            waylandTypeLines.push(`    ${key}: {\n${argsMap(evt.args)}\n    };`);
        }
    }
}
waylandTypeLines.push("};");

waylandTypeLines.push("");
waylandTypeLines.push("export type WaylandRequestObj = {");
for (const protos of Object.values(allResults)) {
    for (const proto of protos) {
        if (!proto.request) continue;
        for (const req of proto.request) {
            const key = `"${proto.name}.${req.name}"`;
            if (!req.args || req.args.length === 0) {
                waylandTypeLines.push(`    ${key}: {};`);
                continue;
            }
            waylandTypeLines.push(`    ${key}: {\n${argsMap(req.args)}\n    };`);
        }
    }
}
waylandTypeLines.push("};");

waylandTypeLines.push("");
waylandTypeLines.push("export type WaylandEnumObj = {");
for (const protos of Object.values(allResults)) {
    for (const proto of protos) {
        if (!proto.enum) continue;
        for (const enu of proto.enum) {
            const key = `"${proto.name}.${enu.name}"`;
            waylandTypeLines.push(
                `    ${key}: ${Object.keys(enu.enum)
                    .map((i) => `"${i}"`)
                    .join(" | ")};`,
            );
        }
    }
}
waylandTypeLines.push("};");

fs.writeFileSync(outputTypesPath, `${waylandTypeLines.join("\n")}\n`, "utf-8");
console.log(`已自动生成事件类型枚举和参数类型: ${outputTypesPath}`);
