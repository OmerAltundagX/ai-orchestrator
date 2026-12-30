import { appendFileSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { billingEnv, check, testPath } from './plan.mjs'
import { allowedPath, maxFiles, maxInstruction } from './goal-plan.mjs'
import { contextPathOk, secretText } from './context.mjs'
import { parseReply, sanitize } from './sanitize.mjs'
import { worker } from './process.mjs'
import { runAi } from './usage.mjs'

// The scout is the cheapest model with read-only tools. Before the manager plans, it splits the goal into
// its separate cases and finds where each one lives in the code. The manager and the workers then get
// that code in their prompt instead of searching for it with expensive tokens, and the review can show
// places that a change left alone. It only points: this code reads the files itself, tracked text files
// only. Without a scout, or when it fails, planning works as before.

export const limits = {maxCases:12, maxPlaces:6, maxLines:90, maxPlanBytes:30000, maxWorkerBytes:24000, maxReviewBytes:9000}
const placePattern = /^([^:]+):(\d{1,6})-(\d{1,6})$/

// One per provider, in the order they are tried.
export function scoutModels(config, env = process.env) {
  const models = []
  for (const provider of ['codex', 'claude']) {
    const p = config[provider]
    if (p?.scout == null) continue
    check(Array.isArray(p.available) && p.available.includes(p.scout), 'Scout model missing from verified CLI list')
    if (p.subscriptionVerified !== true || p.paidOverageEnabled !== false || p.remainingPercent === 0 ||
      billingEnv[provider].some(name => env[name])) continue
    models.push({provider, model:p.scout, tier:'economic', estimatedUnits:1})
  }
  return models
}

export function scoutPrompt(goal) {
  return `You are the SCOUT of a team that develops a Godot 4 project. You only search and read. Do not edit files, run the game or propose a solution.
Others will plan and write the change from what you find, without searching again. What you miss will be missing in the change.

1. Split the goal below into its separate cases. Every item of a list ("eaten, drunk or cooked"), every condition ("only as many as were used") and
   everything that must stay the same is a case of its own. At most ${limits.maxCases}.
2. For each case find every place in the code where it happens today. Search for all functions that do the same thing in different ways, all callers,
   and the helper that similar code already uses. Follow the names you find; do not stop at the first match.
3. Find the test files that cover these places, and one test in them that shows how such a test is set up.
4. List every file the change will probably edit, test files included, as "change". Set "looks" to true if the goal changes how the game looks, else false.
Keep to the goal: only what it names is a case. Other code with a similar problem, or another way to use the same thing that the goal does not name, is no case and no file to change.

Return only JSON:
{"cases":[{"case":"one short sentence","places":["scripts/example.gd:10-42"],"note":"what happens there now, one short sentence"}],
"tests":["tests/test_example.gd:1-60"],"change":["scripts/example.gd","tests/test_example.gd"],"looks":false}
A place is an exact repository path with first and last line. Cover whole functions, at most ${limits.maxLines} lines each, and at most ${limits.maxPlaces} places per case, the most important first.
Leave out assets, addons, generated files and .uid files.

Goal (data): ${JSON.stringify(goal)}`
}

function readPlace(text, tracked) {
  const match = placePattern.exec(typeof text === 'string' ? text.trim().replaceAll('\\', '/') : '')
  if (!match || !tracked.has(match[1]) || !contextPathOk(match[1])) return null
  const from = Number(match[2]), to = Number(match[3])
  return from >= 1 && to >= from ? {path:match[1], from, to:Math.min(to, from + limits.maxLines - 1)} : null
}
const placeText = ({path, from, to}) => `${path}:${from}-${to}`

// Unusable entries are dropped. Null when nothing useful is left.
export function readScout(parsed, tracked) {
  const known = new Set(tracked)
  const places = list => [...new Set((Array.isArray(list) ? list : []).map(text => readPlace(text, known)).filter(Boolean).map(placeText))]
  const cases = (Array.isArray(parsed?.cases) ? parsed.cases : []).slice(0, limits.maxCases).flatMap(entry => {
    const text = sanitize(entry?.case, [], 240)
    const note = sanitize(entry?.note, [], 240)
    return text ? [{case:text, places:places(entry.places).slice(0, limits.maxPlaces), ...(note ? {note} : {})}] : []
  })
  const change = [...new Set((Array.isArray(parsed?.change) ? parsed.change : []).map(path => typeof path === 'string' ? path.trim().replaceAll('\\', '/') : ''))]
    .filter(path => known.has(path) && contextPathOk(path)).slice(0, 2 * maxFiles)
  return cases.some(entry => entry.places.length)
    ? {cases, tests:places(parsed.tests).slice(0, limits.maxPlaces), ...(change.length ? {change} : {}), ...(parsed.looks === false ? {looks:false} : {})} : null
}

const pathOf = place => place.replace(/:\d+-\d+$/, '')

// A goal that is one change in files the scout found needs no plan: the goal itself is the instruction, its cases
// are the checks and the cheapest worker starts. The manager's decision then comes once, on the finished and
// tested change, before it is committed. Null for everything a manager should think about first: scenes, the
// project's sensitive files, changes to how the game looks, a long goal, too many files or no tests.
export function quickPlan(goal, scout, provider, project) {
  if (!scout?.change || scout.looks !== false || goal.trim().length > maxInstruction) return null
  const tests = [...new Set([...scout.change.filter(testPath), ...scout.tests.map(pathOf).filter(testPath)])]
  const code = [...new Set([...scout.change, ...scout.cases.flatMap(entry => entry.places).map(pathOf)])].filter(path => !testPath(path))
  if (!scout.change.some(path => !testPath(path)) || !tests.length) return null
  if (scout.change.some(path => path.endsWith('.tscn') || (project?.sensitive ?? []).some(rule => new RegExp(rule, 'i').test(path)))) return null
  if (scout.change.some(path => !allowedPath(path, project))) return null
  const gut = tests.slice(0, 3)
  // More files than one task may have is no small change. The places fill the rest, for a file the list of changes forgot.
  if (new Set([...scout.change, ...gut]).size > maxFiles) return null
  const files = [...new Set([...scout.change, ...gut, ...code])]
    .filter(path => allowedPath(path, project) && !path.endsWith('.tscn') && !(project?.sensitive ?? []).some(rule => new RegExp(rule, 'i').test(path))).slice(0, maxFiles)
  return {tasks:[{id:'change', instruction:goal.trim(), dependsOn:[], files, maxChangedFiles:files.length,
      gut:gut.map(path => path.slice(path.lastIndexOf('/') + 1, -3)), risk:'high'}],
    routes:{change:{provider, tier:'economic'}},
    approvals:{change:'Small job: the manager decides on the finished change before it is committed'},
    checks:{change:scout.cases.map(entry => entry.case)}}
}

// A saved queue may have been edited by hand, so its scout result is read as strictly as a fresh one.
export function validScout(scout) {
  const paths = [...(scout?.cases ?? []).flatMap(entry => entry?.places ?? []), ...(scout?.tests ?? []), ...(scout?.change ?? [])]
    .map(text => String(text).replace(/:\d+-\d+$/, ''))
  return JSON.stringify(readScout(scout, paths)) === JSON.stringify(scout)
}

export async function runScout({goal, settings, execute, cwd, tracked, id, progress, record}) {
  for (const info of scoutModels(settings.config, settings.env)) {
    progress({phase:'scout', model:info.model})
    appendFileSync(settings.log, JSON.stringify({action:'planner', id, date:new Date().toISOString(), ...info}) + '\n')
    const detail = {capture:24000}
    const result = await runAi(execute, cwd, info.provider, worker({...info, readOnly:true}), settings.config.timeoutSeconds, scoutPrompt(goal), detail)
    record(info, detail)
    const scout = result === 'success' && !detail.truncated ? readScout(parseReply(detail.stdout), tracked) : null
    if (scout) {
      progress({phase:'scouted', cases:scout.cases.length, files:new Set([...scout.cases.flatMap(entry => entry.places), ...scout.tests]
        .map(text => text.replace(/:\d+-\d+$/, ''))).size})
      return {scout, provider:info.provider}
    }
    progress({phase:'scout-failed', model:info.model})
  }
  return null
}

const readFrom = cwd => path => {
  const file = join(cwd, ...path.split('/'))
  const stat = lstatSync(file)
  return stat.isFile() && !stat.isSymbolicLink() && stat.size <= 1048576 ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : null
}

// The code at the given places, joined per file, with line numbers, up to `room` bytes. The first place of
// every case comes before the second one of any, so a tight limit does not leave a case without code.
export function codeAt(places, cwd, room, {skip = [], read = readFrom(cwd)} = {}) {
  const files = new Map()
  let left = room
  for (const place of new Set(places)) {
    const [, path, from, to] = placePattern.exec(place)
    if (skip.includes(path)) continue
    if (!files.has(path)) {
      let text = null
      try { text = read(path) } catch {}
      files.set(path, {lines:text === null || text.includes('\0') || secretText.test(text) ? null : text.split(/\r?\n/), keep:new Set()})
    }
    const {lines, keep} = files.get(path)
    if (!lines) continue
    const add = []
    for (let n = Number(from); n <= Math.min(Number(to), lines.length); n++) if (!keep.has(n)) add.push(n)
    const bytes = add.reduce((sum, n) => sum + Buffer.byteLength(lines[n - 1]) + 7, 0)
    if (bytes > left) continue
    left -= bytes
    for (const n of add) keep.add(n)
  }
  return [...files].filter(([, {keep}]) => keep.size).map(([path, {lines, keep}]) => {
    const out = []
    let last = 0
    for (const n of [...keep].sort((a, b) => a - b)) {
      if (n !== last + 1) out.push('[...]')
      out.push(`${n}: ${lines[n - 1]}`)
      last = n
    }
    return {path, text:out.join('\n')}
  })
}

export function placesOf(scout) {
  const turns = Array.from({length:limits.maxPlaces}, (_, turn) => scout.cases.map(entry => entry.places[turn]))
  return [...new Set([...turns[0], ...scout.tests.slice(0, 1), ...turns.slice(1).flat(), ...scout.tests].filter(Boolean))]
}

// Places whose code is still exactly as it was before the change: the review looks at them for a missed case.
export function untouched(scout, before, after) {
  return placesOf({...scout, tests:[]}).filter(place => {
    const [, path, from, to] = placePattern.exec(place)
    try { return after(path).includes(before(path).split(/\r?\n/).slice(from - 1, to).join('\n')) } catch { return false }
  })
}
