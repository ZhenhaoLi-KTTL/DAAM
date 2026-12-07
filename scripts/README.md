# M0 Day-1 下午交接

2026-12-07，Windows 11，`L:\DAAM`。上午冻结基线为 `761a7b9`。本次交付已完成工具链、静态检查和 Codex 单轮实测。Antigravity 订阅无头认证及程序化额度读数仍待验证。

后续的启动、鉴权和关停实现及真机测试见 [M0 后端交接](../backend/README.md)。

## 工具链与检查范围

- [`pyproject.toml`](../pyproject.toml) 按本回合审批声明 7 项直接运行依赖和 4 项直接开发依赖。`requires-python = ">=3.12,<3.13"` 是仓库冻结约束。`uv.lock` 固定实际解析版本及工件哈希。uv 0.12.10 用本机 CPython 3.12.14 建立 `.venv`。独立的空环境随后用同一锁文件和已缓存工件执行 `uv sync --locked --offline --python 3.12`，从 44 个锁定包中成功安装 38 个 Windows 所需包。已预热的 uv 缓存是离线重建的前提。uv 的锁定和缓存行为见 [uv 项目同步文档](https://docs.astral.sh/uv/concepts/projects/sync/)。
- Ruff 按 Python 3.12 配置 `E`、`F`、`I`，检查语法风格、未定义或未使用名称及 import 顺序，行长上限 100。pytest 启用严格 marker 与 asyncio strict，并登记 `invariant` marker。两条真实 AI 探针由命令显式启动，普通 pytest 收集不会发起模型调用。
- [`check_invariants.py`](check_invariants.py) 对全部顶层契约 JSON 执行严格解析，并用现有 Draft 2020-12 schema 校验示例包。公开包的敏感词表取自项目已知的第三方角色及作品名称。生产目录的 Python import 和 `shell=True` 用 AST 检查。SQL、可执行文件名和常见前端 URL 写法用静态模式检查。动态构造的 URL 和间接导入仍需后续集成验证。三处生产目录尚未建立，另外用临时数据验证了 20 个正反例。

## AI 探针决定与证据

- [`_probe_process.py`](_probe_process.py) 创建 `.tmp_run` 下的独立工作目录，设置 `DAAM_DATA_DIR`、`DAAM_KEYRING_BACKEND=memory` 和 `DAAM_DEV_PORT=0`。Windows 下继承工作区 ACL，因为 Python 3.12.14 的临时目录默认权限使受管工作进程无法清理目录。CLI 用 `shutil.which` 定位，Windows 子进程使用 `CREATE_NO_WINDOW`。npm 的 `.cmd` 通过显式 `cmd.exe` 传入固定参数。异步协程持续排空 stderr，避免管道阻塞，也避免把原始凭据诊断写进交接日志。
- [`test_ai_codex_probe.py`](test_ai_codex_probe.py) 使用官方 stdio JSON-RPC，选用既有的 Codex 文件认证以避开 Windows 凭据后端。关闭 shell 工具、Web 搜索和已配置的 MCP 服务，并在临时目录启动只读临时线程。探针先执行一次额度查询，再按已返回的 5 小时或周窗口检查 15% 熔断线。通过后使用 `gpt-6.2-sol` 和 `low` 运行一轮固定文本，验证纯文本响应及首段耗时。RPC 和文本轮次分别设有 20 秒和 45 秒上限。受管沙箱拒绝 Windows asyncio 子进程的重叠管道，普通权限启动报 `WinError 5`。通过工具的执行审批后，官方探针握手和一轮生成成功。5 小时窗口此次未返回。合成子进程证明写入 128 KiB stderr 后仍能收到 RPC 响应，并分别在 401、403、429 后关闭通信而未继续查询。[Codex App Server 协议](https://developers.openai.com/codex/app-server) · [Codex 配置参考](https://developers.openai.com/codex/config-reference)
- [`test_ai_antigravity_probe.py`](test_ai_antigravity_probe.py) 识别到本机 `agy`。Google 文档公开支持 `--print --output-format stream-json`，但 Windows 订阅登录会访问系统凭据管理器。按本回合隔离要求，程序在启动前返回 `BLOCKED`，因此订阅人设服从度和首段延迟还没有实测值。官方 `/usage` 和 `/quota` 文档描述交互面板，有限检索未找到此订阅的公开程序化额度读取接口。脚本保留独立的 `--gemini-api` 探针，只在显式指定并提供 `DAAM_AGY_PROBE_GEMINI_API_KEY` 时运行一次，使用隔离配置并计入 Gemini API 计费路径。本回合没有运行该分支。即使该分支通过，Google AI 订阅仍需 Day-2 评估。[Google 无头模式](https://antigravity.google/docs/cli/headless/) · [Google 认证](https://antigravity.google/docs/install/) · [Google 额度命令](https://antigravity.google/docs/cli/commands/usage/)

Day-2 的判断依据仍按 [AGENTS.md §4](../AGENTS.md) 执行。若两天内无法通过官方公开接口验证订阅通道，M1 继续采用 Codex、OpenAI-compatible API 降级口和 L0 模板。本回合没有改变运行期架构。

## 验收命令原始输出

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
