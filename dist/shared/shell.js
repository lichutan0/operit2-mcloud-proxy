"use strict";
/** Linux 终端执行与文本工具。 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.q = q;
exports.bash = bash;
exports.run = run;
exports.readFlag = readFlag;
exports.tailLines = tailLines;
exports.sleep = sleep;
const constants_js_1 = require("./constants.js");
function host() {
    try {
        return typeof Tools !== "undefined" ? Tools : globalThis.Tools;
    }
    catch {
        return undefined;
    }
}
/** POSIX 单引号安全转义。 */
function q(value) {
    return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}
/** 整段脚本包进 bash -lc，保证登录环境（PATH/HOME）可用。 */
function bash(script) {
    return `bash -lc ${q(script)}`;
}
/**
 * 在 Operit Linux 终端里执行脚本。
 * 每次都 create 会话：宿主允许同名会话复用，失败时也能拿到明确错误。
 */
async function run(script, timeoutMs = 30000) {
    const system = host()?.System?.terminal;
    if (!system) {
        return { ok: false, exitCode: -1, timedOut: false, output: "宿主未提供 Tools.System.terminal" };
    }
    try {
        const session = await system.create(constants_js_1.TERMINAL_SESSION);
        const sessionId = String(session?.sessionId ?? "").trim();
        if (!sessionId) {
            return { ok: false, exitCode: -1, timedOut: false, output: "无法创建终端会话" };
        }
        const result = await system.exec(sessionId, bash(script), timeoutMs);
        const output = String(result?.output ?? result?.stdout ?? "");
        const exitCode = Number(result?.exitCode ?? (result?.success === false ? -1 : 0));
        const timedOut = result?.timedOut === true;
        return { ok: exitCode === 0 && !timedOut, exitCode, timedOut, output };
    }
    catch (error) {
        return {
            ok: false,
            exitCode: -1,
            timedOut: false,
            output: error instanceof Error ? error.message : String(error),
        };
    }
}
/** 从 "KEY=value" 形式的输出里取一个值。 */
function readFlag(output, key) {
    const match = new RegExp(`^${key}=(.*)$`, "m").exec(String(output ?? ""));
    if (!match)
        return undefined;
    const value = match[1].trim();
    return value === "" ? undefined : value;
}
/** 只保留尾部 N 行，避免把整份日志塞进 UI / 工具结果。 */
function tailLines(text, lines = 30) {
    const all = String(text ?? "").replace(/\r/g, "").split("\n");
    return all.slice(Math.max(0, all.length - lines)).join("\n").trim();
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
