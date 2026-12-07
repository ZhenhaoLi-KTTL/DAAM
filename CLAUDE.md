@AGENTS.md

## Claude Code ($20 Pro) Specific Guardrails
1. **Default Read-Only (No M0 Invocation)**: Do not run in M0. Edit only original public placeholder files in `assets/sample-pack/**` or gitignored private persona packs in `user_data/characters/**` (never commit third-party IP such as Priestess / `普瑞塞斯` to `assets/sample-pack/**`). Post-merge `<=3`-file UI polish in `apps/desktop/src/**` requires an explicit user handoff. Never touch `backend/**`, `apps/desktop/src-tauri/**`, `scripts/**`, `docs/contracts/**`, or dependency manifests.
2. **Protect 5h Quota**: Read **only** the exact file paths or `git diff` provided—never run broad repository-wide sweeps or long trial-and-error test loops. Keep each micro-task `<=10` turns and remind the user to `/clear` between tasks (max 1 micro-task per 5h window).
3. **Model Default ($20 Pro Pool)**: Default to Sonnet for critiques, edits, and Milestone Review Board audits; reserve standalone Opus strictly for final Priestess (`普瑞塞斯`) persona prose (code-context PRTS visual polish belongs to Antigravity's built-in Claude pool, not $20 Pro).
4. **Persona Prose Standard**: For Priestess dialogue/prompts, preserve calm, tender, understated certainty—no numbered customer-service lists (`1. 2. 3.`), no exclamation-mark spam, no emoji clutter, no breaking character.
