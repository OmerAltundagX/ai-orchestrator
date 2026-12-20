import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { goalCommand } from './goal.mjs'
import { check, recentAttempts, testPath } from './plan.mjs'
import { safeFile } from './worktree.mjs'

// Queues of every registered project; each resume resolves its own project.
export async function history(project,local,findProject = () => project) {
  const tasks = [], runs = [], skipped = []
  const groups = new Map()
  const assignments = recentAttempts(join(local,'history.jsonl')).filter(row=>row.action === 'task')
  let names
  try { names = readdirSync(join(local,'queues')) }
  catch (error) { if (error.code !== 'ENOENT') throw error; names = [] }
  for (const name of names.filter(n=>n.endsWith('.json')).sort()) {
    const id = name.slice(0,-5)
    try {
      safeFile(local,'queues/'+name)
      const queue = await goalCommand({action:'resume',arg:id,values:{},project,findProject,local})
      const records = []
      for (const task of queue.tasks) {
        const category = !task.files.length ? 'validation' : task.files.every(f=>f.endsWith('.md')) ?
          'docs' : task.files.every(testPath) ? 'tests' : 'game'
        let attempts = task.runs ?? []
        // Only attribute a legacy run when there is exactly one possible match.
        if (!task.runs && task.worker && queue.attempts === 1 && task.attempts === 1) {
          const matches = assignments.filter(row=>row.id === id)
          if (matches.length === 1) {
            const {provider,model,date} = matches[0]
            attempts = [{provider,model,started:date,status:task.status,legacy:true}]
          }
        }
        check(Array.isArray(attempts) && attempts.length <= (task.attempts ?? 0))
        for (const run of attempts) {
          check(['validation','claude','codex'].includes(run.provider) &&
            (run.provider === 'validation' || /^[\w.:-]{1,96}$/.test(run.model)) &&
            ['running','blocked','failed','done'].includes(run.status) &&
            Number.isFinite(Date.parse(run.started)))
          const duration = Date.parse(run.finished)-Date.parse(run.started)
          const worker = run === attempts.at(-1) ? task.worker : undefined
          records.push({id,task:task.id,category,provider:run.provider,model:run.model,
            source:run.legacy ? 'matched-history' : 'queue',
            workerResult:run.workerResult ?? worker?.result,exitCode:run.exitCode ?? worker?.exitCode,
            responseStatus:run.responseStatus,
            started:run.started,status:run.status,durationMs:duration >= 0 ? duration : null})
        }
      }
      runs.push(...records)
      for (const task of queue.tasks) tasks.push({id,project:queue.project,task:task.id,status:task.status,
        attempts:task.attempts ?? 0,tests:task.tests?.length ?? 0,reviewPassed:task.review?.passed,
        stop:queue.stop?.task === task.id ? queue.stop.kind : undefined})
    } catch { skipped.push(name) }
  }
  for (const run of runs) {
    if (run.provider === 'validation' || run.status === 'running') continue
    const {provider,model,category} = run
    const key = JSON.stringify([provider,model,category])
    const group = groups.get(key) ?? {provider,model,category,attempts:0,done:0,failed:0,blocked:0,total:0,timed:0}
    group.attempts++
    group[run.status]++
    if (run.durationMs !== null) { group.total += run.durationMs; group.timed++ }
    groups.set(key,group)
  }
  const performance = [...groups.values()].map(({total,timed,...g})=>({...g,
    completionPercent:Math.round(100*g.done/g.attempts),averageMs:timed ? Math.round(total/timed) : null}))
  runs.sort((a,b)=>Date.parse(b.started)-Date.parse(a.started))
  return {action:'history',dryRun:true,tasks,runs,performance,skipped,
    unattributedAttempts:tasks.reduce((sum,t)=>sum+t.attempts,0)-runs.length}
}
