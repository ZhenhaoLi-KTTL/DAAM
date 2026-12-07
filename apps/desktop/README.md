# M0 最小三窗桌面前端 (`apps/desktop`)

2026-12-07，Windows 11（Node `v24.21.0`，pnpm `12.26.0`）。基于 `3ff9fa5` 基线，按 `AGENTS.md`（Option C 单目录串行）在 `apps/desktop/**`（不含 `src-tauri/**`）完成最小三窗 React + TypeScript + Vite 前端实现，严格对齐 [运行期 IPC 契约](../../docs/contracts/runtime_ipc.json)、[WebSocket 契约](../../docs/contracts/ws_protocol.schema.json) 与 [角色包契约](../../docs/contracts/pack.schema.json)。

## 已锁定技术栈与依赖

仅使用用户 `[APPROVED-DEP]` 批准列表内的依赖，未新增计划外包（`pnpm-lock.yaml` 锁定，Store 位于同盘 `L:\.cache\pnpm`）：

- **运行依赖**：`react` (`19.3.1`)、`react-dom` (`19.3.1`)、`@tauri-apps/api` (`2.13.0`)、`zustand` (`5.1.0`)
- **开发/门禁依赖**：`typescript` (`5.9.3`，显式钉至 `^5.9` 以满足 `typescript-eslint@8.74.0` 的 `>=4.8.4 <6.1.0` peer 约束)、`vite` (`8.4.1`)、`@vitejs/plugin-react` (`6.3.1`)、`@types/react` (`19.3.3`)、`@types/react-dom` (`19.3.0`)、`tailwindcss` (`4.3.5`)、`@tailwindcss/vite` (`4.3.5`)、`eslint` (`10.16.0`)、`typescript-eslint` (`8.74.0`)、`prettier` (`3.10.2`)

## 启动方式

### 1. 独立 Google Chrome 开发直连 (`DAAM_DEV_MODE=1`)

1. 生成临时 64 位小写十六进制令牌（仅写入隔离后端环境与 gitignored `apps/desktop/.env.local`，绝不进命令行、日志、截图或 Git），并创建隔离临时数据目录（勿碰真实 `%LOCALAPPDATA%\DAAM`）：

```powershell
$tmp = 'L:\DAAM\.tmp_run\dev-chrome'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$token = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''

$env:DAAM_DEV_MODE = '1'
$env:DAAM_DEV_PORT = '18765'
$env:DAAM_VITE_PORT = '5173'
$env:DAAM_DATA_DIR = $tmp
$env:DAAM_LLM_MODE = 'replay'
$env:DAAM_KEYRING_BACKEND = 'memory'
$env:DAAM_AUTH_TOKEN = $token
$env:NO_PROXY = '127.0.0.1,localhost,::1'

.venv\Scripts\python.exe -m backend.launcher
```

2. 以 `backend.launcher` stdout 输出的 `ready` JSON 实际 `port` 为准，另起终端在 `apps/desktop/` 启动 Vite（端口严格匹配 `DAAM_VITE_PORT`）：

```powershell
Set-Location 'L:\DAAM\apps\desktop'
pnpm dev
```

3. 用 Chrome 打开以下三窗角色入口（保持浏览器默认安全策略开启）：
   - 桌宠窗：`http://127.0.0.1:5173/?window=pet`
   - 气泡窗：`http://127.0.0.1:5173/?window=bubble`
   - 工作台：`http://127.0.0.1:5173/?window=workbench`

### 2. Tauri 生产静态包构建与交互桌面运行 (`apps/desktop/dist`)

```powershell
Set-Location 'L:\DAAM\apps\desktop'
pnpm build

Set-Location 'L:\DAAM'
$env:CARGO_HOME = 'L:\DAAM\.tmp_run\cargo-home'
$env:CARGO_INCREMENTAL = '0'
$env:RUSTC_WRAPPER = 'sccache'
$env:SCCACHE_DIR = 'L:\.cache\sccache'
cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --features custom-protocol
```

构建产物落在 `apps/desktop/dist` 并由 `--features custom-protocol` 嵌入 `apps/desktop/src-tauri/target/debug/daam-desktop.exe`。在交互式桌面会话（`WinSta0\Default`）准备满足契约的隔离 `bootstrap.json` 后运行：

```powershell
$env:DAAM_BOOTSTRAP_PATH = '<isolated-dir>\bootstrap.json'
$env:DAAM_DATA_DIR = '<isolated-dir>\data'
$env:DAAM_KEYRING_BACKEND = 'memory'
$env:DAAM_LLM_MODE = 'replay'
$env:DAAM_DEV_MODE = '0'
$env:NO_PROXY = '127.0.0.1,localhost,::1'
L:\DAAM\apps\desktop\src-tauri\target\debug\daam-desktop.exe
```

## Vite 开发环境变量映射与构建隔离

- [`vite.config.ts`](vite.config.ts) 锁定 `envPrefix: 'DAAM_PUBLIC_'`，不会把 `DAAM_*` 或 `VITE_*` 自动注入 `import.meta.env`。
- Vite 固定监听 `host: '127.0.0.1'`、`port: DAAM_VITE_PORT`（默认 `5173`，`strictPort: true`），`server.fs.allow` 允许读取仓库根的 [`assets/sample-pack/pack.json`](../../assets/sample-pack/pack.json)。
- **显式开发映射（仅 `command === 'serve'`）**：从进程环境、gitignored `apps/desktop/.env*` 与仓库根 `.env*` 按顺序读取 `DAAM_DEV_MODE`、`DAAM_DEV_PORT`（默认 `18765`）、`DAAM_AUTH_TOKEN`（仅当 `DAAM_DEV_MODE === '1'` 且匹配 `^[0-9a-f]{64}$` 时映射）及 `DAAM_DATA_DIR`，注入编译期常量 `__DAAM_DEV_CONFIG__`。
- **生产构建硬清零（`command === 'build'`）**：`__DAAM_DEV_CONFIG__` 静态替换为 `'null'`，且 [`App.tsx`](src/App.tsx) 以 `__DAAM_DEV_CONFIG__?.enabled` 保护开发角色栏，确保 `apps/desktop/dist` 不含任何开发令牌或 `chrome-dev` 逻辑。

## 关键设计与取舍

1. **窗口角色识别**：Tauri 模式通过 `@tauri-apps/api/core` `isTauri()` 检测宿主，读取 `@tauri-apps/api/window` `getCurrentWindow().label`（从 Tauri 注入的窗口元数据读取，无需额外 window capability 权限）映射 `pet_window -> pet`、`bubble_window -> bubble`、`workbench_window -> workbench`，再调用 `invoke('get_runtime_config')` 获取后端地址与令牌；任何校验失败即停留在 `ipc_error` 并展示可读错误，绝不回退到 Chrome 开发配置。
2. **默认角色包与脱敏**：直接静态导入公开原创包 [`assets/sample-pack/pack.json`](../../assets/sample-pack/pack.json)（`Lumen` / `daam-sample-lumen`），避免复制一份人设文件。[`runtimeStore.ts`](src/store/runtimeStore.ts) 与 DOM 永不保存明文 `auth_token`，仅 [`client.ts`](src/transport/client.ts) 内存闭包持有令牌用于请求头与 WS 首帧 `auth`。
3. **协议状态机与安全不变量**：
   - HTTP 与 WS 均写死 `127.0.0.1`；WS URL 校验无查询参数后连接，连接建立即刻发送 `{"type":"auth","token":"...","window":"..."}`，收到 `auth_ok` 后发送 `window.ready`，收到 `state.snapshot` 更新界面。
   - [`BubbleView.tsx`](src/components/BubbleView.tsx) 仅渲染消息与按钮，零文本输入控件；收到 `action_unavailable` 时如实展示后端错误。
   - HTTP `401/403` 或 WS `4001/4003` 转入 `auth_failed` 并停止自动重连，等待人工点击重试；收到 `system.shutdown` 时不抢先本地 `close(1000)`，等待服务端 `1001` 关闭帧后干净结束会话。
4. **类型检查与零 `@types/node`**：因 `[APPROVED-DEP]` 未包含 `@types/node`，`vite.config.ts` 使用标准 Web `URL` 解析路径与全局 `process` 读取，使 `tsc --noEmit` 在严格模式下无需额外依赖即可检查 `src` 与 `vite.config.ts`。

## 验证记录与证据位置

### 自动化门禁（已通过）

- `pnpm exec tsc --noEmit`（退出码 `0`）
- `pnpm lint`（退出码 `0`）
- `pnpm build`（退出码 `0`，产出 `apps/desktop/dist/index.html` 与资源文件，静态扫描确认零 `DAAM_AUTH_TOKEN` / `__DAAM_DEV_CONFIG__` / `chrome-dev` / `18765`）
- `uv run python scripts/check_invariants.py`（退出码 `0`，`25` 个生产文件 `0 failures`）

### Google Chrome (`Chrome/158.0.8127.108`) 开发联调（已通过）

- 使用 `.venv\Scripts\python.exe -m backend.launcher`（`DAAM_DEV_MODE=1`、`DAAM_LLM_MODE=replay`、`DAAM_KEYRING_BACKEND=memory`、临时 `DAAM_DATA_DIR`、`ready` 端口 `18765`）与 Vite (`127.0.0.1:5173`) 在开启浏览器默认安全策略下完成实测。
- 观测到 `OPTIONS /health` 预检通过、`GET /health`（带令牌）返回 `200`、无令牌 `GET /health` 返回 `401` 且 `Access-Control-Allow-Origin: http://127.0.0.1:5173` 可被浏览器 JS 正常读取。
- `pet`、`bubble`（0 个输入控件）、`workbench` 三窗均通过 `ws://127.0.0.1:18765/ws` 完成 `auth -> auth_ok -> window.ready -> state.snapshot`，并实测 `ping -> pong`、`state.sync_request -> state.snapshot`、`pet.interact` / `bubble.action -> error (action_unavailable)`。
- 授权 `POST /internal/shutdown` 返回 `202` 后，三窗均收到 `system.shutdown` 与关闭码 `1001` 并进入 `stopped`（1.5s 内零自动重连），后端进程退出码 `0`；负向 401 用例确认停留在 `auth_failed` 且不建立 WS、不自动重连。

### Tauri v2 (`custom-protocol` 嵌入 `apps/desktop/dist`) 真机验证（已通过）

- `cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --features custom-protocol` **编译通过**（退出码 `0`），正式前端已嵌入 `daam-desktop.exe`。
- **交互桌面 (`WinSta0\Default`) 真机实测通过（2026-12-07）**：由用户在本地正常交互桌面使用 PowerShell `New-Item` 创建隔离 `DAAM_DATA_DIR`（`DAAM_KEYRING_BACKEND=memory`、`DAAM_LLM_MODE=replay`、`DAAM_DEV_MODE=0`）启动 `daam-desktop.exe` 后实测通过：
  - `workbench_window` 与 `pet_window` 均正常显示 **`已连接`**（`运行来源: tauri`、`HTTP 200 · ok · m0-v1`、`LLM=replay`、`daam-sample-lumen`）。
  - 点击工作台 **`发送 Ping`** 收到 `pong`，点击桌宠 **`轻戳`** 如实展示 `action_unavailable`。
  - 右键系统托盘 **`退出 DAAM`** 后所有窗口退出，执行 `Get-CimInstance Win32_Process` 核查确认残留 `daam-desktop.exe` 与 `backend.launcher` 进程数为 `0`。
- **测试环境已知坑位记录**：
  1. 代理运行于隔离桌面 `WinSta0\exebox-*` 时，WebView2（`158.0.4370.61`）窗口创建会触发 `HRESULT(0x80070578)` / `0x8000FFFF`，因此 Tauri GUI 实机验证需在交互桌面 `WinSta0\Default` 执行。
  2. Python 3.12 `tempfile.mkdtemp()` 在 Windows 上会剥离继承的 NTFS ACL（仅留 `OWNER RIGHTS`），导致 WebView2 弹窗无法读写 `EBWebView` 数据目录；后续启动 Tauri WebView2 的 Python 测试脚本须改用 `Path.mkdir()` 或 PowerShell `New-Item`（与 Rust `fs::create_dir_all` 一致）。
- **范围同步**：按 [规划蓝图](../../docs/daam_planning.md) 第 8 节 2026-12-07 同步决定，托盘四大自救按钮与带正式前端的全应用 GUI 10 轮启停已顺延至 M1，Antigravity 运行期 Day-2 登录态探针按选项 B 持续实测；下一步执行 M0 封板盲审团验收。

### 脱敏证据目录（会话暂存，不入 Git）

- 联调报告与 5 张 Chrome 脱敏截图存放于本会话 scratch 目录：`C:\Users\KTTL\.gemini\antigravity-cli\brain\2d41a22b-92d9-4058-bbef-235eed7a1e65\scratch\`（`chrome_e2e_report.json`、`chrome_pet.png`、`chrome_bubble.png`、`chrome_workbench.png`、`chrome_workbench_stopped.png`、`chrome_workbench_auth_failed.png`）。
