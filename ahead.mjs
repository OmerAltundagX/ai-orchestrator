import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { check } from './plan.mjs'
import { inspectEdits } from './worktree.mjs'

// Tasks of one queue that do not need each other are written at the same time. The queue still tests,
// reviews and commits them one by one in its own worktree. A worker that is ahead of its turn writes in
// a bare copy under local/ahead, without assets or Godot, and its edits are taken over when the turn
// comes. So every task is tested and reviewed on top of the ones before it, and nothing is merged.
export const maxParallelTasks = 3
export const memoryPerWorker = 3 * 1024 ** 3   // free memory needed to start another worker
const live = new Set()   // copies this process uses
const literal = file => `:(literal)${file}`
const lower = files => files.map(file => file.toLowerCase())

// The later tasks that may start now, in the order of the plan. `stops` says that the queue will stop
// at a task, so work after it could be for nothing.
export function independent(tasks, results, {current, started, stops}) {
  const free = [], taken = new Set()
  for (const task of tasks) {
    const result = results[task.id]
    if (result?.status === 'done') continue
    if (task.id !== current && !started(task.id) && stops(task)) break
    // A task that was tried before has edits or a decision of its own waiting.
    if (task.id !== current && !started(task.id) && !result && task.files.length &&
      task.dependsOn.every(dep => results[dep]?.status === 'done') && !lower(task.files).some(file => taken.has(file))) free.push(task)
    for (const file of lower(task.files)) taken.add(file)
  }
  return free
}

export function openAhead({local, id, root, gitRun, gitLater}) {
  const parent = join(local, 'ahead'), drafts = new Map()
  let count = 0, closed = false
  const removal = name => ['worktree', 'remove', '--force', '--force', '--', join(parent, name)]

  // Copies of a run that was killed hold only work that is done again. Those of other projects stay
  // until a job of that project runs.
  if (existsSync(parent)) try {
    const known = gitRun(root, ['worktree', 'list', '--porcelain']).split(/\r?\n/)
    for (const name of readdirSync(parent))
      if (!live.has(name) && known.some(line => line.startsWith('worktree ') && line.endsWith(`/ahead/${name}`))) try { gitRun(root, removal(name)) } catch {}
  } catch {}

  // Removing a copy takes seconds in a large project, and nothing has to wait for it but the end.
  const removing = []
  const drop = draft => {
    drafts.delete(draft.task.id)
    draft.detail.stop?.()
    removing.push(draft.done.then(async () => {
      if (draft.made) try { await gitLater(root, removal(draft.name)) } catch {}   // the next job tries again
      live.delete(draft.name)
    }))
  }

  return {
    has:task => drafts.has(task),
    info:task => drafts.get(task)?.info,
    get running() { return [...drafts.values()].filter(draft => draft.running).length },
    get size() { return drafts.size },

    // `work(cwd, detail)` runs the worker and gives its result.
    start({task, info, head, work, ended}) {
      const name = `${id}-${++count}`, cwd = join(parent, name)
      const draft = {task, info, head, name, cwd, detail:{capture:4000}, started:new Date().toISOString(), running:true}
      drafts.set(task.id, draft)
      live.add(name)
      draft.done = (async () => {
        try {
          mkdirSync(parent, {recursive:true})
          draft.made = true
          await gitLater(root, ['worktree', 'add', '--detach', '--', cwd, head])
          if (!closed) draft.result = await work(cwd, draft.detail)
        } catch {}
        draft.running = false
      })()
      draft.done.then(() => { if (!closed) ended() }).catch(() => {})   // going on in turn is always possible
    },

    // Waits for the worker and puts its edits into the queue's worktree, as if it had worked there.
    // Null when its copy cannot be used; then the task is simply written again.
    async take(task, target, head) {
      const draft = drafts.get(task.id)
      await draft.done
      try {
        let files
        try {
          check(draft.result && gitRun(draft.cwd, ['rev-parse', 'HEAD']).trim() === draft.head, 'The worker did not run')
          files = inspectEdits(gitRun, draft.cwd, task)
          check(!gitRun(root, ['diff', '--name-only', '-z', draft.head, head, '--', ...task.files.map(literal)]), 'A file changed meanwhile')
        } catch { return null }
        for (const file of files) {
          mkdirSync(dirname(join(target, file)), {recursive:true})
          copyFileSync(join(draft.cwd, file), join(target, file))
        }
        return draft
      } finally { drop(draft) }
    },

    async close() {
      closed = true
      for (const draft of [...drafts.values()]) drop(draft)
      await Promise.all(removing)
    }
  }
}
