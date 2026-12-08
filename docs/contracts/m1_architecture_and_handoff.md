# DAAM M1 Architecture & Codex M1-S1 Handoff Specification

- **Contract Baseline**: `m1-v1` (supersedes M0 baseline additively while keeping wire `protocol_version = "m0-v1"` and `AGENTS.md` precedence).
- **Precedence**: `AGENTS.md` > `docs/contracts/*` > `docs/daam_planning.md` & `docs/daam_ai_model_strategy.md`.
- **Collaboration Rhythm (Option C)**: Single-directory serial handoffs in `L:\DAAM` (`git commit` between handoffs, no parallel worktrees until `contract-m2-v1`).

---

## 1. Locked M1 Decisions (2026-12-07)

1. **Primary Runtime AI Channel**: Antigravity headless streaming (`agy --output-format stream-json --print-timeout 40s`, empty temporary `cwd`, minimal/no tools) backed by an OpenAI-compatible HTTP fallback (`keyring` secret) and local L0 templates (`templates.yaml` + `pack.json`). `Codex app-server` joins in M1.5.
2. **Quota & Safety Guardrails**: `LLMProviderAdapter` honors `DAAM_LLM_MODE=mock|replay|live` (`DAAM_DEV_MODE=1` defaults to `replay`) and enforces `DAAM_RUNTIME_DAILY_CAP` (default `light:20,planning:3,heavy:0`) with automatic L0/mock fallback.
3. **Character Pack Companion Format & Approved Dependencies**: Companion files (`persona.yaml`, `templates.yaml`, `voice.yaml`) use YAML validated against `docs/contracts/pack_yaml.schema.json`. User approved `[APPROVED-DEP] PyYAML` alongside baseline `cryptography` (to be added to `pyproject.toml`/`uv.lock` offline by `codex`).
4. **Backward-Compatible Wire Contract**:
   - HTTP API contract: `docs/contracts/openapi.json` (`m1-v1`).
   - WS extensions: `docs/contracts/ws_protocol.schema.json` keeps all M0 frames intact (`protocol_version: "m0-v1"`), adds optional `safe_mode` and `active_provider` to `state.snapshot`, and adds `chat.delta`, `chat.done`, `pack.switched`, and `today.updated`.
   - Desktop IPC extensions: `docs/contracts/runtime_ipc.json` adds `m1_desktop_extensions` (`pet_window`-only `allow-start-dragging`, `sync_bubble_anchor`, `open_workbench_window`, `recall_pet_window`, `daam://runtime-restarted`, and tray rescue items).
   - Snapshot format: `docs/contracts/snapshot.schema.json` (`AES-256-GCM` over sync-whitelisted JSONL).
5. **M0 Non-Blocking NITs Folded Into M1**:
   - M1-S1: `backend/config.py` treats empty `DAAM_DEV_PORT`/`DAAM_VITE_PORT` strings as defaults; `backend/ws.py` suppresses `WebSocketDisconnect` during `4003` rejection and `backend/app.py` checks `Host`/single `Origin` before `OPTIONS`; `apps/desktop/src-tauri/src/shutdown.rs` trims optional trailing `\r` on reason-less HTTP status lines; `win_process.rs` handles `backend.log` rotation sharing violations gracefully (`FILE_SHARE_DELETE` / non-fatal fallback); `tauri.conf.json` adds `blob:` to `img-src` plus `object-src 'none'; base-uri 'self'; form-action 'none'`; `scripts/check_invariants.py` tightens single-quoted literal scanning so Rust lifetimes (`'a`) and JSX apostrophes do not span lines.

---

## 2. Frozen SQLite Schema: `backend/core/migrations/0001_init.sql` (`PRAGMA user_version = 1`)

- All database connections still route strictly through `backend/core/db.py` (`sqlite3` sole import, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`, `WAL`, single `_write_lock` + `isolation_level=None` + `BEGIN IMMEDIATE`).
- **Auto-incrementing integer primary keys are strictly forbidden**. Every sync-whitelisted table uses `TEXT PRIMARY KEY` (UUIDv7/ULID or deterministic business key) and carries `updated_hlc TEXT NOT NULL`, `device_id TEXT NOT NULL`, and `deleted_at TEXT`.

### 2.1 Sync-Whitelisted Tables (6 M1 Tables)

```sql
-- 1. Unscheduled to-do tasks
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'done', 'cancelled')),
    priority INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    due_date TEXT,
    estimated_minutes INTEGER,
    created_at TEXT NOT NULL,
    completed_at TEXT,
    updated_hlc TEXT NOT NULL,
    device_id TEXT NOT NULL,
    deleted_at TEXT
);

-- 2. Local scheduled time blocks (includes M2b calendar sync anchor columns)
CREATE TABLE IF NOT EXISTS time_blocks (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'done', 'skipped')),
    category TEXT NOT NULL DEFAULT 'work' CHECK (category IN ('work', 'study', 'fitness', 'life')),
    remote_event_id TEXT,
    last_synced_hash TEXT,
    updated_hlc TEXT NOT NULL,
    device_id TEXT NOT NULL,
    deleted_at TEXT
);

-- 3. Habit routines (water / fitness / study / custom)
CREATE TABLE IF NOT EXISTS routines (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('water', 'fitness', 'study', 'custom')),
    target_unit TEXT NOT NULL,
    daily_target INTEGER NOT NULL DEFAULT 1,
    weekly_shields_allowed INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    updated_hlc TEXT NOT NULL,
    device_id TEXT NOT NULL,
    deleted_at TEXT
);

-- 4. Deterministic-key habit check-in & grace-shield ledger
CREATE TABLE IF NOT EXISTS habit_ledger (
    id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    entry_date TEXT NOT NULL,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('check_in', 'grace_shield', 'skip')),
    value INTEGER NOT NULL DEFAULT 1 CHECK (value >= 1),
    note TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL,
    updated_hlc TEXT NOT NULL,
    device_id TEXT NOT NULL,
    deleted_at TEXT
);

-- 5. Slotted user profile / memory facts (fact_key PK)
CREATE TABLE IF NOT EXISTS shared_facts (
    fact_key TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    content TEXT NOT NULL,
    expires_at TEXT,
    is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
    updated_hlc TEXT NOT NULL,
    device_id TEXT NOT NULL,
    deleted_at TEXT
);

-- 6. Character-isolated chat logs (strictly partitioned by character_id)
CREATE TABLE IF NOT EXISTS character_chat_logs (
    id TEXT PRIMARY KEY,
    character_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL,
    provider TEXT,
    llm_mode TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    created_at TEXT NOT NULL,
    updated_hlc TEXT NOT NULL,
    device_id TEXT NOT NULL,
    deleted_at TEXT
);
```

### 2.2 Local-Only Runtime Tables (Never Exported or Synced)

```sql
-- 7. Local runtime metadata & preferences (device_id, active_pack_id, kill_switch_mode, ai_config, last_hlc)
CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- 8. Local daily quota ledger for DAAM_RUNTIME_DAILY_CAP enforcement
CREATE TABLE IF NOT EXISTS daily_usage (
    usage_date TEXT NOT NULL,
    provider TEXT NOT NULL,
    tier TEXT NOT NULL CHECK (tier IN ('light', 'planning', 'heavy')),
    call_count INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (usage_date, provider, tier)
);

-- 9. Local verified hot backup ledger (14 daily + 6 monthly retention)
CREATE TABLE IF NOT EXISTS backup_history (
    id TEXT PRIMARY KEY,
    backup_kind TEXT NOT NULL CHECK (backup_kind IN ('daily', 'monthly', 'manual')),
    file_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    quick_check_ok INTEGER NOT NULL CHECK (quick_check_ok IN (0, 1)),
    db_user_version INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
```

### 2.3 Required Indexes (`0001_init.sql`)

```sql
CREATE INDEX IF NOT EXISTS idx_tasks_active_status_due ON tasks (deleted_at, status, due_date);
CREATE INDEX IF NOT EXISTS idx_time_blocks_active_range ON time_blocks (deleted_at, start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_routines_active ON routines (deleted_at, active);
CREATE INDEX IF NOT EXISTS idx_habit_ledger_routine_date ON habit_ledger (deleted_at, routine_id, entry_date);
CREATE INDEX IF NOT EXISTS idx_shared_facts_active_exp ON shared_facts (deleted_at, is_pinned, expires_at);
CREATE INDEX IF NOT EXISTS idx_chat_logs_char_hlc ON character_chat_logs (character_id, deleted_at, updated_hlc);
```

### 2.4 HLC-lite & Deterministic Habit Key Rules

- **HLC-lite Format**: `{wall_ms:013d}-{counter:04d}-{device_id}` (zero-padded 13-digit UTC milliseconds, 4-digit monotonic counter, device id matching `^[A-Za-z0-9_-]{1,64}$`).
- **Startup Clock Recovery**: On DB open, query `MAX(updated_hlc)` across all 6 sync-whitelisted tables (plus `app_state['last_hlc']`) so restarts or backward wall-clock drift never emit smaller timestamps.
- **`device_id`**: Generated once on first initialization (e.g., `dev_<uuid4_hex[:12]>`) and persisted in `app_state['device_id']`.
- **Deterministic `habit_ledger` Primary Keys**:
  - Daily target `== 1` or `entry_type in ('grace_shield', 'skip')`: `habit:<routine_id>:<YYYY-MM-DD>` (idempotent upsert/settle, prevents duplicate shield consumption across exports/devices).
  - Multi-count daily target `> 1` (e.g. water) with `entry_type == 'check_in'`: `habit:<routine_id>:<YYYY-MM-DD>:<client_key_or_next_seq>`.

---

## 3. Four-Slice M1 Delivery Schedule

1. **M1-S0 (`agy`)**: Freeze `docs/contracts/` (`openapi.json`, `ws_protocol.schema.json`, `runtime_ipc.json`, `snapshot.schema.json`, `pack_yaml.schema.json`, `m1_architecture_and_handoff.md`).
2. **M1-S1 (`codex` -> `agy`)**: Database migrations + HLC-lite + Character Pack loader & asset server + L0 pet/bubble interactions + Tauri pet dragging, `sync_bubble_anchor`, `recall_pet_window`, `open_workbench_window`, CSP hardening -> then `agy` builds CSS sprite avatar, drag trigger, pack switcher, and workbench navigation shell.
3. **M1-S2 (`codex` -> `claude` -> `agy`)**: `LLMProviderAdapter` (`agy` headless `stream-json` empty `cwd`, OpenAI-compatible fallback via `keyring`, L0 fallback, `DAAM_LLM_MODE`, `DAAM_RUNTIME_DAILY_CAP`) + WS chat streaming + chat persistence -> `claude` authors gitignored private persona pack under `user_data/characters/` -> `agy` builds chat panel & AI settings UI.
4. **M1-S3 (`codex` -> `agy`)**: Today overview + `tasks`/`time_blocks`/`routines`/`habit_ledger` endpoints + `today.updated` WS events -> `agy` builds Today checklist/schedule & habit check-in cards.
5. **M1-S4 (`codex` -> `agy` -> Review Board)**: Hot backup + `PRAGMA quick_check` + 14d/6m retention + AES-256-GCM snapshot export/import + redacted diagnostics zip + tray 4 rescue controls (`restart_backend`, `safe_mode_restart`, `recall_pet`, `export_diagnostics`) + `daam://runtime-restarted` + 10-cycle full-app GUI lifecycle harness -> M1 Milestone Review Board.

---

## 4. Copyable Codex M1-S1 Handoff Card

```text
You are executing DAAM M1-S1 (Backend + Rust Shell) in L:\DAAM on Windows 11 (Option C serial relay; NEVER run git push).

[Read First]
- AGENTS.md
- docs/contracts/m1_architecture_and_handoff.md
- docs/contracts/openapi.json
- docs/contracts/ws_protocol.schema.json
- docs/contracts/runtime_ipc.json
- docs/contracts/pack.schema.json
- docs/contracts/pack_yaml.schema.json

[Strict Write Boundaries]
- ONLY modify: backend/**, apps/desktop/src-tauri/**, scripts/**, pyproject.toml, uv.lock.
- DO NOT modify: apps/desktop/src/**, docs/contracts/**, assets/sample-pack/**.
- Approved dependency update: add PyYAML (`[APPROVED-DEP]`) and cryptography (baseline) to pyproject.toml and re-lock uv.lock offline using existing cache.

[M1-S1 Deliverables]
1. SQLite migrations & HLC (`backend/core/db.py`, `backend/core/migrations/0001_init.sql`, `backend/core/hlc.py`):
   - Keep sqlite3 strictly isolated to backend/core/db.py (WAL, foreign_keys=ON, busy_timeout=5000, synchronous=NORMAL, isolation_level=None, BEGIN IMMEDIATE).
   - Run migration 0001_init.sql automatically in Database.initialize() with PRAGMA user_version check and automatic .bak before upgrade.
   - Implement HLC-lite generator initialized from MAX(updated_hlc) across sync tables and persistent device_id in app_state.
2. Character Pack Loader & Endpoints (`backend/persona_memory/packs.py`, `backend/app.py`):
   - Scan assets/sample-pack/ and <repo_root>/user_data/characters/*/ (excluding broken packs cleanly with validation_error).
   - Validate pack.json against pack.schema.json and companion persona.yaml/templates.yaml against pack_yaml.schema.json; enforce SafeRelativePath traversal guards.
   - Implement GET /api/v1/packs, POST /api/v1/packs/active (persists active_pack_id in app_state & broadcasts WS pack.switched), and GET /api/v1/packs/{pack_id}/assets/{asset_path} (Cache-Control: no-store).
   - Update CORSMiddleware allow_methods to ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] and fold M0 NITs in config.py / app.py / ws.py.
3. L0 Pet & Bubble Interactions (`backend/ws.py`):
   - Handle pet.interact (poke, click, double_click, drag_start, drag_end) using active pack templates.yaml / l0_templates -> broadcast avatar.state_changed + optional bubble.show (or click action feedback).
   - Handle bubble.action (dismiss, acknowledge, etc.) -> broadcast bubble.dismiss and update active_bubble state.
   - Include optional safe_mode and active_provider fields on state.snapshot.
4. Tauri Rust Shell M1-S1 (`apps/desktop/src-tauri/**`):
   - Scope core:window:allow-start-dragging strictly to pet_window via capabilities (add a separate pet capability file or update capabilities safely without granting drag to bubble/workbench).
   - Add Tauri commands sync_bubble_anchor (LogicalPosition anchored to pet_window clamped to monitor work area without stealing focus), open_workbench_window, and recall_pet_window.
   - Add tray menu item "召回桌宠" alongside existing open / bubble / quit.
   - Harden CSP in tauri.conf.json: img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; form-action 'none'.
   - Fold M0 NITs in shutdown.rs (trim optional \r) and win_process.rs (safe 25MiB log rotation).
5. Static Gate Fix (`scripts/check_invariants.py`, `scripts/test_check_invariants.py`):
   - Tighten single-quoted string regex per language so Rust lifetimes ('a) cannot swallow comments across lines.
6. Tests & Gates:
   - Add pytest coverage for 0001_init.sql migration, HLC monotonicity, pack discovery/validation/traversal rejection, /api/v1/packs* endpoints, and L0 pet.interact / bubble.action WS broadcasts.
   - Add Rust unit tests for bubble anchor clamping math and shutdown status parsing.
   - Run and pass: ruff check, pytest, scripts/check_invariants.py, cargo test --locked --offline, cargo build --locked --offline --features custom-protocol.
   - Commit locally (NO git push) and hand back to agy for M1-S1 frontend UI.
```
