/**
 * 最小自测：用一个本地假 OpenAI 服务验证 provider 的流式解析与 tool_calls 转译。
 * 运行：node test/provider-check.js
 */
const http = require("http");
const path = require("path");

const captured = [];
let lastChatBody = null;
globalThis.sendIntermediateResult = (value) => captured.push(value);

// 最小 OkHttp 实现：转发到本地 node:http，并按 chunk 事件回调
globalThis.OkHttp = {
    newBuilder() {
        const cfg = { timeouts: 30000 };
        const builder = {
            connectTimeout() { return builder; },
            readTimeout() { return builder; },
            writeTimeout() { return builder; },
            followRedirects() { return builder; },
            build() {
                return {
                    newRequest() {
                        const req = { url: "", method: "GET", headers: {}, body: null };
                        const rb = {
                            url(u) { req.url = u; return rb; },
                            method(m) { req.method = m; return rb; },
                            headers(h) { req.headers = h; return rb; },
                            body(b) { req.body = b; return rb; },
                            build() { return { execute }; },
                        };
                        return rb;
                    },
                };
            },
        };
        void cfg;
        return builder;
    },
};

function execute(options) {
    const req = this; // built request object? see below
    return Promise.reject(new Error("unreached"));
}

// 重新构造：上面的写法不便取到 req，直接覆盖 newRequest
globalThis.OkHttp.newBuilder = () => ({
    connectTimeout() { return this; },
    readTimeout() { return this; },
    writeTimeout() { return this; },
    followRedirects() { return this; },
    build() {
        return {
            newRequest() {
                const req = { url: "", method: "GET", headers: {}, body: null };
                const rb = {
                    url(u) { req.url = u; return rb; },
                    method(m) { req.method = m; return rb; },
                    headers(h) { req.headers = h; return rb; },
                    body(b) { req.body = b; return rb; },
                    build() {
                        return {
                            execute(options = {}) {
                                return new Promise((resolve, reject) => {
                                    const u = new URL(req.url);
                                    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers: req.headers }, (res) => {
                                        let full = "";
                                        res.on("data", (chunk) => {
                                            const text = chunk.toString("utf8");
                                            full += text;
                                            if (options.onIntermediateResult) options.onIntermediateResult({ type: "chunk", chunk: text });
                                        });
                                        res.on("end", () => {
                                            resolve({
                                                statusCode: res.statusCode,
                                                headers: res.headers,
                                                text: () => full,
                                            });
                                        });
                                    });
                                    r.on("error", reject);
                                    if (req.body) r.write(req.body);
                                    r.end();
                                });
                            },
                        };
                    },
                };
                return rb;
            },
        };
    },
});

async function main() {
    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            if (req.url.endsWith("/v1/models")) {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ object: "list", data: [
                    { id: "huoshan_deepseek_v4_1_flash", display_name: "DeepSeek-V4.1-Flash", reasoning: true, max_input_length: 40000 },
                    { id: "blian_qwen38_max", display_name: "qwen3.8-Max", max_input_length: 800000 },
                ] }));
                return;
            }
            if (req.url.endsWith("/health")) {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: true, service: "mcloud-ai-proxy", model: "huoshan_deepseek_v4_1_flash", authorizationConfigured: true, tokenExpiresAt: "2027-01-03T10:15:55.098Z" }));
                return;
            }
            if (req.url.endsWith("/v1/chat/completions")) {
                const parsed = JSON.parse(body || "{}");
                lastChatBody = parsed;
                if (parsed.messages && parsed.messages.some((m) => String(m.content).includes("THINK_TEST"))) {
                    res.writeHead(200, { "content-type": "text/event-stream" });
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content: "" } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: "先想想，" } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: "再作答。" } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "答案是 42" } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
                    res.write("data: [DONE]\n\n");
                    res.end();
                    return;
                }
                if (parsed.messages && parsed.messages.some((m) => String(m.content).includes("THINK_TOOL"))) {
                    res.writeHead(200, { "content-type": "text/event-stream" });
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content: "" } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: "先看看目录。" } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_tt", type: "function", function: { name: "list_files", arguments: "{\"path\":\".\"}" } }] } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
                    res.write("data: [DONE]\n\n");
                    res.end();
                    return;
                }
                if (parsed.messages && parsed.messages.some((m) => String(m.content).includes("CALL_TOOL"))) {
                    res.writeHead(200, { "content-type": "text/event-stream" });
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "我来查一下。 " } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_abc", type: "function", function: { name: "list_files", arguments: "" } }] } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "{\"path\":\".\"}" } }] } }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\n`);
                    res.write("data: [DONE]\n\n");
                    res.end();
                    return;
                }
                res.writeHead(200, { "content-type": "text/event-stream" });
                res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "你好，" } }] })}\n\n`);
                res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "世界！" } }] })}\n\n`);
                res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`);
                res.write("data: [DONE]\n\n");
                res.end();
                return;
            }
            res.writeHead(404);
            res.end("");
        });
    });
    await new Promise((resolve) => server.listen(18787, "127.0.0.1", resolve));

    const provider = require(path.join(__dirname, "..", "dist", "provider", "index.js"));
    const payloadBase = {
        providerId: "mcloud_proxy",
        config: { id: "cfg", name: "x", apiProviderType: "mcloud_proxy", apiProviderTypeId: "mcloud_proxy", apiKey: "", apiEndpoint: "http://127.0.0.1:18787/v1", modelId: "huoshan_deepseek_v4_1_flash", customHeaders: {}, customParameters: [], enableDirectImageProcessing: false, enableDirectAudioProcessing: false, enableDirectVideoProcessing: false, enableGoogleSearch: false, enableClaude1hPromptCache: false, enableToolCall: true, requestLimitPerMinute: 0, maxConcurrentRequests: 0, locale: "zh-CN" },
    };

    const models = await provider.listModels({ eventPayload: payloadBase });
    if (!models.models || models.models.length !== 2 || models.models[0].id !== "huoshan_deepseek_v4_1_flash") throw new Error("listModels failed: " + JSON.stringify(models));
    console.log("listModels ok:", JSON.stringify(models.models.map((m) => m.id)));
    if (models.models[0].contextTokens !== 40000) throw new Error("contextTokens not declared: " + JSON.stringify(models.models[0]));
    if (models.models[0].canDisableThinking !== true || !models.models[0].efforts) throw new Error("thinking levels not declared: " + JSON.stringify(models.models[0]));
    console.log("model facts ok:", JSON.stringify({ contextTokens: models.models[0].contextTokens, efforts: models.models[0].efforts }));

    // 上下文占用估算：与 sendMessage 同源的历史转换（含工具调用/结果、system、工具 schema）
    const bigHistory = [
        { kind: "USER", content: "帮我看下文件" },
        { kind: "ASSISTANT", content: "", parts: [
            { kind: "tool_call", toolName: "read_file", toolCallId: "t1", arguments: { values: { path: { kind: "string", text: "/tmp/a.txt" } } } },
            { kind: "tool_result", toolName: "read_file", toolCallId: "t1", content: "文件内容" + "x".repeat(400) },
        ] },
    ];
    const counted = provider.calculateInputTokens({ eventPayload: { ...payloadBase, chatHistory: bigHistory, availableTools: [{ name: "read_file", description: "读", parametersStructured: [{ name: "path", type: "string", description: "p", required: true }] }] } });
    const tokens = Number(counted.tokens);
    // 400 字符英文 ≈ 100 token，中文按 1 字 1 token
    if (!(tokens > 100 && tokens < 400)) throw new Error("input tokens implausible: " + tokens);
    if (counted.tokens === Math.ceil(("帮我看下文件".length + "文件内容".length + 400) / 4)) throw new Error("still using the old naive formula: " + tokens);
    console.log("input tokens estimate ok:", tokens);

    const test = await provider.testConnection({ eventPayload: payloadBase });
    if (!test.success) throw new Error("testConnection failed: " + JSON.stringify(test));
    console.log("testConnection ok:", test.message);

    const reply = await provider.sendMessage({ eventPayload: { ...payloadBase, chatHistory: [{ kind: "USER", content: "你好" }] } });
    if (reply.text !== "你好，世界！") throw new Error("plain reply failed: " + JSON.stringify(reply));
    if (!reply.usage || reply.usage.input !== 5 || reply.usage.output !== 3) throw new Error("usage failed: " + JSON.stringify(reply));
    console.log("plain stream ok:", JSON.stringify(reply));

    captured.length = 0;
    const thinkReply = await provider.sendMessage({ eventPayload: { ...payloadBase, enableThinking: true, chatHistory: [{ kind: "USER", content: "THINK_TEST 说说" }] } });
    const thinkStreamed = captured.filter((x) => x.chunk).map((x) => x.chunk).join("");
    if (!thinkStreamed.startsWith("<think>")) throw new Error("thinking block not opened with <think>: " + JSON.stringify(thinkStreamed.slice(0, 80)));
    if (!thinkStreamed.includes("先想想，再作答。")) throw new Error("thinking text missing from stream: " + JSON.stringify(thinkStreamed));
    if (!thinkStreamed.includes("</think>\n")) throw new Error("thinking block not closed: " + JSON.stringify(thinkStreamed.slice(-80)));
    if (!thinkStreamed.endsWith("答案是 42")) throw new Error("text after thinking missing: " + JSON.stringify(thinkStreamed.slice(-60)));
    if (thinkReply.text !== "答案是 42") throw new Error("final text should stay clean (no think markup): " + JSON.stringify(thinkReply.text));
    console.log("thinking stream ok:", JSON.stringify(thinkStreamed));

    // 思考 + 工具调用：</think> 必须在 toolCall 之前发出，不能落到后面
    captured.length = 0;
    await provider.sendMessage({ eventPayload: {
        ...payloadBase,
        enableThinking: true,
        chatHistory: [{ kind: "USER", content: "THINK_TOOL 看看目录" }],
        availableTools: [{ name: "list_files", description: "列出目录", parametersStructured: [{ name: "path", type: "string", description: "目录", required: true }] }],
    } });
    const order = captured.map((x) => x.toolCall ? "toolCall" : x.toolCallsDone ? "toolCallsDone" : String(x.chunk ?? ""));
    const closeAt = order.findIndex((s) => s.includes("</think>"));
    const callAt = order.findIndex((s) => s === "toolCall");
    if (closeAt < 0 || callAt < 0) throw new Error("missing close or toolCall: " + JSON.stringify(order));
    if (closeAt > callAt) throw new Error("</think> came after toolCall: " + JSON.stringify(order));
    const joined = order.filter((s) => s !== "toolCall" && s !== "toolCallsDone").join("");
    if (!/^<think>先看看目录。<\/think>\n$/.test(joined)) throw new Error("think block not self-contained: " + JSON.stringify(joined));
    console.log("think+tool order ok:", JSON.stringify(order));

    // 自定义参数给了档位时应原样透传（宿主只传布尔 openThinking，档位靠参数）
    captured.length = 0;
    await provider.sendMessage({ eventPayload: {
        ...payloadBase,
        enableThinking: true,
        modelParameters: [{ id: "reasoning_effort", name: "reasoning_effort", value: "high", type: "string", category: "reasoning", enabled: true, custom: true }],
        chatHistory: [{ kind: "USER", content: "THINK_TEST 说说" }],
    } });
    const effortSent = lastChatBody && lastChatBody.messages ? lastChatBody.reasoning_effort : undefined;
    if (effortSent !== "high") throw new Error("reasoning_effort from modelParameters not forwarded: " + JSON.stringify(effortSent));
    console.log("effort param ok:", JSON.stringify(effortSent));

    captured.length = 0;
    const toolReply = await provider.sendMessage({ eventPayload: {
        ...payloadBase,
        chatHistory: [{ kind: "USER", content: "CALL_TOOL 读取目录" }],
        availableTools: [{ name: "list_files", description: "列出目录", parametersStructured: [{ name: "path", type: "string", description: "目录", required: true }] }],
    } });
    const streamed = captured.filter((x) => x.chunk).map((x) => x.chunk).join("");
    if (!streamed.includes("我来查一下。")) throw new Error("streamed text chunk missing: " + JSON.stringify(captured));
    if (!captured.some((x) => x.toolCall && x.toolCall.function.name === "list_files")) throw new Error("toolCall chunk missing: " + JSON.stringify(captured));
    if (!captured.some((x) => x.toolCallsDone)) throw new Error("toolCallsDone missing");
    if (!toolReply.toolCalls || toolReply.toolCalls.length !== 1 || toolReply.toolCalls[0].function.arguments !== "{\"path\":\".\"}") throw new Error("toolReply failed: " + JSON.stringify(toolReply));
    console.log("tool call ok:", JSON.stringify(toolReply.toolCalls));

    // 错误路径一：端口被别的服务占用（/health 不是 mcloud-ai-proxy）→ 直接拒绝，不去发消息
    const badServer = http.createServer((req, res) => { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "invalid proxy api key" } })); });
    await new Promise((resolve) => badServer.listen(18788, "127.0.0.1", resolve));
    let failed = false;
    try {
        await provider.sendMessage({ eventPayload: { ...payloadBase, config: { ...payloadBase.config, apiEndpoint: "http://127.0.0.1:18788/v1" }, chatHistory: [{ kind: "USER", content: "hi" }] } });
    } catch (e) {
        failed = String(e.message).includes("不是 mc-loud-proxy") && String(e.message).includes("401");
    }
    if (!failed) throw new Error("foreign-port guard did not reject");
    console.log("foreign port guard ok");

    // 错误路径二：确认是本插件网关，但对话接口返回 401 → 把 401 与网关错误信息抛出来
    const authServer = http.createServer((req, res) => {
        if (req.url.endsWith("/health")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: true, service: "mcloud-ai-proxy" }));
            return;
        }
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid proxy api key" } }));
    });
    await new Promise((resolve) => authServer.listen(18789, "127.0.0.1", resolve));
    failed = false;
    try {
        await provider.sendMessage({ eventPayload: { ...payloadBase, config: { ...payloadBase.config, apiEndpoint: "http://127.0.0.1:18789/v1" }, chatHistory: [{ kind: "USER", content: "hi" }] } });
    } catch (e) {
        failed = String(e.message).includes("401") && String(e.message).includes("invalid proxy api key");
    }
    if (!failed) throw new Error("401 path did not surface error");
    console.log("error path ok");

    server.close();
    badServer.close();
    authServer.close();
    console.log("ALL OK");
}

main().catch((e) => { console.error("FAIL:", e); process.exit(1); });
