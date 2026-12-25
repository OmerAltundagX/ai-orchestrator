import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { check } from './plan.mjs'

// Any Godot 4 project can be registered in local/projects.json:
// {"default":"my-game","projects":{"my-game":{"root":"C:/Projects/my-game", ...optional settings}}}
// A legacy local/project.json ({"root":...}) is read as a single project named "default".
// Optional settings, all with generic Godot defaults:
//   editableDirs  top-level folders workers may edit (default: any folder except excluded ones)
//   sensitive     extra regular expressions; a matching path makes a task high risk
//   gutScript     GUT command-line script (default addons/gut/gut_cmdln.gd)
//   gutDirs       res:// test folders passed to GUT (default: the project's .gutconfig.json)
//   visual        project script run by the visual check through Git Bash (default: none)
//   visualHelp    a file whose leading comments list the script's options, for the manager
//   play          true: the manager may have the game played for its review (opens a window)

export const projectName = /^[a-z0-9][a-z0-9._-]{0,63}$/
const keys = ['root', 'editableDirs', 'sensitive', 'gutScript', 'gutDirs', 'visual', 'visualHelp', 'play']
const relative = /^(?![./])(?!.*\.\.)[\w./-]{1,180}$/
// Never editable, whatever editableDirs says: engine, vendor, generated, build and tool folders.
export const excludedDirs = ['addons', 'assets', '.godot', '.git', '.github', '.import', '.vscode', '.claude',
  '.codex', 'build', 'builds', 'export', 'exports', 'tools', 'android', 'ios', 'node_modules']

export function normalizeProject(name, raw) {
  check(typeof name === 'string' && projectName.test(name), 'Invalid project name')
  check(raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).every(key => keys.includes(key)),
    `Invalid settings for project ${name}`)
  check(typeof raw.root === 'string' && isAbsolute(raw.root), `Set an absolute root for project ${name}`)
  const list = (value, test) => value === undefined || value === null ? null :
    (check(Array.isArray(value) && value.length <= 32 && value.every(test), `Invalid settings for project ${name}`), [...value])
  const editableDirs = list(raw.editableDirs, dir => typeof dir === 'string' && /^[\w-]{1,64}$/.test(dir) &&
    !excludedDirs.includes(dir.toLowerCase()))
  const sensitive = list(raw.sensitive, rule => {
    if (typeof rule !== 'string' || !rule || rule.length > 200) return false
    try { new RegExp(rule, 'i'); return true } catch { return false }
  }) ?? []
  const gutDirs = list(raw.gutDirs, dir => typeof dir === 'string' && /^res:\/\/[\w./-]{0,160}$/.test(dir) && !dir.includes('..'))
  check(raw.gutScript === undefined || (typeof raw.gutScript === 'string' && relative.test(raw.gutScript) &&
    raw.gutScript.endsWith('.gd')), `Invalid gutScript for project ${name}`)
  check(raw.visual === undefined || raw.visual === null || (typeof raw.visual === 'string' && relative.test(raw.visual) &&
    raw.visual.endsWith('.sh')), `Invalid visual script for project ${name}`)
  check(raw.visualHelp === undefined || raw.visualHelp === null || (typeof raw.visualHelp === 'string' && relative.test(raw.visualHelp)),
    `Invalid visualHelp for project ${name}`)
  check(raw.play === undefined || typeof raw.play === 'boolean', `Invalid play setting for project ${name}`)
  return {name, root:resolve(raw.root), editableDirs, sensitive, gutDirs,
    gutScript:raw.gutScript ?? 'addons/gut/gut_cmdln.gd', visual:raw.visual ?? null, visualHelp:raw.visualHelp ?? null, play:raw.play === true}
}

export function loadProjects(home) {
  const read = file => JSON.parse(readFileSync(join(home, file), 'utf8').replace(/^\uFEFF/, ''))
  if (existsSync(join(home, 'projects.json'))) {
    const raw = read('projects.json')
    check(raw && typeof raw === 'object' && Object.keys(raw).every(key => ['default', 'projects'].includes(key)) &&
      raw.projects && typeof raw.projects === 'object' && !Array.isArray(raw.projects), 'Invalid local/projects.json')
    const projects = Object.entries(raw.projects).map(([name, settings]) => normalizeProject(name, settings))
    check(projects.length > 0 && projects.length <= 64, 'Register at least one project in local/projects.json')
    check(raw.default === undefined || projects.some(p => p.name === raw.default), 'Default project is not registered')
    return {default:raw.default ?? (projects.length === 1 ? projects[0].name : null), projects}
  }
  check(existsSync(join(home, 'project.json')), 'Register a project in local/projects.json')
  return {default:'default', projects:[normalizeProject('default', read('project.json'))]}
}

export function selectProject(registry, name) {
  const wanted = name ?? registry.default
  check(wanted, 'Several projects are registered. Choose one with --project NAME.')
  const project = registry.projects.find(p => p.name === wanted)
  check(project, `Unknown project ${wanted}. List them with: projects`)
  return project
}

// Tests pass a working directory instead of a registry: generic defaults on that root.
export function directProject(root) {
  return normalizeProject('default', {root})
}

// Read-only overview for the `projects` command.
export function describeProjects(registry, isFile = path => existsSync(path)) {
  return registry.projects.map(p => ({
    name:p.name, default:p.name === registry.default, root:p.root,
    godotProject:isFile(join(p.root, 'project.godot')), gut:isFile(join(p.root, ...p.gutScript.split('/'))),
    gutConfig:isFile(join(p.root, '.gutconfig.json')), git:isFile(join(p.root, '.git')),
    agents:['AGENTS.md', 'CLAUDE.md'].filter(file => isFile(join(p.root, file))),
    editableDirs:p.editableDirs ?? 'any non-excluded folder', sensitive:p.sensitive, visual:p.visual
  }))
}

// Machine tools plus the project's GUT and visual settings, for process.mjs `validation`. With `local`,
// tests and imports keep Godot's user data in local/godot-user/<project>.
export function toolsFor(config, project, env = process.env, local = null) {
  const godot = config?.godot
  check(godot === undefined || godot === null || (typeof godot === 'string' && isAbsolute(godot)),
    'Set "godot" in local/config.json to an absolute Godot console executable path')
  return {godot:env.GODOT || godot || undefined, gutScript:project.gutScript, gutDirs:project.gutDirs, visual:project.visual,
    ...(local ? {userData:join(local, 'godot-user', project.name)} : {})}
}
