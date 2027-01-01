# AI orchestrator for Godot projects

[![Tests](https://github.com/OmerAltundagX/ai-orchestrator/actions/workflows/test.yml/badge.svg)](https://github.com/OmerAltundagX/ai-orchestrator/actions/workflows/test.yml)

Give it a goal in one sentence. A manager model splits it into small tasks, cheaper Codex and Claude models do the work, and every change is tested in Godot before it is committed to a separate local branch. It uses the Codex and Claude subscriptions you already have, not API keys, and works with any Godot 4 project that uses [GUT](https://github.com/bitwes/Gut).

## How it works

1. **Plan.** The manager returns a list of tasks with exact files, tests, a proposed model and a few checks that say when the task is done.
   With a `scout` model set, the cheapest model first finds the code the goal is about, so the manager does not search the project itself. With `quickJobs` on, a small change skips the plan and the manager only decides on the finished result.
2. **Work.** One worker at a time per goal edits only the files its task names. With `parallelTasks`, tasks that do not need each other are written at the same time, and with `parallelGoals` several goals run side by side, each in its own copy. Simple tasks go to the cheapest model.
3. **Check.** The orchestrator checks the scope, imports the project in Godot and runs the task's GUT tests.
4. **Review.** The manager reads the diff, answers each check and, if the project has a `visual` script, compares screenshots from before and after for tasks that change how the game looks. With `play` turned on it can also have the game played: walk, attack or open a menu, then check the result. A real defect goes back to the worker once for correction. After a scout, failed tests go back up to three times before the manager looks. A task that still fails is set aside, and independent tasks go on.
5. **Commit.** Accepted work is committed to an `ai-goal/<queue-id>` branch. At the end, the tests of all tasks run again together. Your own branch stays as it is until you run `merge`, and nothing is ever pushed.

The models only write text and scoped edits. The orchestrator itself runs Git, Godot and the tests.

## Does it save anything?

Measured on 2026-12-30 with six real bugs from one Godot game. Each run got the same goal in its own copy of the game, and hidden regression tests judged the result. Costs are list prices, not subscription quota.

| Setup | Cost of all six | Average time | Jobs that passed every original hidden test |
|---|---|---|---|
| **Orchestrator, Claude only** | $1.16 | 5.8 min | 6 of 6 |
| **Orchestrator, Astra as manager** | $1.48 | 6.1 min | 6 of 6 |
| GPT-6.3 Astra alone | $3.50 | | 6 of 6 |
| Claude Opus 5.6 alone | $7.15 | | 6 of 6 |
| GPT-6.2 Sol alone | $1.96 | 4.0 min | 6 of 6 |
| Claude Sonnet 5.5 alone | $1.72 | 1.3 min | 6 of 6 |
| Claude Haiku 5.5 alone | $0.71 | 4.3 min | 5 of 6 |

One extra test was written after the first round. Both orchestrator setups, Opus, Sol and Haiku pass it; Astra and Sonnet alone do not.

Read it with care: every job ran once per setup, some runs shared a busy computer, and the orchestrator was improved while looking at these same six bugs. It used `scout` and `quickJobs`, which are off by default. A cheap model alone is faster. What the orchestrator adds is a tested, reviewed commit on its own branch without anyone watching.

## Requirements

- Windows with PowerShell, Node 24.12 or later 24.x, and Git for Windows
- The Godot 4 console executable, and a Git repository for your game with GUT in `addons/gut`
- The Codex CLI, signed in with a subscription, for planning and review
- Optional: the Claude CLI, signed in with a subscription, as a second source of workers

There are no npm dependencies.

## Quick start

**1. Get the tool and create its local settings.** `local` is ignored by Git and stays on your computer.

```powershell
git clone https://github.com/OmerAltundagX/ai-orchestrator.git
cd ai-orchestrator
New-Item -ItemType Directory -Force local | Out-Null
Copy-Item config.example.json local/config.json
```

**2. Register your game** in a new file, `local/projects.json`:

```json
{
  "default": "my-game",
  "projects": {
    "my-game": {"root": "C:/Projects/my-game"}
  }
}
```

**3. Fill in `local/config.json`.** Set `godot` to the full path of the Godot console executable. For each provider you use:

- List the model IDs its CLI offers in `available`, then assign them to `economic`, `standard` and `powerful`.
- For Codex, also set `manager.primary` to a strong model. Set it for Claude too if Claude should take over planning and review when Codex cannot run. With `codex.manager.minWeeklyPercent` (for example 20), Claude takes over as soon as less than that percentage of the ChatGPT weekly limit is left.
- Turn off paid overage in your account. Only then set `subscriptionVerified` to `true` and `paidOverageEnabled` to `false`.

A provider you do not use can stay as it is.

**4. Check the setup.** These commands use no AI quota.

```powershell
node cli.mjs projects
node cli.mjs health
```

**5. Run your first goal.** The job starts from your last commit, so commit what it should build on, including the `.gd.uid` files Godot creates. Other unfinished work can stay as it is.

```powershell
# Plan only, then read the tasks it saved
node cli.mjs manage 'Add a regression test for the time rules' --prepare

# Run the plan. "last" is the job you saved last
node cli.mjs resume last --execute
```

It ends with a short summary: what is done, what was set aside, the tokens used and the command that shows the changes. Review them. When you are happy, `node cli.mjs merge <queue-id> --execute` tests the work together with your latest commits and then takes it into your project. Add `--json` for the full report. For Turkish text, set `language` to `tr` in `local/config.json`.

## Common commands

| Command | What it does |
| --- | --- |
| `help` | List the commands. |
| `manage '<goal>'` | Preview. Add `--prepare` to plan, or `--execute` to plan and run. |
| `resume <queue-id>` | Show a saved plan. Add `--execute` to run it, or to continue a stopped one. |
| `summary <queue-id>` | Show the result, token use and next step in a few lines. |
| `diagnose <queue-id>` | Explain why a queue stopped and what to inspect. |
| `health` | Check the project, tools and settings. |
| `history` | Show recent jobs with their IDs, and which ones are merged. |
| `quota`, `workers` | Show the weekly limits left and how each model did. |
| `list` | Show the work list. `list add '<goal>' --execute` adds a goal, `list run --execute` runs them and shows a desktop notice at the end. They run one after another, or side by side with `parallelGoals`. |
| `merge <queue-id> ...` | Show what would be merged. With `--execute`, join up to four finished jobs with the checked-out branch in a copy, run their tests there, and move your branch forward only if they pass. Never pushes. |
| `clean` | List old job branches and worktrees that can go. Add `--execute` to remove them. |
| `lessons` | List what earlier jobs in the project taught. `lessons <number> --execute` forgets one. |
| `gut <test> --execute` | Run one GUT test script without AI. |

Run each as `node cli.mjs <command>`. For `<queue-id>` the first 4 or more characters are enough, or `last` for the latest job (not for `merge` and `clean`). Add `--project NAME` to `manage`, `health` or `gut` to use a project other than the default.

## Limits and safety

- Task, worker and manager budgets cap every run. Change them with `--max-tasks`, `--max-attempts` and `--max-manager-calls`.
- Workers cannot edit `addons`, `assets`, `project.godot` or agent instructions. Deleting, publishing and installing stay manual, and work is merged only when you run `merge`.
- The manager can approve high-risk tasks. Any it does not approve wait for you.
- `quota` shows the real token counts of past calls. With `"remainingPercent": "auto"` it also shows how much is left of each weekly limit and of the limit of a few hours, and work is shared out accordingly.
- Task text and file excerpts are sent to the AI providers. Files that look like they hold secrets are left out, but keep secrets out of goals and tracked files.

## More

- [Reference](docs/REFERENCE.md): every setting, command, validation rule and recovery step
- [MANAGER.md](MANAGER.md): guide for an interactive AI manager session
- Tests: `node --test cli.test.mjs`. They need no Godot and no AI quota.

## License

Released under the [MIT License](LICENSE).
