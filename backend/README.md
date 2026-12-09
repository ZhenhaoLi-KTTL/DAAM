# DAAM 后端

## M1-S4 运行状态、备份和快照交接

2026-12-08，Windows 11、Python 3.12.14。M1-S4 在 `cec38e9` 的 schema 1 上实现冻结的系统和运维接口，复用已有 `backup_history`、`app_state`、SQLite 网关、`jsonschema` 和 `cryptography`。本节供 `agy` 接入工作台。 [HTTP 契约](../docs/contracts/openapi.json) · [运维路由](ops/routes.py)

- 工作台打开时通过 `GET /api/v1/system/status` 读取状态、模型用量、最近一次仍存在的已验证备份和中文故障卡片。初次启动在后台验证或创建当日备份，界面可能先看到缺少备份，随后可刷新状态。 `PUT /api/v1/system/kill-switch` 接受 `normal`、`dnd` 或 `kill`。切入 `kill` 会取消正在生成的聊天并切到本地回复。后端先写入持久状态并结算取消，再发送 `system.health_changed`。三个窗口可根据该帧刷新状态。 [WebSocket 契约](../docs/contracts/ws_protocol.schema.json)
- `POST /api/v1/ops/backups/run` 省略请求体时创建手动备份，也接受 `daily` 和 `monthly`。SQLite 在线备份会包含已提交的 WAL 数据。文件经只读 `quick_check` 验证后发布到 `DAAM_DATA_DIR/backups/`，随后写入备份账本。启动后台任务按本机日期复查当天已有备份，缺失或损坏时补做。保留边界按本机日期计算，超过 14 天的每日备份和超过 6 个日历月的月度备份可清理，手动备份由用户保留。清理文件失败时保留账本记录供后续重试。 [备份实现](ops/backups.py) · [SQLite 在线备份 API](https://sqlite.org/backup.html)
- `POST /api/v1/ops/snapshot/export` 默认使用数据目录作用域内的 32 字节主密钥。随应用进程重启后仍要读取快照时使用 Windows 凭据库。此前测试内存 keyring 的 API 密钥只保存在应用实例内，本次改为按数据目录在同一进程内共享，使重新创建应用实例时能读取相同作用域的主密钥和 API 密钥。要迁移到另一台机器时使用 `key_mode: "passphrase"`，导出口令为 8–256 个字符。导出采用契约指定的 AES-256-GCM、随机 12 字节 nonce 和 AAD，scrypt 默认 `n=16384, r=8, p=1`，每次使用新生成的 16 字节盐。文件发布到 `DAAM_DATA_DIR/exports/`，可指定该目录下的文件名。已有文件需使用另一个名称。
- `POST /api/v1/ops/snapshot/import` 接受导出目录下的文件名或本机常规文件的绝对路径，便于读取从别处复制来的快照。先比较 schema 版本，更高版本返回 `409` 和 `detail: "schema_version_too_new"`，鉴权数据或口令校验失败返回 `400`。导入支持的 scrypt 参数需满足冻结下限，并受 `n * r <= 1,048,576`、`n * r * p <= 2,097,152` 和 128 MiB 信封上限约束，以限制外部文件的内存与计算成本。 `dry_run: true` 在内存副本中执行相同 SQLite 约束，返回预计应用与跳过的记录数。实际导入只合并六张同步表，用 `(updated_hlc, device_id)` 决定胜负，在同一事务推进本机 HLC。成功后刷新工作台和聊天数据。 [快照契约](../docs/contracts/snapshot.schema.json) · [快照实现](ops/snapshot.py)
- `POST /api/v1/ops/diagnostics/export` 将诊断 ZIP 写入 `DAAM_DATA_DIR/diagnostics/` 并返回路径。为防止 traceback 或自定义文本泄露凭据及私人内容，包内日志保留固定的运维事件、原始日志级别和遮盖标记。角色包摘要只提供来源、有效与激活标志。备份摘要去掉文件路径和 ID。诊断包不读取凭据值、MCP 运行发现文件或同步表正文。 [诊断实现](ops/diagnostics.py)

锁定、离线的 Ruff、109 项 pytest 和红线检查通过。新增运维用例使用隔离的数据目录与内存 keyring，覆盖契约响应、WS 广播、聊天取消、每日备份重验、保留边界、两种加密方式、篡改和版本拒绝、预演、事务回滚和诊断脱敏。 [运维回归测试](tests/test_ops.py)

## M1-S3 今日日程与习惯账本交接

2026-12-08，Windows 11、Python 3.12.14。后端在 M1-S2 前端提交 `35246cf` 上实现 Today、任务、时间块、例程和习惯账本。四张表及索引沿用 SQLite schema 1。所有写入和 HLC 分配都在 `Database.write()` 的同一事务内完成。Today 读取使用同一 SQLite 快照，避免日程与打卡数据来自不同提交。普通实体使用 UUIDv7，Python 3.12 的实现复用标准库随机字节并按 RFC 9562 排列版本与时间字段。[HTTP 契约](../docs/contracts/openapi.json) · [后端实现](today/service.py) · [RFC 9562 §5.7](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.7)

- 工作台通过 `GET /api/v1/today?date=YYYY-MM-DD` 读取所选日期，省略日期时使用后端本机日历日。任务包含无截止日及所选日期到期的记录。`GET /api/v1/tasks` 默认包含已完成项，传 `include_completed=false` 可隐藏 `done`。任务进入 `done` 时写 `completed_at`，离开时清空。时间块以 UTC 保存和返回，按本机日历日展示与当天有重叠的记录。时间块不包含结束时刻，因此当天零点结束的时间块属于前一天。Windows 本机时区转换对部分历史或边界日期不可用时，使用 UTC 日历日。[路由实现](today/routes.py)
- `GET /api/v1/routines` 返回可管理的未删除例程，Today 只显示启用项。首次启动且表内没有任何行时一次性写入 `routine:water`、`routine:fitness` 和 `routine:study`。喝水目标默认为 8 杯，以便逐次打卡。健身和学习均为每日一次，三个例程每周各有一枚请假盾。目标和请假盾额度可编辑。保留软删除行使启动时能够识别已经初始化过的数据库。
- `POST /api/v1/habits/check-in` 返回结算条目和所选日的汇总。Today 的 `RoutineTodaySummary` 用冻结契约中的 `entries` 字段提供该日明细。`today_total` 只累计 `check_in` 的 `value`，达到目标后 `completed_today` 才为真。请假盾可保持连续天数，周额度按所选日所在周的周一至周日结算。对已经生效的同日盾重复提交不会多扣。额度用完时，新增请假盾得到 `409`。
- 每日一次的打卡、请假盾和跳过使用同一个日结算 ID。多次打卡的客户端可为每次操作生成一个非纯数字 `client_key`，重试时沿用该值。省略该字段会分配下一数字序号并新增一次打卡，分配时保留撤销记录占用的序号。撤销通过 `DELETE /api/v1/habits/entries/{entry_id}` 软删除条目，再次提交同键会用较新的 HLC 恢复该行。[确定性键交接](../docs/contracts/m1_architecture_and_handoff.md#24-hlc-lite--deterministic-habit-key-rules)
- 提交成功后向已鉴权窗口广播 `today.updated`。`entity_id` 是变更记录的 ID，请假盾和撤销使用账本条目 ID。例程、无截止日任务、跨日时间块和跨日移动可返回 `date: null`，工作台可直接刷新当前视图。历史打卡可能影响后续连续天数和该周的额度，收到习惯账本事件时也应刷新当前视图。打卡同时使用激活角色包的分类模板、`checkin_success.default` 或 `grace_shield_used` 驱动头像与气泡。无 YAML 时使用后端内置短句。反馈完全在本地生成，AI 用量保持为零。[WebSocket 契约](../docs/contracts/ws_protocol.schema.json) · [窗口状态实现](ws.py)

锁定环境的 Ruff、101 项 pytest 和静态红线检查通过。Today 新增 21 项测试，覆盖 HTTP 与 WS 契约、软删除 HLC、默认例程重启、确定性键、并发写入、ISO 周结算和本地角色反馈。测试库使用隔离的 `DAAM_DATA_DIR` 与内存 keyring。TypeScript、ESLint 和临时副本中使用预热缓存的离线 Cargo 检查也通过。工作台接入由 `agy` 的 M1-S3 前端交接继续。[Today 回归测试](tests/test_today.py)

## M1-S2 聊天与 AI 设置交接

2026-12-08，Windows 11、Python 3.12.14。以提交 `3d3d78a` 为起点，后端已实现聊天、取消、分页、AI 配置与备用通道测试。前端接入以冻结的 [HTTP 契约](../docs/contracts/openapi.json) 和 [WebSocket 契约](../docs/contracts/ws_protocol.schema.json) 为准。

### 工作台如何接入

1. 工作台先完成 WS 鉴权，再向 `POST /api/v1/chat/turns` 提交消息。`202` 返回本轮归属的 `character_id`、用户及助手消息 ID 和起始提供方。三个窗口共享一个会话，同时提交的第二轮收到 `409`。WS 帧可能先于 HTTP 响应到达，前端应按 `turn_id` 关联，再按从零起算的 `seq` 追加文本。
2. 正常顺序为 `thinking`、`speaking`、一个或多个 `chat.delta`、`chat.done`、`idle`。以 `chat.done.full_text` 和 `provider` 显示最终结果。首个文本片段发出前可以换提供方，换用备用通道或本地模板时，结束帧给出 `status=fallback` 和 `fallback_reason`。已经输出部分回答时遇到上游错误，保留该段文本并报告 `error`。主动取消返回 `cancelled`，已结束的轮次返回 `already_finished`，未知 ID 返回 `404`。[聊天服务](ai_runtime/chat.py)
3. `GET /api/v1/chat/messages` 默认读取当前角色最近 40 条，按时间正序返回。有更早记录时，用本页首条的 `updated_hlc` 作为下一页的 `before_hlc`。切换角色后，已开始的轮次仍写入原角色，前端按受理时的角色归属更新聊天面板。助手消息与该次调用报告的用量一起提交后才通知窗口。健康接口和 WS 快照报告当前路由或最近一次聊天实际使用的提供方。[角色与聊天回归测试](tests/test_packs.py)
4. AI 设置页用 `GET` 和 `PUT /api/v1/ai/config`。初始备用通道关闭，地址和模型留空，由用户指定服务。读取凭据状态使用 `openai_compat_api_key_configured`。保存表单时省略密钥字段会保留现有密钥，传 `null` 或空串会删除。普通运行由系统 keyring 按数据目录隔离保存。`DAAM_KEYRING_BACKEND=memory` 在当前应用实例内保存，供测试和工作树使用。`POST /api/v1/ai/test-fallback` 在 live 模式下允许先测试、再开启自动降级。探测只发送固定短句，返回状态和延迟，同样受安全模式、停用开关和日限约束。[凭据存储](core/secrets.py)

### 路由、配额与运行条件

- 延续开发默认 `replay`、生产默认 `mock`。回放夹具使用 M0 探针记录的答复，分成两个确定的测试片段。`mode_override=live` 仍服从进程的 `DAAM_LLM_MODE`。配置为 `live` 时，普通聊天先走 Antigravity，再尝试已启用且配置完整的 OpenAI 兼容服务。安全模式、`kill_switch_mode=kill` 或达到日限时使用当前角色包的 L0 文本。优先读取 YAML 中对应原因的模板，缺少 YAML 时读取清单里的 `l0_templates.offline_fallback`。模型上下文包含已校验的人设、风格、示例，以及该角色最近 12 条消息（含当前用户消息）。[适配器](ai_runtime/adapter.py) · [M0 探针记录](../scripts/README.md)
- 日限默认 `light:20,planning:3,heavy:0`，可由 `DAAM_RUNTIME_DAILY_CAP` 覆盖。聊天和备用探测计入 `light`。以本机自然日汇总同档所有提供方，在 `BEGIN IMMEDIATE` 中预占一次调用，再启动外部请求。已发起的失败或取消尝试仍占一次，防止重试穿透日限。找不到可执行文件、缺少备用配置以及本地回复均不占额度。后续上报的 token 记回预占当天。备用 HTTP 关闭环境代理和重定向，每个尝试只发送一次请求。401、403、429 返回固定原因码。[配额账本](ai_runtime/quota.py) · [提供方解析](ai_runtime/providers.py)
- Antigravity 沿用 M0 已通过订阅探针的官方接口，使用默认 40 秒期限（设置范围 5–120 秒），按项目的日常聊天路由指定 `gemini-4-neon-low`。每轮在数据目录的 `run` 下新建空目录，通过 stdin 提交一条 NDJSON 消息。关闭斜杠命令与技能展开，使用会话级严格工具权限。若收到工具调用事件则结束该通道。实际输入 token 由提供方上报。Windows 辅助进程在启动提供方之前进入自己的 Job Object。取消、超时或关闭后，它持有的最后一个 Job 句柄关闭，后代进程一并退出。stdout 与 stderr 独立排空，避免子进程因管道写满卡住。[进程实现](ai_runtime/proc.py) · [模型路由决策](../docs/daam_ai_model_strategy.md) · [Google 无头协议](https://antigravity.google/docs/cli/headless/) · [Microsoft Job Object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)

### 本次验证

锁定环境下的 Ruff、80 项 pytest 和静态红线检查全部通过。红线检查扫描 39 个生产文件。Windows 合成提供方通过真实管道测试大输入、1 MiB stderr、取消、超时及父进程先退出时的后代回收。HTTP 模拟传输覆盖 SSE、JSON、401、403、429、流中断和凭据回显。开发及生产来源各五轮的真实 launcher 启停测试通过。TypeScript、ESLint 和在临时副本运行的离线 Cargo 检查也通过。模型验证全程离线，本次变更与实际订阅、OS 凭据库的端到端联调仍待真机验收。[进程测试](tests/test_ai_proc.py) · [聊天与配置测试](tests/test_chat.py) · [启停测试](../scripts/test_m0_lifecycle.py)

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
