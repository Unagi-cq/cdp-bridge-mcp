# 让一个 AI 工作台分别操作多个已登录的 Chrome 账号

CDP Bridge MCP · [官网](https://unagi-cq.github.io/cdp-bridge-mcp/) · [English](./doc/README_EN.md)

![两个 Chrome Profile 打开同一个订单后台，分别读回 North Studio 的 12 单和 South Studio 的 7 单](./doc/demo/two-profiles.gif)

20 秒演示：两个本地测试账号打开相同的网址。蓝线和橙线标出演示请求各自的路径；两张订单页和读回的结果取自实际 MCP 测试。

> **v0.1.28 默认暂停共享。** 请先停用旧版扩展，再选择[只共享此页](#只共享此页)或共享全部标签页。

## 快速安装 · 读出第一个标签页

1. 准备一个用于试用的 Chrome Profile，在装有 [Claude Code](https://code.claude.com/docs/en/quickstart) 和 [uv](https://docs.astral.sh/uv/getting-started/installation/) 的电脑上打开项目终端。扩展可以读取和操作该 Profile 的页面。
2. [下载 Chrome 扩展 v0.1.28](https://github.com/Unagi-cq/cdp-bridge-mcp/releases/download/v0.1.28/cdp-bridge-extension-0.1.28.zip) 并解压。在 `chrome://extensions` 开启开发者模式，点击“加载已解压的扩展程序”，选择含 `manifest.json` 的目录。在普通网页打开扩展弹窗，保存配置并点击“只共享此页”。
3. 在项目终端执行下面的命令，然后在同一目录新开 Claude Code 会话，按提示启用项目的 MCP 连接。

```sh
claude mcp add --scope project --transport stdio cdp-bridge -- uvx cdp-bridge==0.1.28
```

如果 PyPI 或镜像还没有新版，可将命令中的 `uvx cdp-bridge==0.1.28` 替换为以下命令，直接使用 GitHub Release 的安装包。

```sh
uvx --from https://github.com/Unagi-cq/cdp-bridge-mcp/releases/download/v0.1.28/cdp_bridge-0.1.28-py3-none-any.whl cdp-bridge
```

复制到 Claude Code：

> 列出当前浏览器标签页，告诉我标题。

看到刚才打开的网页标题就成功了。下图展示了一次真实 `browser_get_tabs` 返回中的一个标签页。如果列表为空，保持网页打开，等扩展自动重连后再问一次。

![实测返回的标签页标题 Orders · North Studio](./doc/demo/first-tab.png)

## 接着试双账号

先退出刚才的单账号 Claude Code 会话。在两个 Chrome Profile 里分别加载扩展，用不同测试账号登录同一个网站。在两个扩展弹窗中把 **Port** 都设为 `19245`，**Token** 分别填 `north`、`south`，点击保存连接配置。 保存后分别在目标页选择共享范围。

在一个终端启动本地服务并保持运行。

```sh
uvx cdp-bridge==0.1.28 --transport streamable-http --port 19240 --ws-port 19245 --tokens north,south
```

在另一个终端进入新的项目目录，添加两条连接。在该目录启动 Claude Code，启用这两项服务。

```sh
claude mcp add --scope project --transport http north http://127.0.0.1:19240/mcp --header "Authorization: Bearer north"
claude mcp add --scope project --transport http south http://127.0.0.1:19240/mcp --header "Authorization: Bearer south"
```

> 分别用 north 和 south 连接读取各自后台上的账号名和待处理订单数，分两行告诉我结果。

## 更多演示

| 单台电脑多个小红书账号同时操作                                     | 查询小红书平台 Anthropic 最新动态                                   | 读取 CSDN 网站作者后台数据分析                                       |
|-----------------------------------------------------|----------------------------------------------------------|----------------------------------------------------------|
| [观看视频](https://www.bilibili.com/video/BV1RDRQBrEY7) | [观看视频](https://www.bilibili.com/video/BV1RDRQBrEY7/?p=3) | [观看视频](https://www.bilibili.com/video/BV1RDRQBrEY7/?p=2) |

## 系统架构

<p align="center">
  <img src="./doc/architecture.png" alt="CDP Bridge MCP 系统架构图" />
</p>

```mermaid
graph TB
    subgraph Client["🖥️ MCP 客户端 / Agent"]
        ClientA["客户端 A<br/>Bearer token_a"]
        ClientB["客户端 B<br/>Bearer token_b"]
    end

    subgraph Server["⚙️ cdp-bridge MCP 服务 (Python)"]
        FastMCP["FastMCP<br/>stdio / streamable-http"]
        Middleware["Token Middleware<br/>Authorization Bearer"]
        TokenManager["TokenManager<br/>按 token 隔离用户上下文"]
        TMWD["TMWebDriver<br/>会话管理器"]
        WS["Extension WebSocket<br/>默认 127.0.0.1:18765"]
        HTTP["Extension HTTP Fallback<br/>默认 127.0.0.1:18766"]
        FastMCP --- Middleware
        Middleware --- TokenManager
        TokenManager --- TMWD
        TMWD --- WS
        TMWD --- HTTP
    end

    subgraph DeviceA["💻 同一台电脑（多个 Browser Profile）"]
        ProfileA1["Profile A1<br/>账号 A / token_a"]
        ProfileA2["Profile A2<br/>账号 B / token_b"]
    end

    subgraph DeviceB["🧑‍💻 另一台电脑（另一位用户）"]
        ProfileB1["Profile B1<br/>账号 C / token_c"]
    end

    subgraph BrowserRuntime["🌐 浏览器扩展与页面"]
        BG["background.js<br/>Service Worker"]
        CT["content.js<br/>Content Script"]
        Tabs["浏览器标签页<br/>真实登录态 / 多账号页面"]
    end

    ClientA <-->|"MCP 协议\nstreamable-http / stdio"| FastMCP
    ClientB <-->|"MCP 协议\nstreamable-http"| FastMCP

    ProfileA1 <-->|"扩展连接\ntoken_a"| WS
    ProfileA2 <-->|"扩展连接\ntoken_b"| WS
    ProfileB1 <-->|"扩展连接\ntoken_c"| WS

    WS <-->|"WebSocket (ext_ws)"| BG
    HTTP <-->|"HTTP 长轮询"| BG
    BG <-->|"chrome.scripting<br/>CDP Runtime.evaluate"| Tabs
    BG <-->|"chrome.runtime.sendMessage"| CT
    CT -->|"DOM 访问"| Tabs
```

**数据流简述：**

1. MCP 客户端通过 **stdio**（子进程）或 **streamable-http**（HTTP 端点）连接 `cdp-bridge` 服务；在 `streamable-http` 模式下，客户端可通过 `Authorization: Bearer <token>` 指定自己的用户上下文。
2. 服务端的 `Token Middleware` 负责提取 token，`TokenManager` 负责按 token 隔离会话；同一个 token 下的 MCP 请求和浏览器扩展连接会被路由到同一个上下文。
3. TMWebDriver 启动供浏览器扩展连接的 WebSocket（默认 :18765）和内部 HTTP fallback（默认 :18766）；不同电脑上的用户、或同一台电脑上不同 Browser Profile 的扩展，都可以同时接入。
4. 每个浏览器扩展在连接时会上报自己的 token 和授权范围内的标签页（`ext_ws` 模式）；服务端据此把不同 profile、不同账号、不同用户的真实浏览器页面隔离开来。
5. 当 MCP 工具被调用（如 `browser_execute_js`），服务端只会把 JS 代码发送到当前 token 对应的浏览器会话；扩展的 background.js 优先使用 `chrome.scripting.executeScript` 在页面 MAIN world 执行，若页面有 CSP 限制则自动降级为 CDP `Runtime.evaluate`。
6. 执行结果通过 WebSocket 返回服务端，再由 MCP 协议返回给对应客户端；因此可以同时操作同一平台的多个账号，也可以支持多台电脑上的多用户并发使用而互不干扰。

## 可用工具

MCP 服务当前暴露以下 11 个工具：

| 工具名 | 参数 | 说明 |
| --- | --- | --- |
| `browser_get_tabs` | 无 | 获取所有已连接的浏览器标签页，返回标签页 ID、URL 和标题列表，以及当前活动标签页 |
| `browser_observe` | `tab_id` (str), `limit` (int) | 列出可见交互控件，返回角色、名称、状态、位置、短期引用及 `page_revision`。默认观察 MCP 当前标签页；最多返回 150 个控件 |
| `browser_act` | `tab_id` (str), `page_revision` (str), `ref` (str), `action` (str), `value` (str) | 对 `browser_observe` 返回的控件执行 `click` 或 `fill`，返回操作结果与页面文本变化。引用只能使用一次，有效期 60 秒；失效后重新观察 |
| `browser_scan` | `tabs_only`, `switch_tab_id`, `text_only`, `max_chars`, `offset` | 按字符读取简化 HTML 或纯文本。每页默认 8000 字符，可设 1–35000。保持相同标签和模式，将 `metadata.next_offset` 传给 `offset` 继续。每次重新读取页面，动态内容可能变化。首页最多附带 10 个标签，后续仅附当前标签。`tabs_only=true` 返回所有标签。 |
| `browser_execute_js` | `script` (str, 必填), `switch_tab_id` (str), `no_monitor` (bool) | 在浏览器中执行 JavaScript 并捕获返回值及 DOM 变更 diff。`no_monitor` 跳过 DOM 监控可提速；`switch_tab_id` 先切换到目标标签页再执行 |
| `browser_switch_tab` | `tab_id` (str, 必填) | 切换 MCP 侧的活动标签页（不改变用户在 Chrome 中看到的标签页），后续工具调用将作用于该标签页 |
| `browser_focus_tab` | `tab_id` (str, 必填) | 将 Chrome 标签页置于前台并聚焦窗口，使标签页对用户可见。区别于 `browser_switch_tab`（仅切换 MCP 侧会话），此工具会实际激活 Chrome 窗口和标签页 |
| `browser_batch` | `commands` (list[dict], 必填), `tab_id` (str), `timeout` (float) | 一次请求批量执行多个扩展/CDP 命令，适合需要复用 CDP 上下文的复杂操作链 |
| `browser_wait` | `condition_js` (str, 必填), `timeout` (float), `interval` (float), `switch_tab_id` (str) | 轮询等待 JavaScript 条件表达式返回真值。`timeout` 最长等待秒数（默认 10）；`interval` 检查间隔秒数（默认 0.5） |
| `browser_navigate` | `url` (str, 必填) | 导航活动标签页到指定 URL |
| `browser_screenshot` | `tab_id`, `as_base64`, `save`, `filename` | 共享全部标签页时可截图。默认只返回 PNG，`save=true` 同时返回保存路径。 |

**截图保存（v0.1.28）** 旧的 `browser_save_image` 已移除。请改用 `browser_screenshot(save=true, filename="首页.png")` 一次截图并保存。文件保存在 MCP 服务器的 `~/.cdp-bridge-screenshots/` 下，有 Token 时使用独立子目录。返回的 `saved_path` 是服务器路径。文件名可省略以自动生成，或使用 1–100 个英文字母、数字、汉字、下划线或短横线加 `.png`，不接受路径和系统保留名，不覆盖已有文件。仅需旧版 JSON 时可设 `as_base64=true`。单页模式禁止截图。

语义操作流程：先调用 `browser_observe`，从结果中选择控件的 `ref`，再把同一结果中的 `tab_id` 和 `page_revision` 传给 `browser_act`。操作后重新观察。当前版本支持页面主文档与开放的 Shadow DOM；iframe 内的控件尚未包含在结果中。

## 加载浏览器

在 Chrome 或其他 Chromium 浏览器中加载：

1. 打开 `chrome://extensions/`。
2. 开启“开发者模式”。
3. 点击“加载已解压的扩展程序”。
4. 选择含 `manifest.json` 的扩展目录（源码中为 `src/cdp_bridge/tmwd_cdp_bridge`）。

### 只共享此页

新版扩展在选择前保持暂停。默认服务地址为 `127.0.0.1:18765`。请先停用旧扩展，避免它继续上报标签页。已发送的信息无法撤回。

1. 按上方步骤加载新版扩展，先保存主机、端口和 Token。在普通 HTTP(S) 页面 A 打开扩展弹窗，核对标题和网址，点击 **只共享此页**。
2. 使用 `browser_get_tabs` 检查列表，使用 `browser_observe` 查看控件，使用 `browser_act` 点击或填写。单页模式禁止任意 JavaScript、原始 CDP、批处理、截图、全局 Cookie 和跨页操作。页面自身仍可响应点击、提交表单或打开新页。
3. 在扩展后台的开发者工具中检查 WebSocket 消息。首条 `ext_ready` 应只有 A。切换到 B、新开或关闭其他页面时不应出现标签页更新。在 B 保持前台时重启服务，重连仍应只有 A。
4. 点击 **停止共享** 即可断开。刷新、跳转、网址变化、关闭、替换页面、修改连接配置或无法确认原文档时，单页授权失效。相同网址的新页面也需要重新选择。

需要原有自动化功能时，明确选择 **共享全部标签页**。这会启用全局 CDP 能力并移除页面和子框架的 CSP 响应头。两种授权仅在当前浏览器会话中有效，浏览器重启后需要重新选择。

扩展弹窗里可以修改连接配置：

<p align="center">
  <img src="./doc/plugin.png" alt="CDP Bridge 浏览器插件弹窗" width="360" />
</p>

- `Bridge Host`：可填写服务器的局域网 IP、`127.0.0.1`、`localhost` 或域名。填写域名时可以不填端口，例如 `bridge.example.com`。
- `WS Port`：WebSocket 端口。使用本地默认配置时是 `18765`；如果 MCP 启动时使用了 `--ws-port`，这里需要填同一个端口。域名接入并且服务走默认 WebSocket 端口时，可以留空。
- `Token`：`streamable-http` 多用户模式下用于把浏览器扩展和 MCP 客户端绑定到同一个用户上下文。留空时扩展会自动写入默认值 `__default__`。如果你使用 Bearer token 访问远端 MCP 服务，这里必须填写和客户端完全一致的 token。

## 配置 MCP

先确认电脑上已安装 `uv`。CDP Bridge MCP 通过 `uvx cdp-bridge@latest` 启动。

### 两种传输模式

CDP Bridge 支持两种 MCP 传输模式，可根据使用场景选择：

| 模式 | 原理 | 适用场景 |
|------|------|----------|
| `stdio`（默认） | MCP 客户端以子进程启动服务，通过标准输入/输出通信 | Claude Desktop、Claude Code、Codex 等本地客户端 |
| `streamable-http` | 服务以独立 HTTP 进程运行，客户端通过 HTTP 请求连接 | 多客户端共享、Docker 部署、服务常驻 |

### 启动参数

| 参数 | 默认值 | 适用模式 | 说明 |
| --- | --- | --- | --- |
| `--transport` | `stdio` | 两种模式 | MCP 传输模式。可选 `stdio` 或 `streamable-http`。 |
| `--ws-port` | `18765` | 两种模式 | 浏览器扩展连接的 WebSocket 端口。无论使用 `stdio` 还是 `streamable-http`，都可以配置。 |
| `--port` | `8000` | 仅 `streamable-http` | MCP HTTP 服务端口。只在 `--transport streamable-http` 时使用，客户端连接地址是 `http://127.0.0.1:<port>/mcp`。 |
| `--tokens` | 空 | 仅 `streamable-http` | 允许接入的 token 白名单，多个 token 用英文逗号分隔；仅本机监听时可留空。 |
| `--host` | `127.0.0.1` | 仅 `streamable-http` | MCP HTTP 监听地址。默认也用于扩展 WebSocket。 |
| `--ws-host` | HTTP 模式跟随 `--host`，stdio 模式仅本机 | 两种模式 | 单独指定扩展监听地址。只需远程 MCP 时可设置 `--ws-host 127.0.0.1`。 |

注意：`--ws-port` 是浏览器扩展连接后端的端口；`--port` 是 MCP 客户端连接后端的 HTTP 端口。两者不是同一个端口。

### 脚本测试

```bash
# stdio 模式（默认）
uvx cdp-bridge@latest

# stdio 模式，指定 WebSocket 端口
uvx cdp-bridge@latest --ws-port 18767

# streamable-http 模式，指定 MCP HTTP 端口
uvx cdp-bridge@latest --transport streamable-http --port 8000

# streamable-http 模式，同时指定 MCP HTTP 端口和浏览器扩展 WebSocket 端口
uvx cdp-bridge@latest --transport streamable-http --port 8000 --ws-port 18767

# streamable-http 模式，只允许指定 token 接入
uvx cdp-bridge@latest --transport streamable-http --port 8000 --tokens "team_alice,team_bob"

# 局域网示例。先将 CDP_BRIDGE_TOKENS 环境变量设为随机生成的长密钥
uvx cdp-bridge@latest --transport streamable-http --host 172.25.240.1 --port 8000 --ws-port 18765

# 也可以通过环境变量传入 token 白名单
CDP_BRIDGE_TOKENS="team_alice,team_bob" uvx cdp-bridge@latest --transport streamable-http --port 8000
```

不传 `--transport` 时默认使用 `stdio`。`stdio` 模式没有 MCP HTTP 端口；`streamable-http` 模式的 MCP 服务地址为 `http://127.0.0.1:<port>/mcp`。

### MCP 对比测评（V3）

V3 修正了 V2 “只要模型返回非空文本就算成功”的统计问题，改用场景级验收规则，并把场景分为确定性核心对比、真实登录态诊断和标签页诊断。核心对比会记录通过率、质量、工具成功率、API 轮次、Token 和耗时，同时生成 Markdown 报告与结构化 JSON。默认测试当前工作区源码，并固定 Playwright MCP 版本，避免 `latest` 漂移。

```bash
export ANTHROPIC_API_KEY="你的 API Key"
export ANTHROPIC_BASE_URL="https://api.deepseek.com/anthropic"  # 可选
export ANTHROPIC_MODEL="deepseek-v4-pro"                       # 可选

# 只做前置检查和本地构建，不调用 LLM
uv run python reports/V-003-2026-08-09/eval_mcp_compare_v3.py --preflight --build-check

# 核心对比，默认每个场景重复 3 次
uv run python reports/V-003-2026-08-09/eval_mcp_compare_v3.py --repeats 3

# 加入真实登录态和标签页诊断场景
uv run python reports/V-003-2026-08-09/eval_mcp_compare_v3.py --suite all --repeats 3
```

查看 [V3 测试报告](reports/V-003-2026-08-09/eval_compare_report.md) 和 [V3 测评脚本](reports/V-003-2026-08-09/eval_mcp_compare_v3.py)。脚本运行时还会在同一目录生成 `eval_results.json`；默认不保存完整工具正文，避免把真实标签页或页面隐私写入结果，确需审计时可增加 `--save-tool-output`。

2026-08-09 的 V3 样例使用 `cdp-bridge 0.1.23`、Playwright MCP `0.0.79` 和 `deepseek-v4-pro`，在 `core` 模式下对 3 个场景各重复 3 次，共执行 18 次任务。两侧任务通过率和平均质量均为 **100% / 1.00**。

下表依次列出“中位耗时 / 平均工具调用 / 工具成功率 / 中位总 Token”：

| 场景 | CDP Bridge | Playwright |
|---|---:|---:|
| 本地确定性内容提取 | 12.56s / 2.0 / 100.0% / 940 | 11.03s / 2.0 / 100.0% / 773 |
| 本地确定性交互 | 16.37s / 3.0 / 100.0% / 1,084 | 22.54s / 5.0 / 80.0% / 1,451 |
| NumPy 外部页面 | 37.24s / 4.7 / 100.0% / 7,212 | 60.52s / 8.0 / 83.3% / 21,535 |

本次运行中，Playwright 在简单内容提取场景耗时和 Token 更低；CDP Bridge 在交互与外部页面场景使用了更少的工具调用和 Token，并取得更低的中位耗时与更高的工具成功率。以上是特定模型、网络和浏览器会话下的端到端结果，不代表通用性能结论；真实登录态与标签页场景属于诊断项，未计入本次核心质量排名。

<details>
<summary>V2 测评说明与历史样例</summary>

### MCP 对比测评（V2）

仓库提供了 V2 测评脚本，用相同的用户 query、LLM 和 MCP 工具调用循环，对比 CDP Bridge 与 Playwright MCP 的实际任务表现。测评记录以下指标：

- 任务成功率、答案质量分数
- API 调用轮次、工具调用次数及工具成功率
- 输入/输出 Token 和总耗时
- 每一次工具调用的参数、耗时、返回字符数和错误信息

脚本位置：[reports/V-002-2026-07-12/eval_mcp_compare_v2.py](reports/V-002-2026-07-12/eval_mcp_compare_v2.py)。运行完整测评前，需要准备浏览器扩展、CDP Bridge 服务、Playwright MCP、Anthropic 兼容 API，以及 `ANTHROPIC_API_KEY`：

```bash
export ANTHROPIC_API_KEY="你的 API Key"
export ANTHROPIC_BASE_URL="https://api.deepseek.com/anthropic"  # 可选
export ANTHROPIC_MODEL="deepseek-v4-pro"                       # 可选

# 默认 3 个场景，每个场景重复 3 次
python reports/V-002-2026-07-12/eval_mcp_compare_v2.py

# 只测某个场景，或只测一侧
python reports/V-002-2026-07-12/eval_mcp_compare_v2.py --case numpy --repeats 3
python reports/V-002-2026-07-12/eval_mcp_compare_v2.py --cdp-only

# 只检查依赖并生成报告，不调用 LLM
python reports/V-002-2026-07-12/eval_mcp_compare_v2.py --preflight
```

报告会写入 [reports/V-002-2026-07-12/eval_compare_report.md](reports/V-002-2026-07-12/eval_compare_report.md)。V2 的示例运行结果（2026-07-12、每个场景 1 次）如下，数值仅用于说明该次环境下的观测，不代表所有网络、浏览器登录态或模型配置：

| 场景 | CDP Bridge | Playwright | 观测 |
|---|---:|---:|---|
| 小红书首页首条内容 | 14.2s / 3 次工具调用 | 37.4s / 5 次工具调用 | CDP Bridge 更快、调用更少；页面内容受风控和登录态影响 |
| 菜鸟教程 NumPy 位运算 | 29.9s / 5 次调用 / 10,315 Token | 68.1s / 10 次调用 / 18,647 Token | CDP Bridge 在该场景耗时、调用次数和 Token 更低 |
| 当前标签页列表 | 8.8s / 1 次调用 | 4.4s / 1 次调用 | Playwright 更快；两侧浏览器会话中的标签页数量并不等价 |

测评中的“答案质量”是基于场景验收词的可解释启发式分数，不替代人工核验。CDP Bridge 连接用户的真实浏览器会话，而 Playwright 通常使用独立浏览器环境；两者的 Cookie、缓存、页面推荐流、网络和安全策略可能不同，因此该测评是端到端工作流参考，不是纯协议或浏览器引擎基准。

</details>

### 局域网连接与排错

- 示例中，MCP 客户端连接 `http://172.25.240.1:8000/mcp`，扩展填写主机 `172.25.240.1` 和端口 `18765`。使用 `--host 0.0.0.0` 时，客户端仍需填写服务器的实际 IP。
- 如果扩展握手返回 401、403 或服务端提示缺少 WebSocket 库，先确认扩展连接的是启动日志中的 `--ws-port`。扩展在握手后发送 token，无需为 MCP HTTP 端口安装 WebSocket 库。
- 任一服务监听非本机地址时，必须配置 `CDP_BRIDGE_TOKENS` 或 `--tokens`，不能使用 `__default__`。建议每个用户使用独立的随机长密钥。HTTP 和 WS 均为明文，只在可信网络或加密隧道内使用，避免直接暴露到公网。
- 内部 HTTP 服务固定监听 `127.0.0.1` 的 `--ws-port + 1` 端口，请保留该端口。每个 HTTP 实例需要独立的端口组。

### Token 与多用户隔离

`streamable-http` 模式下，服务端会按 token 隔离浏览器会话空间。

- MCP 客户端通过 HTTP 请求头传 token：`Authorization: Bearer <token>`
- 浏览器扩展通过弹窗里的 `Token` 字段传同一个 token
- **客户端 token 和扩展 token 必须完全一致**，这样服务端才能把它们路由到同一个用户上下文
- 如果扩展里没有填写 token，会自动使用默认值 `__default__`
- 仅本机监听且未配置白名单时，任何 token 都可以接入；配置了 `--tokens` 后，只允许白名单中的 token
- 在**同一台电脑**上，你可以让不同浏览器 Profile 使用不同 token，从而并行操作同一个平台的多个账号
- 在**不同电脑**上，你也可以让多个用户分别连接到同一个 `streamable-http` 服务，并通过不同 token 实现隔离

### 标准配置

**stdio 模式：**

```json
{
  "mcpServers": {
    "cdp-bridge": {
      "command": "uvx",
      "args": ["cdp-bridge@latest"]
    }
  }
}
```

如果需要修改浏览器扩展连接的 WebSocket 端口，把 `--ws-port` 加到 `args` 里：

```json
{
  "mcpServers": {
    "cdp-bridge": {
      "command": "uvx",
      "args": ["cdp-bridge@latest", "--ws-port", "18767"]
    }
  }
}
```

**streamable-http 模式：**

先启动服务：
```bash
uvx cdp-bridge@latest --transport streamable-http --port 8000
```

如果同时要修改浏览器扩展连接的 WebSocket 端口：

```bash
uvx cdp-bridge@latest --transport streamable-http --port 8000 --ws-port 18767
```

再配置客户端连接：
```json
{
  "mcpServers": {
    "cdp-bridge": {
      "type": "streamableHttp",
      "url": "http://127.0.0.1:8000/mcp"
    }
  }
}
```

如果你启用了多用户隔离，客户端应显式携带 Bearer token：
```json
{
  "mcpServers": {
    "cdp-bridge": {
      "type": "streamableHttp",
      "url": "http://127.0.0.1:8000/mcp",
      "headers": {
        "Authorization": "Bearer team_alice"
      }
    }
  }
}
```

此时浏览器扩展弹窗中的 `Token` 也要填写成 `team_alice`。

### Claude Code

**方式一：命令行添加**

```bash
# stdio 模式
claude mcp add --transport stdio cdp-bridge -- uvx cdp-bridge==0.1.28

# streamable-http 模式（先启动服务，再注册）
claude mcp add --transport http cdp-bridge http://127.0.0.1:8000/mcp
```

**方式二：配置文件（推荐用于 streamable-http 模式）**

在 `~/.claude.json` 中添加 `mcpServers` 配置：

```json
{
  "mcpServers": {
    "cdp-bridge": {
      "type": "http",
      "url": "http://127.0.0.1:8000/mcp"
    }
  }
}
```

> 注意：使用配置文件方式时，需要先启动 `cdp-bridge` 服务（`uvx cdp-bridge@latest --transport streamable-http --port 8000 --ws-port 18765`），然后重启 Claude Code。

### Codex

```bash
# stdio 模式
codex mcp add cdp-bridge uvx cdp-bridge@latest

# streamable-http 模式
codex mcp add cdp-bridge --transport streamable-http --url http://127.0.0.1:8000/mcp
```

### opencode

在 `~/.config/opencode/opencode.json` 里配置：

**stdio 模式：**
```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "cdp-bridge": {
      "type": "local",
      "command": [
        "uvx",
        "cdp-bridge@latest"
      ],
      "enabled": true
    }
  }
}
```

**streamable-http 模式：**
```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "cdp-bridge": {
      "type": "remote",
      "url": "http://127.0.0.1:8000/mcp",
      "enabled": true
    }
  }
}
```

### OpenClaw

可以使用 OpenClaw CLI 写入 MCP 配置：

```bash
# stdio 模式
openclaw mcp set cdp-bridge '{"command":"uvx","args":["cdp-bridge@latest"]}'

# streamable-http 模式
openclaw mcp set cdp-bridge '{"transport":"streamable-http","url":"http://remoteip:8000/mcp"}'
```

等价的 stdio 配置结构：
```json
{
  "mcp": {
    "servers": {
      "cdp-bridge": {
        "command": "uvx",
        "args": ["cdp-bridge@latest"]
      }
    }
  }
}
```

### 注意事项

- 本项目需要 Python 3.10 或更高版本。
- 浏览器扩展在授权有效时内置自动重连机制：首次连接失败后会持续探测 WebSocket 服务（每 ~5 秒），当 MCP 服务启动后会自动恢复连接。如果看到 ERR_CONNECTION_REFUSED，等待数秒即可自动恢复。
- 页面自动化会运行在你的真实浏览器会话中，请只连接你信任的 MCP 客户端。

## 致谢

本项目的浏览器插件和部分代码参考并来源于 [GenericAgent](https://github.com/lsdefine/GenericAgent)。感谢原项目作者的开源工作。
