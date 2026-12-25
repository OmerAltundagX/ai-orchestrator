import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { check } from './plan.mjs'

// Saved queues by the names people type: a full ID, its first characters, or "last".
const fullId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const prefix = /^[a-f0-9][a-f0-9-]{3,34}$/

export const shortId = id => id.slice(0, 8)

// Returns the full ID. Anything that is no short name comes back as it is, for the command to judge.
// "last" is the queue that was saved last. Commands that remove things pass last = false.
export function findQueue(local, name, last = true) {
  const latest = ['last', 'son'].includes(name)
  if (typeof name !== 'string' || fullId.test(name) || !(latest || prefix.test(name))) return name
  check(!latest || last, 'Name the job by its ID. "last" is not accepted here.')
  const dir = join(local, 'queues')
  let ids
  try { ids = readdirSync(dir).filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)).filter(id => fullId.test(id)) }
  catch (error) { if (error.code !== 'ENOENT') throw error; ids = [] }
  if (latest) {
    check(ids.length, 'There is no saved job yet')
    const saved = new Map(ids.map(id => [id, statSync(join(dir, `${id}.json`)).mtimeMs]))
    return ids.reduce((newest, id) => saved.get(id) > saved.get(newest) ? id : newest)
  }
  const found = ids.filter(id => id.startsWith(name))
  check(found.length, `No saved job starts with "${name}"`)
  check(found.length === 1, `Several saved jobs start with "${name}". Type more of the ID.`)
  return found[0]
}

// Where the work of a queue is now. A squashed or cherry-picked merge has other commits, so it does
// not count as merged. worktree is null when the queue never made one.
export function whereIs(report, gitRun, root) {
  const git = args => { try { return String(gitRun(root, args)) } catch { return '' } }
  const merged = report.head !== report.base &&
    git(['for-each-ref', '--contains', report.head, '--format=%(refname)', 'refs/heads/', 'refs/remotes/'])
      .split(/\r?\n/).some(ref => ref && !ref.startsWith('refs/heads/ai-goal/'))
  return {root, merged, worktree:report.worktree ? existsSync(report.worktree) : null,
    branch:git(['rev-parse', '--verify', '--quiet', `refs/heads/${report.branch}`]) !== ''}
}
