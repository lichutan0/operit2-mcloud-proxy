/** 精简的操作日志（供 UI 显示启动步骤）。 */

export interface OpLog {
    lines: string[];
    step(text: string): void;
    detail(label: string, text: string): void;
    snapshot(): string[];
}

export function createLog(title: string): OpLog {
    const lines: string[] = [title];
    return {
        lines,
        step(text: string) {
            lines.push(`• ${text}`);
        },
        detail(label: string, text: string) {
            lines.push(`  ${label}${text ? `：${text}` : ""}`);
        },
        snapshot() {
            return lines.slice();
        },
    };
}

export const nullLog: OpLog = {
    lines: [],
    step() { /* noop */ },
    detail() { /* noop */ },
    snapshot: () => [],
};
