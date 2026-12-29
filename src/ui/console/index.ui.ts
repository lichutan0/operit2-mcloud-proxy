/**
 * mc-loud-proxy 本地管理台（Compose DSL 侧边栏页面）。
 *
 * 直接把网关自带的 /setup 设置面板嵌进 WebView：
 * - 打开时查一次状态；未运行就自动启动（下载网关代码 + 起 node 进程）；
 * - 就绪后加载 http://127.0.0.1:8787/setup，在里面粘贴 Basic 串 / 改模型 / 生成 apiKey；
 * - WebView 只允许本机网关来源，其他 http(s) 交给系统浏览器。
 */

import { SERVICE_CHECK_INTERVAL_MS } from "../../shared/constants.js";
import { httpRequest } from "../../shared/http.js";
import { createLog } from "../../shared/oplog.js";
import { serviceState, startService, stopService } from "../../shared/runtime.js";

export default function Screen(ctx: any): any {
    const UI = ctx.UI;
    const S = (value: any) => String(value == null ? "" : value);
    const has = (name: string) => typeof UI[name] === "function";

    const [status, setStatus] = ctx.useState("mclp_status", null);
    const [busy, setBusy] = ctx.useState("mclp_busy", "");
    const [message, setMessage] = ctx.useState("mclp_message", "");
    const [webToken, setWebToken] = ctx.useState("mclp_web_token", 1);

    const cs = (ctx.MaterialTheme && ctx.MaterialTheme.colorScheme) || {};
    const cMuted = cs.onSurfaceVariant ?? "#6B7280";
    const cError = cs.error ?? "#B3261E";

    const T = (text: any, style: string = "bodyMedium", extra: any = {}) => UI.Text({ text: S(text), style, ...extra });
    const Muted = (text: any, style: string = "labelSmall", extra: any = {}) => UI.Text({ text: S(text), style, color: cMuted, ...extra });

    const controller = ctx.useMemo("mclp_web_controller", () => {
        try {
            return ctx.createWebViewController ? ctx.createWebViewController("mclp_web") : null;
        }
        catch {
            return null;
        }
    }, []);

    // 供轮询使用的「最新值」引用：侧边栏页面 keepAlive，闭包可能是首帧的。
    const watch = ctx.useRef("mclp_watch", { running: false, tokenReady: false, tokenExpiresAt: "", port: 8787 });

    function absorb(next: any): any {
        if (next && typeof next === "object") {
            watch.current.running = next.running === true;
            watch.current.tokenReady = next.tokenReady === true;
            watch.current.tokenExpiresAt = S(next.tokenExpiresAt || "");
            watch.current.port = Number(next.port || 8787);
        }
        return next;
    }

    /** 轻量健康探测：令牌可能由外部（TokenCatcher / 手动 curl）推送到 /setup，页面自己要能发现。 */
    async function pollToken(): Promise<void> {
        if (!watch.current.running) return;
        const port = Number(watch.current.port || 8787);
        const result = await httpRequest({ url: `http://127.0.0.1:${port}/health`, timeoutMs: 2500 });
        const data = result.json || {};
        // 只认本插件的网关；端口被别的服务占了就不再刷新状态
        if (data.service !== "mcloud-ai-proxy") return;
        const ready = data.authorizationConfigured === true;
        const expires = S(data.tokenExpiresAt || "");
        if (ready === watch.current.tokenReady && expires === watch.current.tokenExpiresAt) return;
        const next = await serviceState(watch.current.port);
        setStatus(absorb(next));
    }

    ctx.useEffect("mclp_poll_token", () => {
        const timer = setInterval(() => { void pollToken(); }, 3000);
        return () => clearInterval(timer);
    }, []);

    function pushMessage(text: any): void {
        setMessage(String(text ?? "").slice(0, 400));
    }

    async function refreshStatus(): Promise<any> {
        try {
            const next = absorb(await serviceState());
            setStatus(next);
            return next;
        }
        catch (error) {
            const text = `读取状态失败：${error instanceof Error ? error.message : String(error)}`;
            pushMessage(text);
            return { success: false, running: false, message: text };
        }
    }

    async function startGateway(): Promise<void> {
        setBusy("start");
        pushMessage("正在启动 mc-loud-proxy（首次会下载网关代码）…");
        try {
            const result = await startService({ log: createLog("启动 mc-loud-proxy") });
            pushMessage(result && result.success === false ? `启动失败：${S(result.message) || "未知原因"}` : "");
        }
        catch (error) {
            pushMessage(`启动失败：${error instanceof Error ? error.message : String(error)}`);
        }
        finally {
            setBusy("");
            await refreshStatus();
            setWebToken(Number(webToken) + 1);
        }
    }

    async function stopGateway(): Promise<void> {
        setBusy("stop");
        pushMessage("正在停止服务…");
        try {
            const result = await stopService({ log: createLog("停止 mc-loud-proxy") });
            pushMessage(result && result.success === false ? `停止失败：${S(result.message)}` : "");
        }
        catch (error) {
            pushMessage(`停止失败：${error instanceof Error ? error.message : String(error)}`);
        }
        finally {
            setBusy("");
            await refreshStatus();
        }
    }

    async function openInBrowser(url: string): Promise<void> {
        const system = (typeof Tools !== "undefined" ? (Tools as any).System : undefined);
        if (!system?.intent) {
            pushMessage("宿主不支持打开外部浏览器");
            return;
        }
        try {
            await system.intent({ action: "android.intent.action.VIEW", uri: url, type: "activity" });
        }
        catch (error) {
            pushMessage(`打开失败：${error instanceof Error ? error.message : String(error)}`);
        }
    }

    const boot = ctx.useRef("mclp_boot", { done: false });
    if (!boot.current.done) {
        boot.current.done = true;
        setTimeout(() => {
            void (async () => {
                const state = await refreshStatus();
                if (state && state.running)
                    return;
                // 端口被别的服务占着：停止并提示，不自动启动、不打开设置页
                if (state && state.portConflict) {
                    pushMessage(state.message || `端口 ${Number(state.port || 8787)} 被其他服务占用`);
                    return;
                }
                if (state && state.starting) {
                    for (let i = 0; i < 20; i++) {
                        await new Promise((resolve) => setTimeout(resolve, SERVICE_CHECK_INTERVAL_MS));
                        const next = await refreshStatus();
                        if (next && next.running)
                            return;
                    }
                    return;
                }
                await startGateway();
            })();
        }, 80);
    }

    const statusData: any = status || {};
    const running = statusData.running === true;
    const starting = statusData.starting === true;
    const conflict = statusData.portConflict === true;
    const port = Number(statusData.port || 8787);
    const setupUrl = S(statusData.setupUrl || `http://127.0.0.1:${port}/setup`);

    function isGatewayUrl(rawUrl: string | null | undefined): boolean {
        if (!rawUrl) return false;
        const match = /^http:\/\/127\.0\.0\.1(?::(\d+))?(?:[\/?#]|$)/i.exec(rawUrl);
        if (!match) return false;
        return Number(match[1] ?? 80) === port;
    }

    function decideNavigation(request: any): { action: string; url?: string } {
        const target = String(request?.url ?? "");
        if (isGatewayUrl(target)) return { action: "allow" };
        if (/^https?:\/\//i.test(target)) return { action: "external", url: target };
        return { action: "cancel" };
    }

    // 未运行：显示启动中 / 失败与重试
    if (!running) {
        return UI.Column(
            { fillMaxSize: true, spacing: 12, padding: { horizontal: 24, vertical: 24 }, verticalArrangement: "center", horizontalAlignment: "center" },
            [
                has("CircularProgressIndicator") && (starting || busy === "start")
                    ? UI.CircularProgressIndicator({ width: 42, height: 42, strokeWidth: 3 })
                    : T("mc-loud-proxy", "titleMedium"),
                T(starting || busy === "start" ? "本地网关启动中，请稍候…" : conflict ? `端口 ${port} 被其他服务占用` : "mc-loud-proxy 未运行", "bodyMedium"),
                message ? Muted(message, "bodySmall", { maxLines: 5 }) : null,
                !starting && busy !== "start"
                    ? UI.Button({ text: "启动服务", onClick: () => void startGateway(), fillMaxWidth: false })
                    : null,
            ].filter((node) => node !== null && node !== undefined),
        );
    }

    if (!has("WebView")) {
        return UI.Column(
            { fillMaxSize: true, spacing: 12, padding: { horizontal: 24, vertical: 24 }, verticalArrangement: "center", horizontalAlignment: "center" },
            [
                T("当前宿主不支持内嵌 WebView", "titleSmall"),
                Muted(`请用系统浏览器打开 ${setupUrl} 粘贴令牌。`),
                UI.Button({ text: "用浏览器打开", onClick: () => void openInBrowser(setupUrl) }),
            ].filter((node) => node !== null && node !== undefined),
        );
    }

    const notice = message
        ? UI.Text({ text: S(message), style: "labelSmall", color: cError, maxLines: 3 })
        : null;

    return UI.Column({ fillMaxSize: true, spacing: 0 }, [
        notice,
        UI.Row(
            { fillMaxWidth: true, padding: { horizontal: 12, vertical: 4 }, spacing: 8, verticalAlignment: "center" },
            [
                UI.Button({ text: "停止服务", onClick: () => void stopGateway(), compact: true, contentPadding: { horizontal: 12, vertical: 0 } }),
                UI.Text({
                    text: `${S(statusData.baseUrl)} · ${S(statusData.model || "默认模型")}${statusData.tokenReady
                        ? ` · 令牌到期 ${S(statusData.tokenExpiresAt || "未知").slice(0, 10)}`
                        : " · 未配置令牌"}`,
                    style: "labelSmall",
                    color: cMuted,
                    weight: 1,
                    maxLines: 2,
                }),
            ].filter((node) => node !== null && node !== undefined),
        ),
        UI.WebView({
            key: `mclp_web_${webToken}`,
            url: setupUrl,
            controller: controller ?? undefined,
            fillMaxWidth: true,
            weight: 1,
            javaScriptEnabled: true,
            domStorageEnabled: true,
            allowFileAccess: false,
            allowContentAccess: false,
            acceptThirdPartyCookies: false,
            supportZoom: true,
            useWideViewPort: true,
            loadWithOverviewMode: true,
            safeBrowsingEnabled: true,
            onShouldOverrideUrlLoading: (request: any) => decideNavigation(request),
            onReceivedError: (event: any) => {
                if (event?.isMainFrame === false) return;
                pushMessage(`页面加载失败：${S(event?.description) || "未知错误"}`);
            },
        }),
    ].filter((node) => node !== null && node !== undefined));
}
