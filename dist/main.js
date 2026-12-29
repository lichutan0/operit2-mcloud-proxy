"use strict";
/**
 * ToolPkg 主入口：注册侧边栏管理台与 AI 提供商（不做耗时工作）。
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerToolPkg = registerToolPkg;
const constants_js_1 = require("./shared/constants.js");
const index_ui_js_1 = __importDefault(require("./ui/console/index.ui.js"));
const index_js_1 = require("./provider/index.js");
function registerToolPkg() {
    ToolPkg.registerUiRoute({
        id: "mcloud_proxy_console",
        route: constants_js_1.UI_ROUTE,
        runtime: "compose_dsl",
        screen: index_ui_js_1.default,
        params: {},
        keepAlive: true,
        title: { zh: `${constants_js_1.SIDEBAR_TITLE} 设置`, en: `${constants_js_1.SIDEBAR_TITLE} Setup` },
    });
    ToolPkg.registerNavigationEntry({
        id: "mcloud_proxy_sidebar",
        route: constants_js_1.UI_ROUTE,
        surface: "main_sidebar_plugins",
        title: { zh: constants_js_1.SIDEBAR_TITLE, en: constants_js_1.SIDEBAR_TITLE },
        icon: "Cloud",
        order: constants_js_1.NAV_ORDER,
    });
    ToolPkg.registerNavigationEntry({
        id: "mcloud_proxy_toolbox",
        route: constants_js_1.UI_ROUTE,
        surface: "toolbox",
        title: { zh: constants_js_1.SIDEBAR_TITLE, en: constants_js_1.SIDEBAR_TITLE },
        icon: "Cloud",
        order: constants_js_1.NAV_ORDER,
    });
    ToolPkg.registerAiProvider({
        id: constants_js_1.PROVIDER_ID,
        displayName: "移动云盘灵犀 (mc-loud-proxy)",
        displayNames: { zh: "移动云盘灵犀 (mc-loud-proxy)", en: "Mobile Cloud Lumi (mc-loud-proxy)" },
        category: "local",
        description: "本机 mc-loud-proxy 提供的 OpenAI 兼容接口（中国移动云盘内置 AI 灵犀），先在侧边栏启动网关并配置令牌。",
        defaultEndpoint: constants_js_1.DEFAULT_ENDPOINT,
        endpointOptions: [{ endpoint: constants_js_1.DEFAULT_ENDPOINT, label: "本机 mc-loud-proxy" }],
        authMethods: [{ id: "none", kind: "none", label: "无需 Key（本机回环免校验）", labels: { zh: "无需 API Key：本机回环默认免校验，apiKey 在网关 /setup 里单独配置" } }],
        listModels: { function: index_js_1.listModels },
        sendMessage: { function: index_js_1.sendMessage },
        testConnection: { function: index_js_1.testConnection },
        calculateInputTokens: { function: index_js_1.calculateInputTokens },
    });
    return true;
}
