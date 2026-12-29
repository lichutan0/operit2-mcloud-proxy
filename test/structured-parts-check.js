/**
 * 新版 Operit 的 chatHistory 用 structured parts（kind=tool_call/tool_result，带 toolCallId）承载
 * 工具往返，turn.content/toolName 是空的。验证 provider 能把这类历史转成 OpenAI messages 并让模型看到结果。
 * 运行：MCLP_ENDPOINT=http://127.0.0.1:8791/v1 node test/structured-parts-check.js
 */
const http = require("http");
const path = require("path");

const captured = [];
globalThis.sendIntermediateResult = (v) => captured.push(v);
globalThis.OkHttp = {
    newBuilder() {
        const b = {
            connectTimeout() { return b; },
            readTimeout() { return b; },
            writeTimeout() { return b; },
            followRedirects() { return b; },
            build() {
                return {
                    newRequest() {
                        const req = { url: "", method: "GET", headers: {}, body: null };
                        const rb = {
                            url(u) { req.url = u; return rb; },
                            method(m) { req.method = m; return rb; },
                            headers(h) { req.headers = h; return rb; },
                            body(x) { req.body = x; return rb; },
                            build() {
                                return {
                                    execute(options = {}) {
                                        return new Promise((resolve, reject) => {
                                            const u = new URL(req.url);
                                            const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers: req.headers }, (res) => {
                                                let full = "";
                                                res.on("data", (c) => {
                                                    const t = c.toString("utf8");
                                                    full += t;
                                                    if (options.onIntermediateResult) options.onIntermediateResult({ type: "chunk", chunk: t });
                                                });
                                                res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, text: () => full }));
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
        };
        return b;
    },
};

const provider = require(path.join(__dirname, "..", "dist", "provider", "index.js"));

const tools = [
    { name: "package_proxy", description: "proxy", parametersStructured: [{ name: "tool_name", type: "string", description: "n", required: true }, { name: "params", type: "object", description: "p", required: true }] },
    { name: "read_file", description: "read", parametersStructured: [{ name: "path", type: "string", description: "p", required: true }] },
];

const SECRET = "STRUCTURED_PAYLOAD_98765";

// 模拟 Operit 真实结构：assistant turn 的 parts 里既有 tool_call 又有 tool_result。
const history = [
    { kind: "USER", content: "", parts: [{ kind: "markdown", content: "看一下文件内容" }] },
    {
        kind: "ASSISTANT",
        content: "",
        parts: [
            {
                kind: "tool_call", toolName: "read_file", toolCallId: "t1_call_x",
                arguments: { values: { path: { kind: "string", text: "/tmp/a.txt" } } },
            },
            {
                kind: "tool_result", toolName: "read_file", toolCallId: "t1_call_x",
                content: "文件里写着 " + SECRET,
            },
        ],
    },
];

(async () => {
    const r = await provider.sendMessage({
        eventPayload: {
            providerId: "mcloud_proxy",
            config: { apiEndpoint: process.env.MCLP_ENDPOINT || "http://127.0.0.1:18791/v1", modelId: process.env.MCLP_MODEL || "qwen3.8-max", locale: "zh-CN", apiKey: "", customHeaders: {}, enableToolCall: true },
            chatHistory: history,
            availableTools: tools,
            enableThinking: false,
        },
    });
    const out = (r.text || "") + captured.filter((x) => x.chunk).map((x) => x.chunk).join("");
    console.log("TEXT:", out.slice(0, 300));
    console.log(out.includes(SECRET) ? "OK: 结构化 part 的工具结果被模型读到了" : "FAIL: 模型没读到结构化工具结果");
})().catch((e) => { console.error("ERR", e); process.exit(1); });
