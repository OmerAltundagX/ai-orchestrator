import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { check } from './plan.mjs'
import { gitStatus, objectId, worktreePath } from './worktree.mjs'

// Removes the worktrees and ai-goal branches of old queues. On its own it takes only finished work
// whose commits are on another branch. A queue named by ID may be anything, so its whole change is
// saved as a patch first. Queue records, logs and set-aside edits always stay.
const branchName = /^ai-goal\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/
const samePath = (a, b) => { try { return realpathSync.native(a) === realpathSync.native(b) } catch { return false } }

function queueState(local, id) {
  let queue
  try { queue = JSON.parse(readFileSync(join(local, 'queues', `${id}.json`), 'utf8')) }
  catch (error) { return {state:error.code === 'ENOENT' ? 'no-record' : 'unreadable'} }
  const done = Array.isArray(queue.tasks) && queue.tasks.every(task => queue.results?.[task.id]?.status === 'done')
  return {state:queue.stop?.kind ?? (done ? 'success' : 'pending'), base:queue.base}
}

// Every ai-goal branch of one project, with the worktree that has it checked out.
function goalBranches(gitRun, root) {
  const worktrees = new Map()
  let path
  for (const line of gitRun(root, ['worktree', 'list', '--porcelain']).split(/\r?\n/)) {
    if (line.startsWith('worktree ')) path = line.slice(9)
    else if (line.startsWith('branch refs/heads/')) worktrees.set(line.slice(18), path)
  }
  return gitRun(root, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/ai-goal/']).split(/\r?\n/)
    .map(line => line.split(' ')).filter(([branch, head]) => branchName.test(branch) && objectId.test(head))
    .map(([branch, head]) => ({id:branchName.exec(branch)[1], branch, head, path:worktrees.get(branch) ?? null}))
}

function inspect(gitRun, local, project, item) {
  const {state, base} = queueState(local, item.id)
  const out = {id:item.id, project:project.name, state, branch:item.branch}
  const present = item.path !== null && existsSync(item.path)
  // A person may have checked the branch out in the project itself or somewhere else.
  if (present && !samePath(item.path, worktreePath(local, item.id))) return {...out, blocker:'checked-out'}
  const edited = present && gitStatus(gitRun, item.path).length > 0
  const merged = gitRun(project.root, ['for-each-ref', '--contains', item.head, '--format=%(refname)', 'refs/heads/', 'refs/remotes/'])
    .split(/\r?\n/).some(ref => ref && !ref.startsWith('refs/heads/ai-goal/'))
  const reason = !['success', 'partial', 'no-record'].includes(state) ? 'unfinished' : edited ? 'unsaved-edits' : merged ? null : 'not-merged'
  return {...out, reason, present, base}
}

// All committed and uncommitted changes since the queue's base, new files included.
function savePatch(gitRun, local, project, item, found) {
  const base = found.base ?? gitRun(project.root, ['merge-base', 'HEAD', item.head]).trim()
  check(objectId.test(base), 'Invalid queue base')
  const dir = join(local, 'removed')
  mkdirSync(dir, {recursive:true})
  // An earlier attempt may have saved it and then failed to remove the files. That copy stays too.
  let name = `${item.id}.patch`
  for (let n = 2; existsSync(join(dir, name)); n++) name = `${item.id}-${n}.patch`
  const patch = join(dir, name)
  const args = ['diff', '--binary', '--no-ext-diff', '--no-textconv', `--output=${patch}`]
  if (found.present) {
    gitRun(item.path, ['add', '-A'])
    gitRun(item.path, [...args, '--cached', base])
  } else gitRun(project.root, [...args, base, item.head])
  check(existsSync(patch), 'Could not save the change')
  return statSync(patch).size ? `removed/${name}` : null
}

export function clean({projects, local, gitRun, id, execute}) {
  check(id === undefined || branchName.test(`ai-goal/${id}`), 'Specify a valid queue ID')
  const items = []
  for (const project of projects) {
    if (!existsSync(project.root)) continue
    for (const item of goalBranches(gitRun, project.root)) {
      if (id !== undefined && item.id !== id) continue
      const {blocker, reason, present, base, ...shown} = inspect(gitRun, local, project, item)
      if (blocker || (reason && id === undefined)) { items.push({...shown, result:'kept', reason:blocker ?? reason}); continue }
      if (!execute) { items.push({...shown, result:'would-remove', ...(reason ? {reason, patch:true} : {})}); continue }
      try {
        const patch = reason ? savePatch(gitRun, local, project, item, {present, base}) : null
        // Without --force Git itself refuses a worktree with edits. A saved one may be forced.
        if (item.path !== null) gitRun(project.root, ['worktree', 'remove', ...(reason ? ['--force'] : []), '--', item.path])
        gitRun(project.root, ['branch', '-D', '--', item.branch])
        items.push({...shown, result:'removed', head:item.head, ...(patch ? {patch:`local/${patch}`} : {})})
      } catch (error) {
        items.push({...shown, result:'failed', reason:error.constructor === Error && !error.code ? error.message : 'filesystem'})
      }
    }
  }
  check(id === undefined || items.length, 'No branch or worktree is left for this queue')
  return {action:'clean', dryRun:!execute, result:items.some(item => item.result === 'failed') ? 'failed' : 'success', items}
}
