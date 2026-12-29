/** 宿主 HTTP 能力封装（健康检查、读 /v1/models 等小请求）。 */

function host(): any {
    try {
        return typeof Tools !== "undefined" ? Tools : (globalThis as any).Tools;
    }
    catch {
        return undefined;
    }
}

export interface HttpOptions {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
}

export interface HttpResult {
    ok: boolean;
    status: number;
    text: string;
    json: any;
    error?: string;
}

function emptyResult(error: string): HttpResult {
    return { ok: false, status: 0, text: "", json: null, error };
}

function statusOf(resp: any): number {
    for (const candidate of [resp?.statusCode, resp?.status, resp?.code]) {
        const value = Number(candidate);
        if (Number.isFinite(value) && value > 0)
            return value;
    }
    return 0;
}

function textOf(resp: any): string {
    if (resp === null || resp === undefined)
        return "";
    if (typeof resp === "string")
        return resp;
    for (const candidate of [resp.body, resp.data, resp.text, resp.content, resp.responseText, resp.result]) {
        if (typeof candidate === "string")
            return candidate;
        if (candidate && typeof candidate === "object") {
            try {
                return JSON.stringify(candidate);
            }
            catch {
                /* ignore */
            }
        }
    }
    return "";
}

function parseJson(text: string): any {
    const trimmed = text.trim();
    if (!trimmed)
        return null;
    try {
        return JSON.parse(trimmed);
    }
    catch {
        return null;
    }
}

/** 统一 HTTP 入口：优先 Tools.Net.http，老宿主只有 httpGet/httpPost 时降级。 */
export async function httpRequest(options: HttpOptions): Promise<HttpResult> {
    const net = host()?.Net;
    const method = options.method ?? "GET";
    const timeout = options.timeoutMs ?? 15000;
    if (!net)
        return emptyResult("宿主未提供 Tools.Net");
    try {
        let resp: any;
        if (typeof net.http === "function") {
            const full: any = {
                url: options.url,
                method,
                connect_timeout: 4000,
                read_timeout: timeout,
                follow_redirects: true,
                responseType: "text",
                validateStatus: false,
            };
            if (options.headers !== undefined)
                full.headers = options.headers;
            if (options.body !== undefined)
                full.body = options.body;
            try {
                resp = await net.http(full);
            }
            catch {
                const minimal: any = { url: options.url, method };
                if (options.headers !== undefined)
                    minimal.headers = options.headers;
                if (options.body !== undefined)
                    minimal.body = options.body;
                resp = await net.http(minimal);
            }
        }
        else if (method === "GET" && typeof net.httpGet === "function") {
            resp = await net.httpGet(options.url);
        }
        else if (typeof net.httpPost === "function") {
            resp = await net.httpPost(options.url, options.body ?? "");
        }
        else {
            return emptyResult("宿主 Net 缺少可用方法");
        }
        const status = statusOf(resp);
        const text = textOf(resp);
        if (status === 0) {
            const message = resp?.error ?? resp?.message ?? "网络请求未返回状态码";
            return { ok: false, status: 0, text, json: parseJson(text), error: String(message) };
        }
        return { ok: status >= 200 && status < 400, status, text, json: parseJson(text) };
    }
    catch (error) {
        return emptyResult(error instanceof Error ? error.message : String(error));
    }
}
