import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { check } from './plan.mjs'
import { godotPath } from './process.mjs'
import { turns } from './turns.mjs'
import { gitStatus, usesLfs } from './worktree.mjs'

// Makes a new worktree ready while a model is still looking for the code: Git LFS files, Godot's
// import cache and the first import. A project with many assets takes minutes to import from nothing,
// so the cache of a clean import is kept in local/import-cache/<project> and copied into the next
// worktree. Godot compares every copied file with its source, so an outdated one is made again.
const oneAtATime = turns(1)   // two goals of one project share the cache

// Not rmSync: on Windows, Node 24 silently deletes nothing when the path has a non-ASCII letter.
function removeTree(dir) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, {withFileTypes:true})) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) removeTree(path)
    else unlinkSync(path)
  }
  rmdirSync(dir)
}

async function copyTree(from, to) {
  const files = readdirSync(from, {recursive:true, withFileTypes:true}).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(from.length + 1))
  for (const dir of new Set(files.map(dirname))) mkdirSync(join(to, dir), {recursive:true})
  let next = 0
  await Promise.all(Array.from({length:16}, async () => {
    while (next < files.length) { const file = files[next++]; await copyFile(join(from, file), join(to, file)) }
  }))
}

// Another Godot build may import differently.
function godotBuild(tools) {
  const path = godotPath(tools)
  const {size, mtimeMs} = statSync(path)
  return `${path} ${size} ${Math.round(mtimeMs)}`
}

// Whether the kept cache fits `base`, and whether the assets changed since, so it should be renewed.
// Changed import settings are not visible in the imported files, so then the cache is not used.
function judge(store, {gitRun, root, base, build, assets}) {
  try {
    const kept = JSON.parse(readFileSync(join(store, 'info.json'), 'utf8'))
    if (kept.build !== build || !/^[a-f0-9]{40,64}$/.test(kept.base)) return {usable:false, renew:true}
    const changed = filter => gitRun(root, ['diff', '--name-only', '--no-renames', '-z', ...filter, kept.base, base]).split('\0').filter(Boolean)
    if (changed(['--diff-filter=M']).some(path => path.endsWith('.import'))) return {usable:false, renew:true}
    return {usable:true, renew:changed([]).some(path => path.endsWith('.import') || assets.has(path + '.import'))}
  } catch { return {usable:false, renew:true} }
}

// The import may write files that belong beside a source but were never committed. They are taken back:
// planning must leave the worktree clean, and the import after the worker reports them as before.
const written = /\.(?:gd\.uid|gdshader\.uid|import|translation)$/
function undoImport(gitRun, cwd) {
  const entries = gitStatus(gitRun, cwd)
  if (!entries.length) return true
  if (!entries.every(entry => /^(?:\?\?| M) /.test(entry) && written.test(entry))) return false
  const tracked = entries.filter(entry => entry.startsWith(' M')).map(entry => `:(literal)${entry.slice(3)}`)
  if (tracked.length) gitRun(cwd, ['checkout', 'HEAD', '--', ...tracked])
  for (const entry of entries) if (entry.startsWith('??')) unlinkSync(join(cwd, entry.slice(3)))
  return false
}

// `done` gives {generated, cold}: whether .godot is there, and whether it still lacks a clean import.
// It rejects only when the worktree itself is unusable; without a cache or import everything still
// works, just slower. `stopImport` ends the part that is only worth it for tasks with tests.
export function prepareWorktree({cwd, root, local, project, base, tracked, tools, gitRun, gitLater, execute, importProject, progress = () => {}, importing = true}) {
  let stopped = false, current
  const watched = (...args) => {
    if (stopped) return Promise.resolve('failed')
    current = args[4]
    return execute(...args)
  }
  const store = join(local, 'import-cache', project.name)
  const cached = join(store, 'godot'), godotDir = join(cwd, '.godot')

  const importAssets = async () => {
    const state = {generated:false, cold:false}
    const assets = new Set(tracked.filter(path => path.endsWith('.import')))
    try {
      if (!assets.size || stopped) return state
      gitRun(cwd, ['check-ignore', '-q', '--', '.godot/imported'])   // throws when Git would see the cache
      const build = godotBuild(tools)
      let {usable, renew} = judge(store, {gitRun, root, base, build, assets})
      if (usable) await oneAtATime(async () => {
        state.generated = state.cold = true
        try { await copyTree(cached, godotDir) } catch { usable = false }
      })
      if (!importing || stopped) return state
      progress({phase:'prepare', cached:usable})
      state.generated = state.cold = true
      await importProject(cwd, {}, watched, true, () => {}, tools)
      state.cold = false
      const clean = undoImport(gitRun, cwd)
      if (clean && (renew || !usable) && !stopped) await oneAtATime(() => keep(build))
    } catch {}   // the import after the worker reports what is wrong
    return state
  }

  const keep = async build => {
    const parent = dirname(store), fresh = `${store}@${randomUUID()}`   // @ cannot be part of a project name
    mkdirSync(parent, {recursive:true})
    for (const name of readdirSync(parent)) if (name.startsWith(project.name + '@')) removeTree(join(parent, name))
    await copyTree(godotDir, join(fresh, 'godot'))
    writeFileSync(join(fresh, 'info.json'), JSON.stringify({base, build, date:new Date().toISOString()}))
    removeTree(store)
    renameSync(fresh, store)
  }

  const run = async () => {
    // This command populates assets already present in the shared local LFS cache.
    if (usesLfs(cwd)) await gitLater(cwd, ['lfs', 'checkout'])
    check(!gitStatus(gitRun, cwd).length, 'New worktree is dirty')
    return importAssets()
  }
  const done = run()
  done.catch(() => {})   // awaited later
  return {done, stopImport() { stopped = true; current?.stop?.() }}
}
