/**
 * OpenAI 兼容网关的 HTTP 调用（provider 运行时）。
 *
 * 使用宿主 OkHttp 的流式 execute：onIntermediateResult 会依次得到 response_started 与 chunk 事件。
 * 若宿主不提供流式回调，则退化为读完整响应体（再整体解 SSE）。
 */

export type Headers = Record<string, string>;

export interface HttpTextOptions {
    url: string;
    method?: string;
    headers?: Headers;
    body?: string;
    timeoutMs?: number;
    onChunk?: (chunk: string) => void;
}

export interface HttpTextResult {
    status: number;
    headers: Headers;
    text: string;
}

export interface StreamEvent {
    type: string;
    statusCode?: number;
    headers?: Headers;
    chunk?: string;
}

function okHttpClient(timeoutMs: number) {
    const ok = (globalThis as any).OkHttp;
    if (!ok) {
        throw new Error("宿主未提供 OkHttp");
    }
    return ok.newBuilder()
        .connectTimeout(timeoutMs)
        .readTimeout(timeoutMs)
        .writeTimeout(timeoutMs)
        .followRedirects(true)
        .build();
}

export async function httpText(options: HttpTextOptions): Promise<HttpTextResult> {
    const timeoutMs = Math.max(1, Number(options.timeoutMs || 300000));
    const method = (options.method || "GET").toUpperCase();
    const client = okHttpClient(timeoutMs);
    const builder = client.newRequest().url(options.url).method(method);
    if (options.headers && Object.keys(options.headers).length > 0) {
        builder.headers(options.headers);
    }
    if (options.body !== undefined && options.body !== null && method !== "GET" && method !== "HEAD") {
        builder.body(options.body, "text");
    }
    let streamed = "";
    let response: any;
    try {
        response = await builder.build().execute({
            onIntermediateResult: (event: StreamEvent) => {
                if (event.type === "chunk" && event.chunk) {
                    streamed += event.chunk;
                    if (options.onChunk) options.onChunk(event.chunk);
                }
            },
        });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const wrapped = new Error(`请求 ${options.url} 失败：${message}`);
        (wrapped as any).network = true;
        throw wrapped;
    }
    const status = Number(response?.statusCode ?? response?.raw?.statusCode ?? 0);
    let body = "";
    try {
        body = typeof response?.text === "function" ? String(response.text() ?? "") : String(response?.content ?? response?.body ?? "");
    }
    catch {
        body = "";
    }
    const text = streamed || body;
    if (!streamed && status >= 200 && status < 300 && options.onChunk && text) {
        // 宿主没有流式回调：把完整响应体当作一个分片交给调用方。
        options.onChunk(text);
    }
    return { status, headers: (response?.headers || {}) as Headers, text };
}

/** 解析 `/v1/models` 返回中的 id 列表。 */
export function parseModelIds(json: any): { id: string; name: string; reasoning: boolean }[] {
    const list = Array.isArray(json?.data) ? json.data : [];
    const out: { id: string; name: string; reasoning: boolean }[] = [];
    for (const item of list) {
        const id = typeof item?.id === "string" ? item.id : "";
        if (!id) continue;
        const name = typeof item?.display_name === "string" && item.display_name ? item.display_name : id;
        out.push({ id, name, reasoning: item?.reasoning === true });
    }
    return out;
}
