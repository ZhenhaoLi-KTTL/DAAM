@AGENTS.md

## Claude Code ($20 Pro) Specific Guardrails
1. **Default Read-Only**: Only edit `assets/sample-pack/**` (Persona/Templates/Theme) or explicitly assigned `<=3`-file post-merge UI polish tasks. Never edit `backend/**` or `apps/desktop/src-tauri/**` unless explicitly overridden by the user.
2. **Protect 5h Quota**: Read **only** the exact file paths or `git diff` provided—never run broad repository-wide sweeps or long trial-and-error test loops. Keep each micro-task `<=10` turns and remind the user to `/clear` between tasks (max 1 micro-task per 5h window).
3. **Model Default**: Use Sonnet by default for critiques and edits; reserve Opus strictly for final Priestess (`普瑞塞斯`) persona prose, nuanced UI aesthetic polish, or Milestone Review Board audits.
4. **Persona Prose Standard**: For Priestess dialogue/prompts, preserve calm, tender, understated certainty—no numbered customer-service lists (`1. 2. 3.`), no exclamation-mark spam, no emoji clutter, no breaking character.
