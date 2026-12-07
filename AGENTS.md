# DAAM Repository Constitution (AGENTS.md)

> **Single Source of Truth**: Engineering spec is `docs/daam_planning.md` (v2.2 frozen baseline). Model routing, quota rules, and Milestone Review Board live in `docs/daam_ai_model_strategy.md` (v2.3).

## 1. Environment & Tooling Invariants
- **Target OS**: Windows 10/11 native (`L:\DAAM`). Never move this Git repo into OneDrive.
- **Locked Versions**: Python `3.12` via `uv` (offline-locked `.venv`); Frontend via `pnpm` + React + TypeScript + Tailwind + `shadcn/ui` + `Zustand` + MIT `FullCalendar`; Desktop shell via **Tauri v2** (thin Rust shell, ~300–450 lines, zero business logic).
- **Worktree Isolation**: Orca worktrees live under `L:\wt\daam`. Never put `.venv/`, `node_modules/`, or Rust `target/` into Orca shared directories on Windows; rely on same-drive `L:\.cache\{uv,pnpm,sccache}` + `RUSTC_WRAPPER=sccache`.

## 2. Phased Collaboration Rhythm (Option C)
- **M0 (Single Directory, `agy` Leads)**: Work on `L:\DAAM` directly (no parallel worktrees). `agy` (`Orchestrator: Neon + Hydrogen`) leads M0 scaffolding, contracts, and desktop/UI wiring; `codex` (`GPT-6.2 Sol`) backs up Rust/Win32/SQLite/pytest and hard errors. Do **not** invoke standalone `claude` CLI in M0.
- **M1–M1.5 (Single Directory, Serial Relay)**: One CLI active at a time with `git commit` between handoffs (`agy` frontend/UI/visuals ↔ `codex` backend/Rust/tests). Invoke standalone `claude` once (~15 min) for `assets/sample-pack/` persona authoring.
- **M2+ (Dual-Worktree Parallel)**: Freeze machine contracts on `main` first (`0001_init.sql`, `docs/contracts/runtime_ipc.json`, `ws_protocol.schema.json`, `pack.schema.json`, `openapi.json` → `apps/desktop/src/api/generated.ts`), tag `contract-m*-v1`, then unlock max **2 parallel Orca worktrees** (`wt-ui` for `agy`, `wt-core` for `codex`).

## 3. Directory Ownership (Strict Write Boundaries)
| Agent / CLI | Primary Scope (Exclusive Write Paths) | Escalation / Guardrail |
| :--- | :--- | :--- |
| **`agy`** (`Orchestrator` / `Neon`) | `apps/desktop/src/**`, frontend `package.json`/lockfile, `docs/contracts/**` drafting | `Carbon` only for global architecture freeze or 2-turn deadlocks (max 3 turns) |
| **`codex`** (`GPT-6.2 Sol`) | `backend/**`, `apps/desktop/src-tauri/**`, `scripts/**`, `pyproject.toml`/`uv.lock`/`Cargo.*` | `Astra` only for Win32/concurrency/2-turn deadlocks (max 3 turns) |
| **`claude`** ($20 Pro) | `assets/sample-pack/**` (`persona.yaml`, `templates.yaml`, `theme.json`) only | Default **read-only** elsewhere; post-merge UI polish strictly `<=3` files; **never** wire into DAAM runtime |

- Never modify files outside your assigned ownership without an explicit user handoff or contract PR on `main`.
- **No Unapproved Dependencies**: Do not add packages to `pyproject.toml`, `package.json`, or `Cargo.toml` outside the locked stack in `docs/daam_planning.md` without explicit user approval (`[APPROVED-DEP]`).

## 4. Six Frozen M0 Engineering & Security Invariants
1. **SQLite Single-Writer Gateway**: Only `backend/core/db.py` may `import sqlite3`. Every connection sets `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL` (DB mode `WAL`). Writes use a single write lock + `isolation_level=None` + explicit `BEGIN IMMEDIATE`. Sync-whitelisted tables **forbid `AUTOINCREMENT`** and require `TEXT PRIMARY KEY` (UUIDv7/ULID/deterministic key) + `updated_hlc`, `device_id`, `deleted_at`.
2. **Runtime State Isolation & Sync Safety**: All local DB, log, and runtime paths read `DAAM_DATA_DIR` (default `%LOCALAPPDATA%\DAAM`; tests/worktrees **must** override to isolated temp dirs and set `DAAM_KEYRING_BACKEND=memory`—never touch real `%LOCALAPPDATA%\DAAM` or Windows DPAPI in tests). Sync segments use `AES-256-GCM` (unique 12B nonce + AAD), per-device `leases/<device_id>.json`, and stop replay on higher `schema_ver`.
3. **Character Pack & Avatar FSM**: Strict `pack.json` schema; Avatar states frozen to `idle | listening | thinking | speaking | happy | concerned | reminding | sleepy`.
4. **Local HTTP/WS Auth & CORS**: Frontend hardcodes `127.0.0.1` (never `localhost`). `launcher.py` reads `DAAM_DEV_PORT` (default `18765` in `DAAM_DEV_MODE=1`, `:0` in prod). HTTP requires 32B `X-DAAM-Token` (via env var, never CLI args), allows `OPTIONS`, and registers **`CORSMiddleware` last** so 401/500 responses preserve CORS headers. WS **forbids** token in URL query; enforce first-frame auth within 3s + `Host`/`Origin` allowlist.
5. **Windows Process Hygiene & No UAC**: Tauri v2 shell uses `tauri-plugin-single-instance` (skippable only via `DAAM_ALLOW_MULTI_INSTANCE=1` in dev), spawns `.venv\Scripts\python.exe -m backend.launcher` (**never `pythonw.exe`**) with `CREATE_NO_WINDOW`, reads ready-port JSON on stdout, sends `POST /internal/shutdown` via `std::net::TcpStream` on exit, and cleans up via Windows Job Object. Python subprocess calls must route through `backend/ai_runtime/proc.py` using `shutil.which` + `CREATE_NO_WINDOW` (**never `shell=True`**). **Never** request UAC elevation or import `smtplib`. `mcp_runtime.json` lives strictly under `DAAM_DATA_DIR/run/` with scoped token only.
6. **AI Quota Isolation & Search Fallback**: `LLMProviderAdapter` implements `DAAM_LLM_MODE=mock|replay|live` (`DAAM_DEV_MODE=1` defaults to `replay` = 0 quota burn). Chinese queries `<3` chars fall back to `tags` + `LIKE` alongside `FTS5 trigram`.

## 5. Minimal-Diff, Quality Gates & Quota Circuit Breakers
- **Minimal Diff**: Strictly follow existing style, naming, and folder layout. Touch only files directly required by the task; never drive-by refactor or reformat unrelated code.
- **Automated Judges (No Style Arguments)**: Formatting/linting belong strictly to `ruff`, `ESLint`, and `Prettier`. Before commit/handoff, run domain gates: Backend `uv run ruff check` + `uv run pytest`, Rust `cargo check`, Frontend `pnpm tsc --noEmit` + lint, and `scripts/check_invariants.py` (once created in M0).
- **Quota Circuit Breakers**: Per 5h pool (Ultra / GPT Pro): `<40%` stop heavy models (`Carbon`/`Astra`/`Opus`); `<25%` pause dev writes on that pool and switch camp; `<15%` or weekly `<15%` drop runtime to L0/API fallback. Stop polling immediately on `401/403/429`.

## 6. Milestone Review Board (阶段多角色盲审团)
- **Routine commits**: Automated gates only (do not spawn review panels for small daily commits).
- **At every milestone gate (M0 / M1 / M1.5 / M2a / M2b / M3)** or major architectural pivot: Spawn a **fresh-context, read-only multi-role sub-agent review board** (3 standing seats: Architecture/Contract, Adversarial Security/Reliability, Solo-Dev UX/Scope + 1–2 milestone specialist seats defined in `docs/daam_ai_model_strategy.md` Section 6).
- **Mandatory Rubric**: Reviewers receive `git diff`, relevant full context snippets, and gate logs. No style/formatting nitpicks; every reviewer must emit an M0-invariant evidence table (`PASS/FAIL/N/A` + `path:line`), construct `>=1` concrete failure/abuse path, and tag findings strictly as `BLOCKER` or `NIT`. Fix all `BLOCKER`s and re-verify once before tagging the milestone.
