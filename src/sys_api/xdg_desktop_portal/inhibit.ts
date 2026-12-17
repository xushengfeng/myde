import { optionValue, type WireDict } from "./wire";

/** org.freedesktop.portal.Inhibit 的 flags 位 */
export const INHIBIT_LOGOUT = 1;
export const INHIBIT_USER_SWITCH = 2;
export const INHIBIT_SUSPEND = 4;
export const INHIBIT_IDLE = 8;

export function inhibitsIdle(flags: number): boolean {
    return (flags & INHIBIT_IDLE) !== 0;
}

export function parseInhibitReason(options: WireDict | undefined): string {
    const dict = Array.isArray(options) ? options : [];
    return optionValue(dict, "reason", "s") ?? "";
}
