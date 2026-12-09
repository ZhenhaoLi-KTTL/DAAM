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

2. 在 gitignored 的 `apps/desktop/.env.local` 写入与步骤 1 完全一致的端口和令牌（注意区分后端端口 `DAAM_DEV_PORT` 与前端 Vite 端口 `DAAM_VITE_PORT`）：

```ini
# apps/desktop/.env.local（已被 .gitignore 忽略，绝不入 Git）
DAAM_DEV_MODE=1
# 后端 FastAPI 端口（须与步骤 1 launcher stdout 输出的 ready.port 一致）
DAAM_DEV_PORT=18765
# Vite 前端开发服务器端口（须与后端 CORS 白名单及浏览器地址一致）
DAAM_VITE_PORT=5173
DAAM_DATA_DIR=L:\DAAM\.tmp_run\dev-chrome
DAAM_AUTH_TOKEN=<替换为步骤1生成的64位小写十六进制令牌>
```

3. 另起终端在 `apps/desktop/` 启动 Vite（会自动读取 `apps/desktop/.env.local` 中的 `DAAM_DEV_PORT`、`DAAM_VITE_PORT`、`DAAM_AUTH_TOKEN` 与 `DAAM_DATA_DIR`）：

```powershell
Set-Location 'L:\DAAM\apps\desktop'
pnpm dev
```

4. 用 Chrome 打开以下三窗角色入口（保持浏览器默认安全策略开启）：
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

构建产物落在 `apps/desktop/dist` 并由 `--features custom-protocol` 嵌入 `apps/desktop/src-tauri/target/debug/daam-desktop.exe`。在交互式桌面会话（`WinSta0\Default`）准备满足 [运行期 IPC 契约](../../docs/contracts/runtime_ipc.json) 的隔离 `bootstrap.json`（已 gitignore，禁止写入任何令牌或密钥；环境变量 `DAAM_DATA_DIR` / `DAAM_DEV_MODE` 优先级更高）：

```json
{
  "schema_version": 1,
  "repo_root": "L:\\DAAM",
  "python_exe": ".venv\\Scripts\\python.exe",
  "data_dir": "L:\\DAAM\\.tmp_run\\tauri-smoke\\data",
  "dev_mode": false
}
```

随后设置隔离环境变量并启动应用：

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
- Vite 固定监听 `host: '127.0.0.1'`、`port: DAAM_VITE_PORT`（默认 `5173`，`strictPort: true`）；`server.cors.origin` 收紧为仅允许 `http://127.0.0.1:<DAAM_VITE_PORT>` 与 `http://localhost:<DAAM_VITE_PORT>`，`server.fs.allow` 仅包含 `apps/desktop` 与 `assets/sample-pack`（用于读取 [`assets/sample-pack/pack.json`](../../assets/sample-pack/pack.json)）。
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

### Antigravity 运行期无头流式探针实测（已通过）

- **真实订阅登录态实测通过（2026-12-07）**：在本机真实订阅登录态下执行 `agy.exe -p ... --output-format stream-json --print-timeout 40s`，返回 `status=SUCCESS`、耗时 `9.40s`、精确输出 `"Lumen: One step at a time."`、`input_tokens=11795`。
- **接入与限额注记**：Antigravity 运行期流式路径无需触发止损；额度统计走本地 `usage` 累计，后续 M1/M1.5 正式接入时需精简工具集并使用空 `cwd` 降低耗时，同时配合本地 `DAAM_RUNTIME_DAILY_CAP` 控制日消耗。

### Tauri v2 (`custom-protocol` 嵌入 `apps/desktop/dist`) 真机验证（已通过）

- `cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --features custom-protocol` **编译通过**（退出码 `0`），正式前端已嵌入 `daam-desktop.exe`。
- **交互桌面 (`WinSta0\Default`) 真机实测通过（2026-12-07）**：由用户在本地正常交互桌面使用 PowerShell `New-Item` 创建隔离 `DAAM_DATA_DIR`（`DAAM_KEYRING_BACKEND=memory`、`DAAM_LLM_MODE=replay`、`DAAM_DEV_MODE=0`）启动 `daam-desktop.exe` 后实测通过：
  - `workbench_window` 与 `pet_window` 均正常显示 **`已连接`**（`运行来源: tauri`、`HTTP 200 · ok · m0-v1`、`LLM=replay`、`daam-sample-lumen`）。
  - 点击工作台 **`发送 Ping`** 收到 `pong`，点击桌宠 **`轻戳`** 如实展示 `action_unavailable`。
  - 右键系统托盘 **`退出 DAAM`** 后所有窗口退出，执行 `Get-CimInstance Win32_Process` 核查确认残留 `daam-desktop.exe` 与 `backend.launcher` 进程数为 `0`。
- **测试环境已知坑位记录**：
  1. 代理运行于隔离桌面 `WinSta0\exebox-*` 时，WebView2（`158.0.4370.61`）窗口创建会触发 `HRESULT(0x80070578)` / `0x8000FFFF`，因此 Tauri GUI 实机验证需在交互桌面 `WinSta0\Default` 执行。
  2. Python 3.12 `tempfile.mkdtemp()` 在 Windows 上会剥离继承的 NTFS ACL（仅留 `OWNER RIGHTS`），导致 WebView2 弹窗无法读写 `EBWebView` 数据目录；后续启动 Tauri WebView2 的 Python 测试脚本须改用 `Path.mkdir()` 或 PowerShell `New-Item`（与 Rust `fs::create_dir_all` 一致）。
- **范围同步**：按 [规划蓝图](../../docs/daam_planning.md) 第 8 节 2026-12-07 同步决定，托盘四大自救按钮与带正式前端的全应用 GUI 10 轮启停已顺延至 M1；Antigravity 运行期流式探针已于 2026-12-07 在真实订阅登录态实测通过（无需触发止损），本轮完成 M0 盲审团前端阻塞项收口。

### 脱敏证据目录（会话暂存，不入 Git）

- 联调报告与 5 张 Chrome 脱敏截图存放于本会话 scratch 目录：`C:\Users\KTTL\.gemini\antigravity-cli\brain\2d41a22b-92d9-4058-bbef-235eed7a1e65\scratch\`（`chrome_e2e_report.json`、`chrome_pet.png`、`chrome_bubble.png`、`chrome_workbench.png`、`chrome_workbench_stopped.png`、`chrome_workbench_auth_failed.png`）。

## M1-S1 前端接入与桌面联调（2026-12-07）

基于 `10170ea` 后端与 Tauri 薄壳，完成 M1-S1 前端 IPC 与角色包 UI 接线（仅改动 `apps/desktop/src/**` 与本说明）：

1. **Tauri 桌面 IPC 接线（[`desktopIpc.ts`](src/config/desktopIpc.ts)）**：
   - 仅 `pet_window` 在拖动位移超过阈值后调用 `getCurrentWindow().startDragging()` 并发送 `pet.interact`（`drag_start` / `drag_end`），避开 Windows `tao::drag_window()` 立即返回和 `ReleaseCapture()` 合成 `pointercancel` 的误判；实际拖动结束且存在激活气泡时调用 `sync_bubble_anchor({ visible: true })` 同步位置。
   - `bubble_window` 仅保留纯展示内容与动作按钮（零输入控件），收到 `state.snapshot` / `bubble.show` / `bubble.dismiss` 后按渲染高度夹紧 `[120, 480]`（宽 `330`）调用 `sync_bubble_anchor`，并发送 `bubble.action`（`bubble_id` + 服务端提供的 `action_id`）。
   - `pet_window` 双击或点击「工作台」按钮发送 `double_click` 并调用 `open_workbench_window`，工作台监听 `workbench.navigate` 切至 `today` 标签，工作台「召回桌宠」按钮调用 `recall_pet_window`。
2. **角色包清单、热切与 Blob 资源渲染**：
   - `auth_ok` 后拉取 `GET /api/v1/packs`，[`PackSelector.tsx`](src/components/PackSelector.tsx) 仅允许切换 `valid === true` 角色包并展示无效项的 `validation_error`；`POST /api/v1/packs/active` 与 WS `pack.switched` 保持三窗清单、主题色与头像状态机同步。
   - [`usePackAssetUrl.ts`](src/hooks/usePackAssetUrl.ts) 通过 `X-DAAM-Token` 请求 `/api/v1/packs/{pack_id}/assets/{asset_path}` 并转为 `Blob URL`（资源切换或卸载自动 `URL.revokeObjectURL`），[`AvatarCanvas.tsx`](src/components/AvatarCanvas.tsx) 支持 `css_sprite`（CSS `steps()` 分帧）与静图，资源缺失或加载失败自动回退至 `fallback_glyph`。
3. **待用户交互桌面 (`WinSta0\Default`) 实机确认项**：
   - 代理运行在受限桌面会话无法直接观测真实混合 DPI 显示器与原生窗口焦点切换；请在执行 `pnpm build` 与 `cargo build --features custom-protocol` 后，于交互桌面运行 `daam-desktop.exe`（使用隔离 `DAAM_BOOTSTRAP_PATH`、`DAAM_DATA_DIR`、`DAAM_KEYRING_BACKEND=memory`、`DAAM_LLM_MODE=replay`），实测：① 混合 DPI 跨屏拖放桌宠后气泡贴靠位置；② `bubble.show` 弹出时不抢占前台编辑框输入焦点；③ 托盘「召回桌宠」与工作台「召回桌宠」居中及可见气泡重定位；④ 三窗切换角色包同步效果。（注：用户已于交互桌面实机验证 M1-S1 确认无交互问题。）

## M1-S2 伴侣陪聊与 AI 设置前端（2026-12-08）

基于 `b302374`（M1-S2 后端）与 `3d3d78a`（M1-S1 桌面端），仅改动 `apps/desktop/src/**` 与本说明：

### 1. 界面设计决策

1. **导航路由分离（[`WorkbenchView.tsx`](src/components/WorkbenchView.tsx)、[`runtimeStore.ts`](src/store/runtimeStore.ts)）**：
   - 冻结的 `workbench.navigate` 枚举不含 `chat`，因此工作台保留 `WorkbenchRoute` 用于协议导航，以本地 UI 标签 `activeWorkbenchTab = 'chat' | WorkbenchRoute` 暴露 **「伴侣陪聊 (`chat`)」** 与今日概览快捷入口「打开陪聊」，并将 **「AI 设置与用量」** 挂在冻结 `quota` 路由。
2. **陪聊竞态、去重与隔离（[`chatState.ts`](src/chat/chatState.ts)、[`client.ts`](src/transport/client.ts)、[`ChatPanel.tsx`](src/components/ChatPanel.tsx)）**：
   - **WS 早于 HTTP 202 缓冲**：`chat.delta` / `chat.done` 若先于 `POST /api/v1/chat/turns` 的 `202` 响应到达，先按 `turn_id` 缓存在 `bufferedTurns`，绝不写入任何当前可见角色列表；拿到 `202` 后再按 `accepted.character_id` 与 `accepted.assistant_message_id` 严格绑定。
   - **乱序/去重与权威收口**：分片按整型 `seq` 去重排序拼接；`chat.done` 以 `full_text` 与 `provider` 为权威值，展示 `completed` / `cancelled` / `fallback` / `error`（含部分文本与中文原因说明），并由真实的 `avatar.state_changed` 驱动头像状态。
   - **历史分页与重连对齐**：支持 `before_hlc` 上翻加载更早记录，按消息 `id` 去重且抛弃过期的旧角色包历史响应；遇 `409` 或异常失败保留用户输入草稿不自动重发；断线重连或提交结果存疑时先通过持久化历史对齐再解锁发送。
3. **AI 设置与密钥安全（[`AiSettingsPanel.tsx`](src/components/AiSettingsPanel.tsx)）**：
   - `GET /api/v1/ai/config` 只读展示 `llm_mode`、`primary_provider`、各档日配额/已用次数、当日 Token 与来自 `/health` / WS 快照的实际提供方及安全模式状态。
   - 密钥仅用 `openai_compat_api_key_configured` 表示；密码框留空保存时完全省略 `openai_compat_api_key` 字段以保留既有密钥；点击「删除密钥」显式发送 `null`；草稿密钥仅存于组件局部内存并于保存或离开面板时清零，协议日志与浏览器存储均不记录密钥、令牌、提示词或回复文本。
   - 「测试备用通道」仅在手动点击后请求 `POST /api/v1/ai/test-fallback` 并刷新用量，中文说明 `offline_mode` / `safe_mode` / `kill_switch` / `daily_cap_reached` / `http_401|403|429` 且不自动探测、轮询或重试。

### 2. 验证结果区分（均零真实模型调用）

- **静态门禁与构建**（全部通过，退出码 `0`）：
  - `pnpm --dir apps/desktop exec tsc --noEmit`
  - `pnpm --dir apps/desktop run lint`
  - `pnpm --dir apps/desktop run format:check`
  - `pnpm --dir apps/desktop run build`（静态扫描 `apps/desktop/dist` 确认零开发令牌/端口/`//localhost` 泄露）
  - `uv run --locked --offline --no-sync python scripts/check_invariants.py`（扫描 42 个生产源文件，`0 failures`）
- **确定性夹具单测（Node v24 `--experimental-strip-types --test`）**：
  - 3 项通过：覆盖早于 HTTP 202 到达的乱序/重复 `chat.delta` 与 `chat.done` 缓冲及绑定、`pack-b` 对 `pack-a` 进行中回合隔离、部分文本与 `http_429` 错误保留、`before_hlc` 合并去重与中文原因翻译。
- **真实本地后端 + Vite + 无头 Chrome (CDP) 浏览器实测**（隔离 `DAAM_DATA_DIR`、`DAAM_KEYRING_BACKEND=memory`、`DAAM_LLM_MODE=replay`/`mock`）：
  - 真实 `backend.launcher`：`replay` 流式回复（`Lumen: One step at a time.`）零重复、头像回到 `idle`；停机重启与手动重连对齐；页面刷新后通过 `before_hlc` 分页加载 `46` 条不重复历史（`seeded-msg-000..043` 正序排列）；AI 设置写入伪密钥后仅改超时仍保留密钥、手动离线探测显示 `offline_mode` 且 `light_calls` 保持 `0`、显式「删除密钥」清除配置；核验 `protocol-log` / `localStorage` / `sessionStorage` 零密钥/令牌/提示词/回复泄露。
  - 真实 FastAPI `create_app` + 延迟合成流夹具（双角色包）：进行中切换角色包不串台，回到原角色包展示完整合并回复；点击「停止生成」触发 `/cancel` 并正确展示已取消状态。
- **仍待真实交互桌面 (`WinSta0\Default`) 确认项**：
  - Tauri `daam-desktop.exe` 中 `live` 模式下真实 Antigravity 无头流式调用、OpenAI 兼容真实端点降级、以及 Windows DPAPI 原生系统密钥环读写（`DAAM_KEYRING_BACKEND` 未覆盖为 `memory`）。

## M1-S3 今日日程与习惯打卡前端（2026-12-08）

基于 `261b2bd`（M1-S3 后端）与 `35246cf`（M1-S2 前端），仅改动 `apps/desktop/src/**` 与本说明（未触碰后端、Rust 薄壳、冻结契约、示例角色包或用户手头规划文档草稿）：

### 1. 界面设计与协议对接

1. **今日视图与时间块精度（[`TodayPanel.tsx`](src/components/TodayPanel.tsx)、[`todayState.ts`](src/today/todayState.ts)）**：
   - 工作台「今日日程与打卡 (`today`)」标签改为加载并维护 `GET /api/v1/today`（默认不带 `date` 以遵循后端本机日历日；切换前一天 / 指定日期 / 后一天传入 `?date=YYYY-MM-DD`），保留顶部角色概览与快捷动作，并将角色包选择器保留在「角色包与状态机 (`profile`)」标签中。
   - **任务清单**：支持创建任务（标题、P1–P4 优先级、选定日期或无截止日、预计分钟数、备注）、勾选完成切换、状态流转（`todo` / `doing` / `done` / `cancelled`）、行内编辑、软删除及前端「隐藏已完成」筛选；用户任务标题与备注绝不写入协议日志或浏览器存储。
   - **时间块**：本地 `HH:MM`（支持勾选至次日 `00:00` 即 `24:00` 排他结束时刻）通过 `localDateTimeToUtcIso` 转为 UTC ISO-8601 发送，提交前在前端校验 `end_at > start_at`；支持关联任务下拉选择、状态更新、行内编辑与软删除。
2. **习惯打卡、确定性重放键与例程管理（[`HabitCardsSection.tsx`](src/components/HabitCardsSection.tsx)、[`client.ts`](src/transport/client.ts)）**：
   - 严格对齐冻结字段 `RoutineTodaySummary.entries`，展示当日累计进度、连续天数、ISO 周（周一至周日）请假盾剩余/已用计数及当日记录明细与单条撤销（`DELETE /api/v1/habits/entries/{id}`）。
   - 多次打卡例程（`daily_target > 1`，如默认 `8` 杯喝水）每次发送均生成非纯数字 `ck_...` `client_key` 并暂存于 `today.pendingCheckIns`；若遇到网络中断、`5xx` 或 `409` 等暂态失败，保留原 `client_key` 展示「重试本次打卡」，重试时原样发送同一 `client_key` 确保后端幂等结算不重复累加；若点击「放弃」或收到 `404`/`422` 不可重试错误则清理该暂存槽位。
   - 收起/展开「管理例程」抽屉对接 `GET/POST/PATCH/DELETE /api/v1/routines`，支持启停切换、目标与每周请假盾数编辑及自定义例程创建。
3. **WS `today.updated` 实时同步（[`client.ts`](src/transport/client.ts)、[`runtimeStore.ts`](src/store/runtimeStore.ts)）**：
   - `auth_ok` 后并行拉取 `GET /api/v1/today` 与 `GET /api/v1/routines`；收到 `today.updated` 时通过 `shouldRefreshTodayOnEvent` 判定命中条件（`date === null`、任意 `habit_ledger` / `routine` 变更或命中当前浏览日期），经 `40ms` 去抖合并后自动刷新工作台视图（遇 `entity === 'routine'` 同步刷新例程管理列表）。

### 2. 验证结果区分（均零真实模型调用）

- **确定性纯函数单测（Node v24 `--experimental-strip-types --test`）**：
  - 6 项全部通过（含本次新增 `todayState.ts` 3 项 + 原 `chatState.ts` 3 项）：覆盖本机日历加减、跨午夜与 `24:00` 排他时间块 UTC 转换、非纯数字 `client_key` 生成与重试完全复用、成功清理后重新生成、`today.updated` 刷新过滤规则及 `409`/`422`/`404` 中文错误映射。
- **真实本地后端 + Vite + 无头 Chrome (CDP) 端到端实测**（`DAAM_DEV_MODE=1`、`DAAM_LLM_MODE=replay`、`DAAM_KEYRING_BACKEND=memory`、隔离 `DAAM_DATA_DIR`）：
  - **S1**：加载默认 3 项例程（`喝水 0/8 杯`、`健身 0/1 次`、`学习 0/1 次`）。
  - **S2**：任务创建、完成切换与计数刷新、「隐藏已完成」筛选、行内编辑及软删除。
  - **S3**：时间块非法起止范围前端拦截、关联任务创建（`09:30–11:00`）、状态流转、`24:00` 夜间块（`22:00–24:00`）创建及软删除。
  - **S4**：`喝水 +1 杯` 打卡在真实配套 `pet` WS 连接上观测到 `today.updated`、`avatar.state_changed(happy)` 与 `bubble.show` 且 `ai/config` 中 `light_calls === 0`；在拦截模拟「服务端落盘后回包掉线」后点击「重试本次打卡」，实测抓包确认两次 `POST /api/v1/habits/check-in` 携带完全一致的非纯数字 `client_key`，后端幂等结算为 `2/8 杯`（零重复计数），随后全部撤销回 `0/8 杯`。
  - **S5**：单次习惯（`健身`）打卡、撤销、`使用请假盾`（剩余 `0/1`、连续 `1` 天），切至同 ISO 周邻日确认盾额度保持 `剩余 0/1` 且按钮显示「本周盾已用完」。
  - **S6**：例程管理新建自定义例程（`sleep-early`）、停用后从今日卡片消失、启用恢复及软删除。
  - **S7**：从外部客户端通过 HTTP 创建并软删除任务，不刷新页面即通过 WS `today.updated` 自动同步工作台列表。
  - **S8**：核验 `protocol-log`、`localStorage` 与 `sessionStorage` 均未泄露令牌、任务标题或隐私备注。
- **静态门禁、生产包与 Rust 嵌入构建**（全部通过，退出码 `0`）：
  - `pnpm --dir apps/desktop exec tsc --noEmit`
  - `pnpm --dir apps/desktop run lint`
  - `pnpm --dir apps/desktop run format:check`
  - `pnpm --dir apps/desktop run build`（Vite 46 模块，静态扫描 `apps/desktop/dist` 确认零 `//localhost`、`DAAM_AUTH_TOKEN`、`__DAAM_DEV_CONFIG__`、`chrome-dev`、`18765`）
  - `uv run --locked --offline --no-sync python scripts/check_invariants.py`（扫描 49 个生产源文件，`0 failures`：`backend` 19、`apps/desktop/src` 23、`apps/desktop/src-tauri` 7）
  - `cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --features custom-protocol`（将最新 `apps/desktop/dist/` 嵌入 `daam-desktop.exe`）
- **仍待真实交互桌面 (`WinSta0\Default`) 确认项**：
  - 已更新嵌入前端产物的 `daam-desktop.exe` 在交互桌面中点击打卡同步驱动独立 `pet_window` / `bubble_window` 原生弹窗显示与位置锚定，以及叠加既有待测的真实 Antigravity `live` 流式与 DPAPI 原生密钥环联调。

## M1-S4 运行自救、加密快照与三窗重启重连（2026-12-08）

基于 `9153e1e`（M1-S4 后端与 Tauri 托盘自救）及 `cec38e9`（M1-S3 前端），仅改动 `apps/desktop/src/**` 与本说明（严格遵守写权边界并保留工作区其余文档）：

### 1. 界面设计、生命周期与安全隔离

1. **三窗 `daam://runtime-restarted` 共享重连生命周期（[`App.tsx`](src/App.tsx)、[`desktopIpc.ts`](src/config/desktopIpc.ts)、[`opsState.ts`](src/ops/opsState.ts)、[`client.ts`](src/transport/client.ts)）**：
   - 在共享入口 `App.tsx` 中通过 `subscribeRuntimeRestarted` 为每个窗口（`pet` / `bubble` / `workbench`）仅在 `isTauri()` 为真时注册一个 `@tauri-apps/api/event` 监听器（Chrome 直连模式零 Tauri IPC 调用，保持完全兼容）；`createAsyncEventSubscription` 确保在 React Strict Mode 下即使组件在异步 `listen()` 解析前提前卸载，也会立即执行 `unlisten` 并屏蔽迟到回调。
   - 收到 `{ reason: "restart" | "safe_mode" }` 后调用 `RuntimeSession.handleRuntimeRestarted(reason)` 复用 `start()`：立即自增 `generation` 与各端点序列号、清空 `resolved` 与 `snapshot`/`systemStatus`、销毁旧 Socket 与定时器（彻底阻断旧会话在途 HTTP / WS 回调覆盖新会话状态），再通过 `get_runtime_config` 重新解析最新端口与令牌（即便端口未变仍重新握手），完成 `auth -> auth_ok -> window.ready -> state.snapshot`，自动刷新工作台状态并对未决聊天执行持久化历史对账；全程不刷新页面。
2. **系统体检、物理总闸、热备与加密快照 UI（[`OpsHealthPanel.tsx`](src/components/OpsHealthPanel.tsx)、[`WorkbenchView.tsx`](src/components/WorkbenchView.tsx)）**：
   - **系统状态与中文问题卡片**：`auth_ok` 与收到 `system.health_changed` 时自动拉取 `GET /api/v1/system/status`，展示运行健康度、`safe_mode`、`kill_switch_mode`、提供方、角色包、数据库 `user_version`、`device_id`、磁盘剩余空间、配额与用量、最近已验证热备，以及后端返回的中文问题卡片和恢复操作。
   - **物理总闸**：接入 `PUT /api/v1/system/kill-switch`（`normal` / `dnd` / `kill`），提示并验证 `kill` 立即中止进行中的聊天（消费现有 `chat.done(cancelled)` 帧）并将新聊天路由到本地 L0 模板。
   - **SQLite 热备与保留**：接入 `GET /api/v1/ops/backups` 与 `POST /api/v1/ops/backups/run`（`{ "kind": "manual" }`），展示服务端返回的 `14 天 / 6 个月`保留策略与 `quick_check` 校验结果，成功后刷新备份清单与系统状态。
   - **AES-256-GCM 加密快照导出与导入**：导出支持 `master_key` 与 `passphrase`（8–256 位口令仅暂存组件局部内存，导出成功、切换模式或卸载即清零，绝不写入 `protocolLog`、Store 或浏览器存储）；导入支持 `exports/` 相对文件名或本机绝对路径，分离 **`预演检查 (dry_run)`** 与 **`确认合并导入`**，对 `409 schema_version_too_new` 与 `400` 解密/校验失败给出中文说明；确认合并后同步刷新今日日程、例程、系统状态、AI 用量及当前/后续切换角色的聊天历史。
   - **脱敏诊断包**：接入 `POST /api/v1/ops/diagnostics/export`，展示返回 ZIP 路径、体积、清单并提供「复制路径」按钮（不可用时提示手动复制）。

### 2. 验证结果区分（均零真实模型调用）

- **纯函数单测（Node v24 `--experimental-strip-types --test`）**：
  - 11 项全部通过（含本次新增 `opsState.ts` 5 项 + `todayState.ts` 3 项 + `chatState.ts` 3 项）：覆盖 `409 schema_version_too_new` / `400` / `503` 中文错误映射、字节与表计数格式化、`sanitizeRestartPayload` 校验，以及 `createAsyncEventSubscription` 在 Strict Mode 异步竞态下的早期卸载去重与清理。
- **真实本地后端 + Vite + 无头 Chrome (CDP) 三阶段端到端实测**（`DAAM_LLM_MODE=replay`、`DAAM_KEYRING_BACKEND=memory`、隔离 `DAAM_DATA_DIR`）：
  - **Phase A（运维 UI 全成功与失败路径）**：系统状态与保留策略（`14 天 / 6 个月`）、手动热备、总闸 `dnd -> kill`（聊天实测 0 轻调用走 L0 模板）`-> normal`、口令/主密钥快照导出（导出后口令清空、同名重复导出返回 `400`）、错误口令导入（`400`）、`schema_ver=99` 快照导入（`409 schema_version_too_new`）、`dry_run: true` 预演不落库后执行合并导入并自动刷新 Today 与 Chat 界面、脱敏诊断 ZIP 导出并核查 ZIP 及日志/存储零令牌、口令、任务隐私备注与聊天正文泄露。
  - **Phase B（总闸实时打断流式聊天）**：在真实 `create_app` + 延迟合成流中发起伴侣聊天，流式输出中切入 `kill`，实测前端消费 `chat.done(cancelled)` 立即停止生成并展示本地模板降级状态。
  - **Phase C（三窗同开托盘双重启无刷新重连 + 过期请求防覆盖）**：同时打开 `pet_window`、`bubble_window`、`workbench_window` 并注入真实 `@tauri-apps/api` 桥接：
    1. 留存旧会话尚未返回的 `GET /api/v1/system/status` 响应；关闭旧后端，在**相同端口**以新令牌与 `DAAM_SAFE_MODE=1` 重启并触发 `daam://runtime-restarted (safe_mode)`——三窗均不刷新页面完成重连，工作台显示安全模式与问题卡片；随后释放旧会话延迟响应未覆盖新状态，新令牌执行手动备份成功。
    2. 切往**新端口**、新令牌与 `DAAM_SAFE_MODE=0` 再次触发 `daam://runtime-restarted (restart)`——三窗无刷新重连并清除安全模式告警，随后新建任务与桌宠 `轻戳 -> 气泡显示` 跨窗联调均成功。
- **静态门禁、生产包、Rust 构建与 10 轮真实 Tauri/WebView2 生命周期回归**（全部通过，退出码 `0`）：
  - `pnpm --dir apps/desktop exec tsc --noEmit`
  - `pnpm --dir apps/desktop run lint`
  - `pnpm --dir apps/desktop run format:check`
  - `pnpm --dir apps/desktop run build`（Vite 48 模块，扫描 `apps/desktop/dist` 零 `//localhost`、`DAAM_AUTH_TOKEN`、`__DAAM_DEV_CONFIG__`、`chrome-dev`、`18765`）
  - `uv run --locked --offline --no-sync python scripts/check_invariants.py`（57 个生产源文件，`0 failures`：`backend` 24、`apps/desktop/src` 25、`apps/desktop/src-tauri` 8）
  - `cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --features custom-protocol`（嵌入最新 M1-S4 前端至 [daam-desktop.exe](src-tauri/target/debug/daam-desktop.exe)）
  - `uv run --locked --offline --no-sync python scripts/test_m1_lifecycle.py`（嵌入最新前端产物的真实 Tauri/WebView2 10 轮循环：5 轮 `safe_mode=false` + 5 轮 `safe_mode=true` 全部退出且 WebView2 进程零残留，外加 Job 句柄关闭回收 3 进程通过）
- **交互桌面总体验收待测**：
  - 在 `WinSta0\Default` 正常交互桌面运行最新构建的 `daam-desktop.exe`，一次性总览体验 `<private-pack>` 私有角色包切换与 `live` 对话、今日日程与打卡三窗弹窗、托盘实体菜单点击重启/安全模式重启/导出诊断包及原生 Windows DPAPI 密钥环读写。

## M1 盲审团前端单轮收口（`B5`–`B7` 与低风险 `NIT`，2026-12-09）

对应 `f63c7be` 基线上的五席盲审团前端 `BLOCKER` 收口（严格限于 `apps/desktop/src/**` 与本说明，后端/Rust `B1`–`B4` 交由 `codex` 串行收口后再统一重嵌 `custom-protocol` 与跑 10 轮生命周期）：

- **B5（停止 AI 配置失败轮询死循环）**：[`AiSettingsPanel.tsx`](src/components/AiSettingsPanel.tsx) 对齐 [`OpsHealthPanel.tsx`](src/components/OpsHealthPanel.tsx)，通过 `connectionId` 记录与 `!aiConfigError` 拦截失败重拉，并在 `validateFallbackUrl` 增加 512 字符上限校验；[`client.ts`](src/transport/client.ts) 为 `fetchAiConfig` 增加 `aiConfigSeq` 序号与 `401`/`403` 立即切 `auth_failed` 停止逻辑，为 `testAiFallback` 增加客户端在途并发锁。
- **B6（防止已达标习惯被请假盾/跳过覆盖）**：[`HabitCardsSection.tsx`](src/components/HabitCardsSection.tsx) 在 `disableShield` 与 `disableSkip` 中纳入 `summary.completed_today`，已达标当日禁止误点「使用请假盾」或「今日跳过」覆盖同一主键，并提供中文禁用提示。
- **B7（消除对话跨代与孤儿流状态撕裂）**：[`client.ts`](src/transport/client.ts) 为 `this.submittingTurn = false` 增加 `gen === this.generation` 保护，引入 `getCurrentActivePackId()` 与 `chatFetchSeqByPack` 统一当前活跃包并阻止重启/导入错包覆盖，为 `409` 孤儿进行中轮次敞开 `needsReconcile` 对账恢复；[`ChatPanel.tsx`](src/components/ChatPanel.tsx) 简化选包副作用并实时提示超 4000 字告警；[`chatState.ts`](src/chat/chatState.ts) 与 [`runtimeStore.ts`](src/store/runtimeStore.ts) 新增 `finalizeOrphanedStreamingTurns`，并在 `resetForConnect`/`reconcileChat` 中清理未落库或残余的 `streaming` 幽灵气泡与上一会话探测/预演残留。
- **低风险前端 `NIT` 收口**：[`client.ts`](src/transport/client.ts) 优先读取 `body.code ?? body.detail`、在 `reconcileFinishedTurn` 同步刷新 `fetchSystemStatus()` 并在导入失败时清零预演结果；[`OpsHealthPanel.tsx`](src/components/OpsHealthPanel.tsx) 修改导入输入/口令即清零旧预演与错误；[`BubbleView.tsx`](src/components/BubbleView.tsx) 仅在曾展示 `active_bubble` 时自动隐藏（防止「同步状态」关闭托盘手动打开的空气泡）、移除硬编码 `text-slate-100` 以遵循 `manifest.theme.text_color`、增加内滚容器防 `>480px` 裁剪；[`AvatarCanvas.tsx`](src/components/AvatarCanvas.tsx) 与 [`index.css`](src/index.css) 修正非循环 `css_sprite` 末帧 `translateX`；[`usePackAssetUrl.ts`](src/hooks/usePackAssetUrl.ts) 在 `markFailed` 立即 `revokeObjectURL`；并清理上方追踪文档中的私有包名提及。

### 验证结果（均在当前收口代码后实测，零真实模型调用）

- `node --experimental-strip-types --test`（纯函数单测）：`12/12` 通过（含新增 `finalizeOrphanedStreamingTurns` 空草稿剔除与部分文本转错误态测试）。
- 真实后端 + Vite + 无头 Chrome CDP：
  - `run_m1_s4_e2e.py`：Phase A1–A5、Phase B、Phase C1–C2 全通过（`15s`）。
  - `verify_b5_b6_e2e.py`：`B5` 实测 `/api/v1/ai/config` 返回 `503` 时停留 1.5s 仅发起 `1` 次请求（`0` 死循环）、手动点击恢复单次请求、`401` 立即切 `auth_failed` 停手；`B6` 实测单次习惯打卡达标后「使用请假盾」与「今日跳过」同步禁用且数据库保持 `check_in`。
- 静态与构建门禁：`pnpm --dir apps/desktop exec tsc --noEmit`、`pnpm --dir apps/desktop run lint`、`pnpm --dir apps/desktop run format:check`、`pnpm --dir apps/desktop run build`（Vite 48 模块 + `dist/` 零禁串扫描）及 `uv run --locked --offline --no-sync python scripts/check_invariants.py` 均通过。
