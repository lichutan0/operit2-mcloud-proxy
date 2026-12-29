/**
 * ToolPkg 主入口：注册侧边栏管理台与 AI 提供商（不做耗时工作）。
 */

import { NAV_ORDER, PROVIDER_ID, SIDEBAR_TITLE, UI_ROUTE, DEFAULT_ENDPOINT } from "./shared/constants.js";
import ConsoleScreen from "./ui/console/index.ui.js";
import {
    calculateInputTokens,
    listModels,
    sendMessage,
    testConnection,
} from "./provider/index.js";

export function registerToolPkg(): boolean {
    ToolPkg.registerUiRoute({
        id: "mcloud_proxy_console",
        route: UI_ROUTE,
        runtime: "compose_dsl",
        screen: ConsoleScreen,
        params: {},
        keepAlive: true,
        title: { zh: `${SIDEBAR_TITLE} 设置`, en: `${SIDEBAR_TITLE} Setup` },
    });

    ToolPkg.registerNavigationEntry({
        id: "mcloud_proxy_sidebar",
        route: UI_ROUTE,
        surface: "main_sidebar_plugins",
        title: { zh: SIDEBAR_TITLE, en: SIDEBAR_TITLE },
        icon: "Cloud",
        order: NAV_ORDER,
    });

    ToolPkg.registerNavigationEntry({
        id: "mcloud_proxy_toolbox",
        route: UI_ROUTE,
        surface: "toolbox",
        title: { zh: SIDEBAR_TITLE, en: SIDEBAR_TITLE },
        icon: "Cloud",
        order: NAV_ORDER,
    });

    ToolPkg.registerAiProvider({
        id: PROVIDER_ID,
        displayName: "移动云盘灵犀 (mc-loud-proxy)",
        displayNames: { zh: "移动云盘灵犀 (mc-loud-proxy)", en: "Mobile Cloud Lumi (mc-loud-proxy)" },
        category: "local",
        description: "本机 mc-loud-proxy 提供的 OpenAI 兼容接口（中国移动云盘内置 AI 灵犀），先在侧边栏启动网关并配置令牌。",
        defaultEndpoint: DEFAULT_ENDPOINT,
        endpointOptions: [{ endpoint: DEFAULT_ENDPOINT, label: "本机 mc-loud-proxy" }],
        authMethods: [{ id: "none", kind: "none", label: "无需 Key（本机回环免校验）", labels: { zh: "无需 API Key：本机回环默认免校验，apiKey 在网关 /setup 里单独配置" } }],
        listModels: { function: listModels },
        sendMessage: { function: sendMessage },
        testConnection: { function: testConnection },
        calculateInputTokens: { function: calculateInputTokens },
    });

    return true;
}
