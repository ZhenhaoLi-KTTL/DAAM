# M0 Day-1 下午交接

2026-12-07，Windows 11，`L:\DAAM`。上午冻结基线为 `761a7b9`。Day-1 交接完成了工具链、静态检查和 Codex 单轮实测。同日，用户实测通过 Antigravity 订阅的无头流式调用。订阅剩余额度仍以交互界面为准。

后续的启动、鉴权和关停实现及真机测试见 [M0 后端交接](../backend/README.md)。

## 工具链与检查范围

- [`pyproject.toml`](../pyproject.toml) 按本回合审批声明 7 项直接运行依赖和 4 项直接开发依赖。`requires-python = ">=3.12,<3.13"` 是仓库冻结约束。`uv.lock` 固定实际解析版本及工件哈希。uv 0.12.10 用本机 CPython 3.12.14 建立 `.venv`。独立的空环境随后用同一锁文件和已缓存工件执行 `uv sync --locked --offline --python 3.12`，从 44 个锁定包中成功安装 38 个 Windows 所需包。已预热的 uv 缓存是离线重建的前提。uv 的锁定和缓存行为见 [uv 项目同步文档](https://docs.astral.sh/uv/concepts/projects/sync/)。
- Ruff 按 Python 3.12 配置 `E`、`F`、`I`，检查语法风格、未定义或未使用名称及 import 顺序，行长上限 100。pytest 启用严格 marker 与 asyncio strict，并登记 `invariant` marker。两条真实 AI 探针由命令显式启动，普通 pytest 收集不会发起模型调用。
- [`check_invariants.py`](check_invariants.py) 对全部顶层契约 JSON 执行严格解析，并用现有 Draft 2020-12 schema 校验示例包。公开包的敏感词表取自项目已知的第三方角色及作品名称。Python 生产源码使用 AST 检查，SQL、可执行文件名和前端 URL 使用静态模式检查。Day-1 初次验证时三处生产目录尚未建立，当时另用临时数据验证了 20 个正反例。收口后的检查范围见下文。

## AI 探针决定与证据

- [`_probe_process.py`](_probe_process.py) 创建 `.tmp_run` 下的独立工作目录，设置 `DAAM_DATA_DIR`、`DAAM_KEYRING_BACKEND=memory` 和 `DAAM_DEV_PORT=0`。Windows 下继承工作区 ACL，因为 Python 3.12.14 的临时目录默认权限使受管工作进程无法清理目录。CLI 用 `shutil.which` 定位，Windows 子进程使用 `CREATE_NO_WINDOW`。npm 的 `.cmd` 通过显式 `cmd.exe` 传入固定参数。异步协程持续排空 stderr，避免管道阻塞，也避免把原始凭据诊断写进交接日志。
- [`test_ai_codex_probe.py`](test_ai_codex_probe.py) 使用官方 stdio JSON-RPC，选用既有的 Codex 文件认证以避开 Windows 凭据后端。关闭 shell 工具、Web 搜索和已配置的 MCP 服务，并在临时目录启动只读临时线程。探针先执行一次额度查询，再按已返回的 5 小时或周窗口检查 15% 熔断线。通过后使用 `gpt-6.2-sol` 和 `low` 运行一轮固定文本，验证纯文本响应及首段耗时。RPC 和文本轮次分别设有 20 秒和 45 秒上限。受管沙箱拒绝 Windows asyncio 子进程的重叠管道，普通权限启动报 `WinError 5`。通过工具的执行审批后，官方探针握手和一轮生成成功。5 小时窗口此次未返回。合成子进程证明写入 128 KiB stderr 后仍能收到 RPC 响应，并分别在 401、403、429 后关闭通信而未继续查询。[Codex App Server 协议](https://developers.openai.com/codex/app-server) · [Codex 配置参考](https://developers.openai.com/codex/config-reference)
- Day-1 的隔离探针 [`test_ai_antigravity_probe.py`](test_ai_antigravity_probe.py) 找到了本机 `agy`，在触及 Windows 凭据管理器前按测试隔离要求返回 `BLOCKED`。脚本另提供 `--gemini-api`，须显式指定并提供 `DAAM_AGY_PROBE_GEMINI_API_KEY`，使用隔离配置并计入 Gemini API 计费路径。Day-1 保留 Codex、OpenAI-compatible API 和 L0 模板作为官方订阅接口无法在两天内验证时的回退路径。[项目止损规则](../AGENTS.md) · [Google 认证](https://antigravity.google/docs/install/)
- 2026-12-07，用户在 Windows 11 的真实订阅登录态直接运行 `agy.exe -p ... --output-format stream-json --print-timeout 40s`。用户报告 `status=SUCCESS`，总耗时 `9.40s`，精确返回 `"Lumen: One step at a time."`，`input_tokens=11795`，`output_tokens=84`。这次实测验证了运行期无头流式通道，满足两天止损规则的通道验证条件。首段延迟暂无记录。[Google 无头模式](https://antigravity.google/docs/cli/headless/) · [规划蓝图第 8 节](../docs/daam_planning.md)
- 单轮固定文本的输入用量明显高于输出用量。M1/M1.5 接入时计划精简上下文和工具集，并使用空工作目录减少自动加载。订阅余量仍在公开的交互面板查看，运行期计划累计本地 `usage`，并以 `DAAM_RUNTIME_DAILY_CAP` 管控日用量。[Google 额度命令](https://antigravity.google/docs/cli/commands/usage/)

## 2026-12-07 M0 盲审收口

- [Rust bootstrap](../apps/desktop/src-tauri/src/bootstrap.rs) 接受 `data_dir: null` 和省略字段，两者均使用现有的目录选择顺序。显式空字符串或纯空白会报错，因为空路径曾解析为仓库根。`DAAM_BOOTSTRAP_PATH` 仍拥有最高优先级。`tauri::is_dev()` 决定构建是否可读取开发开关，`custom-protocol` 构建将 `dev_mode` 和 `allow_multi_instance` 固定为 `false`，避免启用开发端口、开发 Origin 或跳过单实例插件。[冻结的 IPC 契约](../docs/contracts/runtime_ipc.json) · [Tauri `is_dev`](https://docs.rs/tauri/2.13.0/tauri/fn.is_dev.html)
- [后端 WebSocket](../backend/ws.py) 在关闭单个窗口时处理已经断连的传输错误，等所有窗口完成关闭后才继续退出。若一个窗口在广播时掉线，其他窗口仍可收到 `system.shutdown` 和 `1001`。[冻结的 WebSocket 契约](../docs/contracts/ws_protocol.schema.json) · [关停回归测试](../backend/tests/test_runtime.py)
- [静态门禁](check_invariants.py) 检查 `apps/desktop/src` 内的 `//localhost` 字面量，只放行声明的白名单。WebSocket 检查会识别先构造带凭据的查询对象、再构造 WebSocket 的常见写法。Python 检查识别直接或别名导入的旁路进程 API、以字面量指定的受限动态导入，以及非字面量 `False` 的 `shell=`。前端查询检查按文件保守匹配，任意动态构造由运行期鉴权与协议规则继续约束。[门禁回归测试](test_check_invariants.py)
- 按用户选定的托盘方案，气泡窗启动时隐藏，可由「显示/隐藏气泡窗」菜单项切换，三个应用窗口的关闭请求都会隐藏窗口。托盘退出负责应用关停。建窗失败时先尝试后端优雅退出。Tauri 2.13.0 会将 `setup` 回调返回的错误转成 panic，因此回调内先通过 Win32 错误框报告原因，再请求以退出码 `1` 退出。`windows-sys` 仍为锁定的 `0.61.2`，仅增加 `Win32_UI_WindowsAndMessaging`。父进程清除管道读句柄的继承位，后端子进程环境固定注入 `NO_PROXY=127.0.0.1,localhost,::1`，保证从 Explorer 启动也有契约规定的回环例外。[窗口与托盘](../apps/desktop/src-tauri/src/main.rs) · [子进程环境](../apps/desktop/src-tauri/src/runtime.rs) · [Win32 句柄](https://learn.microsoft.com/en-us/windows/win32/api/handleapi/nf-handleapi-sethandleinformation) · [Win32 错误框](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-messageboxw)

离线 Ruff、pytest、静态门禁、Cargo test 和 `custom-protocol` 构建均通过。pytest 通过 37 项，静态门禁覆盖 25 个生产源文件。默认 Rust 测试通过 9 项，跳过 1 项 Windows Job Object 集成测试。使用 `DAAM_KEYRING_BACKEND=memory` 和 `DAAM_LLM_MODE=replay` 对 `custom-protocol` 运行全部 10 项测试后，确认后端连续十轮正常退出，额外一轮关闭 Job 也回收了全部子进程。复核 agy 提交 `940c964` 未发现新增 BLOCKER，TypeScript 和 ESLint 均通过。

### 2026-12-07 Windows 交互桌面复测

用提交 `9b2cd91` 的 `custom-protocol` 调试构建和 `.tmp_run` 中的隔离数据运行。用户操作托盘和 Alt+F4，测试工具核对窗口和进程状态。

- 托盘菜单可显示和隐藏气泡窗。对气泡窗和桌宠窗分别按 Alt+F4 后，只剩显示「已连接」的工作台。通过托盘恢复的气泡窗保留了原窗口句柄，仍显示「已连接」。桌宠窗在关闭后无托盘恢复入口，本次通过桌面窗口列表确认其从可见窗口中消失。
- 将隔离 bootstrap 的 `data_dir` 设为纯空白后，系统显示「DAAM 启动失败」和 `bootstrap data_dir must be null or a non-blank path`。点 OK 后，失败实例的退出码为 `1`。
- 用户通过托盘退出后，测试实例、Python 和 WebView2 子进程均已回收，测试使用的回环端口也停止监听。

## 2026-12-09 M1 后端、桌面薄壳与门禁收口

本轮从 agy 前端提交 `2fc6e2b` 接手，使用 Windows 11、Python 3.12 和锁定的 Tauri 2.13.0 工具链。下列决定对应 M1 盲审 B1–B4 与用户划定的后端和门禁 NIT。

- IPC 与托盘诊断读取同一份已发布配置，只在复制配置时短暂持锁。原实现用生命周期锁包住最长 5 秒的诊断请求，WebView 同时调用 IPC 会立即报忙。现在 HTTP 请求在锁外执行，重启等待期间仍可读取上一份配置，只有新进程发出 ready 后才更新端口和令牌。退出请求交给工作线程等待并关停后端，释放生命周期锁后再结束 Tauri 事件循环。[托盘与退出](../apps/desktop/src-tauri/src/main.rs) · [运行期配置](../apps/desktop/src-tauri/src/runtime.rs)
- 后端沿用同一个数据目录，开发模式还沿用固定端口，因此先关停旧进程，再尝试启动所请求模式。启动失败时恢复原模式，成功后发布新令牌和实际模式的重连事件，并向托盘报告首次错误。两次均失败时清除失效配置，托盘仍可再次启动。Windows 保留 `SO_EXCLUSIVEADDRUSE`。固定端口收到 `WSAEADDRINUSE` 或 `WSAEACCES` 时将原先的一次绑定改为最多六次，退避为 50、100、200、400、750 毫秒，累计 1.5 秒，留在 10 秒 ready 握手预算内。生产端口 `0` 仍只绑定一次。[启动器](../backend/launcher.py) · [Winsock 独占绑定](https://learn.microsoft.com/en-us/windows/win32/winsock/using-so-reuseaddr-and-so-exclusiveaddruse)
- 习惯跳过先于打卡模板处理，使用中性文案和 `idle` 状态。聊天把空消息排除在最近 12 条模型上下文之外，保留 SQLite 行和历史接口供已有客户端对账。`agy` 继续使用标准输入的 NDJSON 传输，消息正文改为带角色、规则、边界和发言者的纯文本，避免编程 CLI 将角色对话理解为结构化分析任务。子进程环境额外移除外部计费变量，临时目录清理失败不再盖过生成结果。[WS 反馈](../backend/ws.py) · [聊天历史](../backend/ai_runtime/chat.py) · [模型提示](../backend/ai_runtime/adapter.py) · [子进程](../backend/ai_runtime/proc.py)
- 较新版本的快照返回 409 和同为 `schema_version_too_new` 的 `detail`、`code`。绝对路径逐级检查符号链接和 Windows 目录联接，以允许正常的盘符大小写及路径分隔符写法。相对文件名仍通过受管导出目录的校验。凭据库不可用时 AI 配置读取仍返回非密钥选项，密钥状态显示为未配置。密钥增删和远端探测沿用原凭据错误处理。[快照](../backend/ops/snapshot.py) · [快照接口](../backend/ops/routes.py) · [AI 配置](../backend/ai_runtime/adapter.py)
- 静态门禁增加 Tauri 开发地址和拖动权限检查，识别常见的前端 URL 字面量拼接、WebSocket 查询参数写入及 Python 进程 API 别名。公开样例包及生产目录的文件名和文本也纳入第三方角色与作品词表检查。前端规则按源码模式匹配，动态构造仍由运行期契约约束。[静态门禁](check_invariants.py) · [检查回归](test_check_invariants.py)

最终验证中 Ruff 通过，pytest 通过 140 项，静态门禁通过 73 个文件。固定端口退避单测模拟 Winsock 错误，快照路径测试使用真实 Windows 目录联接。Cargo test 通过 15 项，默认跳过的 Job 清理测试由独立生命周期门禁执行并通过。使用 `CARGO_HOME=L:\DAAM\.tmp_run\cargo-home`、`CARGO_INCREMENTAL=0`、`RUSTC_WRAPPER=sccache` 和 `SCCACHE_DIR=L:\.cache\sccache` 运行离线 Rust 检查、`custom-protocol` 构建和生命周期门禁。十轮真实 Tauri/WebView2 测试均完成重启与退出，并验证生命周期锁被占用时仍可读取 IPC 配置及执行诊断导出。另一次强制清理回收三个 Job 成员。前端 TypeScript 和 ESLint 检查通过。[后端回归](../backend/tests/) · [Windows 生命周期测试](../apps/desktop/src-tauri/src/runtime/lifecycle.rs)

异构复核使用已提交的前端客户端逻辑和可控的延迟响应，重现了前端 B7 的两条竞态。重连时，聊天选包和自动历史对账发出了两次同一角色的请求。较新的序号淘汰对账请求后，历史已加载，但 `needsReconcile` 仍为 `true`，发送持续禁用。旧连接的 409 响应也会在异步读取响应体后清除新连接的提交状态并要求重新对账。B5 的失败轮询已停止，但刷新 AI 配置时交错保存仍可使刷新按钮停在加载状态。B6 按钮保护已落实。两条 B7 竞态是发布阻断，前端修改留给 agy 串行接力。[历史请求与聊天状态](../apps/desktop/src/transport/client.ts)

### 2026-12-10 M1 串行终审复核

终审结论为 `CONDITIONAL`。现有四项前端回归均通过，覆盖同包选包与最新页请求交错，以及旧连接的发送和取消错误响应。补充用例复现了仍会阻断交付的 B7 竞态。重连期间点击「加载更早消息」会让分页请求取得更大的序号。如果分页先返回，客户端会丢弃随后到达的最新页，却凭分页的成功序号清除 `needsReconcile`。复核时历史中只有 `older` 和 `cached`，缺少最新页的 `latest`，发送已解锁。放行条件是最新页确实应用后才解除发送锁。后续回归需覆盖两个响应顺序。[前端请求与对账](../apps/desktop/src/transport/client.ts) · [现有回归](../apps/desktop/src/transport/__tests__/chatReconnectRaces.test.mjs)

使用 `pnpm --dir apps/desktop run build` 重新生成前端生产包后，按上文 Rust 环境设置重跑六项离线门禁，全部通过。Ruff 通过，pytest 通过 140 项，静态门禁覆盖 73 个文件，默认 Cargo 测试通过 15 项并跳过 1 项，`custom-protocol` 构建通过。生命周期门禁完成十轮 Tauri 重启与退出，每轮 WebView2 均退出。默认 Cargo 测试跳过的 Windows Job 用例也在生命周期门禁中独立通过，成功回收三个进程。前端 TypeScript 和 ESLint 均通过。核心提交等待 B7 放行。

#### 分页序号拆分后的复核

终审仍为 `CONDITIONAL`。六项 B7 回归全部通过，确认分页先返回时继续锁定发送，最新页应用后恢复发送，并确认晚到的旧页保留最新消息。两项补充用例复现了以下阻断。[B7 回归](../apps/desktop/src/transport/__tests__/chatReconnectRaces.test.mjs)

- 页面边界移动时，晚到的分页会造成历史缺口。按后端默认页长 40 构造 42 条记录。缓存从 `m-01` 开始，重连最新页因新增消息从 `m-02` 开始。按旧游标请求的分页只返回 `m-00` 和 `has_more=false`。合并后 `m-01` 不可见，页面也隐藏了继续加载入口。分页响应须按当前最早消息判断是否仍可应用，游标失效时须保留从当前边界继续加载的路径。[历史合并](../apps/desktop/src/chat/chatState.ts) · [后端分页](../backend/ai_runtime/chat.py)
- 重连有缓存历史、断线前没有待对账轮次时，自动对账期间允许发送。本轮复核中后端已受理新连接发出的轮次，延迟返回的历史对账随后将该轮次从活动状态清除。对账收尾须保留新连接已经受理且仍在生成的轮次。[重连与对账](../apps/desktop/src/transport/client.ts)

重新构建 48 个前端模块后，按上文环境配置重跑六项离线核心门禁，全部通过。pytest 通过 140 项，静态门禁覆盖 73 个文件，Cargo test 通过 15 项，`custom-protocol` 构建成功。十轮生命周期均完成 Tauri、后端与 WebView2 退出，独立 Job 测试回收三个进程。核心提交仍待 B7 放行。

#### B7 终审与核心放行

终审结论为 `GO`。独立运行的八项 B7 回归全部通过。旧分页游标与当前最早消息不一致时，客户端保留最新页的消息和分页入口。按默认页长 40 复现边界移动后，从当前游标重新分页可取回全部 42 条历史。重连后的自动对账按连接代次保留仍在生成的新轮次，并用提交序号保护更新的发送状态。回归确认客户端继续拦截重复发送，收到该轮 `chat.done` 后恢复发送。[客户端](../apps/desktop/src/transport/client.ts) · [B7 回归](../apps/desktop/src/transport/__tests__/chatReconnectRaces.test.mjs)

重新构建 48 个前端模块，生成 `index-rQEanH7E.js`。使用上文的离线 Rust 环境重跑六项核心门禁，全部通过。Ruff 通过，pytest 通过 140 项，静态门禁覆盖 73 个文件。Cargo 默认测试通过 15 项，`custom-protocol` 构建成功。使用本轮构建完成十轮实际 Tauri 和 WebView2 生命周期验证，所有进程按预期退出。独立 Windows Job 测试回收三个进程。离线 `cargo check`、前端 TypeScript 与 ESLint 也通过。

按 Option C 放行 18 个核心文件的本地提交。三个前端 B7 文件由 agy 单独提交，里程碑标签由用户复核后处理。

## Day-1 初始验收命令原始输出

### `uv run ruff check scripts`（退出码 0）

```text
All checks passed!
```

### `uv run python scripts/check_invariants.py`（退出码 0）

```text
PASS docs/contracts/pack.schema.json parses as JSON
PASS docs/contracts/runtime_ipc.json parses as JSON
PASS docs/contracts/ws_protocol.schema.json parses as JSON
PASS assets/sample-pack/pack.json contains no restricted third-party terms
PASS assets/sample-pack/pack.json matches pack.schema.json
SKIP backend (SKIPPED: production directory is absent)
SKIP apps/desktop/src (SKIPPED: production directory is absent)
SKIP apps/desktop/src-tauri (SKIPPED: production directory is absent)
PASS summary: 0 failures, 3 skipped roots, 0 files
```

### `uv run --locked --no-sync python scripts/test_ai_codex_probe.py`（退出码 0）

```text
PASS codex app-server initialize/initialized (stdio JSON-RPC)
SKIP account/rateLimits/read 5h: window not returned
PASS account/rateLimits/read weekly: 39% remaining, resets in 283814s
PASS read-only text (gpt-6.2-sol): DAAM_PROBE_OK, first text 2125 ms
PASS Codex Day-1 probe
```

### `uv run python scripts/test_ai_antigravity_probe.py`（退出码 2）

```text
{
  "status": "BLOCKED",
  "provider": "antigravity",
  "headless_docs": "https://antigravity.google/docs/cli/headless/",
  "auth_docs": "https://antigravity.google/docs/install/",
  "quota": {
    "status": "BLOCKED",
    "reason": "Public /usage and /quota are documented as an interactive panel.",
    "docs": "https://antigravity.google/docs/cli/commands/usage/"
  },
  "cli": "found",
  "channel": "google_ai_subscription",
  "reason": "Official agy subscription sign-in on Windows uses Credential Manager. The Day-1 probe forbids the Windows credential backend.",
  "persona_match": null,
  "first_text_ms": null
}
```

### 临时验证夹具（退出码 0）

```text
PASS 20 source scanner fixtures
PASS 128 KiB stderr drained and client stopped after HTTP 401/403/429
```
