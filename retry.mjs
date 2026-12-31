import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { check } from './plan.mjs'
import { byproduct, freeIndex, inspectEdits, setAside, translationOutput, unstage, verifyRepository } from './worktree.mjs'

// Reopens a stopped queue when a person resumes it. Finished edits are checked again before any model
// runs, because the cause may have been the tools (a false alarm, a full disk, a flaky test) or may
// have been repaired by hand. So are the edits of a worker that its usage limit stopped, when a manager
// reviews them. Other unfinished edits are saved and the task starts again. Edits outside the
// task's scope and unexpected commits still wait for a person.

const finished = (task, result) => !task.files.length ||
  (result.worker?.result === 'success' && result.runs?.at(-1)?.responseStatus === 'complete') ||
  result.runs?.at(-1)?.provider === 'validation'   // stopped while being checked again

// In a managed queue: its usage limit stopped the worker, and the edits so far are worth keeping.
const stoppedByLimit = (queue, result) => Boolean(queue.managed && (result.cutOff || result.worker?.reason === 'quota'))

function freePath(local, path) {
  for (let n = 1; ; n++) if (!existsSync(join(local, `${path}-${n}`))) return `${path}-${n}`
}

export function reopen({queue, gitRun, root, cwd, local, save, progress, asidePath}) {
  const {kind, task:id, message} = queue.stop
  const partial = kind === 'partial'
  if (queue.worktree) {
    verifyRepository(gitRun, cwd, queue.branch, queue.head, root)
    freeIndex(gitRun, cwd)
  }
  // Everything that can refuse comes first, so a refusal leaves the saved queue as it was.
  const tasks = queue.tasks.filter(task => partial ? queue.results[task.id]?.aside : task.id === id)
  for (const task of tasks) {
    const result = queue.results[task.id]
    if (!result) continue
    if (stoppedByLimit(queue, result)) result.cutOff ??= {provider:result.runs?.at(-1)?.provider}
    const ready = finished(task, result) || Boolean(result.cutOff)
    if (partial) {
      // Without its copy (deleted by hand, or a reopening that broke off here) the task starts afresh.
      const copy = join(local, ...result.aside.split('/')), kept = existsSync(copy)
      const from = freePath(local, `${result.aside}-stopped`)
      if (kept) renameSync(copy, join(local, ...from.split('/')))
      delete result.aside
      delete result.error
      result.retry = true   // later tasks may be done already
      if (ready && kept) result.recheck = {from}
    } else {
      if (queue.worktree) unstage(gitRun, cwd, task)
      const edits = queue.worktree ? inspectEdits(gitRun, cwd, task, true) : []
      delete result.recheck
      if (edits.length && ready) result.recheck = {}
      else if (edits.length) {
        const path = freePath(local, `${asidePath(queue.id, task.id)}-stopped`)
        setAside(gitRun, cwd, task, join(local, ...path.split('/')))
      }
    }
    result.status = 'failed'
  }
  if (id && tasks.length) queue.stop = {kind:'retry', task:id, message}
  else delete queue.stop   // a failed final check: every task is done, only the check runs again
  save()
  progress({phase:'reopened', id:queue.id, tasks:tasks.map(task => task.id), reason:message})
}

// Puts set-aside edits back. False when a file changed since then: the task then starts afresh.
export function restoreAside({gitRun, cwd, task, dir, since, head}) {
  if (!existsSync(join(dir, 'files'))) return false
  const files = readdirSync(join(dir, 'files'), {recursive:true, withFileTypes:true}).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(join(dir, 'files').length + 1).replaceAll('\\', '/'))
    .filter(file => !translationOutput(task, file))   // the import compiles these again
  check(files.every(file => task.files.includes(file) || byproduct(task, file)), 'Unexpected set-aside file')
  const literal = files.map(file => `:(literal)${file}`)
  if (!files.length || gitRun(cwd, ['diff', '--name-only', since, head, '--', ...literal]).trim()) return false
  const tracked = gitRun(cwd, ['ls-files', '-z', '--', ...literal]).split('\0')
  if (files.some(file => !tracked.includes(file) && existsSync(join(cwd, file)))) return false
  for (const file of files) {
    mkdirSync(dirname(join(cwd, file)), {recursive:true})
    copyFileSync(join(dir, 'files', file), join(cwd, file))
  }
  return true
}
