/**
 * Operit2 AI 提供商：把请求转给本机 mc-loud-proxy（OpenAI 兼容 /v1），
 * 再把 OpenAI 响应（流式文本 / tool_calls / usage）翻译回 Operit 的 provider 协议。
 */

import { httpText, type HttpTextResult } from "./http.js";

type JsonObject = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : value === undefined || value === null ? "" : String(value));

function asObject(value: unknown): JsonObject {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

function isChinese(locale?: unknown): boolean {
    const tag = text(locale).toLowerCase();
    return tag.startsWith("zh");
}

// ---- 历史记录 → OpenAI messages ------------------------------------------------------------

interface PromptTurn {
    kind?: unknown;
    content?: unknown;
    toolName?: unknown;
    parts?: unknown[];
}

/** Operit 的结构化 part（Chat.MessagePart）：tool_call 带 arguments.values，tool_result 带 content 与 toolCallId。 */
interface TurnPart {
    kind?: unknown;
    content?: unknown;
    toolCallId?: unknown;
    toolName?: unknown;
    arguments?: unknown;
}

/** part.arguments.values 里的类型化参数 → 普通 JSON 值。 */
function argValue(value: unknown): unknown {
    const raw = asObject(value);
    switch (text(raw.kind)) {
        case "string":
            return text(raw.text);
        case "number":
            return Number(raw.number ?? 0);
        case "boolean":
            return raw.enabled === true;
        case "null":
            return null;
        case "array":
            return (Array.isArray(raw.items) ? raw.items : []).map(argValue);
        case "object": {
            const out: JsonObject = {};
            const fields = asObject(asObject(raw.fields).values);
            for (const [key, item] of Object.entries(fields)) out[key] = argValue(item);
            return out;
        }
        default:
            return value;
    }
}

/** tool_call part 的参数 → 一行 JSON 字符串。 */
function partArguments(part: TurnPart): string {
    const args = asObject(part.arguments);
    if (args.values && typeof args.values === "object") {
        const out: JsonObject = {};
        for (const [key, item] of Object.entries(asObject(args.values))) out[key] = argValue(item);
        return JSON.stringify(out);
    }
    const content = text(part.content).trim();
    if (content) {
        const parsed = jsonObject(content);
        return parsed ? JSON.stringify(parsed) : content;
    }
    return "{}";
}

const PARAM_PATTERN = /<param(?:eter)?\s+name="([^"]*)"\s*>([\s\S]*?)<\/param(?:eter)?>/g;
const RESULT_PATTERN = /^<tool_result(?:_[A-Za-z0-9_]+)?\b[^>]*>([\s\S]*)<\/tool_result(?:_[A-Za-z0-9_]+)?>$/;
const CONTENT_PATTERN = /<content\s*>([\s\S]*)<\/content>/;

function xmlUnescape(value: string): string {
    return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/** Operit 的 TOOL_CALL 文本形如 `<tool name="…"><param name="k">v</param>…</tool>`。 */
function callArguments(content: string, toolName: string): string {
    const params: JsonObject = {};
    for (const match of content.matchAll(PARAM_PATTERN)) {
        const [, key, raw] = match as unknown as [string, string, string];
        const value = xmlUnescape(raw).trim();
        params[key] = toolName === "package_proxy" && key === "params" ? (jsonObject(value) ?? value) : value;
    }
    if (Object.keys(params).length === 0 && content.trim()) params._raw_arguments = content;
    return JSON.stringify(params);
}

function jsonObject(value: string): JsonObject | undefined {
    try {
        const parsed: unknown = JSON.parse(value);
        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as JsonObject) : undefined;
    }
    catch {
        return undefined;
    }
}

function resultContent(content: string): string {
    let value = content.trim();
    const wrapped = RESULT_PATTERN.exec(value);
    if (wrapped) value = wrapped[1].trim();
    const inner = CONTENT_PATTERN.exec(value);
    if (inner) value = inner[1];
    return value.trim();
}

const NO_RESULT = "(The call got no result.)";

type Event =
    | { kind: "text"; role: "user" | "assistant"; content: string }
    | { kind: "call"; id: string; name: string; arguments: string }
    | { kind: "result"; id: string; name: string; content: string }
    | { kind: "lost"; name: string; content: string };

/** 把 Operit 的历史 turn 转成事件序列。
 *
 * 新版 Operit 把工具调用/结果放在 `parts`（kind=tool_call/tool_result，带 toolCallId、toolName、
 * arguments.values、content），turn 的 `content`/`toolName` 在工具轮上是空的；老版本只有
 * `<tool name=…>` / `<tool_result>` 文本。两种都能读。
 */
function eventsOf(history: PromptTurn[]): Event[] {
    const events: Event[] = [];
    const open: { id: string; name: string; target?: string }[] = [];
    let n = 0;
    const pushLegacyCall = (content: string, name: string) => {
        const id = `call_${++n}`;
        const args = callArguments(content, name);
        events.push({ kind: "call", id, name, arguments: args });
        const params = jsonObject(args);
        const target = name === "package_proxy" && typeof params?.tool_name === "string" ? params.tool_name : undefined;
        open.push({ id, name, target });
    };
    const pushLegacyResult = (content: string, name: string) => {
        const at = open.findIndex((call) => call.name === name || call.target === name);
        const [call] = at < 0 ? [] : open.splice(at, 1);
        events.push(call
            ? { kind: "result", id: call.id, name, content: resultContent(content) }
            : { kind: "lost", name, content: resultContent(content) });
    };

    for (const turn of Array.isArray(history) ? history : []) {
        const kind = text(turn?.kind).toUpperCase();
        if (kind === "SYSTEM") continue; // 单独作为 system 消息发送
        const content = text(turn?.content);
        const name = text(turn?.toolName);
        const parts = (Array.isArray(turn?.parts) ? turn.parts : []).filter((part) => part && typeof part === "object") as TurnPart[];
        const structured = parts.filter((part) => text(part.kind) === "tool_call" || text(part.kind) === "tool_result");

        if (structured.length) {
            // 先放文本 part（助手正文/用户文本），再按顺序放工具调用与结果：
            // OpenAI 侧要求 tool 结果紧跟声明 tool_calls 的 assistant 消息，正文在前最稳。
            const role: "user" | "assistant" = kind === "USER" || kind === "SUMMARY" ? "user" : "assistant";
            for (const part of parts) {
                const pk = text(part.kind);
                if (pk === "tool_call" || pk === "tool_result") continue;
                if (pk === "thinking" || pk === "status") continue; // 思考/状态不回灌给模型
                const body = text(part.content);
                if (body) events.push({ kind: "text", role, content: body });
            }
            for (const part of parts) {
                const pk = text(part.kind);
                if (pk === "tool_call") {
                    const id = text(part.toolCallId) || `call_${++n}`;
                    const callName = text(part.toolName);
                    events.push({ kind: "call", id, name: callName, arguments: partArguments(part) });
                    open.push({ id, name: callName });
                }
                else if (pk === "tool_result") {
                    const id = text(part.toolCallId);
                    const at = open.findIndex((call) => call.id === id);
                    const [call] = at < 0 ? [] : open.splice(at, 1);
                    const resultName = text(part.toolName) || call?.name || "";
                    const body = resultContent(text(part.content));
                    events.push(call
                        ? { kind: "result", id: call.id, name: resultName, content: body }
                        : { kind: "lost", name: resultName, content: body });
                }
            }
            continue;
        }

        if (kind === "USER" || kind === "SUMMARY") {
            if (content) events.push({ kind: "text", role: "user", content });
        }
        else if (kind === "ASSISTANT") {
            if (content) events.push({ kind: "text", role: "assistant", content });
        }
        else if (kind === "TOOL_CALL") {
            pushLegacyCall(content, name);
        }
        else if (kind === "TOOL_RESULT") {
            pushLegacyResult(content, name);
        }
        else if (content) {
            events.push({ kind: "text", role: "user", content });
        }
    }
    // 一组连续调用后紧跟着结果；没有结果的调用补占位，避免协议拒绝
    const out: Event[] = [];
    for (let i = 0; i < events.length; i++) {
        const first = events[i];
        out.push(first);
        if (first.kind !== "call") continue;
        const ids = [first.id];
        while (events[i + 1]?.kind === "call") {
            i += 1;
            const next = events[i];
            out.push(next);
            if (next.kind === "call") ids.push(next.id);
        }
        let j = i + 1;
        const answered = new Set<string>();
        while (events[j]?.kind === "result") {
            answered.add((events[j] as { id: string }).id);
            j += 1;
        }
        for (const id of ids) {
            if (answered.has(id)) continue;
            const call = events.find((event) => event.kind === "call" && event.id === id);
            out.push({ kind: "result", id, name: call?.kind === "call" ? call.name : "", content: NO_RESULT });
        }
    }
    return out;
}

function systemText(history: PromptTurn[]): string {
    return (Array.isArray(history) ? history : [])
        .filter((turn) => text(turn?.kind).toUpperCase() === "SYSTEM")
        .map((turn) => text(turn?.content))
        .filter((part) => part)
        .join("\n\n");
}

function lostText(name: string, content: string): string {
    return `Tool result${name ? ` of ${name}` : ""}:\n${content}`;
}

/** 事件 → OpenAI Chat Completions messages。 */
function chatMessages(events: Event[]): JsonObject[] {
    const out: JsonObject[] = [];
    for (const event of events) {
        if (event.kind === "text") {
            out.push({ role: event.role, content: event.content });
            continue;
        }
        if (event.kind === "call") {
            const last = out[out.length - 1];
            const call = { id: event.id, type: "function", function: { name: event.name, arguments: event.arguments } };
            if (last && last.role === "assistant") {
                last.tool_calls = [...((last.tool_calls as JsonObject[] | undefined) ?? []), call];
            }
            else {
                out.push({ role: "assistant", content: "", tool_calls: [call] });
            }
        }
        else if (event.kind === "result") {
            out.push({ role: "tool", tool_call_id: event.id, content: event.content });
        }
        else {
            const last = out[out.length - 1];
            if (last && last.role === "user") last.content = `${text(last.content)}\n\n${lostText(event.name, event.content)}`;
            else out.push({ role: "user", content: lostText(event.name, event.content) });
        }
    }
    return out;
}

/** Operit 的工具 schema：parameters 可能是 JSON 字符串，否则用结构化列表拼出来。 */
function schemaOf(tool: JsonObject): JsonObject {
    const parameters = typeof tool.parameters === "string" ? tool.parameters.trim() : "";
    if (parameters.startsWith("{")) {
        const parsed = jsonObject(parameters);
        if (parsed) return parsed;
    }
    const properties: JsonObject = {};
    const required: string[] = [];
    for (const raw of Array.isArray(tool.parametersStructured) ? tool.parametersStructured : []) {
        const parameter = asObject(raw);
        const name = text(parameter.name);
        if (!name) continue;
        const property: JsonObject = { type: text(parameter.type) || "string", description: text(parameter.description) };
        if (parameter.default !== undefined && parameter.default !== null && parameter.default !== "") property.default = parameter.default;
        properties[name] = property;
        if (parameter.required === true) required.push(name);
    }
    return required.length ? { type: "object", properties, required } : { type: "object", properties };
}

function toolsOf(availableTools: unknown): JsonObject[] {
    const out: JsonObject[] = [];
    for (const item of Array.isArray(availableTools) ? availableTools : []) {
        const tool = asObject(item);
        const name = text(tool.name);
        if (!name) continue;
        out.push({
            type: "function",
            function: { name, description: text(tool.description), parameters: schemaOf(tool) },
        });
    }
    return out;
}

function headersOf(value: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, raw] of Object.entries(asObject(value))) {
        if (raw !== undefined && raw !== null && raw !== "") out[name] = String(raw);
    }
    return out;
}

function headerValue(headers: Record<string, string>, wanted: string): string | undefined {
    const lower = wanted.toLowerCase();
    for (const key of Object.keys(headers || {})) {
        if (key.toLowerCase() === lower) return headers[key];
    }
    return undefined;
}

/** 宿主只把思考开关（enableThinking 布尔）传给 ToolPkg 供应商；档位来自自定义参数。 */
const EFFORT_NAMES = ["reasoning_effort", "reasoningEffort", "effort", "reasoning_level", "reasoningLevel", "thinking_level", "thinkingLevel"];

function effortOf(config: any, modelParameters?: unknown): string | undefined {
    const groups = [config?.customParameters, modelParameters];
    const pick = (value: unknown): string | undefined => {
        if (typeof value === "boolean") return value ? undefined : "off";
        if (typeof value === "string" && value.trim()) return value.trim().toLowerCase();
        return undefined;
    };
    for (const group of groups) {
        if (Array.isArray(group)) {
            for (const item of group) {
                if (item === null || typeof item !== "object") continue;
                const parameter = asObject(item);
                if (parameter.enabled === false) continue;
                const names = [parameter.id, parameter.name, parameter.key].map((v) => text(v));
                if (!names.some((name) => EFFORT_NAMES.includes(name))) continue;
                const effort = pick(parameter.value ?? parameter.valueText);
                if (effort) return effort;
            }
        }
        else if (group && typeof group === "object") {
            for (const [name, value] of Object.entries(asObject(group))) {
                if (!EFFORT_NAMES.includes(name)) continue;
                const effort = pick(value);
                if (effort) return effort;
            }
        }
    }
    return undefined;
}

/** 端点地址：用户填了 /v1 结尾或根地址都行，统一成 <base>/v1/chat/completions。 */
function endpointsOf(endpoint: string | undefined): { models: string; chat: string; health: string; base: string } {
    const base = text(endpoint).trim().replace(/\/+$/, "") || "http://127.0.0.1:8787/v1";
    const withoutV1 = base.replace(/\/v1$/i, "");
    return {
        base: withoutV1,
        health: `${withoutV1}/health`,
        models: `${withoutV1}/v1/models`,
        chat: `${withoutV1}/v1/chat/completions`,
    };
}

/**
 * 确认目标端点确实是本插件的 mc-loud-proxy 网关（/health 的 service 字段必须是 mcloud-ai-proxy）。
 * 端口被别的程序占用时不能再把对话或设置页交给它。
 */
async function verifyGateway(endpoint: string | undefined, zh: boolean): Promise<{ ok: boolean; health?: any; error?: string }> {
    const { health } = endpointsOf(endpoint);
    let result: HttpTextResult;
    try {
        result = await httpText({ url: health, method: "GET", timeoutMs: 4000 });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: zh ? `连不上本机 mc-loud-proxy 网关：${message}（先在侧边栏「mc-loud-proxy」启动服务）` : `Cannot reach the local mc-loud-proxy gateway: ${message} (start it from the sidebar console first)` };
    }
    if (result.status < 200 || result.status >= 300) {
        return { ok: false, error: zh ? `目标端口上的服务不是 mc-loud-proxy（/health 返回 HTTP ${result.status}）。端口可能被其他服务占用，请先停掉占用该端口的服务。` : `The service on that port is not mc-loud-proxy (/health returned HTTP ${result.status}). The port may be occupied by another service.` };
    }
    let data: any = null;
    try {
        data = JSON.parse(result.text || "{}");
    }
    catch {
        data = null;
    }
    if (data?.service !== "mcloud-ai-proxy") {
        return { ok: false, error: zh ? "目标端口上的服务不是 mc-loud-proxy（/health 缺少 service=mcloud-ai-proxy）。端口可能被其他服务占用，拒绝继续。": `The service on that port is not mc-loud-proxy (health has no service="mcloud-ai-proxy"). Refusing to continue.` };
    }
    return { ok: true, health: data };
}

// ---- 流式解析 -------------------------------------------------------------------------------

interface ToolCallDelta {
    index: number;
    id?: string;
    name?: string;
    argumentsDelta?: string;
}

class SseParser {
    private buffer = "";
    private dataLines: string[] = [];
    constructor(private readonly onData: (data: string) => void) {}

    push(chunk: string): void {
        this.buffer += chunk;
        let nl = this.buffer.indexOf("\n");
        while (nl >= 0) {
            const line = this.buffer.slice(0, nl).replace(/\r$/, "");
            this.buffer = this.buffer.slice(nl + 1);
            this.line(line);
            nl = this.buffer.indexOf("\n");
        }
    }

    private line(line: string): void {
        if (line === "") {
            this.dispatch();
            return;
        }
        if (line.startsWith(":")) return;
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "data") this.dataLines.push(value);
    }

    private dispatch(): void {
        if (this.dataLines.length === 0) return;
        const data = this.dataLines.join("\n");
        this.dataLines = [];
        this.onData(data);
    }

    flush(): void {
        if (this.buffer.length > 0) {
            this.line(this.buffer.replace(/\r$/, ""));
            this.buffer = "";
        }
        this.dispatch();
    }
}

interface StreamOutcome {
    text: string;
    /** 思考过程（网关的 reasoning_content 增量），累计后转成 <think> 标记推给宿主。 */
    reasoning: string;
    usage?: { input?: number; cachedInput?: number; output?: number };
    toolCalls: ToolCallDelta[];
    error?: string;
    replyId?: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function listModels(event: ToolPkg.AiProviderListModelsEvent): Promise<ToolPkg.AiProviderListModelsResult> {
    const config = event?.eventPayload?.config;
    const { models: modelsUrl } = endpointsOf(config?.apiEndpoint);
    const zh = isChinese(config?.locale);
    try {
        const gate = await verifyGateway(config?.apiEndpoint, zh);
        if (!gate.ok)
            return { models: [], notice: gate.error };
        const result = await httpText({ url: modelsUrl, method: "GET", timeoutMs: 15000 });
        if (result.status < 200 || result.status >= 300) {
            return { models: [], notice: zh ? `mc-loud-proxy 返回 HTTP ${result.status}` : `mc-loud-proxy returned HTTP ${result.status}` };
        }
        const data = JSON.parse(result.text);
        const list = (Array.isArray(data?.data) ? data.data : []) as any[];
        const options: ToolPkg.AiProviderModelOption[] = [];
        for (const item of list) {
            if (typeof item?.id !== "string" || !item.id) continue;
            const model: ToolPkg.AiProviderModelOption = {
                id: item.id,
                name: (typeof item?.display_name === "string" && item.display_name) || item.id,
                capabilities: { toolCall: true },
            };
            // 网关 /v1/models 带 max_input_length（各模型不同：qwen3.8-max 800000，deepseek 40000）。
            // 声明给宿主，上下文占用百分比才会按该模型的窗口算，而不是一个默认值。
            const contextTokens = Number(item?.max_input_length ?? item?.context_length ?? 0);
            if (Number.isFinite(contextTokens) && contextTokens > 0) model.contextTokens = contextTokens;
            if (item?.reasoning === true) {
                // 宿主据此显示思考档位选择器；网关自身支持 reasoning_effort 多档 + off
                model.efforts = ["low", "medium", "high"];
                model.canDisableThinking = true;
            }
            options.push(model);
        }
        return { models: options };
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { models: [], notice: zh ? `读取模型列表失败：${message}` : `Failed to list models: ${message}` };
    }
}

function item0Efforts(efforts?: string[]): boolean {
    return Array.isArray(efforts) && efforts.length > 0;
}

export async function testConnection(event: ToolPkg.AiProviderTestConnectionEvent): Promise<ToolPkg.AiProviderTestConnectionResult> {
    const config = event?.eventPayload?.config;
    const zh = isChinese(config?.locale);
    const gate = await verifyGateway(config?.apiEndpoint, zh);
    if (!gate.ok)
        return { success: false, error: gate.error };
    try {
        const data = gate.health ?? {};
        if (!data?.authorizationConfigured) {
            return {
                success: false,
                error: zh
                    ? "网关已运行，但还没有上游令牌：请在侧边栏「mc-loud-proxy」里打开 /setup 粘贴 Basic 串，或运行 TokenCatcher 登录一次。"
                    : "The gateway is running but has no upstream token: paste the Basic string on /setup in the sidebar console, or sign in once with TokenCatcher.",
            };
        }
        return {
            success: true,
            message: zh
                ? `mc-loud-proxy 已就绪（${data.model ?? "默认模型"}，令牌到期 ${data.tokenExpiresAt ?? "未知"}）`
                : `mc-loud-proxy ready (${data.model ?? "default model"}, token expires ${data.tokenExpiresAt ?? "unknown"})`,
        };
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            success: false,
            error: zh ? `连不上 mc-loud-proxy：${message}（先在侧边栏启动网关）` : `Cannot reach mc-loud-proxy: ${message} (start the gateway from the sidebar first)`,
        };
    }
}

/** 估算一段文本的 token 数：中文按 1 字 1 token，其余按 4 字符 1 token。 */
function estimateTokens(value: string): number {
    let n = 0;
    for (const ch of value) {
        const cp = ch.codePointAt(0) ?? 0;
        if ((cp >= 0x3400 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xffef)) n += 1;
        else n += 0.25;
    }
    return Math.ceil(n);
}

/** 整段历史转成即将发给网关的 OpenAI messages，再统计它们的 token 数。 */
function messagesText(history: PromptTurn[]): string {
    const messages = chatMessages(eventsOf(history));
    return messages.map((message) => {
        let line = text(message.role) + ": " + text(message.content);
        for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
            const fn = asObject(asObject(call).function);
            line += ` | tool_call ${text(fn.name)}(${text(fn.arguments)})`;
        }
        return line;
    }).join("\n");
}

/**
 * 估算当前上下文占用：与 sendMessage 用同一套历史转换，算「实际会发送的内容」，
 * 再算上 system 提示与工具 schema。宿主用这个数字算 currentWindowSize（上下文占用）。
 */
export function calculateInputTokens(event: ToolPkg.AiProviderCalculateInputTokensEvent): ToolPkg.AiProviderCalculateInputTokensResult {
    const payload: any = event?.eventPayload;
    const history = (Array.isArray(payload?.chatHistory) ? payload.chatHistory : []) as PromptTurn[];
    const system = systemText(history);
    let total = estimateTokens(messagesText(history));
    if (system) total += estimateTokens("system: " + system);
    const tools = toolsOf(payload?.availableTools);
    if (tools.length) total += estimateTokens(JSON.stringify(tools));
    // 工具调用一起统计（AskUser 之外不额外加开销）；至少给 1
    return { tokens: Math.max(1, total) };
}

export async function sendMessage(event: ToolPkg.AiProviderSendMessageEvent): Promise<ToolPkg.AiProviderSendMessageResult> {
    const payload = event?.eventPayload;
    const config = payload?.config;
    const zh = isChinese(config?.locale);
    const modelId = text(config?.modelId) || "huoshan_deepseek_v4_1_flash";
    const history = (Array.isArray(payload?.chatHistory) ? payload.chatHistory : []) as PromptTurn[];
    const events = eventsOf(history);
    const system = systemText(history);
    const tools = toolsOf(payload?.availableTools);
    const known = new Set(tools.map((tool) => text(asObject(tool.function).name)));

    const messages: JsonObject[] = [];
    if (system) messages.push({ role: "system", content: system });
    messages.push(...chatMessages(events));

    const body: JsonObject = {
        model: modelId,
        messages,
        stream: true,
        stream_options: { include_usage: true },
    };
    if (tools.length) body.tools = tools;
    // 思考：宿主只给布尔开关，档位来自自定义参数（reasoning_effort 等）。
    // 网关的 reasoning_effort 支持 off/low/medium/high/max；不传则按缺省不思考。
    const requestedEffort = effortOf(config, payload?.modelParameters);
    if (requestedEffort) {
        body.reasoning_effort = requestedEffort;
    }
    else if (payload?.enableThinking === true) {
        body.reasoning_effort = "medium";
    }
    else if (payload?.enableThinking === false) {
        body.reasoning_effort = "off";
    }

    const custom = headersOf(config?.customHeaders);
    const headers: Record<string, string> = { "content-type": "application/json", "accept": "text/event-stream" };
    const apiKey = headerValue(custom, "authorization") || text(config?.apiKey);
    if (apiKey) headers.authorization = apiKey.startsWith("Bearer ") ? apiKey : `Bearer ${apiKey}`;

    const { chat: chatUrl } = endpointsOf(config?.apiEndpoint);

    // 发消息前先确认目标端口确实是本插件的网关，避免把对话交给占着端口的其他服务。
    const gate = await verifyGateway(config?.apiEndpoint, zh);
    if (!gate.ok)
        throw new Error(gate.error);

    const emitter = createEmitter();
    const forwarded = new Map<number, { id: string; name: string }>();
    const onCall = (delta: ToolCallDelta): boolean => {
        if (!delta.name && delta.argumentsDelta === undefined) return false;
        if (delta.name && !known.has(delta.name)) return false;
        // 思考块要先闭合再发工具调用，否则 `</think>` 会落到 toolCall 之后（表现为正文里多出「。</think>」）
        emitter.endThinking();
        const id = delta.id || forwarded.get(delta.index)?.id || `call_${delta.index}`;
        const name = delta.name || forwarded.get(delta.index)?.name || "";
        forwarded.set(delta.index, { id, name });
        sendIntermediateResult({
            toolCall: {
                index: delta.index,
                id,
                function: { name, arguments: delta.argumentsDelta ?? "" },
            },
        });
        return true;
    };

    const outcome = await streamChat({ url: chatUrl, headers, body, emitter, onCall, zh });
    if (outcome.error) throw new Error(outcome.error);

    const calls = outcome.toolCalls.filter((call) => forwarded.has(call.index));
    if (calls.length) sendIntermediateResult({ toolCallsDone: true });

    const usage = outcome.usage;
    const result: JsonObject = { text: outcome.text };
    if (usage) result.usage = usage;
    if (calls.length) {
        result.toolCalls = calls.map((call) => ({
            index: call.index,
            id: forwarded.get(call.index)?.id || call.id || `call_${call.index}`,
            function: {
                name: forwarded.get(call.index)?.name || call.name || "",
                arguments: call.argumentsDelta ?? "",
            },
        }));
    }
    return result as unknown as ToolPkg.AiProviderSendMessageResult;
}

/** 发送请求并把 SSE 转成文本/工具调用/usage；返回累计结果。 */
async function streamChat(options: {
    url: string;
    headers: Record<string, string>;
    body: JsonObject;
    emitter: { push(text: string): void; reasoning(text: string): void; flush(): void };
    onCall: (delta: ToolCallDelta) => boolean;
    zh: boolean;
}): Promise<StreamOutcome> {
    const { url, headers, body, emitter, onCall, zh } = options;
    const outcome: StreamOutcome = { text: "", reasoning: "", toolCalls: [] };
    const calls = new Map<number, ToolCallDelta>();
    let status = 0;
    let rawBody = "";
    let completed = false;

    const handleEvent = (data: string) => {
        const trimmed = data.trim();
        if (!trimmed) return;
        if (trimmed === "[DONE]") {
            completed = true;
            return;
        }
        let parsed: any;
        try {
            parsed = JSON.parse(trimmed);
        }
        catch {
            return;
        }
        if (parsed?.error) {
            const message = typeof parsed.error === "string" ? parsed.error : (parsed.error.message ?? JSON.stringify(parsed.error));
            outcome.error = String(message);
            return;
        }
        if (typeof parsed?.id === "string") outcome.replyId = parsed.id;
        if (parsed?.usage && typeof parsed.usage === "object") {
            outcome.usage = {
                input: Number(parsed.usage.prompt_tokens ?? parsed.usage.input_tokens) || undefined,
                cachedInput: Number(parsed.usage?.prompt_tokens_details?.cached_tokens) || undefined,
                output: Number(parsed.usage.completion_tokens ?? parsed.usage.output_tokens) || undefined,
            };
        }
        for (const part of Array.isArray(parsed?.choices) ? parsed.choices : []) {
            const choice = asObject(part);
            const delta = asObject(choice.delta);
            // 思考内容（网关的 reasoning_content 增量）：Operit 把 <think>…</think> 渲染成思考块
            const thought = typeof delta.reasoning_content === "string" && delta.reasoning_content
                ? delta.reasoning_content
                : typeof delta.reasoning === "string" && delta.reasoning ? delta.reasoning : "";
            if (thought && thought !== "null") {
                outcome.reasoning += thought;
                emitter.reasoning(thought);
            }
            if (typeof delta.content === "string" && delta.content) {
                outcome.text += delta.content;
                emitter.push(delta.content);
            }
            for (const fragment of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
                const piece = asObject(fragment);
                const index = Number(piece.index ?? 0) || 0;
                const current: ToolCallDelta = calls.get(index) ?? { index, id: "", name: "", argumentsDelta: "" };
                if (typeof piece.id === "string" && piece.id) current.id = piece.id;
                const fn = asObject(piece.function);
                if (typeof fn.name === "string" && fn.name) current.name = fn.name;
                if (typeof fn.arguments === "string" && fn.arguments) current.argumentsDelta += fn.arguments;
                calls.set(index, current);
                onCall({
                    index,
                    id: current.id,
                    name: current.name,
                    argumentsDelta: typeof fn.arguments === "string" ? fn.arguments : undefined,
                });
            }
        }
    };

    const parser = new SseParser(handleEvent);
    const result = await httpText({
        url,
        method: "POST",
        headers,
        body: JSON.stringify(body),
        timeoutMs: 300000,
        onChunk: (chunk) => parser.push(chunk),
    });
    status = result.status;
    rawBody = result.text;

    if (status === 0) {
        throw new Error(zh ? "mc-loud-proxy 没有返回状态码（网关是否在运行？）" : "mc-loud-proxy returned no status (is the gateway running?)");
    }
    if (status < 200 || status >= 300) {
        let message = rawBody.trim().slice(0, 500);
        try {
            const parsed = JSON.parse(rawBody);
            message = parsed?.error?.message ?? parsed?.error ?? message;
        }
        catch { /* 保持原文 */ }
        throw new Error(zh ? `mc-loud-proxy HTTP ${status}：${message}` : `mc-loud-proxy HTTP ${status}: ${message}`);
    }

    // 非流式响应（服务端忽略 stream 时整体解析）：把它当一帧 SSE 处理
    if (!rawBody.includes("data:")) {
        handleEvent(rawBody);
        parser.flush();
    }
    else {
        parser.flush();
    }
    emitter.flush();
    for (const [index, call] of calls) {
        outcome.toolCalls.push({ ...call, index });
    }
    if (!completed && status >= 200 && status < 300 && outcome.text === "" && outcome.toolCalls.length === 0 && outcome.error) {
        // 已经设置 error
    }
    return outcome;
}

/** 文本分片聚合：按 ~64 字符向宿主发送 chunk，减少桥接次数。
 *  思考内容（reasoning_content）用 `<think>…</think>` 包裹后随文本一起推给宿主，
 *  Operit 会把 `<think>` 块渲染成可折叠的思考面板。
 *  必须在发出 toolCall 之前结束思考块，否则 `</think>` 会落到工具调用之后的新 part 里。 */
function createEmitter(): { push(text: string): void; reasoning(text: string): void; endThinking(): void; flush(): void } {
    let pending = "";
    let inThink = false;
    const send = (text: string) => {
        if (text) sendIntermediateResult({ chunk: text });
    };
    const startThink = () => {
        if (pending) {
            send(pending);
            pending = "";
        }
        if (!inThink) {
            inThink = true;
            send("<think>");
        }
    };
    const endThink = () => {
        if (pending) {
            send(pending);
            pending = "";
        }
        if (inThink) {
            inThink = false;
            send("</think>\n");
        }
    };
    return {
        reasoning(text: string) {
            if (!text) return;
            startThink();
            pending += text;
            if (pending.length >= 64) {
                send(pending);
                pending = "";
            }
        },
        push(text: string) {
            if (!text) return;
            if (inThink) endThink();
            pending += text;
            if (pending.length >= 64) {
                send(pending);
                pending = "";
            }
        },
        endThinking() {
            if (inThink) endThink();
        },
        flush() {
            if (inThink) endThink();
            if (pending) {
                send(pending);
                pending = "";
            }
        },
    };
}
