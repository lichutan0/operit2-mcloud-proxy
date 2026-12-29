"use strict";
/**
 * 包级常量与路径约定。
 *
 * 网关本体（mc-loud-proxy 的 server.mjs）不放进插件包，而是在 Operit Linux 终端环境
 * （proot，HOME=/root）里下载并常驻；只有 ToolPkg 的 dist 代码在宿主 JS 引擎里跑。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SERVICE_CHECK_INTERVAL_MS = exports.MIN_NODE_MAJOR = exports.APP_FILES = exports.REPO_URL = exports.REPO_RAW = exports.PROCESS_MARKER_VALUE = exports.PROCESS_MARKER_KEY = exports.TERMINAL_SESSION = exports.NODE_DIR = exports.DATA_DIR = exports.APP_DIR = exports.RUNTIME_ROOT = exports.DEFAULT_ENDPOINT = exports.DEFAULT_PORT = exports.SIDEBAR_TITLE = exports.NAV_ORDER = exports.PROVIDER_ID = exports.UI_ROUTE = exports.TOOLPKG_ID = void 0;
exports.logPath = logPath;
exports.pidPath = pidPath;
/** ToolPkg 容器 ID，必须与 manifest.json 的 toolpkg_id 完全一致。 */
exports.TOOLPKG_ID = "com.operit.mcloud_proxy";
/** UI 路由：toolpkg:<包ID>:ui:<路由名> */
exports.UI_ROUTE = `toolpkg:${exports.TOOLPKG_ID}:ui:mcloud_proxy_console`;
/** AI 提供商注册 ID。 */
exports.PROVIDER_ID = "mcloud_proxy";
/** 侧边栏 / 工具箱入口排序。 */
exports.NAV_ORDER = 119;
/** 侧边栏显示名。 */
exports.SIDEBAR_TITLE = "mc-loud-proxy";
/** 代理默认端口（mc-loud-proxy 的默认值）。 */
exports.DEFAULT_PORT = 8787;
/** 默认 OpenAI 兼容端点。 */
exports.DEFAULT_ENDPOINT = `http://127.0.0.1:${exports.DEFAULT_PORT}/v1`;
/** Linux 运行时根目录。 */
exports.RUNTIME_ROOT = "/root/operit_mcloud_proxy";
/** 网关代码目录：server.mjs / setup.html / package.json / config.json 都在这里。 */
exports.APP_DIR = `${exports.RUNTIME_ROOT}/app`;
/** 日志与 PID 目录。 */
exports.DATA_DIR = `${exports.RUNTIME_ROOT}/data`;
/** 自备 Node 的安装目录（系统 node 版本不足时才用）。 */
exports.NODE_DIR = `${exports.RUNTIME_ROOT}/node`;
/** 终端复用会话名。 */
exports.TERMINAL_SESSION = "operit_mcloud_proxy";
/** 进程标记：判断 PID 是否真是我们拉起的网关，避免误杀。 */
exports.PROCESS_MARKER_KEY = "OPERIT_MCLOUD_PROXY";
exports.PROCESS_MARKER_VALUE = "operit_mcloud_proxy";
/** 上游仓库原始文件地址。 */
exports.REPO_RAW = "https://raw.githubusercontent.com/lzp665/mc-loud-proxy/main";
exports.REPO_URL = "https://github.com/lzp665/mc-loud-proxy";
/** 需要下载的网关文件。 */
exports.APP_FILES = ["server.mjs", "setup.html", "package.json"];
/** 网关最低 Node 版本（mc-loud-proxy 需要 Node 18+）。 */
exports.MIN_NODE_MAJOR = 18;
/** UI 轮询服务状态的间隔。 */
exports.SERVICE_CHECK_INTERVAL_MS = 1500;
function logPath() {
    return `${exports.DATA_DIR}/proxy.log`;
}
function pidPath() {
    return `${exports.DATA_DIR}/proxy.pid`;
}
