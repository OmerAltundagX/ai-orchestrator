# Reference

Full behaviour, settings and safety rules. For an introduction and quick start see the [README](../README.md).

Run from the standalone orchestrator folder in PowerShell with Node 24.12 or later 24.x, Git for Windows, and the Godot console executable. Git LFS is needed only for repositories whose `.gitattributes` use it. There are no npm dependencies. Set a Git author name and email for local checkpoints.

## Projects

Register projects in `local/projects.json`. A legacy `local/project.json` (`{"root": ...}`) is still read as a single project named `default`.

```json
{
  "default": "my-game",
  "projects": {
    "my-game": {"root": "C:/Projects/my-game"},
    "other-game": {
      "root": "D:/Work/other-game",
      "editableDirs": ["src", "test", "docs"],
      "sensitive": ["^src/net/"],
      "gutScript": "addons/gut/gut_cmdln.gd",
      "gutDirs": ["res://test"],
      "visual": "tools/visual_check.sh",
      "visualHelp": "scripts/debug/map_check.gd",
      "play": true
    }
  }
}
```

Every setting except `root` is optional:

| Setting | Default |
| --- | --- |
| `editableDirs` | Any top-level folder except `addons`, `assets`, `tools`, build, export, platform and dot folders, which are never editable. With a list, root-level files are limited to `README.md`. |
| `sensitive` | Generic Godot hot spots always make a task high risk: autoloads, `.tscn` scenes, saves, settings, config, controls, bindings, input maps and localization. These regular expressions add project-specific ones. |
| `gutScript` | `addons/gut/gut_cmdln.gd`. |
| `gutDirs` | The project's `.gutconfig.json`. |
| `visual` | None. The `visual` command and screenshots in reviews are then unavailable. The script gets a frame count and options, and writes PNG frames to `test_frames/`, which the project should ignore in Git. |
| `play` | `false`. With `true` the manager may have the game played for its review. See Play test under Manager loop. |
| `visualHelp` | None. A file whose leading comments list the script's options. The manager reads them, and the script's own leading comments, to choose scenes. |

Workers may edit `.gd`, `.gd.uid`, `.tscn`, `.md`, `.json`, `.csv` and `.txt` files inside the editable scope, never `project.godot`, AGENTS.md or CLAUDE.md. Choose a project with `--project NAME` on `goal`, `manage`, `submit`, `task`, `health`, `gut`, `import` and `visual`. Without it the default project is used. A saved queue records its project and always resumes there. `quota`, `history` and `workers` cover all projects, because subscriptions are shared. `node $cli projects` lists the registered projects and whether each has `project.godot`, GUT, `.gutconfig.json`, Git, AGENTS.md and CLAUDE.md.

The Godot console path is machine-wide: `"godot"` in `local/config.json`, or the `GODOT` environment variable, which takes precedence.

```powershell
$dir = $PWD.Path
$cli = "$dir/cli.mjs"
if (!(Test-Path "$dir/local/config.json")) {
    New-Item -ItemType Directory -Force "$dir/local" | Out-Null
    Copy-Item "$dir/config.example.json" "$dir/local/config.json"
}
node --test "$dir/cli.test.mjs"
node $cli projects
```

## Subscription configuration

In each provider's interactive CLI, verify subscription sign-in, disable paid overage, and check the selectable model IDs. Put the exact IDs or aliases in `available`. In `codex.goalPlanner`, set `economic` to the verified **GPT-6 Luna** ID and `powerful` to the verified **GPT-6.2 Sol** ID. Leave the powerful entry null if unavailable. Planner selection stays on Codex. Luna is always attempted first. Sol is used once only if Luna asks for deeper reasoning (`needs-escalation`, reason `complexity`) or produces a structurally unusable plan. If Luna reports `needs-context` (the goal names no findable file or area), planning stops with a message saying what to name, because a stronger model cannot supply missing information and Sol is not launched. A CLI failure or a manual-only response stops planning.

Assign the verified worker models to each provider's `economic`, `standard`, and `powerful` tiers. Null disables a tier. Set `subscriptionVerified` to true and `paidOverageEnabled` to false only after verifying the account. `remainingPercent` is the share of the provider's weekly limit that is left. Set it to `"auto"` to read it from the provider's own CLI (`/usage` in Claude Code, `codex app-server` for Codex). Both answer without a model call, in a few seconds. The limits are read before planning and before each task with files. The same reading gives the limit of a few hours (five in both subscriptions), which can run out while most of the week is left. A provider whose short limit is used up gets no work and does not manage until the time at which it is renewed; `quota` shows both limits, that time and the blocker `short-limit`. A limit that cannot be read counts as unknown. Claude Code has no structured field for it, so a changed `/usage` text also counts as unknown. A number is a manual snapshot, zero pauses a provider and null means unknown, which gets full weight. Workers are selected per task from eligible subscriptions using recent estimated workload and remaining quota. Each planner launch counts against Codex in the same rolling 40-attempt scheduling window. The estimates are 1, 3, or 8 units and do not measure tokens or billing (see Measured tokens).

The runner rejects billing and routing environment overrides for the affected provider. It uses the native CLIs with a limited environment and approval rules. Codex ignores user configuration, runs with no interactive escalation or subagents, and uses read-only planning and workspace-write editing. `codex exec` does not inherit the top-level `-a never`, so the runner also passes `-c approval_policy="never"` after `exec`. Without it the thread waits for a human approval that `exec` rejects at once, and even reading AGENTS.md fails on Windows. Commands run inside the sandbox and escalation is refused. `approvals_reviewer="auto_review"` is deliberately not used. On Windows the runner also passes `-c windows.sandbox="elevated"`, because `--ignore-user-config` drops the `[windows]` table, and without a Windows sandbox every command is `blocked by policy`. The elevated sandbox must already be set up once through the Codex app or an interactive Codex session. Claude is restricted to read and edit tools with strict MCP settings and no shell. Project Codex config and MCP config files cause AI launches to stop. Subscription verification is a manual snapshot. Refresh it after account, model, or CLI changes.

## Minimising subscription use

- **Planner context.** Before launching the planner, `context.mjs` picks up to 6 tracked files (2.4 KB each, 9 KB total) whose paths the goal names or whose file names match its keywords, ordered deterministically, and puts excerpts in the prompt as untrusted data. A longer file is cut to the lines around the goal's words, and a long scene or data file without a match is skipped. The names of up to 12 matching test files are listed, so the planner can extend them instead of adding new ones. Only `git ls-files` paths are considered, so untracked and ignored files never appear. Excluded: unsafe paths (absolute, `..`, backslashes, drive letters, dot-segments, Windows device names), `assets/`, `addons/`, `.vendor/`, `.godot/`, `test_frames/`, `.test-output/`, `tools/ai-orchestrator/`, `.env*`, key and credential-like names, `*.import`, `*.tres`, `*.uid`, symlinks, binary files, files over 1 MiB and any file whose text looks like a key or password. Progress output lists the chosen paths and sizes, never their text.
- **Worker model tier.** `modelLevel` (plan.mjs) uses only the task text and its scope. A small scope (one or two files, a short instruction with a docs, comment, text, assertion, test or single-function cue, or only tests and docs files) takes the economic tier. Broad words (all, every, across, rewrite) take standard. Complexity keywords (refactor, save, security, ...) take powerful. Text length alone never escalates. This is independent of risk: risk and approval come only from `classify` and the plan validator, so a small code fix can be economic and still `high`.
- **Worker context.** The project rules are placed in every worker prompt: AGENTS.md and CLAUDE.md for Claude, CLAUDE.md for Codex, which loads AGENTS.md itself. Codex also gets the current text of its scoped files. The total is at most 24,000 characters, and secret-like files are left out. Fewer file reads mean fewer turns, and every turn resends the conversation. Claude runs with a short task-specific system prompt instead of Claude Code's general one, and without Claude Code's own loading of CLAUDE.md and of your private memory notes.
- **Measured tokens.** Both CLIs run in JSON mode and report real token counts. Each call adds a `usage` row to `local/history.jsonl`, worker runs keep theirs under `usage`, and `quota` shows averages per model and purpose under `tokens`. Input includes cached tokens. Scheduling still uses the 1, 3 and 8 unit estimates.
- **Failure reasons.** A failed planner or worker is reported as `quota`, `auth`, `context-limit`, `model`, `timeout`, `launch` or `worker-failed`, with a one-line hint, the exit code and a sanitized stderr tail of at most 200 characters (`failure.mjs`). These failures are never retried or escalated automatically. Only the correction round and failover of a managed queue (see Manager loop) repeat a task.

## Plan, review, and execute

```powershell
# Offline dry run shows the planner route and budgets.
node $cli goal 'Fix the spelling typo in the project README'

# Explicitly run the read-only subscription planner and save a queue for review.
node $cli goal 'Add a focused regression test for an existing time rule' --prepare --max-tasks 3 --max-attempts 4

# The queue ID from the result, its first 4 or more characters, or last.
$id = '<queue-id>'
node $cli resume $id
node $cli resume $id --execute

# Approve exactly the next high-risk task after reviewing its saved scope.
node $cli resume $id --execute --approve-task '<task-id>'

# Plan and immediately run eligible work.
node $cli goal 'Fix the spelling typo in the project README' --execute
```

`--prepare` runs the planner, uses subscription capacity, and writes an ignored local queue. The project may contain uncommitted work. A queue always starts from the last commit: planning reads that commit in the queue's own worktree, and your files are neither read nor changed. Progress output says how many uncommitted files were left out and names any that the plan also wants to edit, because merging those may conflict. Only `--prepare` from a clean checkout plans in the project itself and creates no worktree yet. If planning fails, its worktree and branch are removed. The bare `goal` command launches no processes. `task` remains available as a worker-model preview. Use `goal` for AI execution.

Plans have exact file paths, scoped change limits, task IDs, dependencies, a risk level, and up to three targeted GUT selectors per task. The validator orders prerequisites first and rejects cycles, missing dependencies, unsafe paths, unexpected fields, and out-of-budget plans. Routine tasks and low-risk edits run with `--execute`. Uncertain scope, sensitive paths, and model-declared high risk pause for approval. Deletion, publication, Git integration, dependencies, and major architectural changes stay manual. The autonomous allowlist covers the project's editable text sources (see Projects). It excludes assets, addons, tools, project settings, and agent instructions.

A goal defaults to six planned tasks and eight worker or validation-only attempts. The respective maxima are 16 and 32. Planning is independently capped at two launches. Each admitted attempt is written before work starts. Progress events go to stderr and the final structured report goes to stdout. At a terminal, both are shown as short text, in English or, with `"language": "tr"` in `local/config.json`, in Turkish. Text written by the models is not translated. Piped output and `--json` keep the JSON. An approval pause, failed run, or exhausted budget exits nonzero.

## Manager loop (Astra)

`manage` puts a Codex manager model at the head of the team. Set `codex.manager.primary` to the verified **GPT-6.3 Astra** ID and `codex.manager.fallback` to **GPT-6.2 Sol** (either may be null). The fallback runs only when the primary reports a quota or model failure. Worker pause markers do not affect the manager. Billing overrides, an unverified Codex account and a zero quota snapshot do. To let Claude take over when no Codex manager can run, set `claude.manager.primary` to a strong Claude model. It takes over after any failed Codex call, with read-only tools. To hand over before the limit runs out, set `codex.manager.minWeeklyPercent`, for example to 20. Before each manager call the runner then reads the ChatGPT weekly limit from the Codex CLI (`codex app-server`, no model call, about 3 seconds). Once less than that percentage is left, Claude manages for the rest of the run and Codex is tried only if no Claude manager can run. The next run checks again, so Codex returns after the weekly reset. If the limit cannot be read, Codex stays first. Workers are not affected. Each launch, including a failed one, counts against `--max-manager-calls`. A model that failed is not tried again in the same run, and a provider without quota or sign-in gets no worker tasks either.

```powershell
node $cli manage 'Add a focused regression test for an existing time rule'            # offline preview
node $cli manage 'Add a focused regression test for an existing time rule' --prepare  # manager plans and routes; review the queue
node $cli resume $id --execute                                                         # continue a managed queue
node $cli manage '<goal>' --execute --max-manager-calls 8                              # plan and run immediately
```

The manager is called read-only and returns JSON only. It receives the pre-collected context, AGENTS.md and CLAUDE.md in the prompt, so it never depends on shell reads. The orchestrator runs every command.

- **Scout.** Optional. Set `scout` under `codex` or `claude` to a cheap verified model. Before the plan it splits the goal into cases and names the code of each case as file and lines, using read-only tools. The manager plans from those excerpts without tools, the worker gets the same excerpts, and the review sees the original goal, every case and the code that was found but not changed. If the scout fails or finds nothing usable, the other provider's scout is tried, then the plan is made as without one.
- **Small jobs.** Optional, `"quickJobs": true`, and only with a scout. If the scout finds one bounded change, there is no plan: the goal is the instruction, the cases are the checks, and an economic worker starts. The manager still reviews the tested change before it is committed. Planning stays for scenes, sensitive files, changes to how the game looks, more than 8 files, long goals, and changes without tests.
- **Plan.** One call returns the tasks (validated by `validatePlan` exactly as before), a proposed `provider` and `tier` per task, and approvals for high-risk tasks with a one-line reason.
- **Routing.** `routeTask` (plan.mjs) treats a proposal as advice. A tier above the rule estimate (`modelLevel`) needs a one-sentence reason from the manager and is capped one level above it (`tier-capped`). Without a reason the estimate applies (`tier-unjustified`), so simple tasks go to economic models. An ineligible provider falls back to the scheduler. Each provider's fair share of the rolling units follows its `remainingPercent`: 52% and 3% left give shares of about 95% and 5%. A provider too far above its share is swapped for the other when that one can serve the tier. With equal or unknown limits that is 50/50, and too far means more than 16 units ahead of the other. Each run records the proposal and any adjustment under `route`.
- **Approval.** A high-risk task runs when the manager approved it (`approvedBy: "manager"`) or a human passes `--approve-task`. Approval never lowers risk or widens scope. Destructive, publishing, dependency and Git integration work is rejected by `requireManual` before any model sees it, and no model ever merges: only the `merge` command does, when you run it. Words games use too, such as reset, release, push, merge or delete, count only together with Git, publishing or project files, and the message quotes the part that was refused.
- **Review.** After scope checks, automatic review, import and targeted GUT pass, the manager reviews the bounded diff (48,000 characters, withheld if it looks like a secret) and the worker summary as untrusted data. A longer change is shown with fewer unchanged lines around each edit. If it still does not fit, short files stay whole, the long ones share the room, and the manager is told to open those in the worktree and read the rest. It rejects only real defects; minor gaps are accepted and named in the reason. `accept` checkpoints.
- **Checks.** The plan also lists 3 to 6 concrete statements per task that are true once it is done (`managerChecks`). The worker sees them, and the review answers each one with `yes`, `no` or `unclear` and a short note (`managerReview.checks`). A `no` rejects the change even when the decision says accept. `unclear` does not: a check can be wrong. A plan or review without usable checks is still valid.
- **Screenshots.** In a project with a `visual` script the manager names up to two scenes for each tested task that changes how the game looks (`managerShots` in the saved plan). The script draws them in the worktree before the worker starts and again after the tests pass, and the last frame of each is kept in `local/shots/<queue-id>`. For something that moves the manager can ask for three moments of the run (`"moments":3`). It compares the pictures before and after together with the diff. A view that does not exist before the change simply has no earlier picture. It rejects for a picture only when the change clearly looks broken or is missing. A picture that could not be taken is reported and does not stop the task. The review also says whether any picture shows the change in the state the task is about (`managerReview.seen`). If none does, `summary` asks you to look at it in the game yourself. The game window opens for a few seconds each time, and each picture adds some input tokens to the review.
- **Correction.** In a managed queue, a manager rejection, a failed targeted GUT run or Godot import errors give the worker one correction round per task. The worker gets the reason, repairs its own edits in the same scope, and runs one tier higher where the cap allows it. Everything is then validated and reviewed again. It uses one worker attempt and up to one more manager review, within the same budgets, and is recorded under `correction`. A second failure, an unchanged result or an exhausted budget stops the task. `diagnose` reports `stage: manager` for a rejection. After a scout, failed tests and imports get up to three rounds, the last one a tier higher. An economic worker that gives up, or whose repair changes nothing, is replaced by the next tier at once. A manager rejection still gets one round. Scope violations, timeouts, automatic review findings and unexpected Git changes are never corrected automatically.
- **Play test.** In a project with `"play": true` the manager can write up to 20 steps for a tested task: hold input actions, click, wait, take a picture, remember a value, check a node or property, and give a number, true/false or text property another value to reach a state such as low health (`managerPlay`). After the tests pass, Godot runs the chosen scene with the orchestrator's own `play.gd`, so nothing is installed in the project. Options (`args`) only work in a scene whose scripts read the command line. The runner finds those scenes and names them to the manager. A play that puts options on another scene is moved to the scene that knows them all (the one with the `visualHelp` script first), or left out if there is none. The game runs at a fixed frame rate without sound, faster than real time, and in its own user folder that is emptied each time, so it starts without a save and never touches yours. It opens a window only when a step takes a picture. The manager reads the outcome of each step and any script errors. A failed step does not reject the change by itself, because the step may be wrong. Setting a value uses the node's own `set_<property>` method if it has one, so the game's signals fire. Steps cannot call other methods. If nothing can bring the game into the state a change needs, for example a companion at the player's side, the manager may have the task add a small debug option for it to the `visualHelp` script. That works only if it is a `.gd` file in an editable folder. Records are in `local/plays/<queue-id>`, pictures in `local/shots/<queue-id>`.
- **Lessons.** When the manager rejects a change, or accepts one after a correction, it can add one general sentence that would have prevented the mistake. It is kept per project in `local/lessons.json` (30 at most, a repeated one moves to the front), and later planners and workers get the newest eight as data. `lessons` lists them and `lessons <number> --execute` forgets one that is wrong or outdated. Rules that should always hold belong in the project's AGENTS.md or CLAUDE.md.
- **At the same time.** With `"parallelTasks": 2` in `local/config.json` (1 to 3, default 1) a managed queue lets that many workers write at once. A later task starts ahead of its turn when every task in its `dependsOn` is done and it shares no file with an unfinished task before it. Its worker writes in a bare copy under `local/ahead`, without assets or Godot. Tests, review and commit still happen one task at a time: when the turn comes, the edits are taken over into the queue's worktree, on top of the commits before it, and go through every check as usual. So nothing has to be merged, and a mistake between two tasks shows up in the tests or the review of the later one. A copy that cannot be used, for example because its worker left the scope, is dropped and the task is written again. Workers start ahead only while the budgets have room and at least 3 GB of memory is free, and not past a task that waits for your approval. If the queue stops first, their work is lost and is done again on resume. It costs no extra model calls otherwise. The setting has no effect on a goal with a single task, which is most small ones.
- **Failover.** In a managed queue, a worker that fails to run or start and leaves no edits is replaced once by the other provider at the same tier, if that provider is eligible. It uses one more worker attempt and is recorded under `failover`. The failed provider gets no more tasks during that run. A timeout is never retried.
- **Cut off by a limit.** When a worker reaches its usage limit (`quota`) after it has edited files, a managed queue keeps the edits. The tests run and the manager reviews them, knowing that the worker was stopped early. If they are fine, they are committed without another worker. If not, the usual correction finishes the job at the same tier with the other provider, and a correction that was itself cut off does not use up the round. The task records `cutOff`. Resuming a job that stopped this way does the same.
- **Set aside.** When a task stops for a reason of its own (rejected or failed twice, incomplete, blocked by automatic review) and other tasks are done or can still run, its edits are copied to `local/blocked/<queue-id>/<task>` (`files`, plus `changes.patch` for tracked files) and the worktree returns to the last commit. Independent tasks go on, and tasks that depend on it are skipped. The queue ends as `partial` with a nonzero exit. Otherwise the queue is `blocked` and the edits stay in the worktree. Timeouts, unexpected Git changes and failed manager calls always stop the whole queue.
- **Budget.** Each manager launch counts as 8 Codex units in the 40-attempt window and against `--max-manager-calls` (default max tasks + 4, at most 40). A task with files does not start unless one review call remains.

### Work list

A list of goals that run without you, for example overnight:

```powershell
node $cli list add 'Add a regression test for the time rules' --execute
node $cli list add 'Show the day number in the HUD' --project NAME --execute
node $cli list                    # what waits, what is done, what needs you
node $cli list run --execute
node $cli list remove 2 --execute # leaves the queue, branch and worktree of that goal
```

Each goal runs as `manage '<goal>' --execute` with the default budgets, so it plans, works and reviews like any other queue and costs the same. **Each starts from the project's last commit on a branch of its own.** A goal cannot build on an earlier one of the same list until you have merged that one, and two goals that change the same files may conflict when you merge. Put dependent steps into one goal.

**Side by side.** Set `"parallelGoals": 2` in `local/config.json` (1 to 3, default 1) to run that many goals at the same time. Every goal still has its own branch and worktree, and its tests get their own Godot user folder. The goals use the same quota as in turn, only sooner. All goals together start at most three Godot processes at once, and only one of them opens the game window at a time. Another goal starts beside a running one only while at least 4 GB of memory is free; otherwise it waits for that one to end. Lines at the terminal start with the number of the goal, and JSON progress has it as `goalNumber`. When two goals of a run have changed the same file, the run says so, because merging both may conflict. They are not held back for each other: each starts from the last commit anyway.

A goal that is blocked, needs an approval or could not be planned is left for you and the next one starts. When no model can work (limits, sign-in), the list stops: no other goal starts, and one that is running may finish. Run it again later: finished goals are skipped, interrupted ones and ones whose review found no working manager continue in their queue, and waiting ones start. `list` reads the state from the queues, so it also shows what you resumed yourself. The list holds up to 20 goals in `local/list.json`.

Progress goes to standard error: short text at a terminal, one JSON object per line in a pipe, a file or with `--json`.

A desktop notice appears when the run ends. It stays on this computer and holds only counts or the reason for a stop. Set `"notify": false` in `local/config.json` to turn it off.

## Naming a job

`resume`, `summary`, `diagnose`, `merge` and `clean` take the full queue ID or its first 4 or more characters. If several queues start the same, the command stops and asks for more. `last` (or `son`) means the queue that was saved last, by the time of its file. `merge` and `clean` do not accept it, so nothing is merged or removed by mistake. Reports always hold the full ID.

## Text and JSON

At a terminal, `help`, `health`, `quota`, `workers`, `history`, `projects`, `diagnose`, `summary`, `list`, `lessons`, `clean`, `gut`, `import`, `visual`, the `manage` preview, the worker controls and finished queues print a short text in the configured `language`. Errors are translated too, and a mistyped command or option names the closest one. Pipes, scripts and `--json` get the full JSON report and English errors. Only `help` and `summary` print text there as well, unless `--json` is given.

## Offline monitoring

These commands return JSON, reject execution flags, leave queues and locks intact and never run an AI model or Godot. `quota` and `workers` ask the CLIs of providers set to `"auto"` for their limits; the others are fully offline.

| Command | Report |
| --- | --- |
| `node $cli health` | Checks the selected project: Git status, Git LFS (only when used), lock, CLI overrides, `project.godot`, the Godot console, GUT, the visual script and Git Bash (only when configured), worker CLIs and scheduling. Exit 1 means attention is needed. `uncommitted` counts files that new queues will not see. |
| `node $cli projects` | Registered projects, the default, and what each one provides. |
| `node $cli quota` | Shows the weekly limit left (`remainingSource` says live or manual), the short limit (`shortLimit`, live only), provider blockers, configured worker tiers, worker and planner counts, estimated units and current routing by tier. |
| `node $cli summary $id` | Prints a short text for a saved queue: task results, set-aside changes, tokens, budgets and the next step. It also sees when the work is already merged or its working copy was removed. |
| `node $cli merge $id` | Shows what taking a finished job into the project would do. See Merging. |
| `node $cli diagnose $id` | Validates a saved queue and reports its state, available failure evidence and next inspection step. `preserved` says whether the queue's worktree (`null` if it was never created) and branch still exist, and whether it is `merged`, and the advice follows it after cleanup. Reading a report never retries work. |
| `node $cli history` | `jobs` (newest first, with goal, date, state and `merged` for finished ones), task outcomes, attempts newest first and model performance by provider and category. Queues saved before goals were recorded show their task names instead. |
| `node $cli workers` | CLI dashboard with provider blockers, current tier routes, outstanding tasks, ten recent attempts and performance. |

Performance counts completed attempts divided by all finished worker attempts, including failures and blocks. Duration includes review, validation and checkpoint time. Validation-only runs, unfinished attempts and legacy attempts without model records do not affect rates. Inspect sample sizes and skipped queues. A recorded running state does not prove a live process.

`workerAttempts` counts scheduling records written before launch. Compare `workerResult` and `exitCode` with `responseStatus` (verified reply format) and `status` (overall task outcome). A successful process can still yield a blocked task. Older single-attempt queues with worker evidence are matched by exact queue ID to one unique assignment in the rolling window. These rows are marked `matched-history`. Missing response and duration fields remain unknown. None of these fields measure live subscription usage.

### Worker controls

Preview `node $cli pause-worker claude` or `node $cli enable-worker codex` with either provider. Append `--execute` to apply under the repository lock. Empty ignored directories named `local/paused-<provider>` exclude future worker assignments without editing subscriptions or planner settings. Enabling only clears that pause. No running process is interrupted or queued work restarted.

### Automatic review

After scope checks and before validation, the runner inspects tracked diff additions and entire new files. Empty or binary content, invalid JSON, conflict markers, GDScript breakpoints and unreadable diffs block checkpoints. Debug prints are warnings. Queue previews include line counts and up to 50 findings without source snippets. Import and GUT must preserve reviewed content. Review the actual diff for intent and correctness separately.

Quota uses the same last 40 AI attempts as scheduling. Null means unknown and zero pauses a provider. Interactive manager usage belongs to Codex and is outside the CLI estimate. Never subtract units from percentages. Routing reflects local configuration, not live authentication or installation checks. A missing historical import scan cannot establish whether Godot emitted errors.

## Direct plans

Use `node $cli submit <lowercase-uuid>` to preview a validated plan from ignored `local/plans/<lowercase-uuid>.json` (regular file up to 128 KiB, UTF-8, single top-level `tasks` array per goal-plan.mjs). Add `--prepare` to save a new queue for resume or `--execute` to run immediately. Both reuse goal budgets and execution controls and skip all planner calls. Each submission creates a fresh queue. Resume using the returned queue ID.

## Validation and recovery

On the first import in a queue, Godot may load resources named in project settings, such as a custom cursor, theme or font, before their imported cache exists. Only a complete, zero-exit scan in which some file under `res://.godot/imported/` is missing, and every error is one of Godot's generic missing-cache, failed-resource, missing `ext_resource` or custom-theme messages, permits one additional import. The first scan is recorded under `initialImport`. The final scan must be clean. Other failures block immediately. This does not resume blocked queues.

Orchestrated GUT runs call Godot directly (`--headless --path . -s res://<gutScript> -gdisable_colors -gexit`). No project test wrapper is needed. Standard output and standard error are read as one log, like a `2>&1` wrapper. The tool keeps numbered script-load errors and everything from the GUT run summary on, and saves the raw log to `local/logs/<queue-id>/<task>-<selector>-<attempt>.log`. After the tests, `finish_audio.gd` stops every audio player still in the scene tree and pauses the processing of autoloads that own one, so the audio mixer can release playbacks in any project. Test assertions and error checks remain active. Every orchestrated run passes `-gfailure_error_types=engine,gut,push_error`, so no `.gutconfig.json` can relax GUT's error tracking: an unexpected engine, GUT or `push_error` error fails its test, while errors a test asserts with `assert_push_error` are handled by GUT. The only error markers tolerated in that output are Godot's shutdown reports `ERROR: N resources still in use at exit (run with --verbose for details).` and `ERROR: N RID allocations of type 'T' were leaked at exit.` after the GUT summary. They are counted as `exitLeaks` in the test record. Any other marker, before or after the summary or on stderr, still blocks the checkpoint.

The first executing task creates a local `ai-goal/<queue-id>` branch and a worktree under `local/worktrees`. Hooks are redirected to an empty directory and inherited `GIT_*` variables are dropped; tests use a mock Git on a path with spaces. For repositories using Git LFS, checkout uses the existing local cache (`GIT_LFS_SKIP_SMUDGE=1` on creation, then offline `git lfs checkout`). Make sure the required assets are already in the cache. Within a queue, workers run one at a time unless `parallelTasks` allows more. The manager checks branch, commit, index, and worktree scope, imports the project with Godot CLI for targeted GUT work, and runs GUT with `-gselect=test_name`. Each selected run needs a zero exit code and a positive, passing test count. Documentation-only edits can checkpoint after Git checks. Game edits and validation-only tasks require targeted GUT results. Review visual changes manually with the project's visual check, if configured, and run broader validation separately before integrating.

Making the worktree ready takes a while in a project with many assets, so it happens in the background while the scout and the manager read the code: Git LFS files, then Godot's first import. A worker starts only after both are done. If no task has tests, the import is stopped. An import that fails here is ignored, and the one after the worker decides. The `.godot` folder of a clean import is kept in `local/import-cache/<project>` and copied into the next worktree. Godot compares the copied files with their sources and imports again what differs. The kept folder is renewed when assets were added, removed or changed, and is not used after a change of import settings (a modified `.import` file) or of the Godot executable. It can be deleted at any time. A project without `.import` files, or one that does not ignore `.godot` in Git, is imported after the worker as before.

When a queue has no more tasks to run, the GUT selectors of every task committed before the final commit run once more on that commit, after a fresh import. The result is in `finalCheck`. If one fails, the queue is `blocked`, `diagnose` reports `stage: final-check`, and the commits stay on the branch. This uses no AI.

GUT, import and visual runs use their own Godot user folder, `local/godot-user/<project>`, on Windows and Linux. `user://` in a test therefore never reaches your saves or settings, and never meets the tests of another session.

Godot creates a `.gd.uid` file beside each new script during import. It is committed with that script and does not count against the task's file limit. Commit the `.gd.uid` files of your existing scripts before the first goal, because any other new file stops the queue.

Godot also compiles a translation CSV into `name.<locale>.translation` files beside it. When a task has the CSV in scope, these files are committed with it, do not count against the file limit and are left out of the manager's review, because they are binary. Workers and plans name only the CSV. Compiled files that the project ignores in Git stay uncommitted, and any other changed `.translation` file stops the queue.

Validated edits receive scoped local commits. A job creates only the goal branch and does not merge or push. See Merging. To inspect the result, use the paths reported in the JSON.

```powershell
git log --oneline "ai-goal/$id"
git -C "$dir/local/worktrees/$id" status --short
node $cli import --execute
node $cli gut test_time --execute
node $cli visual 30 --execute --approve
```

Queues live in ignored `local/queues`. Treat them as private. They contain task instructions, scopes, bounded redacted worker summaries, validation exit codes and counts, and checkpoint IDs. Dependent tasks receive only their direct prerequisites' sanitized summaries and structured results. Worker text is untrusted and cannot change the queue, choose a command, or approve a task. Redaction is pattern-based. Keep secrets out of goals and tasks.

A clean worker failure can be retried by resuming while budget remains. A timeout, unexpected change, failed validation (after the correction rounds in a managed queue), or failed checkpoint stops the queue and preserves the worktree for review. See Set aside for the managed queues that go on.

An interrupted run (Ctrl+C, a closed terminal, a computer switched off) can be resumed. `resume <id> --execute` saves the partial edits in `local/blocked/<queue-id>/<task>-interrupted-<n>`, returns the worktree to the last commit and repeats the task. The interrupted attempt still counts against the budget. If it ended right after the commit of an accepted change, that commit is kept and the task counts as done. Edits outside the task's scope and other unexpected commits still stop for a person. A run that ended while it planned has no queue yet. The next new goal removes its worktree and branch if they hold no edit and no commit of their own, and names them otherwise. `local/lock` names the process that holds it and the processes that one started. The next run takes over a lock whose processes are all gone. Clear it by hand only if it has no `owner.json` and nothing is running.

### Continuing a stopped queue

`resume <id> --execute` also continues a `blocked` or `partial` queue. Nothing is redone that does not have to be:

- **Finished edits** are checked again first: import, targeted GUT and, in a managed queue, the manager's review. No worker runs, so a false alarm or a problem you fixed by hand in the worktree costs no worker attempt from the AI limits. If the check fails again, a managed queue gets one more correction round.
- **Edits the manager rejected** and that are still the same go straight to the correction round.
- **Unfinished edits** (a timeout, a worker that failed half-way for another reason than its usage limit) are saved in `local/blocked/<queue-id>/<task>-stopped-<n>` and the task starts again.
- **Set-aside tasks** of a `partial` queue are put back and treated the same way, and the tasks that depended on them can run. If a later task changed the same file, the task starts afresh. The copy moves to `<task>-stopped-<n>`.
- **A failed final check** runs again.

`diagnose` reports a `cause`: `tools` when an import, test run or model could not work properly, `work` when the change itself failed a check or a review, and `unclear` otherwise. `summary` says the same in words.

Each try counts as one attempt. Add `--max-attempts` or `--max-manager-calls` to raise a used-up budget. Edits outside the task's scope, too many changed files and unexpected commits still stop: remove them by hand, then resume.

### Merging

`node $cli merge <queue-id> [<queue-id> ...]` shows which branch would get the work, the files and the tests. With `--execute` it takes up to four finished jobs of one project into the branch that is checked out there:

1. It joins them in a copy under `local/worktrees`, one merge commit per job, named after the first sentence of its goal.
2. It imports the project there and runs the tests of every job, and the test scripts that the branches changed. A single job on top of the commit it was made from is exactly what was tested before, so nothing runs again. Logs go to `local/logs/merge-<queue-id>`.
3. Only if all pass, the project's branch moves forward to that very commit.

On a conflict or a failed test it reports the files or tests, removes the copy and leaves the project as it was. It solves no conflict, runs no model and never pushes. Commits that you added to a job's branch by hand come along and are tested too. Your uncommitted edits stay, but the command refuses to start if they touch the same files or are staged, if another merge is unfinished, or if no branch is checked out. If the project gets a new commit while the tests run, nothing is merged and you run it again. A partly finished job can be merged as well: its branch holds only accepted tasks. The branches stay until `clean`.

### Cleaning up

`node $cli clean` lists the `ai-goal` branches and worktrees of every registered project, or of one with `--project NAME`, and says what would be removed. `clean --execute` removes only finished queues whose commits are on another local or remote-tracking branch and whose worktree has no uncommitted edits. A squashed or cherry-picked merge has other commits, so it counts as not merged. A Git command that was killed leaves an `index.lock` in the worktree. `clean` and `resume` remove one that is older than five minutes, and ask you to wait for a newer one.

`clean <queue-id> --execute` removes that queue whatever its state. If it is unfinished, unmerged or has edits, everything since its base is first saved in `local/removed/<queue-id>.patch` (`-2` and so on if one exists), which `git apply` can restore on the same base. A branch checked out anywhere but in the queue's own worktree is never touched. Queue records, logs, `local/shots`, `local/plays` and `local/blocked` stay. A removed unfinished queue cannot be resumed.

The lock is shared by all projects, so one orchestrated command runs at a time. Only the goals of one work list run side by side, inside one process. Git checks detect visible worktree and index changes. The CLIs and trusted local tools still share the machine and Git repository. Git cannot audit external side effects or contents beneath allowed generated directories. Local checkpoints indicate the recorded targeted checks passed. Broader regressions, visual quality, and live subscription behavior require separate verification.
