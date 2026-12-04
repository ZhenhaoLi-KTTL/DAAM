# DAAM 多模型实战选型与交替协作参考（独立文档，非开发规范）

> [!NOTE]
> 本文档独立于工程开发基线 [daam_planning.md](./daam_planning.md)（v2.2），专门记录 **AI 工程师针对你双顶配订阅（Google AI Ultra + OpenAI GPT Pro）的模型选型、交替分工与防坑策略**（基于 2026 年 12 月模型矩阵），方便后续在新对话中进一步设计“如何高效与多模型协作”的工作流。

---

## 1. 核心定性：为什么必须交替分层使用？

- **必须交替使用，绝不要单一模型一条路走到黑**：同时拥有 Google AI Ultra（Antigravity / Gemini App）与 OpenAI GPT Pro（Codex / ChatGPT）双顶配订阅时，单模型写全栈（Rust + React + Python + 同步 + 语音）容易在盲区原地打转；双阵营按模块接力既能提高成功率，又能让两边的 5 小时/周额度轮流回血。
- **网页前端与多模态用 `Gemini 4 Neon` — 极准**：`Neon` 具备 1M 上下文、高精度多模态视觉理解与稳健多文件重构力，贴截图调 PRTS 界面、修 FullCalendar / CSS 像素小人 / Live2D 错位是绝对主力。
- **日常写代码千万别默认常开 `Gemini 4 Carbon` / `GPT-6.2 Astra` — 关键纠偏**：
  - 应把 `Carbon` / `Astra` 当作**“主任医师 / 首席架构师”**，而不是天天砌砖的施工队长；
  - 日常写 CRUD / 改小功能常开超重旗舰会导致：① 推理慢打断心流；② 爱顺手过度设计（增加小白排错难度）；③ 极速烧穿 5h/周额度。

> **一句话黄金口诀**：
> 平时主力用 **`Antigravity Orchestrator（Neon 规划 + Hydrogen 执行）`** 搭档 **`Codex（GPT-6.2 Sol）`**；看截图调页面找 **`Neon`**；抠普瑞塞斯细腻中文人设与界面高级质感找 **`Claude Opus 5.5`**；只有定全局架构、啃底层硬骨头、或主力连修 2 轮修不好时，才请出 **`Carbon`** 或 **`Astra`** 一锤定音！

---

## 2. 维度一：开发阶段（Build-Time）选型与交替矩阵

开发阶段消耗的是你 **Google AI Ultra** 与 **GPT Pro** 的包月订阅额度，核心目标是 **高通过率 + 控复杂度 + 双边额度均衡回血**。

| 开发场景（对应 DAAM v2.2 模块） | 首选主力（90% 情况） | 升级底牌 / 润色专精（10%） | 选型与省额逻辑 |
| :--- | :--- | :--- | :--- |
| **① 架构疑难 / Rust Win32 底层 / 并发锁与双机加密同步排错** | 先用 **`Neon`** 或 **`Sol`** 收集日志与定位 | 全局架构与跨端设计：**`Gemini 4 Carbon`**<br>单点顽固 Bug / Win32 底层：**`GPT-6.2 Astra`** | `Carbon` 吃进 1M 全仓上下文做顶层设计最稳；`Astra` 专治底层报错与另一模型连改 2 次改不好的死局。**解决后立刻切回主力。** |
| **② 前端 UI（PRTS 暗黑风 / FullCalendar）与多模态视觉调试** | **`Gemini 4 Neon`**（Antigravity 内） | 视觉高级感与交互润色：**`Claude Opus 5.5`**（Antigravity 内）<br>像素小人 / 立绘素材出图：**`GPT-Image-2.6 Sunburst / Flare`** | 直接把运行截图甩给 `Neon` 指哪改哪效率碾压纯文本；想要更克制高级的 PRTS 科研质感可请 `Opus 5.5` 润色；原画与像素帧先用 `Sunburst/Flare` 出图，再交 `Neon` 写动效代码。 |
| **③ Python FastAPI / SQLite / 连接器 / 语音封装 / 单测批产（70% 工作量）** | Codex 侧：**`GPT-6.2 Sol`**<br>Antigravity 侧：**`Orchestrator`（`Neon` 规划 + `Hydrogen` 执行）** | 机械零活（注释/改名/小脚本）：**`Gemini 4 Hydrogen`** 或 **`GPT-6 Luna`** | `GPT-6.2 Sol` 编码能力距 `Astra` 仅约 0.5 分但消耗仅约 **1/5**，非常适合 Codex“写代码 → 跑 pytest → 修报错”高频闭环；Antigravity Orchestrator 将重规划留给 `Neon`、把改文件执行交给极快极省的 `Hydrogen`。 |
| **④ 里程碑合并前交叉 Code Review（防盲区）** | **异构只读互审**：<br>• Antigravity 写的 → 给 **`GPT-6.2 Sol / Astra`** 审<br>• Codex 写的 → 给 **`Gemini 4 Neon / Carbon`** 审 | 人设 Prompt / 台词文案走查：**`Claude Opus 5.5`** | 跨厂商只读审查（只找隐患、不乱改代码风格），最容易抓出 Windows 路径坑、SQLite 竞态与安全盲区。 |

### Antigravity × Codex 四步模块接力节奏
1. **立规矩 & 拆任务** → Antigravity（`Orchestrator`：`Neon` 规划 + `Hydrogen` 执行），吃透蓝图定好接口契约与验收清单；
2. **后端批产 & 单测** → Codex（`GPT-6.2 Sol`），专攻 FastAPI、SQLite 网关、连接器与 pytest；卡壳超 2 轮才临时切 `Astra`；
3. **前端 UI & 截图调优** → Antigravity（`Neon`，必要时 `Opus 5.5` 润色视觉细节）；
4. **合并前异构互审** → 对面阵营做只读 Review；任意一边临近 5h 额度上限时平滑切去另一边继续推进。

---

## 3. 维度二：运行阶段（Runtime）内部路由选型矩阵

> [!IMPORTANT]
> **前提区分**：开发期用个人月卡订阅额度；DAAM 软件后台运行若走独立 API 降级口则按量计费。运行期选型必须同时平衡 **① 首字延迟 ② 人设灵魂 ③ 严格 JSON 稳定性 ④ 账单/额度耐用度**。

| DAAM 运行期模块 | 最佳路由模型 | 省额 / 备选方案 | 工程与体验逻辑 |
| :--- | :--- | :--- | :--- |
| **① 普瑞塞斯深度人设陪聊与情感激励** | **双档分层**：<br>• 深度谈心 / 情绪低谷：**`Claude Opus 5.5`**<br>• 戳桌宠 / 番茄钟 / 短提醒：**`Gemini 4 Hydrogen`** | 需注入整月长记忆或控成本时：深度档用 **`Gemini 4 Neon`**（+ 5~8 段原味台词 Few-shot） | 保住“温柔沉静 + 微妙压迫感”的高级人设不 OOC，同时高频轻互动秒回不烧额；配合流式输出 + 标点断句送本地 TTS，1–2 秒出声。 |
| **② Gmail 小号邮件摘要 / 晨晚简报** | **`Gemini 4 Hydrogen`** 或 **`Gemini 3.8 Flash`** | **`GPT-6 Luna`**；含复杂截图/PDF 附件自动升档 **`Gemini 4 Neon`** | 推荐**两段式省额法**：轻快模型低价抽取结构化事项 JSON，仅将最后 150 字口播文案交给 `Opus 5.5`（或带范例的 `Hydrogen`）套普瑞塞斯语气。 |
| **③ `CoreBrain` 排程、工作分配与成长诊断** | • 日常严格 JSON 排程：**`GPT-6.2 Sol`**<br>• 周/月深度成长诊断：**`Gemini 4 Carbon`**（一周仅跑 1 次） | 日常排程备选：**`Gemini 4 Neon`**<br>周月复盘备选：**`GPT-6.2 Astra`** | 日常排程高频且直写提案，`Sol` 严守 JSON Schema 且延迟低；周/月复盘一周只调一次，给 `Carbon` 喂一整月真实行为日志换深度诊断，性价比极高。 |
| **④ 远期 M5 双 AI 协同开发流水线** | 架构规划与独立验收：**`Gemini 4 Neon`**（大改 **`Carbon`**）<br>编码与自测落地：**`GPT-6.2 Sol`**（疑难 **`Astra`**） | 初期 MVP 可先直接复用 Antigravity **`Orchestrator`** | 异构分工互补：Gemini 盯全局一致性，Codex 跑编码单测闭环，人工做最终合并闸门。 |

### 🌟 专项拆解：谁演“普瑞塞斯”最不 OOC？
普瑞塞斯极吃中文文学克制感（忌客服 `1.2.3.` 说教腔、忌感叹号网文腔、忌聊几轮变机器人）：
1. **👑 灵魂演技第一：`Claude Opus 5.5`** —— 中文细腻度、留白与潜台词掌控、长对话稳定性断层领先，最能演活“字字温柔却让人无法敷衍的笃定压迫感”，专供深度陪聊与情绪激励。
2. **🥈 长记忆性价比之选：`Gemini 4 Neon`** —— 1M 上下文轻松记住数月生活细节，配合 System Prompt 内嵌 **5~8 段高质量普瑞塞斯原味对话范例** + 明确禁令（`禁止分点列表、禁止客服套话、禁止堆感叹号与 Emoji`）可达 85~90 分。
3. **⚡ 高频轻互动：`Gemini 4 Hydrogen`** —— 1–2 句桌面气泡秒回、几乎零消耗。
4. **🚫 不推荐用于桌宠陪聊**：`Carbon` / `Astra`（首字等 8–15 秒体感假死、说教味偏重、烧额极快）；`GPT-6.2 Sol`（工程与排程战神，但直出二次元深度中文人设偏“高效助理味”）。

---

## 4. 两大避坑忠告

### 避坑一：这 5 种场景千万别滥用 `Carbon` / `Astra`
1. 改 CSS 样式、调间距、改文案、写常规 CRUD（慢且爱顺手过度重构）；
2. 需求还没想清时的发散闲聊（先用 `Hydrogen / Neon / Luna` 聊透）；
3. 没收集报错日志就让它盲猜本地环境 Bug（先用 `Sol / Hydrogen` 抓日志和最小复现）；
4. 桌宠实时文字/语音陪聊（长考 10 秒彻底毁掉陪伴感）；
5. 试图一口气让它写完整个大里程碑（拆成每次只动 2–5 个文件的小任务，交 `Neon+Hydrogen` 或 `Sol` 稳扎稳打，通过率高 3 倍）。

> **唯一请出 `Carbon` / `Astra` 的三选一红线**：① 全局架构/数据模型/加密边界拍板；② Win32/Rust/并发锁底层硬骨头；③ 主力模型连修 2 轮未解决。

### 避坑二：多模型交替如何防“风格打架把代码改乱”？
1. **唯一项目宪法**：仓库根目录维护 `AGENTS.md`，写死技术栈版本、命名规范、目录边界与禁止随意加依赖；
2. **按目录边界分工**：例如 `apps/desktop/src/` 由 Antigravity 主导、`backend/` 由 Codex 主导，两边只通过 OpenAPI / JSON 契约握手，绝不同时改同一个文件；
3. **换模型前必 `git commit`**：每跑通一个小功能立即存档，新模型改歪 3 秒无损回档；
4. **固定附带“最小修改咒语”**：切模型改旧代码时末尾固定贴一句——*“严格遵守当前仓库已有风格、命名和目录结构；仅做与本任务直接相关的最小范围修改，严禁顺手重构、重命名或格式化无关代码。”*
5. **用工具当铁面裁判**：M0 第一天就配好 Python `ruff` 与前端 `Prettier + ESLint`，提交前自动统一格式。

---

## 5. 桌边一分钟极速切换卡

| 你当下要干的事 | 直接切这个 |
| :--- | :--- |
| 前端 UI / 贴截图改错位 / 看多模态图 | Antigravity **`Gemini 4 Neon`** |
| Antigravity 内一条龙拆解 + 编码落地 | Antigravity **`Orchestrator`（Neon 规划 + Hydrogen 执行）** |
| Python 后端 / SQLite / 连接器 / 狂写单测 | Codex **`GPT-6.2 Sol`** |
| 普瑞塞斯深度人设台词 / 前端视觉高级感润色 | **`Claude Opus 5.5`** |
| 生成像素小人 / 角色立绘参考素材 | **`GPT-Image-2.6 Sunburst / Flare`** |
| 全局架构拍板 / 底层怪坑 / 连修 2 次没修好 | **`Gemini 4 Carbon`**（全局）或 **`GPT-6.2 Astra`**（单点破局） |
| 运行期高频低价流水线（邮件摘要 / 快提醒） | **`Gemini 4 Hydrogen`** / **`Gemini 3.8 Flash`** / **`GPT-6 Luna`** |
