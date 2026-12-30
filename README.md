# mc-loud-proxy 云盘灵犀 · Operit2 插件

把 **中国移动云盘内置 AI「灵犀」** 接进 Operit2：在 Operit 的 Linux 终端里运行开源的
[mc-loud-proxy](https://github.com/lzp665/mc-loud-proxy) 网关（OpenAI 兼容接口），
插件把它注册成 Operit2 的 AI 提供商，并在侧边栏提供管理台。

| 项 | 值 |
|---|---|
| 包 ID | `com.operit.mcloud_proxy` |
| 显示名 | mc-loud-proxy 云盘灵犀 |
| 版本 | 0.1.0 |
| ToolPkg API | 2.0.1（`schema_version: 1`） |
| 市场条目 | `package-com-operit-mcloud-proxy-artifact-0-1-0`（分类 `integration_api`） |
| 默认端点 | `http://127.0.0.1:8787/v1` |
| 注册的 AI 工具 | 0（所有操作只由用户界面触发） |

> 使用须知：本插件只是**本地协议转换工具**，仅可用于你拥有合法使用权的账号。
> 网关本体来自上游仓库，其使用条款见上游 `DISCLAIMER.md`。

---

## 1. 组成

### AI 提供商「移动云盘灵犀 (mc-loud-proxy)」

注册在 `src/provider/index.ts`，实现 Operit2 要求的四个 provider 方法：

| 方法 | 行为 |
|---|---|
| `listModels` | 读网关 `/v1/models`，拉取可用模型（如 `qwen3.8-max`、`deepseek-v4.1-flash`），`capabilities.toolCall = true` |
| `sendMessage` | 把 Operit 对话历史转成 OpenAI Chat Completions 请求（`stream: true`）发给本机网关，再把 SSE 翻译回 Operit 事件 |
| `testConnection` | 调 `/health`，查看 `authorizationConfigured` / `tokenExpiresAt`；未配置令牌时提示去 `/setup` 或 TokenCatcher |
| `calculateInputTokens` | 按历史消息正文字符数粗略估算（`字符数 / 4`） |

`sendMessage` 的翻译要点：

- **流式文本**：`delta.content` 累积后按约 64 字符聚合，通过 `sendIntermediateResult({ chunk })` 推给宿主。
- **工具调用**：`delta.tool_calls` 按 `index` 合并，逐个 `sendIntermediateResult({ toolCall: { index, id, function: { name, arguments } } })`，
  全部发完后 `sendIntermediateResult({ toolCallsDone: true })`，并在返回值里带上 `toolCalls`。
- **用量**：`stream_options.include_usage = true`，读取 `prompt_tokens` / `completion_tokens` / `prompt_tokens_details.cached_tokens`。
- **思考（reasoning）**：网关的 `delta.reasoning_content`（或 `delta.reasoning`）增量累积后，以 `<think>…</think>` 包裹随文本一起
  通过 `sendIntermediateResult({ chunk })` 推给宿主；Operit 会把 `<think>` 块渲染成可折叠思考面板。最终返回的 `text` 不含
  think 标记。历史里的 `thinking` / `status` part 不回灌给模型。
  思考与工具调用同时出现时，**先发 `</think>` 再发 `toolCall`**——否则 `</think>` 会落到 tool_call 之后的新 part 里，
  正文里会多出一段「。</think>」。
- **思考档位**：`reasoning_effort` 取值 `low` / `medium` / `high` / `max` / `off`。宿主只传布尔的 `enableThinking`，
  档位从自定义参数（`reasoning_effort`、`reasoningEffort`、`effort`、`reasoning_level`、`thinking_level` 等）读取；
  都没给时：开 → `medium`，关 → `off`，未传则不发送（网关默认不思考）。`listModels` 对 `reasoning: true` 的模型
  声明 `efforts: ["low","medium","high"]` 与 `canDisableThinking: true`，这样宿主的思考档位选择器才会出现在模型上。
- **上下文占用（`calculateInputTokens`）**：与 `sendMessage` 用同一套历史转换（`eventsOf` → `chatMessages`），统计
  **实际要发给网关的内容**（正文 + 工具调用/结果 + system + 工具 schema），估算口径为中文 1 字 1 token、其余 4 字符 1 token。
  早期版本只按 `turn.content.length / 4` 估算：新版历史把正文放在 `parts` 里、`turn.content` 是空的，于是占用显示成个位数。
- **模型窗口（`contextTokens`）**：网关 `/v1/models` 带 `max_input_length`（qwen3.8-max = 800000，deepseek-v4.1-flash = 40000），
  `listModels` 把它声明为 `contextTokens`，上下文占用百分比才会按该模型的真实窗口算。宿主的模型配置里「上下文长度」是
  独立保存的（且以 K 为单位，200000 会显示成 200K），需要时可 `model context-set` 手动对齐。
- **历史与工具结果**：兼容 Operit 两代历史格式 ——
  - 新版结构化 `parts`（`kind: "tool_call"` / `"tool_result"`，带 `toolCallId`、`toolName`、`arguments.values`、`content`）；
  - 旧版纯文本 `<tool name="…"><param …>` / `<tool_result>` 标记。
  工具调用与结果按 `toolCallId` 配对，转成 OpenAI 的 `assistant.tool_calls` + `role: "tool"` 消息；
  找不到结果时用 `(The call got no result.)` 占位，避免请求不合法。

### 侧边栏管理台「mc-loud-proxy」

`src/ui/console/index.ui.ts`（Compose DSL）：

- 打开页面即查一次状态；未运行会自动启动网关（首次启动会从 GitHub 下载网关代码）。
- 运行时显示 `baseUrl · 模型 · 令牌到期日 / 未配置令牌`，并可「停止服务」。
- 内嵌 WebView 打开网关自带的 `/setup` 设置面板（粘贴 `Basic …` 令牌串、生成 apiKey、切换默认模型等），
  导航限制在 `http://127.0.0.1:<port>`；宿主没有 WebView 时回退为按钮用系统浏览器打开。
- 3 秒轮询一次状态，令牌推送后界面自动刷新。

## 2. 安装与使用

1. 在市场安装本插件，或在 Operit 里导入 `com.operit.mcloud_proxy-0.1.0.toolpkg` 并启用。
2. **设置 → 添加 AI 提供商 → 选择「移动云盘灵犀 (mc-loud-proxy)」**：
   - 端点保持默认 `http://127.0.0.1:8787/v1`；
   - 认证方式选「无需 API Key（本机回环免校验）」（本机回环请求默认豁免，`apiKey` 在网关 `/setup` 里单独配置）；
   - 拉取模型后选一个模型。
3. 在侧边栏「mc-loud-proxy」确认网关已运行，打开 `/setup` 粘贴登录得到的 `Basic …` 令牌串。
4. 令牌有效期通常几周，过期后在 `/setup` 重新粘贴即可，**无需重启**；网关会自动写回配置并生效。

### 获取令牌

- 方式 A：上游仓库 `tools/token-catcher/` 的 **TokenCatcher**（debug 签名 APK，包名 `com.mc.catcher`），
  登录云盘账号后会把令牌推送到本机网关 `POST /setup`。该 APK 不在本插件包内，需自行从上游仓库下载安装。
- 方式 B：手动在 `/setup` 页面粘贴 `Basic …` 令牌串。

## 3. 运行时目录（Linux 终端内，proot）

插件本身不打包网关代码，首次启动时下载到本机：

| 路径 | 用途 |
|---|---|
| `/root/operit_mcloud_proxy/app` | 网关代码 `server.mjs` / `setup.html` / `package.json` 与 `config.json`、`sessions.json`、`logs/` |
| `/root/operit_mcloud_proxy/data` | `proxy.log`、`proxy.pid` |
| `/root/operit_mcloud_proxy/node` | 系统 Node < 18 时才下载的 Node（20.x，npmmirror 优先，nodejs.org 兜底） |

- 网关只监听 `127.0.0.1:8787`，无 npm 依赖。
- 启动前会核验 `/health` 的 `service` 字段必须是 `mcloud-ai-proxy`；端口被其他服务占用时停止并提示，不自动启动、不打开设置页。
- 启动方式：`PORT=8787 HOST=127.0.0.1 OPERIT_MCLOUD_PROXY=operit_mcloud_proxy setsid nohup node server.mjs >> proxy.log 2>&1 &`
- 停止只杀带 `OPERIT_MCLOUD_PROXY=operit_mcloud_proxy` 环境标记的进程，避免误杀其他 node 进程。
- 网关自带的其它环境变量（`PROXY_KEY`、`ADMIN_TOKEN`、`THINK_WHEN_UNSPECIFIED` 等）见上游 README，
  可在 `/root/operit_mcloud_proxy/app/config.json` 里配置。

## 4. 常见问题
| 现象 | 处理 |
|---|---|
| 启动失败 / 首次很慢 | 首次会下载网关代码（约几 MB）与可能下载 Node，看侧边栏提示与 `/root/operit_mcloud_proxy/data/proxy.log`。下载先落到 `data/app-download` 临时目录，逐个校验后才移入 `app/`；中断后重试只补缺失或不完整的文件 |
| 提示未配置令牌 / 对话直接报错 | 打开 `/setup` 粘贴令牌，或用 TokenCatcher 推送；`testConnection` 会直接给出提示 |
| 拉不到模型 | 确认侧边栏网关处于运行状态；`/health` 应返回 `{"ok":true,"service":"mcloud-ai-proxy"}` |
| AI 调工具后说「没拿到结果」 | 已修复：旧实现只读历史 turn 的纯文本字段，读不到新版 Operit 的 `parts` 结构。请确认插件版本 ≥ 0.1.0 且已从市场/本地更新 |
| 上下文占用显示得不对（很小或 0） | 插件 0.1.4 起按真实发送内容估算（含 parts 里的正文、工具调用与结果、system、工具 schema）；若是百分比不对，检查模型配置的上下文长度（`model context-set`）是否与模型窗口一致 |
| 端口被占用 | 网关只监听 `127.0.0.1:8787` 且 `/health` 必须带 `service:"mcloud-ai-proxy"`。若 8787 被别的程序占着，管理台会提示「端口被其他服务占用」并停止，不会打开对方页面；提供商也会在发消息前用 `/health` 核验来源，不是本插件网关就直接拒绝 |

## 5. 目录结构

```
manifest.json                 # ToolPkg 清单（api_version 2.0.1，logo 指向 resources/logo.svg）
src/
  main.ts                     # 注册 UI 路由、导航入口（侧边栏 / 工具箱）与 AI 提供商
  provider/index.ts           # Operit provider：OpenAI 兼容转发与 SSE / 工具调用 / parts 历史转译
  provider/http.ts            # OkHttp 流式封装（onIntermediateResult）
  shared/constants.ts         # 包 ID、路径、端口、进程标记
  shared/runtime.ts           # 探测 Node、下载网关、启动 / 停止 / 健康检查
  shared/shell.ts             # Linux 终端执行与文本工具
  shared/http.ts              # 宿主 Tools.Net 封装（健康检查、/v1/models）
  shared/oplog.ts             # 启动步骤日志
  ui/console/index.ui.ts      # 侧边栏管理台（Compose DSL + WebView）
resources/logo.svg            # 包 LOGO
scripts/clean.js, pack.js     # 打包脚本（Node 自写 zip，不依赖系统 zip）
test/provider-check.js        # provider 流式解析 / tool_calls 最小自测
test/structured-parts-check.js # 新版结构化 parts 历史转译自测
```

## 6. 构建与打包

```bash
npm run build    # tsc -p tsconfig.json -> dist/
npm run pack     # node scripts/pack.js [outputDir] -> <toolpkg_id>-<version>.toolpkg
npm run release  # clean + build + pack
```

TypeScript 5 编译：把 PackageBuilder Skill 的 `types/` 复制到项目同级目录，`tsconfig.json` 通过
`src/v201.d.ts → ../../types/index.d.ts` 引用声明。

产物落在 `dist/` 之外，例如 `node scripts/pack.js ../artifacts` 输出
`com.operit.mcloud_proxy-0.1.0.toolpkg`。更新时保持同一 `toolpkg_id`，直接导入即可原地更新。

## 7. 开发自测

```bash
node test/provider-check.js          # 起本地假 OpenAI 服务，验证流式文本 / usage / thinking / tool_calls / 端口来源校验 / 401 错误路径
node test/structured-parts-check.js  # 验证新版 parts 结构的 tool_call / tool_result 能正确配对并回传模型
node test/install-check.js           # 真实下载校验：中断后重试、缓存命中、补缺、下载失败不留半成品（需外网）
node test/thinking-live-check.js     # 真实网关：enableThinking=true 时思考内容确实以 <think> 块流出（需网关运行且令牌有效）
```

在真实 Operit2 环境中已验证：插件导入与启用、侧边栏管理台渲染、网关启动与 `/health`、
TokenCatcher 登录推送、真实对话与工具调用结果回传。

## 8. 上游与许可

- 网关本体：[lzp665/mc-loud-proxy](https://github.com/lzp665/mc-loud-proxy)（本仓库只包含 Operit2 侧适配层，不包含网关源码）。
- 插件代码许可：MIT（见 `package.json`）。
