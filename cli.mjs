import { lstatSync, mkdirSync, readFileSync, appendFileSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { check, readLimits, selection } from './plan.mjs'
import { readProviderLimits, run, stopChildren, validation, watchChildren } from './process.mjs'
import { acquireLock, recordOwner, releaseLock } from './lock.mjs'
import { goalCommand } from './goal.mjs'
import { gitBackground, gitCommand } from './worktree.mjs'
import { health, quota, readConfig, diagnose } from './monitor.mjs'
import { clean } from './clean.mjs'
import { maxJobs, mergeJobs } from './merge.mjs'
import { history } from './history.mjs'
import { lessonsCommand } from './lessons.mjs'
import { listCommand } from './worklist.mjs'
import { notify } from './notify.mjs'
import { describeProjects, directProject, loadProjects, selectProject, toolsFor } from './project.mjs'
import { findQueue, whereIs } from './queues.mjs'
import { checkCommand, errorText, helpText, optionError, readableText } from './readable.mjs'
import { cleanText, isQueueReport, lessonsText, listNotice, listText, progressLine, readLanguage, summaryFor } from './summary.mjs'

const home = join(import.meta.dirname, 'local')
let held = null   // the lock this process holds

export async function main(argv, cwd, execute = run, env = process.env, adapters = {}) {
  let parsed
  try { parsed = parseArgs({args:argv, allowPositionals:true, options:{
    execute:{type:'boolean'}, approve:{type:'boolean'}, tier:{type:'string'},
    prepare:{type:'boolean'}, 'approve-task':{type:'string'}, 'max-tasks':{type:'string'},
    'max-attempts':{type:'string'}, 'max-manager-calls':{type:'string'}, project:{type:'string'}, help:{type:'boolean', short:'h'}
  }}) } catch (error) { throw optionError(error) }
  const {values, positionals} = parsed
  const action = positionals[0]
  let arg = positionals[1]
  // A registered project (local/projects.json) or, for tests, a working directory used directly.
  const local = cwd === undefined ? home : join(cwd, 'tools', 'ai-orchestrator', 'local')
  if (action === 'help' || action === undefined || values.help) return {action:'help', dryRun:true, text:helpText(readLanguage(local))}
  checkCommand(action)
  const registry = cwd === undefined ? loadProjects(home) : null
  if (action === 'projects') {
    check(!Object.keys(values).length && positionals.length === 1)
    return {action, dryRun:true, default:registry?.default ?? 'default',
      projects:describeProjects(registry ?? {default:'default', projects:[directProject(cwd)]})}
  }
  const findProject = name => registry ? selectProject(registry, name) : directProject(cwd)
  const project = findProject(values.project)
  const {project:_selected, ...options} = values
  if (['resume','summary','diagnose','clean'].includes(action)) arg = findQueue(local, arg, action !== 'clean')
  const gitRun = adapters.gitRun ?? gitCommand
  if (['health','quota','diagnose','summary','history','workers'].includes(action)) {
    check(!Object.keys(options).length && positionals.length === (['diagnose','summary'].includes(action) ? 2 : 1) &&
      (values.project === undefined || ['health','diagnose','summary'].includes(action)))
    if (action === 'health') return health(project, local, env, adapters)
    // Reads the limits of providers set to "auto" from their CLIs. No model runs.
    const limits = ['quota','workers'].includes(action)
      ? await readLimits(readConfig(local), adapters.readWeekly ?? readProviderLimits) : {}
    if (action === 'quota') return quota(local, env, limits)
    if (action === 'history') return history(project,local,findProject,gitRun)
    if (action === 'workers') {
      const {providers,routes} = quota(local,env,limits)
      const {tasks,runs,performance,skipped} = await history(project,local,findProject)
      return {action,dryRun:true,providers,routes,performance,skipped,
        note:'Routes are previews. Attempts are recorded before launch. Worker exit, structured reply and final task status are separate. remainingPercent is the weekly limit left when its source is live.',
        outstanding:tasks.filter(t=>t.status !== 'done'),recent:runs.slice(0,10)}
    }
    const report = await goalCommand({action:'resume', arg, values:options, project, findProject, local, execute, env})
    // Operators may merge the work or clean up worktrees and branches; report what is still there.
    const place = whereIs(report, gitRun, (report.project ? findProject(report.project) : project).root)
    if (action === 'summary') return {action, dryRun:true, id:report.id, text:summaryFor(report, local, place)}
    return diagnose(report, {worktree:place.worktree, branch:place.branch, ...(place.merged ? {merged:true} : {})})
  }
  const goal = ['goal','submit','resume','manage'].includes(action)
  const merging = action === 'merge'
  const control = ['pause-worker','enable-worker'].includes(action)
  if (control) check(['claude','codex'].includes(arg) && Object.keys(values).every(k=>k==='execute'))
  check(positionals.length <= (merging ? maxJobs + 1 : action === 'list' ? 3 : 2) && (goal || control || ['clean','lessons','list','merge'].includes(action) || ['task','gut','visual','import'].includes(action)))
  if (['clean','lessons','list','merge'].includes(action)) check(Object.keys(values).every(key => ['execute','project'].includes(key)))
  const aiPreview = action === 'task'
  check(goal || (!values.prepare && values['approve-task'] === undefined &&
    values['max-tasks'] === undefined && values['max-attempts'] === undefined &&
    values['max-manager-calls'] === undefined))
  check(aiPreview || values.tier === undefined)
  const lock = join(local, 'lock')
  const log = join(local, 'history.jsonl')
  const mutates = values.execute || values.prepare
  if (aiPreview) check(!values.execute, 'Task execution uses a scoped goal. Use goal --prepare or goal --execute.')
  if (action === 'visual' && values.execute) check(values.approve, 'Visual validation requires --approve')
  if (mutates) {
    mkdirSync(local,{recursive:true})
    check(lstatSync(local).isDirectory(), 'Local state must be in a regular directory')
    acquireLock(lock)
    held = lock
    watchChildren(children => { if (held) recordOwner(held, children) })
  }
  try {
    if (control) {
      const path = join(local,'paused-'+arg)
      const paused = action === 'pause-worker'
      const current = lstatSync(path,{throwIfNoEntry:false})
      check(!current || current.isDirectory(),'Unexpected pause marker')
      if (values.execute && Boolean(current) !== paused) {
        if (paused) mkdirSync(path)
        else rmdirSync(path)
      }
      return {action,provider:arg,dryRun:!values.execute,previouslyPaused:Boolean(current),requestedPause:paused}
    }
    if (action === 'clean') return clean({local, id:arg, execute:values.execute === true, gitRun,
      projects:registry && !values.project ? registry.projects : [project]})
    if (merging) {
      const reports = []
      for (const name of positionals.slice(1)) reports.push(await goalCommand({action:'resume', arg:findQueue(local, name, false), values:{}, project, findProject, local, execute, env}))
      check(reports.length, 'Name the jobs to merge')
      const own = reports[0].project ? findProject(reports[0].project) : project
      check(values.project === undefined || own.name === project.name, 'These jobs belong to different projects')
      const run = values.execute === true
      return await mergeJobs({reports, project:own, local, gitRun, gitLater:adapters.gitRun ? async (...args) => gitRun(...args) : gitBackground,
        execute, tools:run ? toolsFor(readConfig(local), own, env, local) : null, run, progress:adapters.progress ?? (event => console.error(JSON.stringify(event)))})
    }
    if (action === 'lessons') return lessonsCommand({local, project:project.name, arg, execute:values.execute === true})
    if (action === 'list') {
      const {progress, notify:show = notify, freeMemory, ...rest} = adapters
      return await listCommand({local, args:positionals.slice(1), project, execute:values.execute === true, progress, freeMemory,
        parallel:readConfig(local).parallelGoals,
        goalRun:(action, arg, name, values, progress, slot) => goalCommand({action, arg, values, project:findProject(name), findProject, local, execute, env, slot, ...rest,
          ...(freeMemory ? {freeMemory} : {}), ...(progress ? {progress} : {})}),
        notice:async report => { if (readConfig(local).notify !== false) await show(...listNotice(report, readLanguage(local))) }})
    }
    if (goal) return await goalCommand({action, arg, values:options, project, findProject, local, execute, env, ...adapters})
    if (aiPreview) {
      const config = JSON.parse(readFileSync(join(local,'config.json'),'utf8').replace(/^\uFEFF/,''))
      return {dryRun:true, action, ...selection(arg, {config, log, env}, values.tier)}
    }
    const risk = action === 'visual' ? 'high' : 'low'
    const config = JSON.parse(readFileSync(join(local,'config.json'),'utf8').replace(/^\uFEFF/,''))
    const command = validation(action,arg,toolsFor(config,project,env,local))
    if (!values.execute) return {dryRun:true, action, project:project.name, risk, args:command[1]}
    const start = Date.now()
    const detail = action === 'gut' ? {gut:true} : {}
    const result = await execute(project.root,command,900,undefined,detail)
    const record = {id:randomUUID(), date:new Date(start).toISOString(), action, project:project.name, risk,
      durationMs:Date.now()-start, result}
    appendFileSync(log,JSON.stringify(record)+'\n')
    return action === 'gut' ? {...record, output:detail.stdout} : record
  } finally {
    if (mutates) { held = null; releaseLock(lock) }
  }
}

// Ctrl+C or a closed terminal: stop the worker or Godot, then free the lock. A running queue stays
// saved as interrupted, and resuming it repeats the task.
function interrupted() {
  stopChildren()
  if (held) { const lock = held; held = null; try { releaseLock(lock) } catch {} }
  process.exit(130)
}

if (import.meta.main) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) try { process.on(signal, interrupted) } catch {}
  try {
    check(process.versions.node.startsWith('24.'),'Use Node.js 24')
    // People at a terminal get text; pipes, scripts and --json get the full report.
    const argv = process.argv.slice(2).filter(arg => arg !== '--json')
    const readable = process.stdout.isTTY === true && argv.length === process.argv.length - 2
    const language = readLanguage(home)
    const progress = event => { const line = progressLine(event, language); if (line) console.error(line) }
    const report = await main(argv, undefined, undefined, undefined, readable ? {progress} : {})
    const text = readable ? readableText(report, language) : null
    if (['summary','help'].includes(report.action)) console.log(argv.length === process.argv.length - 2 ? report.text : JSON.stringify(report,null,2))
    else if (readable && report.action === 'clean') console.log(cleanText(report, language))
    else if (readable && report.action === 'lessons') console.log(lessonsText(report, language))
    else if (readable && report.action === 'list') console.log(listText(report, language))
    else if (readable && isQueueReport(report)) console.log('\n' + summaryFor(report, home))
    else console.log(text ?? JSON.stringify(report,null,2))
    if (report.result && !['success','preview','prepared'].includes(report.result)) process.exitCode = 1
  } catch (error) {
    const message = error.constructor === Error && !error.code ? error.message : 'Invalid input, configuration, history or filesystem access'
    console.error(process.stderr.isTTY === true ? errorText(message, readLanguage(home)) : message)
    process.exitCode = 1
  }
}
