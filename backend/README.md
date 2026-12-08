# DAAM 后端

## M1-S1 后端交接

2026-12-07，Windows 11、Python 3.12。下列实现和验证对应 [M1-S1 冻结交接](../docs/contracts/m1_architecture_and_handoff.md)。下方 M0 记录保留当时的决定和验证结果。

- [SQLite 网关](core/db.py) 在 launcher 写出 ready 事件前执行 [0001 迁移](core/migrations/0001_init.sql)。旧库的 `user_version=0` 时先用 SQLite Online Backup 生成 `daam.db.bak`，通过 `quick_check` 后替换备份。备份读取已提交的数据库和 WAL 页面。DDL 与 `user_version=1` 一起提交，迁移出错则回滚。新库直接建表，高于版本 1 的数据库会阻止启动。回退时先停后端，再使用预迁移备份恢复旧数据库。 [Python 3.12 sqlite3 文档](https://docs.python.org/3.12/library/sqlite3.html)
- [HLC](core/hlc.py) 使用冻结的 13 位 UTC 毫秒、4 位计数和设备 ID。设备 ID 生成一次并保存到 `app_state`。启动时从六张同步表的最大时间戳与 `app_state.last_hlc` 中取较新值。写入同步记录的调用方在同一写事务里调用 `Database.next_hlc(connection)`，使时间戳和记录一起提交。时钟回拨时递增计数，计数满时推进一毫秒，保持字符串排序与写入顺序一致。
- [角色包加载器](persona_memory/packs.py) 启动时读取公开示例和 `user_data/characters` 下的用户包。包或 YAML 校验失败时，列表保留带 `validation_error` 的条目，切换和资源接口只使用有效包。示例包先加载，用户包按目录名排序，重复 ID 中第一个有效包可用。已保存的包失效时选择第一个有效包并保存。全部失效时列表和快照以 `unavailable` 满足非空 ID 契约，此时没有激活条目。清单未声明伴随文件字段时检测同名 YAML，声明 `null` 时视为没有该文件。修改清单或 YAML 后重启后端即可重扫。
- [角色包接口](app.py) 通过 `GET /api/v1/packs` 提供清单和当前选择，`POST /api/v1/packs/active` 接受 `{"pack_id":"…"}` 并在写入成功后广播 `pack.switched`。前端可直接使用切换响应中的清单，收到其他窗口触发的 `pack.switched` 时可刷新列表。资源接口只响应契约列出的四类图片，拒绝路径穿越、盘符、设备名、符号链接和目录联接。前端用 `X-DAAM-Token` 获取图片响应并转换为 Blob URL。成功响应带 `Cache-Control: no-store`。普通 HTTP 请求和浏览器预检都检查 Host 与 Origin。开发端口变量为空时使用冻结默认值。
- [L0 窗口消息](ws.py) 由一份共享状态驱动。轻戳用 YAML 的 `poke` 文本和可选表情，单击用 YAML 的 `greeting`，缺少 YAML 时读取清单中的同名模板。双击广播 `workbench.navigate` 到 `today`，前端可调用桌面命令打开工作台。拖动开始和结束分别广播 `listening` 与 `idle`。气泡显示后持续到当前气泡的确认、关闭或替换操作。两个按钮分别使用 `acknowledge` 与 `dismiss`，旧气泡的操作不会改变当前气泡。新快照带当前头像、气泡和 `active_provider=l0_template`，`DAAM_SAFE_MODE=1` 时报告 `safe_mode=true`。
- [依赖与锁](../pyproject.toml) 按批准范围新增 PyYAML 和 cryptography。角色包在启动时需要原在开发组的 jsonschema，因此把现有校验器移到运行依赖。离线锁定的 PyYAML 为 6.0.3。cryptography 原作为 Linux 间接依赖锁定在 51.0.1，本机只缓存了可以在 Windows CPython 3.12 安装的 50.0.2 wheel，因此用该版本生成统一锁文件。解析使用已有缓存的包索引和 wheel 元数据，临时解析配置已移除。标准 `uv lock --offline` 和 `uv sync --locked --offline` 随后通过。 [uv 依赖解析文档](https://docs.astral.sh/uv/concepts/resolution/)
- [静态检查](../scripts/check_invariants.py) 将 Rust 字符字面量与 Python、JavaScript 和 SQL 的单引号用法分开识别，Rust 生命周期和 JSX 文本里的撇号无法跨行吞掉注释。回归测试直接检查诊断行号。Ruff、58 项 pytest、契约与红线检查均通过。真实 Python launcher 的 10 轮启动和退出通过，开发与生产来源各五轮。

## M0 后端启动、鉴权与退出

2026-12-07，Windows 11。以下实现在 `487aee1` 的 Python 工具链和冻结契约基础上落地，供 Tauri 与前端在下一轮串行交接时接入。端口、握手消息和 WebSocket 帧以 [运行期 IPC 契约](../docs/contracts/runtime_ipc.json) 和 [WebSocket 契约](../docs/contracts/ws_protocol.schema.json) 为准。

## 已实现并验证

- [`launcher.py`](launcher.py) 由 `.venv\Scripts\python.exe -m backend.launcher` 启动。启动器先验证配置，绑定独占的 `127.0.0.1` socket 并初始化 SQLite，然后监听该 socket，向标准输出写一行不含凭据的 `ready` JSON，再交由 Uvicorn 接收连接。监听发生在写出 `ready` 前，避免调用方收到端口后立刻访问时遇到尚未监听的窗口。Uvicorn 使用已锁定的 `websockets-sansio`、64 KiB 消息上限和 1 秒优雅停止超时。禁用代理头和访问日志，避免把本机请求误认作代理转发，也避免记录被拒请求的 URL。 [Uvicorn 设置](https://uvicorn.dev/settings/)
- [`config.py`](config.py) 从进程环境读取配置。`DAAM_AUTH_TOKEN` 必须是 64 位小写十六进制字符，格式错误会阻止启动。优先使用 `DAAM_DATA_DIR`，未设置时使用 `%LOCALAPPDATA%\DAAM`。`DAAM_DEV_MODE=1` 时默认端口为 `18765`，允许 `DAAM_DEV_PORT=0` 供测试分配临时端口。生产总是分配临时端口。生产来源为 `http://tauri.localhost` 和 `https://tauri.localhost`，开发额外允许 `http://127.0.0.1` 和 `http://localhost` 上的 `DAAM_VITE_PORT`，默认 `5173`。`DAAM_LLM_MODE` 在开发默认 `replay`，生产默认 `mock`，用于向窗口报告配置。当前后端没有模型调用入口。测试显式设置临时状态目录和 `DAAM_KEYRING_BACKEND=memory`。
- [`app.py`](app.py) 提供 `GET /health` 与 `POST /internal/shutdown`。后端校验 Host、显式提供的 Origin 和 `X-DAAM-Token`。预检无需令牌。CORS 在路由和鉴权完成后包在整个应用最外侧，这样 FastAPI 生成的 500 响应也能带上允许来源的响应头。管理关闭请求通过后先返回 `202`，再通知窗口、关闭会话并请求 Uvicorn 退出。 [Starlette 全局 CORS](https://starlette.dev/middleware/#corsmiddleware-global-enforcement)
- [`ws.py`](ws.py) 在建立会话前核对 Host、Origin 和冻结的禁用查询参数，拒绝时仅完成握手以送达约定的 `4003` 关闭码。有效连接须在 3 秒内发送 `auth`。收到 `window.ready` 或 `state.sync_request` 后返回初始快照。`ping` 返回 `pong`，三窗退出时收到 `system.shutdown` 和 `1001`。同一个窗口连接的发送与关闭串行化，避免状态响应与关闭帧交叠。`pet.interact` 和 `bubble.action` 返回当前不可用的协议错误。 [FastAPI WebSocket](https://fastapi.tiangolo.com/advanced/websockets/)
- [`core/db.py`](core/db.py) 独占 SQLite 连接创建。连接启用 `foreign_keys=ON`、`busy_timeout=5000` 和 `synchronous=NORMAL`，库启用 WAL。写入用进程内共享锁和 `BEGIN IMMEDIATE`，异常回滚。初始化只建立数据库，本次还没有业务迁移。退出先执行 `wal_checkpoint(TRUNCATE)`，再清理同一数据目录 `run/` 下残留的 MCP 发现文件。等 MCP 读写接口落地后再生成带独立作用域令牌的发现文件。
- Rust [`shutdown.rs`](../apps/desktop/src-tauri/src/shutdown.rs) 使用冻结的 `std::net::TcpStream` 发送 `app_exit`，由调用方传入进程退出共用的绝对截止时间。函数按同一个截止时间限制连接、写入和读取，仅接受 HTTP 200 或 202。关停请求本身不需要引入 Rust HTTP 客户端。
- [`pyproject.toml`](../pyproject.toml) 的 pytest 配置新增 `pythonpath = ["."]`，让 `uv run pytest` 从根目录解析源码。异步 fixture loop 显式使用 `function`，避免上游默认范围变化影响已有测试。依赖和锁文件沿用 Day‑1。

## 验证记录

- `uv run --locked --offline --no-sync ruff check` 和 `uv run --locked --offline --no-sync python scripts/check_invariants.py` 通过。红线检查扫描 6 个生产 Python 文件和 1 个 Rust 文件，前端目录尚未创建。契约和示例包照常通过。
- `uv run --locked --offline --no-sync pytest` 通过 13 项测试，覆盖环境优先级、WAL 和并发事务提交、回滚、CORS 的 401、403、500、首帧超时和三窗关闭。[测试用例](tests/test_runtime.py) 通过锁定的 `httpx` 调用 `TestClient`，Starlette 发出未来将弃用此集成的提示。受管执行器下的 pytest 缓存写入也可能提示权限问题，测试断言和退出码仍通过。
- [`test_m0_lifecycle.py`](../scripts/test_m0_lifecycle.py) 从父进程启动真实 launcher。前五轮用开发来源，后五轮用 Tauri 生产来源。每轮校验单行握手 schema、HTTP 和 WS 的真实请求、发现文件清理、入口进程的退出码，以及握手中 Python 工作进程的 Windows 同步句柄。第一次实跑发现 `.venv\Scripts\python.exe` 的入口进程 PID 可以不同于解释器的握手 PID，随后改为分别验证两个进程的退出。十轮最终通过，全程使用隔离状态和 `replay`。

```text
PASS cycle 1/10 (dev): shutdown and exit in 180 ms
PASS cycle 2/10 (dev): shutdown and exit in 221 ms
PASS cycle 3/10 (dev): shutdown and exit in 228 ms
PASS cycle 4/10 (dev): shutdown and exit in 236 ms
PASS cycle 5/10 (dev): shutdown and exit in 240 ms
PASS cycle 6/10 (prod): shutdown and exit in 223 ms
PASS cycle 7/10 (prod): shutdown and exit in 237 ms
PASS cycle 8/10 (prod): shutdown and exit in 245 ms
PASS cycle 9/10 (prod): shutdown and exit in 252 ms
PASS cycle 10/10 (prod): shutdown and exit in 227 ms
```

- Rust 1.100.1 使用 `rustc --edition 2021 --test apps/desktop/src-tauri/src/shutdown.rs` 编译独立测试，2 项通过。临时可执行文件以环境变量接收令牌，调用同一模块向真实 Python 后端发起关停。客户端收到 `system.shutdown` 和关闭码 1001，Windows 工作进程在 2 秒内退出。

## 桌面接入待验证

- 后端交接时确认了 Windows 虚拟环境中的 PID 差异，因此拟在创建进程时分配 Job，避免先启动、后分配的竞态。用户随后批准四项 Rust 依赖，Tauri 已实现这一方案，并用真实进程和临时 WebView2 页面通过验证。依赖版本、Rust 闸门和窗口测试见 [M0 Tauri 薄壳](../apps/desktop/src-tauri/README.md)。
- 实际桌面前端及 Chrome 联调、M0 封板审查，以及 Day‑2 Antigravity 订阅止损判定仍待完成。Day‑1 的已知约束见 [AI 探针记录](../scripts/README.md)。
