import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { join } from 'node:path'
import { check } from './plan.mjs'
import { sanitize } from './sanitize.mjs'
import { reportState } from './summary.mjs'

// Goals that run without a person, one after another or a few side by side: local/list.json. Every goal is its own managed
// queue on its own branch from the project's last commit. A goal that needs a person is left for
// later and the next one starts. When no model can work, the list stops and keeps its place, also
// when that happened in the middle of a goal.
export const maxItems = 20
export const maxParallel = 3
const memoryPerGoal = 4 * 1024 ** 3   // free memory needed to start another goal beside a running one
const unfinished = ['pending', 'interrupted', 'retry', 'scheduling', 'final-check', 'no-model']   // continued by the next run
const noWorker = ['retry', 'scheduling', 'no-model']
const noModel = /^(?:Manager call failed|No eligible (?:manager )?model)/
const goalState = report => report.stop?.kind === 'blocked' && noModel.test(report.stop.message ?? '') ? 'no-model' : reportState(report)
const file = local => join(local, 'list.json')

function read(local) {
  if (!lstatSync(file(local), {throwIfNoEntry:false})) return []
  const items = JSON.parse(readFileSync(file(local), 'utf8').replace(/^\uFEFF/, ''))
  check(Array.isArray(items) && items.every(item => item && typeof item.goal === 'string' && typeof item.project === 'string' &&
    (item.id === undefined || /^[0-9a-f-]{36}$/.test(item.id))), 'Invalid local/list.json')
  return items
}

function write(local, items) {
  writeFileSync(file(local) + '.tmp', JSON.stringify(items, null, 2) + '\n')
  renameSync(file(local) + '.tmp', file(local))
}

// `goalRun(action, arg, project name, values, progress, slot)` is goalCommand with the caller's settings.
export async function listCommand({local, args, project, execute, goalRun, progress = event => console.error(JSON.stringify(event)), notice = () => {},
  parallel = 1, freeMemory = freemem}) {
  const [verb = 'show', arg] = args
  check(['show', 'add', 'remove', 'run'].includes(verb) && args.length === (['add', 'remove'].includes(verb) ? 2 : args.length ? 1 : 0),
    'Use list, list add "<goal>", list remove <number> or list run')
  check(verb !== 'show' || !execute, 'Use list run --execute to run the list')
  check(Number.isInteger(parallel) && parallel >= 1 && parallel <= maxParallel, `Set "parallelGoals" in local/config.json to a number from 1 to ${maxParallel}`)
  const items = read(local)
  // The queue file is the truth about a started goal, also when a person resumed it meanwhile.
  const stateOf = async item => {
    if (!item.id) return item.error ? 'failed' : 'waiting'
    try { return goalState(await goalRun('resume', item.id, item.project, {})) } catch { return 'unknown' }
  }
  const report = async extra => ({action:'list', dryRun:!execute, ...extra, items:await Promise.all(items.map(async (item, index) =>
    ({number:index + 1, ...item, state:await stateOf(item)})))})

  if (verb === 'add') {
    check(items.length < maxItems, `The list holds at most ${maxItems} goals. Remove finished ones first.`)
    await goalRun('manage', arg, project.name, {})   // the same checks as a preview: scope, settings, sign-in
    items.push({goal:arg, project:project.name, added:new Date().toISOString()})
    if (execute) write(local, items)
    return report({added:arg})
  }
  if (verb === 'remove') {
    const index = /^[1-9]\d?$/.test(arg) ? Number(arg) - 1 : -1
    check(items[index], 'No goal has this number')
    const [removed] = items.splice(index, 1)   // its queue, branch and worktree stay
    if (execute) write(local, items)
    return report({removed:removed.goal})
  }
  if (verb === 'show' || !execute) return report({})

  const waiting = []
  for (const [index, item] of items.entries()) {
    const state = await stateOf(item)
    if (state === 'waiting' || unfinished.includes(state)) waiting.push({index, item})
  }
  const started = {done:0, attention:0}, changed = []
  let stopped

  // One goal from start to end, in its own queue, branch and worktree.
  const work = async ({index, item}, slot) => {
    const number = index + 1
    const tell = event => progress(parallel > 1 ? {...event, goalNumber:number} : event)
    progress({phase:'list-goal', number, all:items.length, goal:item.goal})
    let result, tried
    try {
      const follow = event => {
        // From here on the goal has a queue, so an interrupted list continues it instead of planning again.
        if (event.phase === 'planned') { item.id = event.id; write(local, items) }
        tell(event)
      }
      tried = await goalRun(item.id ? 'resume' : 'manage', item.id ?? item.goal, item.project, {execute:true}, follow, slot)
      result = goalState(tried)
      // Every goal starts from the project's last commit, so running them in turn would not help.
      const files = [...new Set(tried.tasks.filter(task => task.status === 'done').flatMap(task => task.files))]
      for (const other of changed.filter(other => other.project === item.project)) {
        const both = files.filter(file => other.files.includes(file))
        if (both.length) progress({phase:'list-overlap', number, other:other.number, files:both})
      }
      changed.push({number, project:item.project, files})
    } catch (error) {
      const message = error.constructor === Error && !error.code ? sanitize(error.message, [], 400) : 'Invalid configuration or filesystem access'
      if (noModel.test(message)) { stopped ??= message; return }
      if (!item.id) { item.error = message; write(local, items) }
      result = 'failed'
      progress({phase:'list-failed', number, reason:message})
    }
    started[result === 'success' ? 'done' : 'attention']++
    if (noWorker.includes(result)) stopped ??= result === 'no-model' ? tried.stop.message : 'No worker could run'
  }

  // Starts goals in the order of the list while a place is free. When no model can work, nothing new
  // starts, but a goal that is running may finish.
  const running = new Map()
  const fill = () => {
    for (let slot = 1; slot <= parallel && waiting.length && !stopped; slot++) {
      if (running.has(slot)) continue
      if (running.size && freeMemory() < memoryPerGoal) return progress({phase:'list-memory'})
      running.set(slot, work(waiting.shift(), slot).finally(() => running.delete(slot)))
    }
  }
  try { for (fill(); running.size; fill()) await Promise.race(running.values()) }
  finally { await Promise.allSettled(running.values()) }   // the caller frees the lock after this
  const final = await report({...started, ...(stopped ? {stopped} : {}), result:stopped ? 'stopped' : started.attention ? 'attention' : 'success'})
  if (started.done || started.attention || stopped) await notice(final)
  return final
}
