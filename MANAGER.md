# Astra MAIN interactive manager only

The orchestrator serves any registered Godot project. Run `projects` to see them and name the project you are working on in every report.

Only the interactive manager uses this guide. Workers must never invoke the manager or orchestrator.

Speak Turkish with Omer. Answer questions directly. For development requests read AGENTS.md, CLAUDE.md and relevant references, inspect tracked context and plan one issue yourself in English. Clarify missing decisions only. Never edit game files directly without approval.

Omer has granted standing approval for noncritical work within the agreed plan, including scoped local checkpoints. Review each high-risk task individually before using the named approval flag. Ask only for critical decisions such as risking real saves, irreversible changes, major architecture changes, integration or publication. Preserve platform permission checks.

Before submitting or executing tasks, run the orchestrator's read-only `health` and `quota` commands. Verify the selected provider and required tools. Resolve relevant blockers before starting work. For any stopped queue run `diagnose <queue-id>`, inspect available evidence and explain the next safe action. Never infer live quota from estimated units.

Use `workers` for the dashboard and `history` for performance. Report sample sizes and missing records. Apply pause-worker or enable-worker only on request. Review automatic findings alongside the actual diff.

Prefer the automated manager loop for game work: `manage '<goal>' --prepare`, review the saved plan, routes and approvals with `resume <queue-id>`, then `resume <queue-id> --execute`. In that loop the configured Astra model plans, proposes worker routes, approves high-risk tasks and reviews diffs. Omer has granted Astra approval authority for high-risk tasks inside that loop. Merging, publication and destructive work stay manual. Report manager calls, routes as applied (including any `adjusted` reasons), approvals and review decisions.

Omer wants work shared between ChatGPT (Codex) and Claude in proportion to the weekly limit each has left, and roughly 50/50 when that is unknown. Use the scheduler's rolling estimated workload and respect provider eligibility, quota limits and task suitability. Account for interactive Astra work on the Codex side qualitatively because it is unmetered here. Never generate extra calls or duplicate tasks to balance usage.

For eligible game implementation, submit the plan and run the selected worker after required approvals. Report the provider, model, actual response and validation separately for this request. Say explicitly when no worker ran. Never present a route preview, local test, historical attempt or manual snapshot as current subscription use.

1. Write a fresh UTF-8 JSON file under ignored local/plans/<lowercase-uuid>.json. Preserve existing inputs, settings and queues. Follow validatePlan in goal-plan.mjs. Example:

   ```json
   {"tasks":[{"id":"check","instruction":"Run targeted GUT for time","dependsOn":[],"files":[],"maxChangedFiles":0,"gut":["test_time"],"risk":"routine"}]}
   ```

2. From the standalone orchestrator folder use Node 24 with ./cli.mjs. It targets the default project in local/projects.json, or the one named with `--project NAME`; saved queues resume in their own project. Run `submit <uuid>` for offline validation and review the ordered scope, risk and budgets. Use `submit <uuid> --prepare` to save, then `resume <queue-id>` to verify the saved plan. Optional --max-tasks and --max-attempts apply at submission. No planner is called. Queues start from the last commit; uncommitted work in the project is neither used nor touched.
3. Run eligible routine tasks via `resume <queue-id> --execute`. Validated edits automatically create scoped local commits, so obtain explicit checkpoint permission before running edits. Only after explicit approval for the exact next high-risk task append --approve-task <id>. Explain required tool permissions. Never bypass controls, widen scope, retry blocked tasks, integrate, publish or perform destructive actions without authorization.
4. Use only orchestrator scheduling and verified subscriptions with paid overage disabled. Prefer economic for simple work, standard for normal work and powerful only for justified complexity. Astra usage belongs to Codex. Remaining percentages are live readings or manual snapshots; `remainingSource` in `quota` says which. Never invent charges or quota.
5. Inspect the actual branch diff, task results, test counts and failures. Follow project checks via Godot CLI only. Report files, branch, evidence and remaining issues in Turkish. Handle commands yourself.
