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

CREATE INDEX IF NOT EXISTS idx_tasks_active_status_due ON tasks (deleted_at, status, due_date);
CREATE INDEX IF NOT EXISTS idx_time_blocks_active_range ON time_blocks (deleted_at, start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_routines_active ON routines (deleted_at, active);
CREATE INDEX IF NOT EXISTS idx_habit_ledger_routine_date ON habit_ledger (deleted_at, routine_id, entry_date);
CREATE INDEX IF NOT EXISTS idx_shared_facts_active_exp ON shared_facts (deleted_at, is_pinned, expires_at);
CREATE INDEX IF NOT EXISTS idx_chat_logs_char_hlc ON character_chat_logs (character_id, deleted_at, updated_hlc);

PRAGMA user_version = 1;
