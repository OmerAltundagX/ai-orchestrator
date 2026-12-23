import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Short text for people. Scripts and agents keep getting the full JSON report.
const number = value => value.toLocaleString('en-US')
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

const next = {
  success:() => 'Review the branch, then merge it yourself.',
  partial:() => 'Review the branch and the set-aside changes. Plan a new goal for what is missing.',
  prepared:id => `Review the tasks above, then run: node cli.mjs resume ${id} --execute`,
  pending:id => `Run it: node cli.mjs resume ${id} --execute`,
  approval:(id, stop) => `Review task ${stop.task}. To approve it: node cli.mjs resume ${id} --execute --approve-task ${stop.task}`,
  retry:id => `The worker could not run. When that is fixed: node cli.mjs resume ${id} --execute`,
  scheduling:id => `No worker is available. Check node cli.mjs quota, then: node cli.mjs resume ${id} --execute`,
  budget:id => `A budget is used up. See node cli.mjs diagnose ${id}`,
  'final-check':id => `The final check was interrupted. Repeat it: node cli.mjs resume ${id} --execute`
}

function state(report) {
  if (report.stop) return report.stop.kind
  if (report.tasks.every(task => task.status === 'done')) return 'success'
  return report.result === 'prepared' ? 'prepared' : 'pending'
}

export function isQueueReport(report) {
  return Boolean(report?.id && report.branch && Array.isArray(report.tasks))
}

export function summarize(report, rows = []) {
  const kind = state(report)
  const done = report.tasks.filter(task => task.status === 'done')
  const lines = [`${kind.toUpperCase()}: ${done.length} of ${plural(report.tasks.length, 'task')} done${report.project ? ` in ${report.project}` : ''}`, '']
  const aside = new Set()
  for (const task of report.tasks) {
    const blockedBy = task.dependsOn.find(dep => aside.has(dep))
    if (task.aside || blockedBy) aside.add(task.id)
    const run = task.runs?.at(-1)
    const facts = []
    let label = task.status
    if (task.status === 'done') {
      if (run?.model) facts.push(run.model)
      const tests = (task.tests ?? []).reduce((sum, test) => sum + test.count, 0)
      if (tests) facts.push(`${plural(tests, 'test')} passed`)
      if (task.correction) facts.push('corrected once')
      if (task.failover) facts.push(`took over from ${task.failover.from}`)
    } else if (task.aside) label = 'set aside'
    else if (blockedBy) { label = 'skipped'; facts.push(`needs ${blockedBy}`) }
    else if (task.status === 'pending') {
      facts.push(task.files.join(', ') || 'tests only')
      if (task.risk === 'high') facts.push(task.managerApproval ? 'high risk, approved by the manager' : 'high risk, needs your approval')
    }
    lines.push(`  ${label.padEnd(9)}  ${task.id}${facts.length ? `  (${facts.join('; ')})` : ''}`)
    const why = task.error ?? (report.stop?.task === task.id ? report.stop.message : undefined)
    if (why && task.status !== 'done') lines.push(`             ${why}`)
    if (task.aside) lines.push(`             Changes saved in local/${task.aside}`)
  }
  lines.push('')
  if (report.stop?.message && !report.stop.task) lines.push(report.stop.message)
  if (report.finalCheck?.result === 'success') lines.push('Final check passed: earlier tests still pass on the last commit.')
  const used = rows.filter(row => row.action === 'usage' && row.id === report.id)
  if (used.length) {
    const sum = key => used.reduce((total, row) => total + (row[key] ?? 0), 0)
    lines.push(`Tokens: ${number(sum('input'))} in (${number(sum('cached'))} cached), ${number(sum('output'))} out, ${plural(used.length, 'AI call')}`)
  }
  lines.push(`Budget: ${report.attempts} of ${report.maxAttempts} attempts` +
    (report.manager ? `, ${report.manager.calls} of ${report.manager.maxCalls} manager calls` : ''))
  if (done.length && report.worktree) lines.push(`Branch: ${report.branch}`,
    `Changes: git -C "${report.worktree.replaceAll('\\', '/')}" diff ${report.base.slice(0, 12)} ${report.head.slice(0, 12)}`)
  lines.push('', 'Next: ' + (next[kind]?.(report.id, report.stop) ?? `See node cli.mjs diagnose ${report.id}`))
  return lines.join('\n')
}

export function summaryFor(report, local) {
  let rows = []
  try { rows = readFileSync(join(local, 'history.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  return summarize(report, rows)
}

// One readable line per progress event; null for events that say nothing new to a person.
export function progressLine(event) {
  const by = event.model ? ` with ${event.model}` : ''
  return ({
    planning:() => `Planning${by}`,
    manager:() => `${event.purpose === 'plan' ? 'Planning' : 'Reviewing'}${by}`,
    'manager-failed':() => `${event.model} could not run (${event.reason})`,
    planned:() => `Planned ${plural(event.tasks, 'task')}, queue ${event.id}`,
    running:() => `${event.task}: working${by}`,
    correction:() => `${event.task}: correcting${by}. ${event.reason}`,
    failover:() => `${event.task}: ${event.from} could not run (${event.reason}), continuing${by}`,
    'set-aside':() => `${event.task}: set aside. ${event.reason}`,
    done:() => `${event.task}: done`
  })[event.phase]?.() ?? null
}
