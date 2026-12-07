const { exec, execFile } = require("node:child_process") as typeof import("child_process");

export function setPowerState(state: "suspend" | "hibernate" | "shutdown" | "restart" | "logout") {
    if (state === "logout") {
        logout();
        return;
    }

    const targetState = (() => {
        switch (state) {
            case "suspend":
                return "suspend";
            case "hibernate":
                return "hibernate";
            case "shutdown":
                return "poweroff";
            case "restart":
                return "reboot";
        }
    })();

    exec(`systemctl ${targetState}`, (error, stdout, stderr) => {
        if (error) {
            console.error(`Error executing power command: ${error.message}`);
            return;
        }
        if (stderr) {
            console.error(`Power command stderr: ${stderr}`);
            return;
        }
        console.log(`Power command stdout: ${stdout}`);
    });
}

/**
 * 结束当前登录会话，回到登录界面（显示管理器或 getty）。
 *
 * 只在桌面模式下生效：窗口模式里的 `XDG_SESSION_ID` 指向宿主桌面会话，
 * 注销会连带结束宿主会话。
 */
function logout() {
    if (!process.env.runAsDesktop) return;
    const sessionId = process.env.XDG_SESSION_ID;
    if (!sessionId || !/^[A-Za-z0-9]+$/.test(sessionId)) return;

    execFile("loginctl", ["terminate-session", sessionId], (error, stdout, stderr) => {
        if (error) {
            console.error(`Error terminating session: ${error.message}`);
            return;
        }
        if (stderr) {
            console.error(`Terminate session stderr: ${stderr}`);
            return;
        }
        console.log(`Terminate session stdout: ${stdout}`);
    });
}
