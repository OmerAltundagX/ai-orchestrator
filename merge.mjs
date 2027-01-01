import { existsSync, mkdirSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { runGuts, verifyImport } from './goal.mjs'
import { check } from './plan.mjs'
import { prepareWorktree } from './prepare.mjs'
import { objectId, gitStatus, worktreePath } from './worktree.mjs'

// Takes finished jobs into the branch that is checked out in the project. They are joined and tested
// in a copy first, and the project only moves forward to exactly the commit that passed. Nothing is
// pushed, no conflict is solved here, and the branches stay until `clean`.
export const maxJobs = 4
const testFile = /^tests?\/(?:.*\/)?(test_[a-z0-9_]+)\.gd$/
const list = output => String(output).split('\0').filter(Boolean)
const quiet = (gitRun, cwd, args) => { try { return String(gitRun(cwd, args)).trim() } catch { return '' } }

// The first sentence of the goal, short enough for a commit title.
export function mergeTitle(goal, fallback) {
  const text = String(goal ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()
  const first = (/^.+?(?=[.!?:;](?:\s|$))/u.exec(text)?.[0] ?? text) || fallback
  return 'Merge: ' + (first.length <= 72 ? first : first.slice(0, 73).replace(/\s+\S*$/u, '').slice(0, 72))
}

// Where the project stands. The edits of a person may stay as long as the jobs do not touch those files.
function standing(gitRun, root) {
  const into = quiet(gitRun, root, ['symbolic-ref', '--short', 'HEAD'])
  check(into && !into.startsWith('ai-goal/'), 'Check out the branch that should get the work first')
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'])
    check(!existsSync(resolve(root, String(gitRun(root, ['rev-parse', '--git-path', name])).trim())), 'The project is in the middle of another merge. Finish that one first.')
  const head = gitRun(root, ['rev-parse', 'HEAD']).trim()
  check(objectId.test(head), 'Invalid source commit')
  const entries = gitStatus(gitRun, root)
  check(entries.every(entry => /^(?: |\?\?)/.test(entry)), 'The project has staged changes. Commit them first.')
  return {into, head, edited:entries.map(entry => entry.slice(3))}
}

function inspect(gitRun, root, head, report) {
  const short = report.id.slice(0, 8)
  check((!report.stop || report.stop.kind === 'partial') && report.tasks.some(task => task.status === 'done') &&
    (report.stop || report.tasks.every(task => task.status === 'done')), `Job ${short} is not finished`)
  const tip = quiet(gitRun, root, ['rev-parse', '--verify', '--quiet', `refs/heads/${report.branch}`])
  check(objectId.test(tip), `The branch of job ${short} is gone`)
  const count = range => Number(gitRun(root, ['rev-list', '--count', range]).trim())
  check(count(`${head}..${tip}`) > 0, `Job ${short} is already merged`)
  // Somebody may have added commits to the branch, but not replaced the reviewed ones.
  check(count(`${tip}..${report.head}`) === 0, `The branch of job ${short} no longer has the reviewed commits`)
  const files = list(gitRun(root, ['diff', '--name-only', '--no-renames', '-z', `${head}...${tip}`]))
  const tests = [...new Set([...report.tasks.filter(task => task.status === 'done').flatMap(task => task.gut),
    ...list(gitRun(root, ['diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', `${head}...${tip}`])).flatMap(file => testFile.exec(file)?.[1] ?? [])])]
  return {id:report.id, goal:report.goal ?? null, branch:report.branch, tip, added:tip !== report.head, files, tests}
}

// Assets in Git LFS are checked out as pointers by the Git calls here; this fills in the real files.
function lfsFiles(gitRun, root, files) {
  if (!files.length) return []
  const fields = list(gitRun(root, ['check-attr', '-z', 'filter', '--', ...files]))
  return fields.flatMap((value, index) => index % 3 === 2 && value === 'lfs' ? [fields[index - 2]] : [])
}

export async function mergeJobs({reports, project, local, gitRun, gitLater, execute, tools, run, progress = () => {}}) {
  const {root} = project
  check(reports.length >= 1 && reports.length <= maxJobs && new Set(reports.map(report => report.id)).size === reports.length,
    `Name 1 to ${maxJobs} different jobs`)
  check(reports.every(report => report.project === project.name), 'These jobs belong to different projects')
  const {into, head, edited} = standing(gitRun, root)
  const jobs = reports.map(report => inspect(gitRun, root, head, report))
  const files = [...new Set(jobs.flatMap(job => job.files))].sort()
  const clash = paths => files.filter(file => paths.some(path => path === file || file.startsWith(path + '/')))
  const free = paths => check(!clash(paths).length, `The project has uncommitted edits in files of this work: ${clash(paths).slice(0, 5).join(', ')}`)
  free(edited)
  const tests = [...new Set(jobs.flatMap(job => job.tests))]
  const report = {action:'merge', dryRun:!run, project:project.name, root, into, before:head,
    jobs:jobs.map(({id, goal, files, added}) => ({id, goal, files:files.length, ...(added ? {added} : {})})), files, selectors:tests}
  if (!run) return {...report, result:'preview'}

  const cwd = worktreePath(local, `merge-${project.name}`)
  const drop = () => { if (existsSync(cwd)) gitRun(root, ['worktree', 'remove', '--force', '--force', '--', cwd]) }
  drop()   // left by a run that was killed; it never holds anything of its own
  try {
    mkdirSync(join(local, 'worktrees'), {recursive:true})
    gitRun(root, ['worktree', 'add', '--force', '--detach', '--', cwd, head])
    progress({phase:'merging', jobs:jobs.length, into})
    const tracked = list(gitRun(cwd, ['ls-files', '-z']))
    const {cold} = await prepareWorktree({cwd, root, local, project, base:head, tracked:tests.length ? tracked : [], tools, gitRun, gitLater,
      execute, importProject:verifyImport, progress, importing:false}).done
    for (const job of jobs) {
      try { gitRun(cwd, ['merge', '-q', '--no-ff', '--no-edit', '-m', mergeTitle(job.goal, `job ${job.id.slice(0, 8)}`), job.branch]) }
      catch (error) {
        const conflicts = list(gitRun(cwd, ['diff', '--name-only', '--diff-filter=U', '-z']))
        if (!conflicts.length) throw error
        return {...report, result:'conflict', job:job.id, conflicts}
      }
    }
    const merged = gitRun(cwd, ['rev-parse', 'HEAD']).trim()
    const tree = commit => gitRun(cwd, ['rev-parse', `${commit}^{tree}`]).trim()
    // A single job on top of the same commit gives exactly the files that were tested and reviewed.
    const known = jobs.length === 1 && !jobs[0].added && tree(merged) === tree(jobs[0].tip)
    report.tests = []
    if (known) report.testedBefore = true
    else if (tests.length) {
      progress({phase:'merge-tests', count:tests.length})
      const state = {}
      try { await verifyImport(cwd, state, execute, cold || !existsSync(join(cwd, '.godot')), () => {}, tools) }
      catch (error) {
        if (error.constructor !== Error || error.code) throw error
        return {...report, result:'failed', reason:error.message}
      }
      const ran = await runGuts(cwd, tests, execute, tools, selector => join(local, 'logs', `merge-${jobs[0].id.slice(0, 8)}`, `${selector}.log`))
      report.tests = ran.map(({record}) => record)
      const failed = ran.filter(({success}) => !success).map(({record}) => record.selector)
      if (failed.length) return {...report, result:'failed', reason:`Tests fail on the joined work: ${failed.join(', ')}`}
    }
    // Another session may have worked in the project meanwhile.
    const now = standing(gitRun, root)
    check(now.into === into && now.head === head, 'The project got new commits meanwhile. Nothing was merged, run it again.')
    free(now.edited)
    gitRun(root, ['merge', '-q', '--ff-only', merged])
    check(gitRun(root, ['rev-parse', 'HEAD']).trim() === merged, 'Unexpected Git HEAD')
    const assets = lfsFiles(gitRun, root, files.filter(file => existsSync(join(root, file))))
    if (assets.length) await gitLater(root, ['lfs', 'checkout', '--', ...assets.map(file => posix.normalize(file))])
    return {...report, result:'success', head:merged}
  } finally { try { drop() } catch {} }
}
