import { mkdtempSync as makeHookDir, rmSync as removeHookDir } from 'node:fs'
import { tmpdir as hookTempRoot } from 'node:os'
import { join as hookPathJoin } from 'node:path'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { check } from './plan.mjs'
import { git } from './process.mjs'

export function gitCommand(cwd, args, spawn = spawnSync, baseEnv = process.env) {
  const env = Object.fromEntries(Object.entries(baseEnv).filter(([key]) => !/^GIT_/i.test(key)))
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_OPTIONAL_LOCKS = '0'
  env.GIT_LFS_SKIP_SMUDGE = '1'

  const hookDir = makeHookDir(hookPathJoin(hookTempRoot(), 'godot-ai-hooks-'))

  try {
    const result = spawn(git, [
      '-c', `core.hooksPath=${hookDir.replace(/\\/g, '/')}`,
      '-c', 'core.fsmonitor=false',
      '-c', 'commit.gpgSign=false',
      '-c', 'core.quotePath=false',
      ...args
    ], {
      cwd, env, encoding:'utf8', windowsHide:true,
      timeout:180000, maxBuffer:2 * 1024 * 1024
    })

    check(result.status === 0, `Git ${args[0]} failed. Inspect the worktree manually.`)
    return result.stdout
  } finally {
    removeHookDir(hookDir, {
      recursive:true, force:true, maxRetries:3, retryDelay:100
    })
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

export function createWorktree(gitRun, root, cwd, branch, base) {
  gitRun(root, ['worktree', 'add', '-b', branch, '--', cwd, base])
  // This command populates assets already present in the shared local LFS cache.
  if (usesLfs(cwd)) gitRun(cwd, ['lfs', 'checkout'])
  verifyRepository(gitRun, cwd, branch, base, root)
  check(!gitStatus(gitRun, cwd).length, 'New worktree is dirty')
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

export function inspectEdits(gitRun, cwd, task, validation = false) {
  const files = []
  for (const entry of gitStatus(gitRun, cwd, true)) {
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    if (validation && code === '!!' && ['.godot/', '.test-output/'].includes(path)) continue
    check([' M', '??'].includes(code) && task.files.includes(path),
      'Unexpected Git change. Inspect the worktree manually.')
    safeFile(cwd, path)
    files.push(path)
  }
  check(files.length <= task.maxChangedFiles, 'Changed-file limit exceeded')
  return files.sort()
}

export function checkpoint(gitRun, cwd, task, files, parent) {
  const paths = ['--', ...files.map(file => `:(literal)${file}`)]
  gitRun(cwd, ['add', ...paths])
  const staged = gitRun(cwd, ['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean).sort()
  check(JSON.stringify(staged) === JSON.stringify(files), 'Unexpected staged paths')
  gitRun(cwd, ['diff', '--cached', '--check'])
  gitRun(cwd, ['commit', '--only', '-m', `Complete goal task ${task.id}`, ...paths])
  const head = gitRun(cwd, ['rev-parse', 'HEAD']).trim()
  check(objectId.test(head) && gitRun(cwd, ['rev-parse', 'HEAD^']).trim() === parent &&
    !gitStatus(gitRun, cwd).length, 'Unexpected checkpoint state')
  const committed = gitRun(cwd, ['diff', '--name-only', '-z', parent, head]).split('\0').filter(Boolean).sort()
  check(JSON.stringify(committed) === JSON.stringify(files), 'Unexpected checkpoint paths')
  return head
}
