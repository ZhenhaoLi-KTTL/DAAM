# DAAM 多模型实战选型、Orca 协作与阶段盲审规程（v2.3）

> [!NOTE]
> 本文档独立于工程基线 [daam_planning.md](./daam_planning.md)（v2.2），与仓库最高操作宪法 [AGENTS.md](../AGENTS.md) 配套使用（若环境变量覆盖、WS 首帧鉴权或熔断阈值与 v2.2 默认值存在差异，以 `AGENTS.md` 为准）。v2.3 已吸收 **5 视角战略盲审 + 4 视角 M0 发射前终检** 共识，覆盖你的**三份个人订阅（Google AI Ultra + OpenAI GPT Pro + 独立 \$20 Claude Pro）**、Windows 原生 Orca 爬坡节奏、开发/运行额度硬隔离，以及**里程碑多角色 Sub-agent 盲审团（Milestone Review Board）**机制。

---

## 1. 核心定性：三订阅分层 + 分阶段爬坡

* **为什么必须分层交替**：单模型写全栈（Tauri 2 Rust + React + Python FastAPI + SQLite + 双机加密同步 + 语音）容易陷入盲区与隧道视野；异构交替既能互补短板，又能让 Google AI Ultra 与 GPT Pro 两边的 5h / 周额度轮流回血。
* **为什么独立 \$20 Claude Pro 必须收口为“手术刀”**：\$20 Pro 的 5h 滚动窗远窄于 Ultra/GPT Pro；若交给它跑长循环代理编码或全仓扫描，10–15 轮即打穿。它最值钱的用法是 **短上下文高精度输出**：私有角色包普瑞塞斯人设台词精修（落入 `.gitignore` 忽略的 `user_data/characters/`）、指定小范围短文审校与盲审。
* **日常别常开 `Gemini 4 Carbon` / `GPT-6.2 Astra`**：把它们当“主任医师 / 首席架构师”而非施工队长——只有定全局架构、啃 Win32/并发硬骨头、或主力连修 2 轮无果时才请出，**单次升级硬上限 3 轮，解决即切回主力**。
* **严格区分“开发期 `agy`”与“运行期 Antigravity 2 天止损线”**：你在 Orca 里用 `agy` 写代码属于**开发期**；DAAM 软件后台无头调用本机 Antigravity 通道属于**运行期**（仅测官方公开可控接口，严禁逆向未公开本地服务）。若 M0 前 2 天运行期探针触发止损，开发期照常使用 `agy`，运行期立即切换为 **`Codex Sol` + `OpenAI-compatible API 降级口` + `L0` 模板** 推进 M1，绝不卡死主线。

> **一句话黄金口诀（选项 C）**：
> **M0 先单目录串行由 `agy`（`Orchestrator: Neon + Hydrogen`）统筹契约/前端与 `codex`（`GPT-6.2 Sol`）专写后端/Rust/探针；M1 单目录串行接力；M2 契约冻结后再开 Orca 双 Worktree 并行；`claude`（\$20 Pro）专精 `user_data/characters/` 私有普瑞塞斯人设与关键盲审；遇大里程碑封板则召唤“多角色 Sub-agent 盲审团”破除隧道视野！**

---

## 2. 分阶段协作节奏与目录所有权（Windows 原生 Orca：`L:\DAAM`）

### 2.1 三阶段爬坡路线（防 0 代码过度工程化）

| 阶段 | Orca 使用方式 | 主力分工 | 明确不做（省心流） |
| :--- | :--- | :--- | :--- |
| **M0 破冰期**<br>（Day 1–10） | Orca 打开 `L:\DAAM` 主目录当统一终端 + Diff 台，**严格单目录串行**（同刻只开 1 个 CLI，切换必 `git commit`，**不开并发 Worktree**） | **`agy`（`Orchestrator: Neon+Hydrogen`）** 统筹架构/根配置/契约起草/前端与占位 `sample-pack/pack.json`；**`codex`（`Sol`）** 专写 `backend/`、`src-tauri/`、`scripts/`（含探针与 `check_invariants.py`）与 pytest | 不开多 worktree；不动用独立 `claude` CLI；不做日常互审（只跑机器闸门） |
| **M1–M1.5 MVP**<br>（W2–4） | 仍在 `L:\DAAM` 主目录，保持**单目录串行接力**（同刻只跑 1 个 CLI） | `agy` 写前端/贴截图调 UI → `git commit` ↔ `codex` 写后端/连接器/单测 → `git commit`；**一次性唤醒 `claude` 15 分钟**在 `.gitignore` 忽略的 `user_data/characters/priestess/` 写私有普瑞塞斯人设 | 仍不开并发 worktree；互审仅在 M1 / M1.5 封板时跑 1 次盲审团 |
| **M2a–M2b+ 并行期**<br>（契约冻结后） | 先在 `main` 冻结 `docs/contracts/` 4 份契约 + `0001_init.sql`（→ `generated.ts`）并打 tag（`contract-m2-v1`），再开 Orca 最多 **2 个并行 Worktree**（短路径 `L:\wt\daam`） | `wt-ui`（`agy`：FullCalendar / 审批流 / 档案 UI）**并行** `wt-core`（`codex`：GCal / Gmail IMAP / 双机加密同步）；`L:\DAAM\.handoffs\` 轻量交接卡 + `orca.yaml` 自动隔离端口/数据目录 | 仍禁止默认常开 `Carbon`/`Astra`；遵守 **15 分钟工具熔断**（修编排环境超 15 分钟立刻退回单终端写代码） |

### 2.2 四通道精准职责与目录所有权（严禁越界）

| 通道（独立配额池） | 独占写权路径 | 开发期（Build-Time）职责 | 运行期（Runtime）职责 | 严禁事项 |
| :--- | :--- | :--- | :--- | :--- |
| **`agy`（Google AI Ultra 原生池）** | `apps/desktop/**`（不含 `src-tauri/**`）、根配置（`.gitignore`/`bootstrap.json`/`orca.yaml`/`.env.example`）、`docs/contracts/**` 起草、M0 占位 `assets/sample-pack/pack.json` | M0 统筹与契约、`Orchestrator` 批改、`Neon` 看截图调 UI/FullCalendar、`Carbon` 全局架构拍板 | 若通过 M0 2 天运行期探针：`Hydrogen` 扛轻提醒/邮件抽取、`Neon` 扛 L1 闲聊与周复盘、`Carbon` 仅限月复盘（未过探针则停用） | 禁长会话不新开线程致上下文滚雪球；禁越界改 `backend/`/`src-tauri/` |
| **`codex`（OpenAI GPT Pro 池）** | `backend/**`、`apps/desktop/src-tauri/**`、`scripts/**`、`pyproject.toml`/`uv.lock`/`Cargo.*` | FastAPI、SQLite 单写网关、Rust 薄壳握手、探针与连接器、pytest 闭环；里程碑盲审团时以只读异构席位审 `git diff`；`Astra` 专破底层硬坑 | `CoreBrain` 严格 JSON 排程（仅 `Sol`）；若 Antigravity 探针止损，同步兜底常规运行期任务 | 禁默认开 `Astra`；禁让 `Sol` 演深度中文人设 |
| **Antigravity 内置 Claude 池（Ultra 第三方窄池）** | 无独占目录（用户显式触发） | 需看代码上下文的 PRTS 视觉高级感微调（单里程碑 ≤2 次） | 仅在通过运行期探针时用于**手动触发的深度情绪谈心**（日限 ≤5 轮） | 禁用于常规编码、全仓 Review 及晨晚报定时任务 |
| **独立 `claude` CLI（\$20 Pro 池）** | 仅独占 `assets/sample-pack/**`（公开原创占位包）与 `.gitignore` 忽略的 `user_data/characters/**`（私有普瑞塞斯包） | 私有普瑞塞斯人设/台词精修、关键短文/契约审校、经用户显式交接的合入后 `<=3` 文件 UI 微调（默认 Sonnet，定稿台词用 Opus） | **完全不接入 DAAM 运行期 / M5 无人值守自动监工循环** | M0 禁用；禁把第三方版权角色提交进公开 `assets/sample-pack/`；禁跑长链路代理编码与全仓扫描；永久排除在 M5 自动抽鞭子/监工循环之外；每 5h 窗 ≤1 微任务（≤10 轮）且勤 `/clear` |

---

## 3. 额度硬隔离与 M0 前置熔断规程

### 3.1 开发期 vs. 运行期硬隔离（M0 第一天写进代码）
1. **`DAAM_LLM_MODE=mock|replay|live` 三态开关**：`DAAM_DEV_MODE=1` 默认锁定 **`replay`**——所有 `pytest`、前端 UI、WS 广播与乐观锁测试 **100% 走本地录制夹具回放（0 订阅额度消耗）**。
2. **运行态日配额硬帽**：仅在真机验收与 Prompt 调优时切 `live`，从 M0 Day 1 强制启用 `DAAM_RUNTIME_DAILY_CAP`（开发期默认日限 ≤20 次轻调用、≤3 次排程、0 次重模型/Opus），超额自动回落 L0/Mock。
3. **重度编码日物理错峰**：开 Orca 高强度写代码时，DAAM 后台运行期切至 OpenAI-compatible 低价 API 降级口或切去**当前未用于编码的对侧订阅**。

### 3.2 5h / 周水位熔断线（从 M5 前移至 M0）
按 Google AI Ultra 与 GPT Pro 两个主力池**各自独立监控**：
* **5h 水位 `< 40%`**：禁止重模型（停 `Carbon` / `Astra` / `Opus`），强制锁定 `Sol` / `Neon` / `Hydrogen`；
* **5h 水位 `< 25%`**：暂停该池开发写入，工作流平滑切至对侧阵营继续；
* **5h 水位 `< 15%` 或周额度 `< 15%`**：运行期强制降级至 L0 本地模板或 API 降级口；
* **风控红线**：任何通道遇 `401 / 403 / 429` 立即停止额度轮询并亮黄灯；`Carbon` / `Astra` 单次升级必须附最小复现日志或 `git diff`，**硬上限 3 轮**。

---

## 4. 运行阶段（Runtime）内部路由与“普瑞塞斯”人设保真

| DAAM 运行期模块 | 最佳路由（若通过运行期探针） | 2 天止损 / 省额退路（不依赖 Antigravity 运行期） | 工程与体验逻辑 |
| :--- | :--- | :--- | :--- |
| **① 普瑞塞斯深度陪聊与情感激励** | • 手动深度谈心：Antigravity 内置 **`Claude Opus 5.5`**（日限 ≤5 轮）<br>• 日常闲聊：**`Gemini 4 Neon`**（+5~8 段原味台词 Few-shot）<br>• 戳桌宠/番茄钟：**`Gemini 4 Hydrogen`** / L0 模板 | **OpenAI-compatible API 降级口**（支持自定义模型 + 5~8 段 Few-shot）+ 轻互动走 **L0 本地模板** | 保住“温柔沉静 + 笃定压迫感”不 OOC，且即便 Antigravity 运行期止损也绝不阻塞 M1 交付 |
| **② Gmail 小号摘要 / 晨晚简报** | 两段式：**`Gemini 4 Hydrogen`** 抽结构化 JSON → **`Hydrogen`/`Neon`**（带范例）套普瑞塞斯口播 | **`GPT-6.2 Sol` / OpenAI-compatible 低价 API** 抽 JSON + 模板/API 口播 | 绝不让定时后台简报占用 Claude 窄池 |
| **③ `CoreBrain` 排程与成长诊断** | • 日常严格 JSON 排程：**`GPT-6.2 Sol`**<br>• 周复盘：**`Gemini 4 Neon`**<br>• 月度深度诊断：**`Gemini 4 Carbon`**（每月 1 次） | 全走 **`GPT-6.2 Sol`**（日常排程与周复盘）+ **`GPT-6.2 Astra` / API**（月度复盘） | `Sol` 严守 JSON Schema 且低延迟；主线不因单一通道探针受阻 |

* **人设底线**：严禁客服 `1. 2. 3.` 说教腔、严禁感叹号与 Emoji 堆砌、严禁聊几轮退化为机械助理；私有普瑞塞斯资产严格保留在 `.gitignore` 忽略的 `user_data/characters/` 中。

---

## 5. 防风格打架与机器硬闸门

1. **单一宪法 + 薄指针**：`AGENTS.md` 唯一最高操作权威，`CLAUDE.md` 首行 `@AGENTS.md` 自动继承。
2. **格式交给机器**：M0 首日配好 `ruff` + `ESLint/Prettier`，审查环节**明令禁止 AI 争论代码风格**。
3. **运行态硬隔离**：所有测试与 worktree 强制设置 `DAAM_DATA_DIR`（隔离临时目录，含 WebView2 数据目录）、`DAAM_DEV_PORT`（防抢 `18765`）、`DAAM_KEYRING_BACKEND=memory`（禁触真实 `%LOCALAPPDATA%\DAAM` 与 Windows DPAPI）。
4. **自动化红线检查（`scripts/check_invariants.py` + `pytest -m invariant`）**：扫描范围严格限定为生产代码（`backend/**`、`apps/desktop/src/**`、`apps/desktop/src-tauri/**`），白名单放行 `backend/core/db.py`（`sqlite3`）、`backend/ai_runtime/proc.py`（`subprocess`）以及 `tauri.localhost` / dev CORS 白名单 / `NO_PROXY`，精准硬拦未批依赖、`AUTOINCREMENT`、越权调用、`shell=True`、`pythonw.exe`、`smtplib`、前端请求写 `localhost`、WS Query `token=`、UAC 及 401 丢 CORS 头。

---

## 6. 里程碑多角色 Sub-agent 盲审团（Milestone Review Board）

> [!IMPORTANT]
> **设计动机**：长周期开发中最隐蔽的风险是**主控 Agent 的“隧道视野 / 上下文锚定”**——写了几十轮代码后，施工 Agent 会下意识替自己的设计辩护，难以跳出框架发现系统性隐患。解法是在**每个里程碑封板节点**（绝不在日常小提交时滥用），拉起一批**全新干净上下文、只读、角色正交**的 Sub-agent 盲审团进行独立会诊。

### 6.1 评委席位配置（3 位常驻 + 按阶段动态加挂 1–2 位特邀专家）

* **常驻三席（每个里程碑封板必出）**：
  1. **Architecture & Contract Reviewer（架构与契约评委）**：对照 [daam_planning.md](./daam_planning.md) 与 `docs/contracts/`，查跨端接口漂移、模块耦合膨胀、目录越界与 YAGNI 违背。
  2. **Adversarial Security & Reliability Red-Teamer（对抗安全与可靠性红队）**：专门攻击当前实现——验证 M0 六条安全红线、异常断网/并发竞态/进程残留、凭据与脱敏边界。
  3. **End-User UX & Complexity Critic（终端体验与复杂度批判者）**：彻底跳出代码，站在“普通用户 + 读研开发者”视角挑刺：报错是不是人话、有没有过度工程化、日常使用会不会卡顿或难维护。

* **阶段特邀专家（按里程碑精准加挂，不浪费额度）**：

| 触发节点 | 特邀 Sub-agent 角色 | 专项检验焦点 |
| :--- | :--- | :--- |
| **M0 封板** | **Windows Process & Tauri Shell Auditor** | 10 次启停零僵尸进程、JobObject 回收、零黑框、多屏逻辑坐标、401 CORS 与 WS 首帧认证 |
| **M1 / M1.5 封板** | **Persona & Aesthetic Critic**（可由 `claude` 担纲）+ **Quota & Rate-Limit Auditor** | 普瑞塞斯 OOC 盲测、PRTS 视觉克制感、双 AI 切换延迟、`401/429` 停轮询熔断、开发/运行额度隔离 |
| **M2a 封板** | **Privacy & Email Injection Red-Teamer** | Gmail 小号只读隔离、`<untrusted_email_data>` 提示注入攻防、6 位验证码/Token URL 本地脱敏、`--no-optional-locks` |
| **M2b 封板** | **Distributed Sync & Optimistic-Lock Verifier** | `AES-256-GCM` AAD/Nonce、`leases/<device_id>.json` 自动下线、`schema_ver` 停游标、`window_hash` 漂移拦截、`DAAM Plan` 三方哈希防回声 |
| **M3 封板** | **Voice Latency & Memory Hygiene Auditor** | SenseVoice CPU 闲置 10 分钟卸载、Edge-TTS 连错 3 次冷却切 SAPI、`<3` 字中文检索兜底、`shared_facts` 防垃圾污染 |
| **M5a / M5b 封板** | **Process Isolation & Runaway-Loop Red-Teamer** + **UX Anti-Annoyance Auditor** | `L3` WSL2/Docker `--network=none` 容器隔离（零宿主机 DPAPI/`%LOCALAPPDATA%`/`.git/hooks` 访问，无容器机锁死 `L2`）、三平面 Token 越权隔离、静/动态封杀 `--yolo` 与 `cmd.exe /c`、JobObject 急停灭树零僵尸、防作弊 Diff 闸门与 `<untrusted_worker_output>` 注入、六道额度/鬼打墙硬熔断、8 态 FSM 与 DND 防打扰折叠 |

### 6.2 防“橡皮图章”与控额度铁律
1. **怎么拉起**：在 Antigravity 里直接并发 `invoke_subagent`（全只读、新上下文），并将其中 1 席交给异构阵营（例如 Orca 里用 `codex` 或 `claude` 做只读复核），彻底消除同源模型盲区。
2. **输入材料标准化**：只喂 `git diff <prev_tag>...HEAD` + 关联关键完整代码段 + `check_invariants.py` / `pytest` 实测日志，**不喂冗长历史聊天记录**。
3. **强制交卷格式（缺项即打回）**：
   * 给出 `/10` 评分与 `GO / CONDITIONAL / NO-GO` 裁决；
   * **M0 红线证据表**（逐条写 `PASS / FAIL / N/A` + `path:line` 证据，禁止空口 LGTM）；
   * **至少 1–2 条具象破坏/失败路径推演**；
   * 仅输出 **`BLOCKER`**（破坏红线/安全隐患/契约撕裂，必须修复）与 **`NIT`**（可忽略/记入 backlog），**明令禁止提排版风格意见**。
4. **单轮收敛**：集中修复全部 `BLOCKER` → 仅对修复 diff 复核一次 → 打里程碑 tag 合入，不陷入无限嘴仗。

---

## 7. 桌边一分钟极速切换卡

| 你当下要干的事 | 直接切这个 |
| :--- | :--- |
| M0 统筹 / 根配置 / 契约起草 / 贴截图调 UI / 看多模态图 | **`agy`**（`Orchestrator: Neon+Hydrogen` 或 `Neon`） |
| Python 后端 / Rust Win32 薄壳 / SQLite / 探针与连接器 / pytest | **`codex`**（`GPT-6.2 Sol`） |
| `user_data/characters/` 私有普瑞塞斯人设精修 / 关键短文审校（≤10 轮） | 独立 **`claude`** CLI（\$20 Pro，默认 Sonnet，定稿台词用 Opus） |
| 需看代码上下文的 PRTS 视觉高级感微调（≤2 次/里程碑） | Antigravity 内置 **`Claude Opus 5.5`** |
| 全局架构拍板 / Win32 顽固怪坑 / 连修 2 轮无果（≤3 轮） | **`Gemini 4 Carbon`**（全局）或 **`GPT-6.2 Astra`**（单点） |
| 里程碑封板全面体检（破隧道视野） | 触发 **Milestone Review Board（3 常驻 + 1–2 特邀 Sub-agent）** |
