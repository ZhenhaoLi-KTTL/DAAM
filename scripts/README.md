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
