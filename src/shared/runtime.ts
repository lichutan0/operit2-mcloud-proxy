/**
 * 网关运行时：探测 Node、下载网关代码、启动/停止/健康检查。
 *
 * 全部动作在 Operit Linux 终端（proot）里执行；状态判定以「/health 可达且是我们启的进程」为准。
 */

import {
    APP_DIR,
    APP_FILES,
    DATA_DIR,
    DEFAULT_PORT,
    MIN_NODE_MAJOR,
    NODE_DIR,
    PROCESS_MARKER_KEY,
    PROCESS_MARKER_VALUE,
    REPO_RAW,
    RUNTIME_ROOT,
    logPath,
    pidPath,
} from "./constants.js";
import { httpRequest } from "./http.js";
import { nullLog, type OpLog } from "./oplog.js";
import { q, readFlag, run, tailLines, sleep } from "./shell.js";

const MARKER = `${PROCESS_MARKER_KEY}=${PROCESS_MARKER_VALUE}`;

export interface RuntimeDetect {
    nodePath?: string;
    nodeVersion?: string;
    major: number;
    acceptable: boolean;
    appReady: boolean;
}

const DETECT_SCRIPT = `
set -u
NODE_BIN=""
NODE_VERSION=""
FOUND_VERSION=""
pick() {
  candidate="$1"
  [ -x "$candidate" ] || return 1
  version="$("$candidate" -p "process.versions.node" 2>/dev/null || echo "")"
  [ -n "$version" ] || return 1
  [ -n "$FOUND_VERSION" ] || FOUND_VERSION="$version"
  major="\${version%%.*}"
  case "$major" in ""|*[!0-9]*) return 1;; esac
  [ "$major" -lt ${MIN_NODE_MAJOR} ] && return 1
  NODE_BIN="$candidate"
  NODE_VERSION="$version"
  return 0
}
if command -v node >/dev/null 2>&1; then pick "$(command -v node)" || true; fi
if [ -z "$NODE_BIN" ]; then pick ${q(`${NODE_DIR}/bin/node`)} || true; fi
echo "MCLP_NODE=$NODE_BIN"
echo "MCLP_NODE_VERSION=\${NODE_VERSION:-\$FOUND_VERSION}"
APP_OK=1
for f in ${APP_FILES.map(q).join(" ")}; do
  if [ ! -s ${q(APP_DIR)}/"$f" ]; then APP_OK=0; fi
done
if [ "$APP_OK" = "1" ]; then echo "MCLP_APP=1"; else echo "MCLP_APP=0"; fi
`;


export async function detectRuntime(log: OpLog = nullLog): Promise<RuntimeDetect> {
    const result = await run(DETECT_SCRIPT, 15000);
    const nodePath = readFlag(result.output, "MCLP_NODE");
    const nodeVersion = readFlag(result.output, "MCLP_NODE_VERSION");
    const major = Number(String(nodeVersion ?? "").split(".")[0] ?? 0) || 0;
    const appReady = readFlag(result.output, "MCLP_APP") === "1";
    log.detail("Node", nodeVersion ? `${nodePath} = v${nodeVersion}` : "未找到可用的 node");
    log.detail("网关代码", appReady ? `${APP_DIR} 已就绪` : "缺失");
    return {
        nodePath,
        nodeVersion,
        major,
        acceptable: Boolean(nodePath) && major >= MIN_NODE_MAJOR,
        appReady,
    };
}

/** 下载网关代码（curl / wget 依次尝试）。
 *
 * 先下到临时目录，逐个校验（非空）并记录下来，再从临时目录移入 APP_DIR；
 * 已完整安装过的文件跳过，缺失或不完整的文件（无安装记录 / 大小不符）重新下载。
 */
export async function installApp(log: OpLog = nullLog): Promise<{ success: boolean; message: string }> {
    const script = `
set -u
APP=${q(APP_DIR)}
mkdir -p "$APP" ${q(DATA_DIR)}
dl() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --max-time 180 -o "$2" "$1" && return 0; fi
  if command -v wget >/dev/null 2>&1; then wget -q --timeout=180 -O "$2" "$1" && return 0; fi
  return 1
}
verify() {
  f="$1"
  [ -s "$APP/$f" ] || return 1
  [ -f "$APP/.mclp-ok-$f" ] || return 1
  recorded="$(cat "$APP/.mclp-ok-$f" 2>/dev/null || echo "")"
  case "$recorded" in ""|*[!0-9]*) return 1;; esac
  actual="$(wc -c < "$APP/$f" 2>/dev/null | tr -d ' ')"
  [ "$recorded" = "$actual" ] || return 1
  [ "$actual" -ge 100 ] || return 1
  return 0
}
need=""
for f in ${APP_FILES.map(q).join(" ")}; do
  if ! verify "$f"; then need="$need $f"; fi
done
if [ -z "$need" ]; then echo "MCLP_STEP=cached"; echo "MCLP_APP=1"; exit 0; fi
TMP="${DATA_DIR}/app-download"
rm -rf "$TMP"
mkdir -p "$TMP"
failed=""
for f in $need; do
  rm -f "$APP/.mclp-ok-$f"
  if ! dl ${q(REPO_RAW)}/"$f" "$TMP/$f"; then failed="$failed $f"; continue; fi
  if [ ! -s "$TMP/$f" ]; then failed="$failed $f"; continue; fi
  size="$(wc -c < "$TMP/$f" 2>/dev/null | tr -d ' ')"
  case "$size" in ""|*[!0-9]*) failed="$failed $f"; continue;; esac
  if [ "$size" -lt 100 ]; then failed="$failed $f"; continue; fi
  if ! mv -f "$TMP/$f" "$APP/$f"; then failed="$failed $f"; continue; fi
  echo "$size" > "$APP/.mclp-ok-$f"
done
rm -rf "$TMP"
if [ -n "$failed" ]; then echo "MCLP_ERROR=下载失败:$failed"; exit 21; fi
for f in ${APP_FILES.map(q).join(" ")}; do
  if ! verify "$f"; then echo "MCLP_ERROR=安装后校验失败:$f"; exit 22; fi
done
echo "MCLP_STEP=downloaded:$need"
echo "MCLP_APP=1"
`;
    log.step("下载网关代码");
    const result = await run(script, 240000);
    if (readFlag(result.output, "MCLP_APP") !== "1") {
        const reason = readFlag(result.output, "MCLP_ERROR") ?? tailLines(result.output, 3) ?? "下载失败";
        log.detail("下载失败", reason);
        return { success: false, message: reason };
    }
    const step = readFlag(result.output, "MCLP_STEP");
    log.detail("代码来源", step === "cached" ? "复用已有的完整文件" : `已从 GitHub 下载：${String(step ?? "").replace(/^downloaded:/, "").trim() || `${APP_FILES.length} 个文件`}`);
    return { success: true, message: "网关代码已就绪" };
}

/** 准备运行时：必要时下载 Node，再确保网关代码在位。 */
export async function installRuntime(log: OpLog = nullLog): Promise<{ success: boolean; message: string; nodePath?: string; nodeVersion?: string }> {
    let detected = await detectRuntime(log);
    if (!detected.acceptable) {
        log.step("准备 Node");
        const nodeInstall = await run(`
set -u
arch="$(uname -m)"
case "$arch" in
  aarch64|arm64) arch="arm64";;
  x86_64|amd64) arch="x64";;
  armv7l|armv8l) arch="armv7l";;
  *) arch="x64";;
esac
version=""
if command -v curl >/dev/null 2>&1; then
  version="$(curl -fsSL --max-time 25 https://npmmirror.com/mirrors/node/index.json 2>/dev/null | tr "," "\\n" | grep -o "v20[.][0-9][0-9]*[.][0-9][0-9]*" | head -1 | tr -d "v")"
fi
[ -n "$version" ] || version="20.18.1"
url1="https://npmmirror.com/mirrors/node/v$version/node-v$version-linux-$arch.tar.gz"
url2="https://nodejs.org/dist/v$version/node-v$version-linux-$arch.tar.gz"
dl() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --max-time 300 -o "$2" "$1" && return 0; fi
  if command -v wget >/dev/null 2>&1; then wget -q --timeout=300 -O "$2" "$1" && return 0; fi
  return 1
}
if ! dl "$url1" /tmp/mclp-node.tar.gz; then
  if ! dl "$url2" /tmp/mclp-node.tar.gz; then echo "MCLP_ERROR=下载 Node 失败"; exit 11; fi
fi
rm -rf ${q(NODE_DIR)}
mkdir -p ${q(NODE_DIR)}
if ! tar -xzf /tmp/mclp-node.tar.gz -C ${q(NODE_DIR)} --strip-components=1; then echo "MCLP_ERROR=解压 Node 失败"; exit 12; fi
if ! ${q(`${NODE_DIR}/bin/node`)} -p "process.versions.node" >/dev/null 2>&1; then echo "MCLP_ERROR=Node 不可用"; exit 13; fi
echo "MCLP_NODE=${NODE_DIR}/bin/node"
echo "MCLP_NODE_VERSION=$(${q(`${NODE_DIR}/bin/node`)} -p "process.versions.node")"
`, 420000);
        if (!nodeInstall.ok) {
            const reason = readFlag(nodeInstall.output, "MCLP_ERROR") ?? "Node 安装失败";
            log.detail("Node 安装失败", reason);
            return { success: false, message: reason };
        }
        detected = await detectRuntime(log);
        if (!detected.acceptable)
            return { success: false, message: "Node 安装后仍不可用" };
    }
    if (!detected.appReady) {
        const app = await installApp(log);
        if (!app.success)
            return { success: false, message: app.message };
        return { success: true, message: "运行时已就绪", nodePath: detected.nodePath, nodeVersion: detected.nodeVersion };
    }
    return { success: true, message: "运行时已就绪", nodePath: detected.nodePath, nodeVersion: detected.nodeVersion };
}

export interface HealthResult {
    ok: boolean;
    json: any;
    error?: string;
}

/** 网关自己的 /health 一定带 service:"mcloud-ai-proxy"；别的服务占着端口时不会有它。 */
export function isGatewayHealth(json: any): boolean {
    return json !== null && typeof json === "object" && json.service === "mcloud-ai-proxy";
}

export async function probeHealth(port: number, timeoutMs: number = 3000): Promise<HealthResult> {
    const result = await httpRequest({ url: `http://127.0.0.1:${port}/health`, timeoutMs });
    if (!result.ok)
        return { ok: false, json: null, error: result.error ?? `HTTP ${result.status}` };
    const data = result.json ?? {};
    if (data?.ok === false)
        return { ok: false, json: data, error: "网关自检失败" };
    return { ok: true, json: data };
}

/** 端口是否被别的程序监听着（http 拿不到 /health 但端口仍有人应答也算）。 */
async function portAnswered(port: number, timeoutMs: number = 1200): Promise<boolean> {
    const result = await httpRequest({ url: `http://127.0.0.1:${port}/`, timeoutMs });
    return result.status > 0;
}

async function processAlive(pid?: string): Promise<boolean> {
    if (!pid)
        return false;
    const result = await run(`
set -u
pid=${q(pid)}
if ! kill -0 "$pid" >/dev/null 2>&1; then echo "MCLP_ALIVE=0"; exit 0; fi
if tr "\\0" "\\n" < "/proc/$pid/environ" 2>/dev/null | grep -qx ${q(MARKER)}; then
  echo "MCLP_ALIVE=1"
else
  echo "MCLP_ALIVE=0"
fi
`, 8000);
    return readFlag(result.output, "MCLP_ALIVE") === "1";
}

async function readPid(): Promise<string | undefined> {
    const result = await run(`cat ${q(pidPath())} 2>/dev/null`, 8000);
    const pid = String(result.output ?? "").trim();
    return /^[0-9]+$/.test(pid) ? pid : undefined;
}

export async function readLogTail(lines: number = 30): Promise<string | undefined> {
    const result = await run(`tail -n ${lines} ${q(logPath())} 2>/dev/null`, 8000);
    const text = tailLines(result.output ?? "", lines);
    return text === "" ? undefined : text;
}

export interface ServiceState {
    success: boolean;
    running: boolean;
    starting: boolean;
    message: string;
    /** 端口被非本插件的服务占用（此时不提供 setupUrl / 不向该端口发消息）。 */
    portConflict?: boolean;
    port: number;
    baseUrl: string;
    setupUrl: string;
    version?: string;
    model?: string;
    tokenReady?: boolean;
    tokenExpiresAt?: string;
    nodeReady: boolean;
    nodeVersion?: string;
    appReady: boolean;
    pid?: string;
    logTail?: string;
}

/** 当前状态：健康检查 + PID + 运行时检查，任何一步失败都不抛。 */
export async function serviceState(portHint?: number): Promise<ServiceState> {
    const runtime = await detectRuntime();
    const pid = await readPid();
    const ports = Array.from(new Set([portHint, DEFAULT_PORT].filter((v): v is number => Number.isInteger(v ?? NaN) && Number(v) > 0)));

    let running = false;
    let health: any = null;
    let usedPort = ports[0] ?? DEFAULT_PORT;
    let conflict = false;
    for (const port of ports) {
        const check = await probeHealth(port, 1800);
        if (!check.ok) {
            // /health 不可用：若端口仍有人应答，说明被别的服务占用
            if (!conflict && await portAnswered(port))
                conflict = true;
            continue;
        }
        // 只认自己这套网关：/health 必须带 service:"mcloud-ai-proxy"
        if (isGatewayHealth(check.json)) {
            running = true;
            health = check.json;
            usedPort = port;
            conflict = false;
            break;
        }
        conflict = true;
    }

    const alive = running ? true : await processAlive(pid);
    const logTail = await readLogTail(30);

    return {
        success: running || alive,
        running,
        starting: !running && alive,
        message: running ? "服务运行中" : alive ? "服务正在启动" : conflict ? "端口被其他服务占用" : "服务未运行",
        port: running ? usedPort : (ports[0] ?? DEFAULT_PORT),
        baseUrl: `http://127.0.0.1:${running ? usedPort : (ports[0] ?? DEFAULT_PORT)}`,
        setupUrl: `http://127.0.0.1:${running ? usedPort : (ports[0] ?? DEFAULT_PORT)}/setup`,
        portConflict: conflict,
        version: health?.pkgVersion ?? (health?.version ? `v${health.version}` : undefined),
        model: health?.model,
        tokenReady: health?.authorizationConfigured === true,
        tokenExpiresAt: health?.tokenExpiresAt ?? undefined,
        nodeReady: runtime.acceptable,
        nodeVersion: runtime.nodeVersion,
        appReady: runtime.appReady,
        pid,
        logTail,
    };
}

export interface StartOptions {
    log?: OpLog;
    port?: number;
    waitMs?: number;
}

/** 启动网关：已在运行则直接复用；否则等 /health 就绪。 */
export async function startService(options: StartOptions = {}): Promise<ServiceState & { logs: string[]; diagnostic?: string }> {
    const log = options.log ?? nullLog;
    const port = options.port ?? DEFAULT_PORT;

    const current = await serviceState(port);
    log.detail("当前状态", `${current.message} · :${current.port}`);
    if (current.running) {
        log.detail("复用", "服务已在运行，跳过启动");
        return { ...current, message: "服务已在运行", logs: log.snapshot() };
    }
    if (current.portConflict) {
        const conflictMessage = `端口 ${port} 已被其他服务占用，无法启动 mc-loud-proxy；请先停掉占用该端口的服务，再点「启动服务」。`;
        log.detail("端口冲突", conflictMessage);
        return { ...current, success: false, message: conflictMessage, logs: log.snapshot(), diagnostic: conflictMessage };
    }

    if (!current.nodeReady || !current.appReady) {
        log.step("准备运行时");
        const install = await installRuntime(log);
        if (!install.success) {
            const after = await serviceState(port);
            return { ...after, success: false, message: install.message, logs: log.snapshot(), diagnostic: install.message };
        }
    }

    const runtime = await detectRuntime(log);
    if (!runtime.nodePath || !runtime.acceptable) {
        const state = await serviceState(port);
        return { ...state, success: false, message: `需要 Node ${MIN_NODE_MAJOR}+，当前 ${runtime.nodeVersion ?? "未安装"}`, logs: log.snapshot() };
    }

    const script = `
set -u
mkdir -p ${q(DATA_DIR)}
rm -f ${q(pidPath())}
: > ${q(logPath())}
cd ${q(APP_DIR)} || { echo "MCLP_ERROR=缺少网关代码目录"; exit 31; }
export PORT=${port}
export HOST=127.0.0.1
${MARKER} setsid nohup ${q(runtime.nodePath)} server.mjs >> ${q(logPath())} 2>&1 &
echo $! > ${q(pidPath())}
sleep 1
pid="$(cat ${q(pidPath())} 2>/dev/null || echo "")"
if [ -z "$pid" ] || ! kill -0 "$pid" >/dev/null 2>&1; then
  echo "MCLP_ERROR=网关进程启动后立即退出"
  tail -n 15 ${q(logPath())} 2>/dev/null
  exit 32
fi
echo "MCLP_PID=$pid"
`;

    log.step("拉起网关进程");
    log.detail("命令", `node server.mjs（端口 ${port}）`);
    const started = await run(script, 40000);
    if (!started.ok) {
        const after = await serviceState(port);
        const reason = readFlag(started.output, "MCLP_ERROR") ?? "启动命令执行失败";
        return { ...after, success: false, message: reason, diagnostic: tailLines(started.output, 15), logs: log.snapshot() };
    }
    log.detail("进程", `pid ${readFlag(started.output, "MCLP_PID") ?? "?"}`);

    const deadline = Date.now() + (options.waitMs ?? 60000);
    let state = await serviceState(port);
    let attempts = 0;
    while (!state.running && Date.now() < deadline) {
        await sleep(1000);
        attempts += 1;
        state = await serviceState(port);
        log.detail(`健康检查 #${attempts}`, state.message);
        if (!state.running && !state.starting) {
            // 进程消失了，不必再等
            break;
        }
    }
    if (!state.running) {
        const reason = state.starting ? "服务启动超时（仍在启动）" : "服务未能就绪";
        return { ...state, success: false, message: reason, diagnostic: state.logTail, logs: log.snapshot() };
    }
    log.detail("就绪", `${state.baseUrl} · ${state.model ?? ""}`);
    return { ...state, message: "服务已启动", logs: log.snapshot() };
}

/** 停止网关：只杀带我们标记的进程。 */
export async function stopService(options: { log?: OpLog } = {}): Promise<ServiceState & { logs: string[] }> {
    const log = options.log ?? nullLog;
    const script = `
set -u
killed=0
if [ -f ${q(pidPath())} ]; then
  pid="$(cat ${q(pidPath())} 2>/dev/null || echo "")"
  if [ -n "$pid" ] && kill -0 "$pid" >/dev/null 2>&1; then
    if tr "\\0" "\\n" < "/proc/$pid/environ" 2>/dev/null | grep -qx ${q(MARKER)}; then
      kill "$pid" >/dev/null 2>&1
      killed=1
      i=0
      while [ $i -lt 40 ]; do
        kill -0 "$pid" >/dev/null 2>&1 || break
        sleep 0.25
        i=$((i+1))
      done
      kill -0 "$pid" >/dev/null 2>&1 && kill -9 "$pid" >/dev/null 2>&1
    else
      echo "MCLP_FOREIGN=1"
    fi
  fi
  rm -f ${q(pidPath())}
fi
echo "MCLP_KILLED=$killed"
`;
    const result = await run(script, 30000);
    if (readFlag(result.output, "MCLP_KILLED") === "1")
        log.detail("停止", "已发送 SIGTERM（超时升级 SIGKILL）");
    if (result.output.includes("MCLP_FOREIGN=1"))
        log.detail("跳过", "PID 文件指向的不是本包启动的进程");
    const state = await serviceState();
    if (state.running)
        return { ...state, success: false, message: "服务仍在运行", logs: log.snapshot() };
    return { ...state, success: true, message: "服务已停止", logs: log.snapshot() };
}
