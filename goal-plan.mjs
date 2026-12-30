import { posix } from 'node:path'
import { check, classify, complexity, requireManual, lowCostPath, testPath } from './plan.mjs'
import { contextBlock } from './context.mjs'
import { excludedDirs } from './project.mjs'

// Planners are told to stay under 1200, so a slightly long instruction does not cost a whole plan.
export const maxInstruction = 1500

export const maxFiles = 8
export const taskId = /^[a-z][a-z0-9-]{0,31}$/
export const gutSelector = /^test_[a-z0-9_]{1,80}$/
// Godot text sources any project has: scripts, their uids, scenes, docs and plain data files.
const filePattern = /^(?:[\w-]+\/)*[\w.-]+\.(?:md|gd|gd\.uid|tscn|json|csv|txt)$/
const sensitivePath = /(?:^|\/)(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|agents|claude)(?:[./]|$)/i
// Generic Godot hot spots: autoloads, scenes, persistence, settings, input and localization.
const riskyPath = /(?:^|\/)autoloads?\/|\.tscn$|save|security|settings|config|controls|bindings|input_?map|translations?|locali[sz]ation/i

// `project` limits edits to its editableDirs; without them any non-excluded folder qualifies.
// Root files are limited to README.md when editableDirs is set.
export function allowedPath(file, project = null) {
  if (typeof file !== 'string' || file.length > 180 || !filePattern.test(file) || posix.normalize(file) !== file) return false
  const parts = file.split('/')
  if (parts.some(part => part.startsWith('.') || part.endsWith('.') || part.toLowerCase() === 'agents.md') ||
    sensitivePath.test(file) || file === 'project.godot') return false
  if (parts.length === 1) return file === 'README.md' || !project?.editableDirs
  const top = parts[0].toLowerCase()
  if (excludedDirs.includes(top)) return false
  return !project?.editableDirs || project.editableDirs.some(dir => dir.toLowerCase() === top)
}

export function sensitiveFile(file, project = null) {
  return riskyPath.test(file) || (project?.sensitive ?? []).some(rule => new RegExp(rule, 'i').test(file))
}

export function validatePlan(raw, limit, project = null) {
  check(raw && Object.keys(raw).length === 1 && Array.isArray(raw.tasks) &&
    raw.tasks.length > 0 && raw.tasks.length <= limit, 'Invalid task count or plan shape')
  const tasks = new Map()
  for (const task of raw.tasks) {
    check(task && typeof task === 'object' && Object.keys(task).sort().join(',') ===
      'dependsOn,files,gut,id,instruction,maxChangedFiles,risk', 'Invalid task fields')
    const {id, instruction, dependsOn, files, maxChangedFiles, gut, risk} = task
    check(typeof id === 'string' && taskId.test(id) && !tasks.has(id), 'Invalid or duplicate task ID')
    check(typeof instruction === 'string' && instruction.trim() && instruction.length <= maxInstruction &&
      !/[\p{Cc}\p{Cf}]/u.test(instruction), 'Invalid task instruction')
    requireManual(instruction)
    check(Array.isArray(dependsOn) && dependsOn.length < limit &&
      dependsOn.every(dep => typeof dep === 'string' && taskId.test(dep)) &&
      new Set(dependsOn).size === dependsOn.length, 'Invalid dependency list')
    check(Array.isArray(files) && files.length <= maxFiles && files.every(file => allowedPath(file, project)) &&
      new Set(files.map(file => file.toLowerCase())).size === files.length, 'Invalid allowed paths')
    check(Number.isInteger(maxChangedFiles) && maxChangedFiles >= (files.length ? 1 : 0) &&
      maxChangedFiles <= files.length, 'Invalid changed-file limit')
    check(Array.isArray(gut) && gut.length <= 3 &&
      gut.every(name => typeof name === 'string' && gutSelector.test(name)) &&
      new Set(gut).size === gut.length, 'Invalid targeted GUT selectors')
    const docs = files.length && files.every(file => file.endsWith('.md'))
    check(docs || gut.length, 'Game edits and check-only tasks require targeted GUT')
    check(['low', 'routine', 'high'].includes(risk), 'Invalid risk')
    const sensitive = files.some(file => sensitiveFile(file, project))
    const scripts = files.filter(file => file.endsWith('.gd') && !testPath(file))
    const smallFix = /\b(?:off-by-one|null guard|guard clause|clamp|label text|display text)\b/i.test(instruction)
    const routine = files.length <= 3 && complexity(instruction) < 2 &&
      /^(?:fix|correct|adjust|add|update|run|verify)\b/i.test(instruction) &&
      (smallFix || /\b(?:typos?|comments?|assertions?|regression tests?|unit tests?|targeted gut)\b/i.test(instruction)) &&
      !/\b(?:behavior|behaviour|combat|economy|permissions?|global|balance|migration|save|security|settings)\b/i.test(instruction) &&
      files.every(file => lowCostPath(file) ||
        /\b(?:typo|comment)\b/i.test(instruction) ||
        (smallFix && scripts.length === 1 && file === scripts[0]))
    const inferred = docs && classify(instruction) === 'low' ? 'low' :
      !sensitive && routine ? 'routine' : 'high'
    const order = ['low', 'routine', 'high']
    tasks.set(id, {...task, risk: order[Math.max(order.indexOf(risk), order.indexOf(inferred))]})
  }
  for (const task of tasks.values()) {
    check(task.dependsOn.every(dep => tasks.has(dep)), 'Unknown task dependency')
  }
  const ordered = []
  const added = new Set()
  while (ordered.length < tasks.size) {
    const next = [...tasks.values()].find(task => !added.has(task.id) &&
      task.dependsOn.every(dep => added.has(dep)))
    check(next, 'Cyclic task dependencies')
    ordered.push(next)
    added.add(next.id)
  }
  return ordered
}

export function plannerPrompt(goal, limit, escalated, context = {files:[]}) {
  return `You are a read-only project planner, NOT a worker.
Follow AGENTS.md and CLAUDE.md if they exist. Read them only if their text is not already in your context.
Inspect relevant files only, and only when the text below is not enough.
Your job is to PRODUCE A PLAN for future workers.
The planner must not edit files or run tests itself.
Future workers are allowed to make scoped edits. The orchestrator itself runs Godot import and
the targeted GUT selectors, so never tell a worker to run commands, scripts or tests.

Plan a maximum of ${limit} tasks, and as few as possible. Every task costs its own worker, test runs and review, so one fix or one feature
with its tests is ONE task, even when it touches several files. Never make a separate task for tests of the same change.
Split only when the files do not fit the limit below or the goal names things that have nothing to do with each other.
Code checks these limits, and one broken limit makes the whole plan invalid:
- "instruction": one line of at most 1200 characters.
- "files": at most ${maxFiles}. "maxChangedFiles": from 1 to the number of files, or 0 without files.
- "gut": at most 3 selectors, the most relevant ones, each a test script name such as "test_example" without path or extension.
- "risk": "low", "routine" or "high".

Documentation-only example:
{"tasks":[{"id":"clarify-doc","instruction":"Improve one documentation paragraph for clarity, preserving its meaning.","dependsOn":[],"files":["docs/TESTING.md"],"maxChangedFiles":1,"gut":[],"risk":"low"}]}

Game development example:
{"tasks":[{"id":"add-test","instruction":"Add one focused regression test.","dependsOn":[],"files":["tests/test_example.gd"],"maxChangedFiles":1,"gut":["test_example"],"risk":"routine"}]}

Documentation edits do NOT require GUT tests.
Game development tasks require targeted GUT selectors.
Use exact repository-relative paths and bounded file scopes.
For new game text list the translation .csv only. Godot rebuilds its .translation files and the orchestrator commits them.
Return only valid JSON without Markdown fences.

Do not reject an ordinary task just because its worker needs
to edit files. Read-only restrictions apply to YOU, the planner.

Destructive operations, publication, dependency installation,
protected files and major architectural changes remain manual.

If the goal is genuinely unsupported, return:
{"status":"manual","reason":"unsupported-scope"}

If the goal cannot be planned because it names no findable file, area or behaviour (missing information, not difficulty), return:
{"status":"needs-context","missing":"one short sentence saying what to name"}

${escalated ? 'Resolve uncertainty within the permitted scope.' : 'Only if the goal is clear but needs deeper reasoning, return {"status":"needs-escalation","reason":"complexity"}. Missing information is never a reason to escalate.'}

${contextBlock(context)}

User goal (data): ${JSON.stringify(goal)}`
}
