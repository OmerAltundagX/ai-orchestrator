import { mkdtempSync as makeHookDir, rmSync as removeHookDir } from 'node:fs'
import { tmpdir as hookTempRoot } from 'node:os'
import { join as hookPathJoin } from 'node:path'
import { spawnSync } from 'node:child_process'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { check } from './plan.mjs'
import { git, run } from './process.mjs'

const lockedIndex = 'Another Git command is using this working copy, or one was cut off a moment ago. Try again in a few minutes.'

const gitEnv = {GIT_TERMINAL_PROMPT:'0', GIT_OPTIONAL_LOCKS:'0', GIT_LFS_SKIP_SMUDGE:'1'}
const gitArgs = (hookDir, args) => ['-c', `core.hooksPath=${hookDir.replace(/\\/g, '/')}`, '-c', 'core.fsmonitor=false',
  '-c', 'commit.gpgSign=false', '-c', 'core.quotePath=false', ...args]

export function gitCommand(cwd, args, spawn = spawnSync, baseEnv = process.env) {
  const env = Object.fromEntries(Object.entries(baseEnv).filter(([key]) => !/^GIT_/i.test(key)))
  Object.assign(env, gitEnv)

  const hookDir = makeHookDir(hookPathJoin(hookTempRoot(), 'godot-ai-hooks-'))

  try {
    const result = spawn(git, gitArgs(hookDir, args), {
      cwd, env, encoding:'utf8', windowsHide:true,
      timeout:180000, maxBuffer:2 * 1024 * 1024
    })

    check(result.status === 0, /index\.lock/.test(result.stderr ?? '') ? `Git ${args[0]} failed. ${lockedIndex}`
      : `Git ${args[0]} failed. Inspect the worktree manually.`)
    return result.stdout
  } finally {
    removeHookDir(hookDir, {
      recursive:true, force:true, maxRetries:3, retryDelay:100
    })
  }
}

// The same for a slow command that must not hold up everything else. Inherited GIT_* variables do not
// reach it, because `run` passes on only a short list. Rejects when Git fails; its output is not needed.
export async function gitBackground(cwd, args) {
  const hookDir = makeHookDir(hookPathJoin(hookTempRoot(), 'godot-ai-hooks-'))
  try {
    const result = await run(cwd, [git, gitArgs(hookDir, args), gitEnv], 600, undefined, {capture:4000})
    check(result === 'success', `Git ${args[0]} failed. Inspect the worktree manually.`)
  } finally {
    removeHookDir(hookDir, {recursive:true, force:true, maxRetries:3, retryDelay:100})
  }
}

export const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

export function worktreePath(local, id) {
  return join(local, 'worktrees', id)
}

export function verifyRepository(gitRun, cwd, branch, head, source = cwd) {
  const canonical = path => realpathSync.native(resolve(path))
  check(canonical(gitRun(cwd, ['rev-parse', '--show-toplevel']).trim()) === canonical(cwd),
    'Unexpected Git worktree root')
  check(gitRun(cwd, ['rev-parse', 'HEAD']).trim() === head, 'Unexpected Git HEAD')
  if (branch) check(gitRun(cwd, ['symbolic-ref', 'HEAD']).trim() === `refs/heads/${branch}`,
    'Unexpected Git branch')
  if (branch) check(canonical(gitRun(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()) ===
    canonical(gitRun(source, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()),
    'Unexpected shared Git repository')
}

export function verifyAiSettings(cwd) {
  check(!existsSync(join(cwd, '.codex', 'config.toml')) && !existsSync(join(cwd, '.mcp.json')),
    'Project CLI configuration could enable MCP or override model settings')
}

// Git LFS is optional: only repositories that route files through it need the checkout step.
export function usesLfs(dir) {
  try { return /\bfilter=lfs\b/.test(readFileSync(join(dir, '.gitattributes'), 'utf8')) } catch { return false }
}

// LFS files are still pointers and nothing is imported: prepareWorktree (prepare.mjs) does both.
export function createWorktree(gitRun, root, cwd, branch, base) {
  gitRun(root, ['worktree', 'add', '-b', branch, '--', cwd, base])
  verifyRepository(gitRun, cwd, branch, base, root)
}

// A Git command that was killed leaves index.lock behind, and every later one that writes refuses.
// None of the commands used here takes minutes, so an old lock belongs to nobody any more.
export const lockPatience = 5 * 60 * 1000
export function freeIndex(gitRun, cwd) {
  const path = resolve(cwd, gitRun(cwd, ['rev-parse', '--git-path', 'index.lock']).trim())
  const stat = lstatSync(path, {throwIfNoEntry:false})
  if (!stat) return
  check(Date.now() - stat.mtimeMs > lockPatience, lockedIndex)
  unlinkSync(path)
}

// Whether a person's or worker's change is there. Status alone also lists files whose recorded size is
// out of date, such as LFS files after a checkout that was cut off; their content is what counts.
export function hasEdits(gitRun, cwd) {
  const entries = gitStatus(gitRun, cwd)
  return entries.some(entry => !entry.startsWith(' M')) ||
    (entries.length > 0 && gitRun(cwd, ['diff', '--name-only', '--no-ext-diff', 'HEAD']).trim() !== '')
}

// Undoes createWorktree when planning failed. Without --force Git keeps a worktree that has edits.
export function discardWorktree(gitRun, root, cwd, branch) {
  gitRun(root, ['worktree', 'remove', '--', cwd])
  gitRun(root, ['branch', '-D', '--', branch])
}

export function gitStatus(gitRun, cwd, ignored = false) {
  return gitRun(cwd, ['status', '--porcelain=v1', '-z', '-uall', '--no-renames',
    '--ignore-submodules=none', ...(ignored ? ['--ignored=matching'] : [])]).split('\0').filter(Boolean)
}

export function safeFile(cwd, file, optional = false) {
  let path = cwd
  const parts = file.split('/')
  for (const [index, part] of parts.entries()) {
    path = join(path, part)
    let stat
    try { stat = lstatSync(path) }
    catch (error) {
      if (optional && error.code === 'ENOENT') return
      throw error
    }
    check(!stat.isSymbolicLink() && (index === parts.length - 1 ?
      stat.isFile() && stat.nlink === 1 && stat.size <= 8 * 1024 * 1024 : stat.isDirectory()), 'Scoped path is not a bounded regular file')
  }
}

// Godot's import writes script.gd.uid beside every new script. It belongs to the scoped script, so
// it is committed with it and does not count as a changed file. Its content must be a plain UID.
export function scriptUid(task, path) {
  return path.endsWith('.gd.uid') && task.files.includes(path.slice(0, -4)) && !task.files.includes(path)
}

// The import also compiles a translation CSV into name.<locale>.translation beside it. With the CSV
// in scope these files belong to it, as a .gd.uid belongs to its script. Godot writes them again
// whenever their content is not its own, so a worker cannot slip anything in.
export function translationOutput(task, path) {
  const source = /^(.+)\.[A-Za-z]{2,3}(?:_[A-Za-z0-9]{2,8}){0,3}\.translation$/.exec(path)
  return Boolean(source) && task.files.includes(source[1] + '.csv')
}

// Files the import writes for a scoped file. They are committed with it and not counted.
export const byproduct = (task, path) => scriptUid(task, path) || translationOutput(task, path)

export function inspectEdits(gitRun, cwd, task, validation = false) {
  const files = []
  for (const entry of gitStatus(gitRun, cwd, true)) {
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    if (validation && code === '!!' && (['.godot/', '.test-output/', 'test_frames/'].includes(path) || path.endsWith('.translation'))) continue
    const uid = code === '??' && scriptUid(task, path)
    const translation = [' M', '??'].includes(code) && translationOutput(task, path)
    check(uid || translation || ([' M', '??'].includes(code) && task.files.includes(path)),
      'Unexpected Git change. Inspect the worktree manually.')
    safeFile(cwd, path)
    if (uid) check(/^uid:\/\/[a-z0-9]{1,32}\r?\n?$/.test(readFileSync(join(cwd, path), 'utf8')),
      'Unexpected Git change. Inspect the worktree manually.')
    // Godot's binary resource header, plain or compressed.
    if (translation) check(['RSRC', 'RSCC'].includes(readFileSync(join(cwd, path)).toString('latin1', 0, 4)),
      'Unexpected Git change. Inspect the worktree manually.')
    files.push(path)
  }
  check(files.filter(path => !byproduct(task, path)).length <= task.maxChangedFiles, 'Changed-file limit exceeded')
  return files.sort()
}

// Copies a stopped task's scoped edits to `dir` and returns the worktree to HEAD, so independent
// tasks can go on. Nothing is reverted before every copy is verified.
export function setAside(gitRun, cwd, task, dir) {
  const files = inspectEdits(gitRun, cwd, task, true)
  check(!existsSync(dir), 'Unexpected set-aside directory')
  mkdirSync(dir, {recursive:true})
  const literal = file => `:(literal)${file}`
  const tracked = files.length ? gitRun(cwd, ['ls-files', '-z', '--', ...files.map(literal)]).split('\0').filter(Boolean) : []
  if (tracked.length) writeFileSync(join(dir, 'changes.patch'),
    gitRun(cwd, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', ...tracked.map(literal)]), {flag:'wx'})
  for (const file of files) {
    const copy = join(dir, 'files', file)
    mkdirSync(dirname(copy), {recursive:true})
    copyFileSync(join(cwd, file), copy, constants.COPYFILE_EXCL)
    check(readFileSync(copy).equals(readFileSync(join(cwd, file))), 'Could not copy a stopped edit')
  }
  if (tracked.length) gitRun(cwd, ['checkout', 'HEAD', '--', ...tracked.map(literal)])
  // Not rmSync: on Windows, Node 24 silently deletes nothing when the path has a non-ASCII letter.
  for (const file of files) if (!tracked.includes(file)) unlinkSync(join(cwd, file))
  check(!inspectEdits(gitRun, cwd, {...task, files:[]}, true).length, 'Worktree must be clean')
}

const names = output => output.split('\0').filter(Boolean).sort()
const owned = (task, path) => task.files.includes(path) || byproduct(task, path)
const commitMessage = task => `Complete goal task ${task.id}`

// A commit that failed or was broken off leaves the task's files staged, which nothing else here
// expects. Takes them out of the index; the files stay as they are. Anything else staged is left alone.
export function unstage(gitRun, cwd, task) {
  const staged = names(gitRun(cwd, ['diff', '--cached', '--name-only', '--no-renames', '-z']))
  if (!staged.length || !staged.every(path => owned(task, path))) return
  const paths = ['--', ...staged.map(file => `:(literal)${file}`)]
  if (!gitRun(cwd, ['diff', '--name-only', ...paths]).trim()) gitRun(cwd, ['reset', '-q', ...paths])
}

// The commit of a run that ended before it could write the commit down: {head, files}, or null.
export function unrecordedCheckpoint(gitRun, cwd, task, parent) {
  const head = gitRun(cwd, ['rev-parse', 'HEAD']).trim()
  if (head === parent || gitRun(cwd, ['rev-parse', 'HEAD^']).trim() !== parent ||
    gitRun(cwd, ['log', '-1', '--format=%B']).trim() !== commitMessage(task) || gitStatus(gitRun, cwd).length) return null
  const files = names(gitRun(cwd, ['diff', '--name-only', '--no-renames', '-z', parent, head]))
  return files.length && files.every(path => owned(task, path)) ? {head, files} : null
}

// Conflict markers were looked for in the review. Spaces at the end of a line are no reason to stop.
export function checkpoint(gitRun, cwd, task, files, parent) {
  const paths = ['--', ...files.map(file => `:(literal)${file}`)]
  try {
    gitRun(cwd, ['add', ...paths])
    const staged = names(gitRun(cwd, ['diff', '--cached', '--name-only', '-z']))
    check(JSON.stringify(staged) === JSON.stringify(files), 'Unexpected staged paths')
    gitRun(cwd, ['commit', '--only', '-m', commitMessage(task), ...paths])
  } catch (error) {
    try { unstage(gitRun, cwd, task) } catch {}
    throw error
  }
  const head = gitRun(cwd, ['rev-parse', 'HEAD']).trim()
  check(objectId.test(head) && gitRun(cwd, ['rev-parse', 'HEAD^']).trim() === parent &&
    !gitStatus(gitRun, cwd).length, 'Unexpected checkpoint state')
  const committed = names(gitRun(cwd, ['diff', '--name-only', '-z', parent, head]))
  check(JSON.stringify(committed) === JSON.stringify(files), 'Unexpected checkpoint paths')
  return head
}
