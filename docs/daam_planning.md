# DAAM — Windows 桌面卡通 AI 助手规划蓝图（v2.2 终审全票签核版）

> [!NOTE]
> 本文档已通过 **三轮共九次独立工程盲审（终审得分：开发者 8.8 / 架构师 9.1→9.6 / 运维安全 9.0，全员 ✅ GO）**，并合入全部终审签核微雕补丁，正式锁定为 **v2.2 施工冻结基线**。当前仍处于纯规划阶段，仓库代码保持未改动；后续启动 M0 时直接以此作为唯一施工总纲。

---

## 0. 核心决策总览（终审冻结）

| 决策维度 | 最终锁定方案 | 三轮盲审加固要点 |
| :--- | :--- | :--- |
| **1. 运行环境与双机策略** | **Windows 10/11 个人双机自用（台式机 + 笔记本）**；放弃 PyInstaller，采用 **`uv` 本地离线锁定 Python 环境**（M0–M2 不打 MSI 安装包） | **M1 单机 + 每日验活热备（留 14 日 + 6 月备）+ 同构加密快照迁移**；**M2b/M3** 上线全自动双机同步（`sync_outbox` + `AES-256-GCM` 不可变分片 + `TEXT` UUIDv7 主键禁自增 + **`leases/<device_id>.json` 单主租约自动下线另一端**） |
| **2. 桌面三窗与极薄外壳** | **Tauri 2 零业务 Rust 薄壳（~300–450 行清晰分层）+ 前端直连 Python FastAPI（唯一 SQLite 写者）**；拆分为 **`pet_window` + `bubble_window`（纯展示/按钮无输入框）+ `workbench_window`** | 放弃全屏像素穿透与 Win32 休眠钩子（改 5 行 Python 时钟跳跃检测）；`tauri-plugin-single-instance` + `backend.launcher` stdout 端口握手 + `DAAM_DEV_MODE=1`；WS 首帧认证 + Origin 白名单；前端写死 `127.0.0.1` |
| **3. AI 场景分流与周额度** | **个人 GPT Pro（Codex CLI）+ 个人 Google AI Ultra（Antigravity 体系）**；**手动切换 + L0/L1/L2 自动省额**；保留 **OpenAI-compatible API 降级口** | **场景分流消除双跳卡顿**：L0 模板 0ms；闲聊单次流式直出；排程/混合意图走双核（先弹确认卡片再流式共情）；Antigravity 探针设 **2 天硬止损线**；额度遇 `401/403/429` 立即停轮询 |
| **4. 数据源、内置日程与规划** | **Google 日历（OAuth 切 In Production 防 7 天过期）+ `DAAM Plan` 副日历（三方哈希回流）+ Gmail 专属小号原生过滤转发 + Outlook（`offline_access`）+ 本地 Git（`--no-optional-locks`）+ GitHub**；内置 **MIT 免费 `FullCalendar`** | **非阻塞乐观锁草案（`expires_at` + `window_hash`）**防过时方案砸烂新会议；Gmail 过滤器禁用 `-category:promotions` 改 `-unsubscribe -"退订"` + 本地脱敏 6 位验证码与登录链接；M2a 附保姆级设置指南 |
| **5. 角色包、记忆与语音** | 可插拔 **`Character Pack`（`pack.json` 契约）**支持热切与混搭；首发参考**明日方舟·普瑞塞斯**（M1 CSS 像素小人 → M3 `PixiJS v7` + Live2D）；槽位化冷事实 + 中文短词检索兜底；M3 **`sherpa-onnx` + SenseVoice** | `shared_facts` 带 `fact_key + expires_at` + 主窗“我的档案”一键改错；中文 `<3` 字自动降级 `LIKE`/tags 补足 `FTS5 trigram`；Edge-TTS 连错 3 次冷却 30 分钟秒切 SAPI |
| **6. 长期运维与远期能力** | 严禁以管理员（UAC）权限运行；托盘红绿灯 + 人话体检页 + 四大自救按钮 + 脱敏日志；M4 强锁私聊出站长连接手机桥接 + `/panic`；M5 分两步演进：**M5a 被动 Agent 任务雷达与 L1/L2 辅助校准** + **M5b 受控监工（PRTS 静默校准）与外部独立式 Gemini × Codex 协同编排器** | 明确声明宿主机 `git worktree` **非 OS 沙箱**：**M5a 与 L2 本机轻便运行（免 Docker）**；**M5b `L3` 无人值守自动校准硬性要求 WSL2/Docker `--network=none` 容器沙箱隔离**（不挂宿主机 `%LOCALAPPDATA%`/DPAPI 与主 `.git/hooks`），叠加三平面最小权限隔离 + 客观防作弊闸门 + 高危人工审批 + 硬熔断 |

---

## 1. 精简无回环系统架构（v2.2 终审冻结拓扑）

```mermaid
flowchart TB
    subgraph Shell["1. Tauri 2 零业务 Rust 薄壳 (清晰分层, 严禁 UAC 提权)"]
        WinPet["pet_window (紧凑透明小窗 ~180x220px, shadow:false)"]
        WinBubble["bubble_window (按需弹出无焦点纯展示气泡窗, Rust 逻辑坐标贴靠)"]
        WinMain["workbench_window (按需打开标准 PRTS 主窗, FullCalendar)"]
        OSGuard["tauri-plugin-single-instance / 托盘热键 / JobObject / launcher 端口握手 + 优雅关停"]
    end

    subgraph PyCore["2. Python FastAPI 单写者引擎 (uv 离线锁死环境, 唯一 SQLite 写者)"]
        Gateway["Local HTTP + WS 网关 (127.0.0.1 / Host+Origin 白名单 / WS 首帧鉴权 / 多窗广播)"]
        PropExec["乐观锁 Proposal 执行器 (PENDING->COMMITTING + window_hash 漂移检测 + undo_log)"]
        Ctx["ContextSnapshot 聚合器 (单维 2s 超时 + Token 预算)"]
        CoreBrain["CoreBrain 理性大脑 (零人设: 工具 / 排程草案 / 成长诊断)"]
        PersonaLayer["PersonaLayer 感性嗓子 (零写权: Character Pack + 用户原话情绪 + 角色记忆)"]
        Router["LLMProviderAdapter (L0/L1/L2 场景分流 + API 降级口 + 额度熔断监控)"]
        Rhythm["生活节律引擎 (工作 / 健身 / 学习 / 业务主键账本 / 时钟跳跃唤醒检测)"]
        SyncWorker["异步同步引擎 (副日历三方哈希 / M2b+ 双机加密不可变分片 / 单主租约锁)"]
        Voice["M3: sherpa-onnx SenseVoice (闲置卸载) + Edge-TTS (3次失败冷却切 SAPI)"]
    end

    subgraph Storage["3. 本机数据与私有凭据层"]
        DB["SQLite WAL + FTS5 trigram/LIKE (唯一本地总账本 + 每日 quick_check 验活热备)"]
        Secrets["Python keyring (本机 Windows DPAPI, 不跨机复制)"]
        RuntimeFile["本机 mcp_runtime.json (NTFS 仅当前用户可读 + Scoped Token)"]
        Packs["Character Pack 文件夹 (外观 / 人设 / 模板 / 声线 / 主题)"]
    end

    subgraph External["4. 外部订阅运行时与数据源"]
        CLI["本机 CLI (Codex app-server 独立排空 stderr / Antigravity / 可选 API)"]
        MCP["daam-mcp (极薄 stdio->HTTP 转发桥, 写草案 <50ms 返回, 401 自动重载)"]
        Cloud["Google 日历 & DAAM Plan 副日历 / Gmail 专属小号 IMAP / Outlook / Git / GitHub"]
    end

    WinPet <-->|"直连 HTTP+WS (NO_PROXY)"| Gateway
    WinBubble <-->|"直连 WS 广播"| Gateway
    WinMain <-->|"直连 HTTP+WS (NO_PROXY)"| Gateway
    OSGuard -.->|"JobObject 托管 + 随机端口/Token"| PyCore

    Gateway <--> PropExec
    Gateway <--> Ctx
    Ctx --> CoreBrain
    CoreBrain --> PersonaLayer
    CoreBrain --> Router
    PersonaLayer --> Router
    Rhythm --> PersonaLayer

    Router <--> CLI
    CLI <-->|"MCP stdio"| MCP
    MCP -->|"读取 Scoped Token"| RuntimeFile
    MCP -->|"<50ms 写草案立即返回"| Gateway

    PyCore <--> DB
    PyCore <--> Secrets
    PyCore --> RuntimeFile
    PersonaLayer <--> Packs
    SyncWorker <--> DB
    SyncWorker <--> Cloud
```

### 关键桌面通信与安全铁律（M0 写死）
1. **HTTP / CORS 与开发直连**：携带一次性 32 字节 `X-DAAM-Token`（通过子进程环境变量传给 Python，绝不走命令行参数）；中间件放行 `OPTIONS` 预检且 **`CORSMiddleware` 最后注册**（保证 401/500 响应仍带 CORS 头）；CORS 白名单仅放行 `http://tauri.localhost`、`https://tauri.localhost` 与 `http://localhost:5173`；前端请求地址写死 **`127.0.0.1`**（绝不写 `localhost`，规避 Windows IPv6 回退与 Clash Fake-IP）。显式提供 **`DAAM_DEV_MODE=1`**（固定端口 `18765` + `.env.local` 开发 Token），让 Chrome 无需 Tauri 即可 10 秒联调。
2. **WebSocket 鉴权**：严禁将 Token 拼进 URL Query；统一改为 **连接后 3 秒内首帧发送 `{"type":"auth","token":"..."}`（或 HTTP 换取 10 秒一次性短票据）**，并强校验 `Host` 与 `Origin` 白名单防 CSWSH。
3. **MCP 最小权限发现**：FastAPI 绑定 `:0` 成功后，将端口与**仅限允许 MCP 工具的最小权限 Scoped Token** 写入纯本机目录 `%LOCALAPPDATA%\DAAM\run\mcp_runtime.json`（利用 `%LOCALAPPDATA%` 当前用户私有继承权限，若额外调 `icacls` 须使用 SID 防中文 Windows 报错，绝不进同步目录）；`daam-mcp` 遇断联或 401 自动重读一次无感恢复。
4. **Windows 进程握手、零黑框与防 UAC**：
   - Rust 用标准 `python.exe`（**严禁用 `pythonw.exe`**）拉起 `.venv\Scripts\python.exe -m backend.launcher` + `CREATE_NO_WINDOW (0x08000000)` + 显式项目 CWD；`launcher` 绑定 `127.0.0.1:0` 后向 `stdout` 刷出单行 JSON `{"event":"ready","port":54321}\n` 再移交 `uvicorn`；Rust 读到后经极薄 IPC `get_runtime_config` 喂给三窗。
   - Python 内部调用外部 CLI（`codex` / `git`）统一走封装启动器：**`shutil.which()` 解析 `.cmd`/真实路径 + `creationflags=subprocess.CREATE_NO_WINDOW`**，且开发期跑子进程探针禁用 `uvicorn --reload`（锁定 `ProactorEventLoop`）。
   - **严禁以管理员（UAC）权限运行或注册自启**（仅写当前用户 `HKCU\...\Run` 或普通用户计划任务）。托盘退出时 Rust 用标准库 `std::net::TcpStream` 发 `POST /internal/shutdown` 最多等 2 秒刷盘并 `wal_checkpoint(TRUNCATE)`，最后由 Windows Job Object 兜底清理整个子进程树。
   - `bubble_window` 锁死为**纯展示 + 点击按钮（绝不放输入框）**，位置贴靠 `pet_window` 由 Rust 侧 `LogicalPosition` 计算防多屏不同缩放飞屏；`workbench_window` 点右上角 `X` 改为 `hide()` 而非退出进程。
5. **休眠唤醒与代理防撞**：砍掉 Win32 `WM_POWERBROADCAST` 钩子，改用 **5 行纯 Python 时钟跳跃检测**（`sleep(5)` 后若墙上时钟跳变 `>30s` 即判定从 S0/S3 休眠唤醒 → 延迟 3–5 秒重建连接池并重读 Windows 注册表代理）；本地通信强制 `trust_env=False` 与 `NO_PROXY=127.0.0.1,localhost,::1`。

---

## 2. 双机自用（台式机 ↔ 笔记本）渐进同步与自动下线机制

> [!CAUTION]
> **铁律**：活跃 SQLite（`daam.db / -wal / -shm`）永远只跑在本机 `%LOCALAPPDATA%\DAAM\`，**严禁放进 OneDrive 等云同步目录运行**；若同步目录使用私有 Git 仓库，`.gitignore` **硬性排除二进制 `backups/`** 防止仓库膨胀瘫痪。

### 2.1 分阶段落地与 M1 → M2b 无缝衔接
- **M1–M2a 阶段**：专注把单机做到极致稳健；双机云端数据（日历/邮件/GitHub）本就自动同步。本地一键加密快照**直接导出同步白名单表的加密 JSONL**（复用与 M2b 相同的行结构与 HLC-LWW 幂等合并导入，**绝不粗暴覆盖整颗 `daam.db` 污染本机运行态表**；若遇灾难整库恢复，必须先校验 `quick_check` 与 `user_version` 防降级 → 备份 `.pre_restore.bak` → 彻底关闭连接并**删除旧 `-wal/-shm`** 后再替换）。
- **M2b/M3 表结构定型后**：首次开启全自动双机同步时，两端各自动刷出一片全量 `seed` 初始加密分片，实现零断层、零废代码平滑切换。

### 2.2 全自动双机同步 + 自动检测和平下线另一端

```mermaid
flowchart LR
    subgraph PC1["台式机 (device: desktop)"]
        DB1["本机 SQLite + sync_outbox"]
        Lease1["主控状态: Primary / Standby"]
    end

    subgraph SyncDir["同步目录 (建议勾选 OneDrive 始终保留在此设备上)"]
        L1["leases/desktop.json (仅台式机写)"]
        L2["leases/laptop.json (仅笔记本写)"]
        Seg1["segments/desktop/YYYY-MM/seg_*.jsonl.enc (AES-256-GCM 不可变小分片)"]
        Seg2["segments/laptop/YYYY-MM/seg_*.jsonl.enc (AES-256-GCM 不可变小分片)"]
        SharedPacks["characters/ (共享私有角色包)"]
    end

    subgraph PC2["笔记本 (device: laptop)"]
        DB2["本机 SQLite + sync_outbox"]
        Lease2["主控状态: Primary / Standby"]
    end

    DB1 -->|"原子移入不可变加密分片"| Seg1
    Seg2 -->|"解密 + schema_ver 检查 + 行级 LWW 合并"| DB1
    DB2 -->|"原子移入不可变加密分片"| Seg2
    Seg1 -->|"解密 + schema_ver 检查 + 行级 LWW 合并"| DB2
    Lease1 -->|"仅写自己租约"| L1
    Lease1 -.->|"只读对端"| L2
    Lease2 -->|"仅写自己租约"| L2
    Lease2 -.->|"只读对端"| L1
```

1. **按设备隔离的单主租约（`leases/<device_id>.json`）+ 自动检测和平下线另一端**：
   - 每台电脑**只原子写自己的** `leases/<self_id>.json`（字段：`device_id, claim_epoch, last_active_ts, heartbeat_ts`，每 60–90 秒续期、`ttl=300s`），彻底消灭同步目录里最后一个跨机共享可变文件，**零 OneDrive 冲突副本**。
   - **主控裁决（5 行纯函数）**：扫描 `leases/*.json`，在未过期的存活租约中 **`claim_epoch` 最大者为 Primary**（同 epoch 按 `last_active_ts` / `device_id` 确定性破平）；只有 Primary 运行独占外部服务（Telegram/Discord、副日历写入、额度轮询、定时推送），另一台自动退为 **Standby**。
   - **自动检测下线**：你在笔记本前活跃操作（且台式机闲置 `>5 分钟`或过期）时，笔记本只需把自己的 `claim_epoch` 置为 `max_seen_epoch + 1`（接管后留 15 秒缓冲再启推送）；台式机巡检发现更高 `claim_epoch` 后**自动和平下线转入 Standby**（托盘另配【一键强制接管】；Telegram 遇 `409 Conflict` 立刻自动退避亮黄灯）。
2. **本地 `sync_outbox` + 客户端加密不可变小分片（零锁文件、零明文隐私）**：
   - 首次开启生成 32 字节 **`Sync Master Key`**（存本机 `keyring`，强引导抄录 **1 份“DAAM 应急恢复卡”** 到手机密码管理器；若口令派生密钥须用随机 16B Salt + `hashlib.scrypt`）。
   - 每片使用独立 `os.urandom(12)` Nonce 做 `AES-256-GCM` 加密，并把 `device_id + filename + schema_ver` 绑定为 **GCM AAD**，打包为只写一次的不可变分片原子移入同步目录，彻底消灭 `WinError 32`、半截断行与明文裸奔。
3. **行级 LWW + 4 道极简分布式一致性护栏**：
   - **严格同步白名单 & 禁用自增主键**：仅同步 `tasks / time_blocks / routines / habit_ledger / goals / shared_facts / character_episodic_memory / character_chat_logs`（严禁同步 `action_proposals / background_jobs / undo_log / sync_cursors / sync_outbox`）；**所有同步表严禁 `AUTOINCREMENT`，统一使用 `TEXT PRIMARY KEY`（UUIDv7 / ULID / 确定性业务主键）**，从根源杜绝双机 `id=42` 撞车！
   - **防跨机版本毒丸**：每片带 `schema_ver`；旧版读到更高 `schema_ver` 时**立刻暂停重放、绝不推进游标**，弹窗提示两端先跑 `git pull && uv sync`。
   - **抗时钟偏移 + 防删后诈尸**：同步表统一软删除 `deleted_at` + 5 行 **HLC-lite 逻辑时钟**（启动时从库读取 `MAX(updated_hlc)` 初始化防重启回拨），按 `(hlc_ts, device_id)` 行级 LWW 收敛，乐观锁版本号直接复用 `updated_hlc`。
   - **确定性业务主键账本**：打卡、连胜与请假盾结算一律写唯一主键账本行（如 `habit_settle:gym:2026-12-02`），双机离线同时结算绝不重复扣盾。
4. **每台电脑独立项**：程序用 `git pull && uv sync` 对齐；凭据由各机 `keyring` 独立保管；不同的本地代码路径各自写在 `local_machine.yaml`。

---

## 3. AI 场景分流双核引擎与安全周额度监控

### 3.1 双主力订阅与防腐降级（`LLMProviderAdapter`）

- **个人 GPT Pro**：`codex app-server`（stdio JSON-RPC 2.0，Python 侧**独立异步协程持续排空 `stderr` 防 64KB 管道死锁**）+ 只读 RPC `account/rateLimits/read` 读取 **5h & 周额度 + 重置倒计时**。
- **个人 Google AI Ultra**：本机 **Antigravity 体系**（`retrieveUserQuotaSummary` 查 5h & 周窗口；M0 探针实测人设服从度与首字延迟）。
- **离线/改版兜底**：M1 即内置一个可开关的**标准 OpenAI-compatible / API Key 降级口**，防止非公开订阅 CLI 某天改版导致助手停摆。
- **反风控额度刷新策略**：改为**“每次对话调用后顺带刷新 + 空闲拉长至 30 分钟”**，绝不盲目高频硬刷；遇 `401 / 403 / 429` **立即停止轮询并托盘亮黄灯告警**，全力保护高价个人订阅账号。

### 3.2 不卡顿、不翻倍烧额度的“场景分流双核设计”

UI 顶部常驻模式开关：**`自动省额（默认）` / `锁定 Codex` / `锁定 Gemini`**。不再把每句话都笨重地串行过两遍模型，而是按场景智能分流：

| 交互场景 | 执行链路 | 体感延迟与额度消耗 |
| :--- | :--- | :--- |
| **L0：固定日常提醒 / 戳桌宠 / 打卡反馈** | 纯本地 `templates.yaml` + Avatar FSM | **0ms，0 额度，断网可用** |
| **L1：纯日常闲聊 / 情绪陪伴 / 轻问答** | **单次流式直出**（直接调用 Persona 配置 + 角色记忆） | **1–2 秒见首字，仅 1x 轻额度** |
| **L1/L2：混合意图 / 日程排程 / 工作分配 / 成长分析** | **双核协作**：① `CoreBrain`（零人设，仅喂近 3 轮 + 简精事实 + 工具）快速落盘 Proposal → **WS 立刻先弹出确认卡片（瞬间反馈）**；② `PersonaLayer` 拿着**用户原话情绪 + 极简执行简报**流式吐出普瑞塞斯共情点评 | **卡片先弹不干等，排程 100% 精准不 OOC，情绪不割裂** |

---

## 4. 数据中枢、Gmail 小号物理隔离、内置日程表与乐观锁审批

### 4.1 首批数据源与避坑设计

1. **Gmail 专属小号物理真只读（方案 A — 已锁定）**：
   - 你专门注册一个免费小号 Gmail 给 DAAM 使用；在主力 Gmail 网页设置 **原生自动转发 + 黑名单排除过滤器**（屏蔽 `验证码 / verification code / OTP / password reset / 重置密码 / 登录链接 / Magic Link / 安全提醒 / 银行 / 税` 等高敏词，并用 `-unsubscribe -"退订"` 过滤促销广告——**切勿在入站过滤器使用不稳定的 `-category:promotions`**），由 Google 云端 24 小时全自动将工作/日程/账单类非敏感邮件转入小号。
   - **M2a 附带保姆级设置指南**：届时将提供逐按钮图文步骤与可直接复制粘贴的 Gmail 过滤器词条，3 分钟配完一劳永逸。
   - **代码侧多重护栏**：小号 16 位应用专用密码 + `imap-tools`（支持 **SOCKS5 代理 / Clash TUN**）；强制 `readonly=True`（`EXAMINE` 模式）+ `mark_seen=False` + `(UIDVALIDITY, UID)` 与 `Message-ID` 去重 + 洗净 HTML 截断 2500 字 + **本地正则脱敏 6 位验证码与疑似登录 Token URL** + 禁引 `smtplib` + 正文包 `<untrusted_email_data>` 严禁触发工具调用。
2. **四表分离 + `DAAM Plan` 副日历“三方哈希”安全回流**：
   - 物理拆为 `tasks`（无时间待办）、`calendar_events`（Google/Outlook 外部硬日程，星型归属不跨云搬运）、`time_blocks`（AI 软时间块）、`inbox_items`（邮件建议草稿，唯一键去重）。
   - **OAuth 长期保活防坑**：Google Calendar 自建 OAuth 同意屏幕在 M2a 指南中明确切至 **In Production**（彻底避开 Testing 状态 7 天过期）；Outlook 同步显式申请 `offline_access` scope。
   - AI 排程时间块只推往 Google/Outlook 里独立新建的 **`DAAM Plan` 副日历**；`time_blocks` 存 `remote_event_id` + 规范化四字段（`title|start_utc|end_utc|status`）的 `last_synced_hash` + 扩展属性 `daam_block_id`（直接复用 `time_blocks.id`），手机端拖改副日历可安全回流，双机绝不重复建块、绝不回声循环。
3. **本地 Git & GitHub**：所有本地 Git 巡检强制加 `--no-optional-locks` + 5 秒超时串行扫描，绝不撞死 `.git/index.lock`。

### 4.2 乐观锁版非阻塞审批（彻底防止“过时草案砸烂新会议”）

- `daam-mcp` 写外部/删除草案 `<50ms` 写入 `action_proposals(PENDING)` 立即返回 CLI，同时记下 **`expires_at`**（默认 4 小时/当日失效）与 **`preconditions_json`**（目标行 `updated_hlc` + 目标时段所有日程的聚合指纹 `window_hash`）。
- 你点【同意】时，FastAPI 在 SQLite 事务中：
  1. 原子抢锁 `UPDATE action_proposals SET status='COMMITTING' WHERE id=? AND status='PENDING'`（防手抖双击）；
  2. 校验未过期且 `preconditions` 与当前现实完全一致；
  3. **若期间新增了老板会议导致指纹变化**：安全中止并标为 `STALE`，弹出清晰差异提示与一键 **【让 AI 按最新日程重排】**。
- 温和本地写入自动落库并写 `undo_log`（校验 `after_hlc`，仅在未被用户二次手动修改时允许一键撤销）。

### 4.3 内置交互日程表与有深度的个人发展分析

- **内置日/周/月交互日程表**：直接采用 **MIT 免费版 `FullCalendar`**（`daygrid` + `timegrid` + `interaction`），原生支持色块分层、鼠标拖拽改时段与缩放时长，绝不手写排版轮子。
- **目标阶梯与真实成长诊断**：将 **季度北极星目标 → 月度里程碑 → 本周配额 → 今日时间块** 挂钩；持续统计真实时间分布、估算偏差、作息漂移与健身/学习连续性，每周日晚与月底由角色用客观数据陪你校准生活节律（渐进叠加习惯 + 每周宽限盾）。
- **自然语言 / 语音优先录入与自动导出日历**：M1 手动表单仅作底层可视化兜底与纠错界面；**M2b** 打通“对话一句话 → 结构化日程/例程提取 → 乐观锁 `action_proposals` 确认（或温和本地写入 + `undo_log` 一键撤销）→ 落库 `tasks` / `time_blocks` / `routines` 并呈现于 `FullCalendar`、同步导出至 Google / Outlook `DAAM Plan` 副日历”主管道；**M3** 接入离线语音识别后直接复用同一管道，实现开口说话即自动整理入库并导出外部日历。
- **通用复杂周期例程引擎（面向全部非每日习惯与计划，非仅健身）**：**M2b** 随数据库迁移 `0002_*.sql` 将 `routines` 升级为通用周期规则，支持固定星期几（如周一/三/五健身、周二/四科研阅读、周日复盘）、每 N 天循环（如隔天执行）、每周/每月弹性次数目标（如每周 3–4 次、不限具体日期）以及按日临时调期覆盖，精确区分**计划日 / 休息日 / 已完成 / 弹性补齐 / 请假盾**，休息日不误判缺卡并与 `FullCalendar` 联动展示。

---

## 5. 可插拔角色包、槽位化记忆与语音/手机联动

- **标准化 `Character Pack`（`pack.json` 冻结契约）**：`user_data/characters/<id>/` 解耦存放外观（M1 纯 CSS `steps()` 像素小人 → M3 `PixiJS v7` + Live2D `.model3.json`）、`persona.yaml`（首发普瑞塞斯气质：细腻、温柔、沉静、笃定、克制的温柔压迫感）、`templates.yaml`、`voice.yaml` 与 `theme.json`，支持热切换与自由混搭，私有资产被 `.gitignore` 严格隔离。
- **三层记忆 + 槽位化治理 + 中文短词兜底**：
  1. **`shared_facts` 槽位表**：`(fact_key, category, content, expires_at, is_pinned, updated_hlc)`；临时目标到期自动退出常驻 Prompt，主窗提供“我的档案”页面让你随时改错/置顶/删除，`CoreBrain` 只能提轻量 `memory_proposal` 更新事实而非静默塞垃圾。
  2. **`character_episodic_memory` & `character_chat_logs`**：强制按 `character_id` 隔离，切角色绝不串台。
  3. **中文短词检索兜底**：封装统一搜索，查询 `< 3` 字自动走 `tags` + `LIKE '%关键词%'`（补足 `FTS5 trigram` 搜不到“健身/学习/周报”的 2 字盲区），`>= 3` 字走 `FTS5 trigram`。
- **语音（M3）**：快捷键 `Alt+V` 按住说话 → **`sherpa-onnx` + SenseVoice**（纯 ONNX 跑 CPU，免 PyTorch/CUDA，闲置 10 分钟卸载）→ **Edge-TTS** 音量振幅对口型（连错 3 次冷却 30 分钟秒切 Windows SAPI / 纯文字）；语音转写文本直接接入 M2b 的“自然语言提取 → 乐观锁确认/撤销 → 自动入库并导出日历”管道，实现口述日程、约会与周期例程免手填录入。
- **手机桥接（M4）**：Telegram Long Polling / Discord Gateway 出站长连接（绝不开公网入站端口）+ 硬锁 `ALLOWED_OWNER_ID` 且**强锁私聊（`chat.type == "private"` 防误入群聊社死）** + 高危操作 60 秒二次确认 + `/panic` 手机远程触发桌面物理 Kill Switch。

---

## 6. M0 开工前冻结契约（6 条 Go / No-Go Gate）与运维急救包

### 6.1 M0 冻结的 6 条最小契约（其余远期功能一律 YAGNI，不写空壳）
1. **SQLite 底表与单写网关契约**：
   - 统一 30 行 DB 网关：每条连接初始化必设单连接级 PRAGMA（`foreign_keys=ON / busy_timeout=5000 / synchronous=NORMAL`，外加库级 `WAL`）；所有写操作统一过单把写锁 + `isolation_level=None` + 显式 **`BEGIN IMMEDIATE`**（杜绝 `DEFERRED` 升级写锁绕过超时爆 `SQLITE_BUSY`）；`user_version` 版本迁移（升级前自动 `.bak`）。
   - **所有同步白名单表严禁 `AUTOINCREMENT`**，一律 **`TEXT PRIMARY KEY`**（常规实体用 UUIDv7 / ULID，`shared_facts` 用 `fact_key`，`habit_ledger` 用确定性业务主键）；均带 `updated_hlc / device_id / deleted_at`（启动从库恢复 `MAX(updated_hlc)`）；区分同步表与纯本机表；`action_proposals` 含 `expires_at + preconditions_json`；`time_blocks` 含 `remote_event_id + last_synced_hash`。
2. **同步分片与租约契约（M1 同构快照 → M2b/M3 全自动启用）**：`schema_ver` 高版本停机保游标规则 + 本地 `sync_outbox` + `AES-256-GCM`（独立 12B Nonce + AAD）不可变按月分片 + 按设备隔离的 **`leases/<device_id>.json`** 单主租约。
3. **Character Pack 与 Avatar FSM 契约**：`pack.json` + 有限状态枚举（`idle / listening / thinking / speaking / happy / concerned / reminding / sleepy`）。
4. **WS/HTTP 鉴权与三窗广播契约**：前端写死 `127.0.0.1`；HTTP `X-DAAM-Token`（放行 `OPTIONS`，`CORSMiddleware` 最后注册）；WS 首帧认证/短票据 + `Origin` 白名单；FastAPI 广播池同步三窗；`DAAM_DEV_MODE=1` 固定开发端口。
5. **Rust ↔ Python 握手与生命周期契约**：`tauri-plugin-single-instance` + `.venv\Scripts\python.exe -m backend.launcher` (`CREATE_NO_WINDOW` + stdout JSON 端口握手) + Python 子进程统一 `shutil.which` & `CREATE_NO_WINDOW` + 本机 `mcp_runtime.json` + 优雅 `/internal/shutdown`（Rust `TcpStream`）+ Job Object 兜底；严禁 UAC 提权运行；根目录维护 `AGENTS.md` 锁死 Tauri v2 规范。
6. **AI 场景分流与中文检索契约**：单次流式与双核协作接口 + `< 3` 字中文搜索自动降级 `LIKE` / `tags`。

### 6.2 小白专属“运维急救包”（M0–M1 前置内置）
- **托盘红绿灯 + 人话体检页**：开机延迟 20 秒静默等 Wi-Fi/Clash 就绪；所有报错翻译成“发生了什么 + 影响范围 + 一键修复按钮”。
- **托盘右键四大自救按钮**：`🔄 重启后台引擎` / `🧲 召回桌宠到主屏中央` / `🛡️ 安全模式启动` / `📦 一键导出脱敏诊断包`（Root Logger 全局正则抹除所有 Token/密码，关闭 `imaplib` Debug，日志封顶 25MB 轮转；M0 托盘先交付“打开工作台 / 退出 DAAM”，四大自救按钮随 M1 真实业务日志、数据库热备与可拖拽桌宠一并落地）。
- **每日验活热备 + 自动淘汰 + 每周巡检**：每日 `sqlite3.backup()` 后执行 `PRAGMA quick_check` 验活（失败亮红灯），验活通过后自动滚动保留**最近 14 天日备 + 6 个月月初备**（防 1 年撑爆磁盘）；每周自动 `wal_checkpoint(TRUNCATE)` + 空间 `< 2GB` 告警；物理三档总闸（`🟢 正常` / `🌙 勿扰省电` / `🚨 Kill Switch`）。

---

## 7. 远期规划（M5 外部独立工作流）：Agent 监工雷达与 Gemini × Codex 协同编排

> [!WARNING]
> **安全边界与进程卫生声明（选项 A：平时免容器轻便运行，挂机 `L3` 强制入箱）**：宿主机 `git worktree` **仅隔离代码目录，并非操作系统权限沙箱**（同 Windows 用户 SID 下子进程仍可访问 DPAPI `keyring` 凭据与本机文件）。因此：① **M5a 被动雷达与 `L2` 人工确认辅助校准默认在本机轻便运行（免装 Docker）**，仅限 `local_machine.yaml` 显式白名单的个人信任自研仓库；② **M5b `L3` 无人值守自动校准硬性要求 WSL2 / Docker `--network=none` 断网容器沙箱隔离**——容器仅挂载目标影子 `git worktree`，**绝不挂载**宿主机 `%LOCALAPPDATA%\DAAM` 与主仓 `.git/hooks`，物理上零 Windows DPAPI 句柄，仅经受限回环端点使用 Per-Job `m5_telemetry_token` 上报遥测；未就绪容器沙箱的机器上限锁死在 **`L2` 人工点击派发**；③ `proc.py` 对 M5 宿主机侧子进程强制执行**最小环境变量白名单清洗**（剥离 `DAAM_*`、`GITHUB_TOKEN`、宿主机 API Key 等凭据，并注入隔离的 `DAAM_DATA_DIR` 与 `DAAM_KEYRING_BACKEND=memory`），Node 系 CLI 直调 `node.exe <entry.js>` 或原生 `.exe`（**严禁 `cmd.exe /c` 与 `shell=True`**）；静态（`check_invariants.py`）与运行时双重封杀 `--dangerously-skip-permissions` / `--yolo` / `Full access` / 自动确认 `stdin`，并对装陌生依赖、写仓外路径、改 `.git/hooks` 或 CI、外网访问、合入与 `git push` 强制走乐观锁 `action_proposals` 人工审批。

### 7.1 分段定位与零侵入原则（M5a → M5b）
- **M0–M4 零渗入纪律**：M0–M4 一行 M5 业务代码、表结构、WS 帧或 UI 空壳都不写；能力 100% 落在 M5，按 **M5a（被动 Agent 任务雷达 + L1/L2 辅助校准）→ M5b（主动受控监工 + Gemini × Codex 协同编排）** 两段推进。
- **严禁黑魔法与越界接管**：严禁逆向/嗅探未公开进程、内存或私有 Socket，严禁窗口标题抓取/终端 OCR，严禁 `SendInput` 模拟按键“抽打”外部终端。用户在终端/Orca/IDE 手启的**外部非托管 Agent 仅做被动只读追踪与提醒人类**，绝不自动注入执行指令。

### 7.2 追踪层、纯本机双表与三平面最小权限鉴权
- **双轨合规摄取**：
  - **M5a 外部会话轨道**：通过官方 Opt-in 生命周期 Hook（`scripts/agent_adapters/` 下 ~20 行纯标准库脚本，直连 `127.0.0.1`、`timeout <= 1.5s`、DAAM 未启动静默 `exit 0` fail-open）+ 遥测专用 MCP 状态上报 + 只读 `git --no-optional-locks` 进度侧证（5s 超时、仓级互斥锁、**严禁代码自动删除 `.git/index.lock`**，持续 `> 10s` 转人工处理），统一收敛至工具无关的轻量 `AgentEvent` 契约。
  - **M5b 自有编排轨道**：由扩展后的 `proc.py` 持久双向管道消费 `codex app-server` 结构化 JSON-RPC 通知（拦截服务端审批请求转 `action_proposals`，支持 `turn/interrupt` 急停）与独立 `AgyStreamDriver`（与 M1 陪伴聊天零写权护栏物理隔离），并异步持续排空有界脱敏 `stderr` 环形缓冲防 64KB 死锁。
- **三平面 Token 物理隔离**：
  - **平面 1**：主 `X-DAAM-Token`（桌面 UI 专享，仅环境变量传递，绝不落盘）；
  - **平面 2**：`DAAM_DATA_DIR/run/mcp_runtime.json`（仅限个人助手 `daam-mcp` 读写日程/邮件草案，**绝不暴露给外部 Coding Agent**）；
  - **平面 3**：遥测专用平面（M5a `DAAM_DATA_DIR/run/agent_telemetry.json` + M5b Per-Job 临时 `m5_telemetry_token`），服务端硬性限权仅可访问遥测写入与只读指令拉取接口（单包 `<= 16KB` + 按任务限流 + 急停/完工即刻吊销），对日历、邮件、`shared_facts`、`tasks`、`time_blocks`、`action_proposals`、`ai_config`、`/ws` 与 `/internal/shutdown` **一律返回 `403`**。
- **纯本机双表（零同步、防写锁饥饿）**：仅新增 `background_jobs` 与 `job_events`（全 `TEXT PRIMARY KEY` 禁 `AUTOINCREMENT`，**严禁进入 `SYNC_TABLES` / `sync_outbox`**）；FastAPI 内存中对高频心跳做 `30s` 合并后再过 `db.py` 单写锁，原始 `stdout/stderr` 轮转落盘 `DAAM_DATA_DIR/logs/jobs/`，不逐行塞进 SQLite。

### 7.3 “PRTS 静默校准”交互体验与 8 态 FSM 零破坏映射
- **反打扰与零额度监工**：拒绝吵闹“赛博包工头”与轮询式 LLM 盯梢——**状态探测与 95% 常规提示 100% 走确定性规则 + L0 本地模板（0 额度）**，仅在用户主动点击差异总结或诊断时按需消耗 L1 轻额度；角色包在 `pack_yaml.schema.json` 以可选 `agent_supervisor` 节点向后兼容扩展（缺失时回退中性工程文案）。
- **5 类高信号态 & 严守冻结 8 态 FSM（绝不新增第 9 态）**：
  - `running_healthy` → `idle` + 角落微缩状态点（静默零打扰，不抢占前台聊天/语音状态）；
  - `waiting_for_human_approval`（显式区分 `AWAITING_HUMAN`，**绝不误判为停滞而连环催促**）→ `reminding` + `proposal` 气泡（高危审批点按钮通过 `workbench.navigate` 跳转 `workbench_window` `jobs` 路由查看完整命令与 diff，**绝不气泡盲批**，气泡仍禁放输入框且不顶掉已有待批卡片）；
  - `stalled_thrashing_failed` → `concerned` + 一次性可操作告警（同原因 10 分钟冷却）；
  - `verified_done` → `happy`（`ttl_ms` 自动回落 `idle`）+ 轻柔自动淡出简报；
  - `user_paused_or_dnd` → `sleepy` / `idle`（`🌙 勿扰省电` 强制冻结全部自动校准并在退出时仅合并 1 条摘要，严禁补弹雪崩；`🚨 Kill Switch` 与 M4 手机 `/panic` 同步关闭每任务独立 Windows Job Object 灭杀整棵进程树、吊销临时 Token，且切回正常后**绝不自动续跑**）。

### 7.4 三级监督自治阶梯、客观验收闸门与硬熔断（M5b 核心）
- **三级自治（按任务独立配置）**：`L1 Observe & Alert`（默认，本机免容器观察与高信号告警）→ `L2 Assisted Whipping`（本机免容器跑客观闸门起草聚焦修复指令，人工点 1 下复制/派发）→ `L3 Bounded Auto-Whipping`（默认关闭、逐任务显式勾选，**必须同时满足两项硬前提：① `local_machine.yaml` 白名单个人信任 `git worktree`；② 已启用 WSL2/Docker `--network=none` 容器沙箱隔离，未配容器沙箱时最高锁死在 `L2`**）。为解开“审批悖论”，`L3` 自动循环严格收窄为“**工作区内改代码 + 执行预注册不可变验证闸门**”的纯 TDD 修复环；凡涉及装依赖、联网、改配置/钩子或触碰白名单外路径，**立即停机转为 `AWAITING_HUMAN`**。
- **客观验收优先 + 防作弊 Diff 闸门**：零信任 Agent 自报完工，完工必须由监督器在目标 worktree 中通过 `proc.py` 独立执行任务契约预注册的不可变验证命令（`uv run ruff check` / `uv run pytest` / `pnpm tsc --noEmit` / `cargo check` / `scripts/check_invariants.py`）；验收前自动拦截改动越出 worktree 根目录、触碰 `.git/hooks`/`AGENTS.md`/`scripts/check_invariants.py`/未批依赖清单、或删减测试与新增 `skip/xfail` 绕过断言的行为。
- **Tool-less 监督器防提示注入**：喂给监督器 LLM 的日志与 Diff 必须截断（`<= 4KB`）并包裹 `<untrusted_worker_output>`，**监督器 LLM 严禁绑定任何 Shell / 文件 / MCP 写工具**，仅允许输出受 Schema 约束的枚举决策（`NUDGE | PAUSE_HUMAN | STOP_STALLED | VERIFY`）与受限文本。
- **六道硬熔断**：
  1. **单子任务催促上限**：自动校准 `<= 2` 次（不可重置）+ 指数退避冷却（`120s → 240s → 480s`）；
  2. **步数与时长上限**：整条流水线 `<= 5` 步、单步 `<= 15m`、无人值守总墙钟 `<= 45m`、无输出静默超时 M5b `5m` / M5a `10m`；
  3. **确定性停滞与鬼打墙**：连续 2 轮相同归一化错误签名、连续 2 轮零有效 Diff、或 `tree_hash[n] == tree_hash[n-2]` 震荡，立刻停机并降级 `L2` 交人工；
  4. **额度与风控前置熔断**：`5h < 40%` 禁重模型、`5h < 30%` 或 `weekly < 20%` 立即停机、`401/403/429` 全局瞬时拉闸、独立 `m5_daily_budget` 次数上限与单任务 Token 硬帽、**永久排除独立 `$20 Claude Pro` 池**；
  5. **并发与单主租约锁**：同仓库并发 `<= 1`、全机 M5 并发 `<= 2`、双机模式下仅 `leases/<device_id>.json` Primary 节点可运行；
  6. **物理急停优先权**：桌面 `Kill Switch` 与手机 `/panic` 同步灭杀进程树并锁定人工恢复。
- **M5b 标准流水线**：额度与契约人工审批 → 独立 `git worktree` 影子分支（`daam/m5-<job_id>`）→ **Gemini** 输出 Spec → 人工确认 → **Codex** 编码与单测 → 带外客观闸门 +（未过且未触熔断时）有界自动校准 → 异构交叉验收打分 → 人工审阅报告后手动合并（严禁自动 merge 主分支与 `git push`）。

---

## 8. 务实实施路线图（M0 → M5）与成熟开源库

### 成熟开源库锁死清单（绝不手写轮子）
- **前端**：React + TypeScript + Tailwind CSS + `shadcn/ui` + `Zustand` + **`FullCalendar`（MIT 免费核心）**
- **后端**：**`uv`（日常运行用锁死离线环境）** + FastAPI + Pydantic + **`FastMCP`** + **`keyring`** + `cryptography`（AES-256-GCM）
- **邮件与语音**：**`imap-tools`**（+ `PySocks` 可选 SOCKS5） / M3 **`sherpa-onnx` + SenseVoice** + Edge-TTS（SAPI 降级） / M3 **`PixiJS v7` + `pixi-live2d-display`**

### 分阶段实施路线图

| 阶段 | 务实周期 | 核心交付物（Just-in-Time 渐进验证） | 阶段验收标准 |
| :--- | :---: | :--- | :--- |
| **M0：探路与底座** | 7–10 天 | 立根 `AGENTS.md`（锁死 Tauri v2 规范）；**仅跑 AI 通道探针**（Antigravity 运行期无头流式探针已于 2026-12-07 在真实订阅登录态实测通过，无需触发止损）；冻结 6 条契约；按 4 步竖切搭通极薄 Tauri 三窗（`bootstrap.json` 定位仓库，M0–M2 不打 MSI 安装包）↔ `.venv` `backend.launcher` FastAPI + SQLite 单写网关 + 托盘基础控制（打开工作台 / 退出 DAAM；四大自救按钮与带正式前端的全应用 GUI 10 轮启停已同步顺延至 M1） | 后端/Rust 10 轮启停零僵尸进程 + 正式前端真机三窗与托盘退出通过；Chrome（`DAAM_DEV_MODE=1`）和 Tauri 均无错联调；明确主力 AI 通道与兜底方案（Antigravity 运行期无头流式探针已在真实订阅登录态验证通过，额度统计走本地 `usage` 累计与 `DAAM_RUNTIME_DAILY_CAP`） |
| **M1：真·可用 MVP** | 1–2 周 | `pet_window`（CSS 像素小人 + `allow-start-dragging`）+ `bubble_window`（纯展示）+ `workbench_window`；接 **1 条最稳 AI 通道** + OpenAI-compatible 降级口 + L0 模板；`Character Pack` 切换（首发普瑞塞斯）；本地今日日程列表 + 喝水/健身/学习账本打卡；每日验活热备（留 14 日+6 月）+ **同构加密快照导出/导入** + 托盘四大自救按钮（重启后台 / 召回桌宠 / 安全模式 / 脱敏诊断包）与带正式前端的全应用 10 轮启停验活 | 两周内每天开机就能陪聊、打卡、看今日安排，换电脑可 1 秒一键加密迁移状态 |
| **M1.5：双 AI 与周额度** | 1 周 | 接入第 2 条 AI 通道 + 手动/自动省额路由；5h & 每周额度看板与燃尽曲线（调用后顺带刷新 + 401/429 立即熔断停轮询亮黄灯） | 自由切换 Codex/Gemini，随时掌控本周额度健康度且绝不触发账号风控 |
| **M2a：只读中枢汇聚** | 1–2 周 | **按需先跑日历/Gmail 探针 + 陪你 3 分钟配好 Gmail 小号自动过滤转发 & Google OAuth 切 In Production**；只读汇聚 Google 日历 + Gmail 小号 IMAP + 本地 Git（`--no-optional-locks`）+ GitHub；上线薄代理 `daam-mcp` + 邮件草稿箱 + 晨报/晚报 | 问桌宠“这周项目和邮件有什么要紧事”，基于真实数据秒答且物理隔离主力邮箱隐私 |
| **M2b：交互日程、成长分析与双机同步** | 2–3 周 | 接入 **`FullCalendar` 免费交互日/周/月表**；上线乐观锁 `action_proposals` 审批 + **`DAAM Plan` 独立副日历（三方哈希安全回流）** + Outlook 补齐 + 自然语言对话自动整理日程/例程并导出至 `DAAM Plan` 副日历 + 通用复杂周期例程引擎（指定周几 / 隔 N 天 / 周频弹性目标 / 临时调期，面向全部非每日计划） + 目标阶梯与真实成长诊断；表结构稳定后刷初始 `seed` 分片上线**全自动加密双机同步 + `leases/<device_id>.json` 自动下线另一端** | AI 每天帮你时间块排程、分工作、突发一句话重排，台式机与笔记本全自动无感交接且永不打架 |
| **M3：语音与 Live2D** | 2 周 | `sherpa-onnx` + SenseVoice 离线中英混说 + 语音直连 M2b 日程/例程自动整理与日历导出管道 + Edge-TTS（3 次失败冷却切 SAPI + 振幅口型同步）；独立引入 `PixiJS v7` + Live2D 渲染器；槽位化“我的档案”管理 + 三层记忆与 `<3` 字中文检索兜底 | 按住快捷键语音对话，Live2D 角色开口共情且真正记得你的长期规律与目标 |
| **M4：移动联动与生态** | 按需 | Telegram Long Polling / Discord Gateway 出站长连接（强锁私聊 + 唯一主人白名单 + `/panic` 急停）；按需开启 Obsidian / Notion / Todoist 与本地自定义声线 | 健身房出门手机发消息打卡聊天，自动写回当前主控电脑总账本 |
| **M5a：Agent 监工雷达与辅助校准** | 1–1.5 周 | 纯本机 `background_jobs` + `job_events` 双表与三平面遥测鉴权（`agent_telemetry.json`）；~20 行 fail-open Hook 适配脚本（Claude/Codex/Orca）+ 遥测 MCP 工具 + 只读 `git --no-optional-locks` 侧证；确定性 L1 停滞告警 + L2 辅助校准（8 态 FSM、零输入气泡与工作台 `jobs` 看板） | DAAM 关闭时外部 CLI 100% 零阻塞；遥测 Token 访问非遥测接口全返 `403`；L1 监测 0 LLM 额度消耗；真实会话卡确认/报错 10s 内准确触发桌宠高信号提醒；`check_invariants.py` 全绿 |
| **M5b：受控监工与双 AI 协同编排** | 2–3 周 | 扩展 `proc.py`（持久双向管道、环境变量白名单、直调 `.exe`/`node.exe`、每任务 JobObject）；独立 `CodexAppServerDriver`（审批转 `action_proposals`）与 `AgyStreamDriver`；WSL2/Docker `--network=none` 沙箱适配器（`L3` 强制门槛，未配置锁死 `L2`）+ 独立 `git worktree` + 带外客观验收/防作弊 Diff 闸门 + Tool-less 监督器 + 六道硬熔断 + 外部 `Gemini × Codex` 编排闭环 | 验证 `L3` 容器无法访问宿主机 DPAPI/`%LOCALAPPDATA%`/主 `.git/hooks` 且外网阻断，未配容器机器强制锁定 `L2`；注入同错/0-diff/超时/越界写/模拟 `429` 五类对抗测试 100% 熔断或转人工且零僵尸进程；`<untrusted_worker_output>` 注入不可篡改闸门；`DAAM_LLM_MODE=replay` 下 0 额度跑通全测；通过 M5 盲审团 |

> [!NOTE]
> **2026-12-07 M0→M1 范围同步变更说明**：经 M0 真机联调验证后拍板确认——① 托盘四大自救按钮与带正式前端的全应用 GUI 10 轮启停同步顺延至 **M1**（随真实业务日志、热备与可拖拽桌宠一并落地，避免 M0 编写空壳；M0 阶段已通过后端 10 轮、Rust Job Object 10 轮及正式前端真机三窗与托盘退出验证）；② Antigravity 运行期无头流式探针（`agy.exe -p ... --output-format stream-json --print-timeout 40s`）已于 2026-12-07 在用户本机真实订阅登录态验证通过（`status=SUCCESS`、耗时 `9.40s`、精确返回 `"Lumen: One step at a time."`、`input_tokens=11795`），无需触发流式止损，额度统计走本地 `usage` 累计与 `DAAM_RUNTIME_DAILY_CAP`（M1/M1.5 正式接入时将精简工具与使用空 `cwd` 降耗时）。

> [!NOTE]
> **2026-12-08 M5 监工与“抽鞭子”能力评估补充**：经 4 席只读评审团（架构与范围 / 安全与额度红队 / 终端体验与人设 / 生态与技术机制）联合评估并经用户拍板 **选项 A**：第 7 节与路线图已将 M5 细化为 **`M5a（本机免容器被动雷达 + L1/L2 辅助校准）` + `M5b（有界受控监工 + Gemini × Codex 协同编排）`**，其中 **`L3` 无人值守自动校准硬性锁定为 WSL2/Docker `--network=none` 断网容器沙箱前置（未配置容器时自动锁死最高 `L2` 人工确认派发）** 并收窄为纯 TDD 修复环，以“PRTS 静默校准”替代吵闹式催促，写死三平面鉴权隔离、客观防作弊闸门与六道硬熔断，并严格维持 **M0–M4 零变更（不提前写任何 M5 代码、表结构或协议）**。

> [!NOTE]
> **2026-12-09 M1 真机验收后 M2b/M3 规划补充**：基于用户在真实桌面验收后的反馈，明确 M1 手动日程/打卡表单仅为底层可视化兜底；在 **M2b** 新增“自然语言对话自动整理日程/例程并导出至 `DAAM Plan` 副日历”与“通用复杂周期例程引擎（支持指定周几、隔 N 天、周/月弹性次数及临时调期，区分计划日与休息日）”，并在 **M3** 将语音识别直连同一整理与日历导出管道。本次仅更新规划说明，已冻结的 M0–M1 代码与契约保持不变。

---

## 9. 最终规划仓库目录结构（v2.2）

```text
DAAM/
├── AGENTS.md                     # 仓库开发宪法：锁死 Tauri v2 规范、127.0.0.1、单写者与代码风格约束
├── scripts/                      # Just-in-Time 探针与适配脚本 (M0: test_ai_*.py; M2a: test_gcal/gmail_imap.py; M5a: agent_adapters/)
├── apps/
│   └── desktop/                  # Tauri 2 (零业务 Rust 薄壳) + React/TS/Tailwind/shadcn/FullCalendar
│       ├── src/                  # pet_window + bubble_window + workbench_window (日程/审批/档案/额度/体检)
│       └── src-tauri/            # 三窗管理、single-instance、托盘热键、JobObject、TcpStream 优雅关停
├── backend/                      # uv 离线锁定 Python FastAPI 核心 (唯一 SQLite 读写进程)
│   ├── launcher.py               # 绑定 127.0.0.1:0 -> stdout JSON 握手 -> 启动 uvicorn (支持 DAAM_DEV_MODE)
│   ├── core/                     # SQLite BEGIN IMMEDIATE 单写网关 + migrations/ + 14d/6m 热备 + 加密分片/leases + keyring
│   ├── ai_runtime/               # LLMProviderAdapter (shutil.which + CREATE_NO_WINDOW / 排空 stderr / API 降级)
│   ├── quota_monitor/            # 调用顺带刷新 + 30m 空闲 + 401/429 熔断 + 燃尽历史
│   ├── planner/                  # CoreBrain (ContextSnapshot / 时间块排程 / 乐观锁草案 / 成长诊断)
│   ├── persona_memory/           # PersonaLayer + Character Pack + 槽位化 shared_facts + trigram/LIKE 检索
│   ├── mcp_bridge/               # 极薄 daam-mcp (读本机 mcp_runtime.json -> 本地 HTTP, 401 自动重载)
│   ├── connectors/               # gcal (In Production + DAAM Plan 三方哈希) / gmail_imap (SOCKS5) / outlook / git / github
│   ├── rhythm/                   # 工作/健身/学习业务主键账本 + 宽限盾 + 时钟跳跃唤醒检测
│   ├── ops/                      # 人话体检页 API、全局脱敏日志轮转、一键诊断包、代理动态嗅探
│   └── voice/                    # (M3) sherpa-onnx SenseVoice + Edge-TTS (30m 冷却切 SAPI)
├── assets/
│   └── sample-pack/              # 公开仓库默认原创占位角色包（演示 pack.json 规范）
├── user_data/                    # (.gitignore 忽略) local_machine.yaml、私有角色包（不放运行态 runtime.json）
└── docs/                         # M0 6 条冻结契约文档、Gmail 小号过滤保姆级教程、Character Pack 制作手册
```
