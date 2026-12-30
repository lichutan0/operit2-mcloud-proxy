/**
 * 真实网关端到端验证：确认 enableThinking=true 时网关返回 reasoning_content，
 * 且插件的 sendMessage 会把思考内容以 <think>…</think> 推给宿主（思考模式真的能开）。
 * 运行：node test/thinking-live-check.js
 */
const path = require("path");
const http = require("http");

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

(async () => {
    const endpoint = process.env.MCLP_ENDPOINT || "http://127.0.0.1:8787/v1";
    const model = process.env.MCLP_MODEL || "qwen3.8-max";
    const payload = {
        providerId: "mcloud_proxy",
        config: { apiEndpoint: endpoint, modelId: model, locale: "zh-CN", apiKey: "", customHeaders: {}, enableToolCall: true },
        chatHistory: [{ kind: "USER", content: "用三步说明为什么天空是蓝色的，最后只回答数字 42" }],
        enableThinking: true,
    };

    const reply = await provider.sendMessage({ eventPayload: payload });
    const streamed = captured.filter((x) => x.chunk).map((x) => x.chunk).join("");
    const thinkMatch = /<think>([\s\S]*?)<\/think>/.exec(streamed);
    if (!thinkMatch) throw new Error("no <think> block streamed: " + JSON.stringify(streamed.slice(0, 200)));
    if (thinkMatch[1].trim().length < 10) throw new Error("thinking content too short: " + JSON.stringify(thinkMatch[1]));
    if (/<think>/.test(reply.text || "")) throw new Error("final text should not contain think markup: " + JSON.stringify((reply.text || "").slice(0, 100)));
    console.log("thinking live ok:", JSON.stringify(thinkMatch[1].slice(0, 80) + "…"), "| answer:", JSON.stringify((reply.text || "").slice(0, 60)));
})().catch((e) => { console.error("FAIL:", e.message || e); process.exit(1); });
