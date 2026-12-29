"use strict";
/** 精简的操作日志（供 UI 显示启动步骤）。 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.nullLog = void 0;
exports.createLog = createLog;
function createLog(title) {
    const lines = [title];
    return {
        lines,
        step(text) {
            lines.push(`• ${text}`);
        },
        detail(label, text) {
            lines.push(`  ${label}${text ? `：${text}` : ""}`);
        },
        snapshot() {
            return lines.slice();
        },
    };
}
exports.nullLog = {
    lines: [],
    step() { },
    detail() { },
    snapshot: () => [],
};
