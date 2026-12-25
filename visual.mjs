import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { check } from './plan.mjs'
import { secretText } from './context.mjs'
import { validation } from './process.mjs'

// Screenshots for the manager's review. The manager names the scenes when it plans, the project's
// visual script (projects.json "visual") draws them after the tests pass, and the last frame of each
// is kept in local/shots/<queue-id>. The script gets a frame count and options and must write PNG
// frames to test_frames/ in the project folder.
export const maxShots = 2
export const maxShotFrames = 240
const option = /^--[a-z][a-z0-9-]{0,40}(?:=[\w.,:;@+-]{1,100})?$/
const framesDir = 'test_frames'

// The usable shots of a proposal. A bad one is dropped: a missing picture must not cost a plan.
export function readShots(raw) {
  if (!Array.isArray(raw)) return []
  return raw.filter(shot => shot && typeof shot === 'object' && !Array.isArray(shot) &&
    Object.keys(shot).sort().join() === 'args,frames' &&
    Number.isInteger(shot.frames) && shot.frames >= 1 && shot.frames <= maxShotFrames &&
    Array.isArray(shot.args) && shot.args.length <= 12 && shot.args.every(arg => typeof arg === 'string' && option.test(arg)))
    .slice(0, maxShots).map(({frames, args}) => ({frames, args:[...args]}))
}

// The leading comments of the visual script and of projects.json "visualHelp" describe the options.
export function shotOptions(root, project) {
  const parts = []
  for (const path of [project?.visual, project?.visualHelp]) {
    if (!path) continue
    try {
      const file = join(root, ...path.split('/'))
      if (!lstatSync(file).isFile()) continue
      const lines = readFileSync(file, 'utf8').split(/\r?\n/)
      const start = lines.findIndex(line => /^#(?!!)/.test(line))
      if (start < 0) continue
      const end = lines.findIndex((line, index) => index > start && !line.startsWith('#'))
      const text = lines.slice(start, end < 0 ? undefined : end).map(line => line.replace(/^#+ ?/, '').replace(/\s{2,}/g, '  ')).join('\n')
      if (!secretText.test(text)) parts.push(text.slice(0, 6000))
    } catch {}
  }
  return parts.join('\n')
}

function removeFrames(cwd) {
  const dir = join(cwd, framesDir)
  if (!lstatSync(dir, {throwIfNoEntry:false})?.isDirectory()) return
  // Not rmSync: see setAside in worktree.mjs.
  for (const name of readdirSync(dir)) unlinkSync(join(dir, name))
  rmdirSync(dir)
}

// Takes the shots one after another. A failed one is reported to the manager, not treated as a defect.
export async function takeShots({shots, cwd, dir, name, execute, tools}) {
  const taken = []
  for (const [index, {frames, args}] of shots.entries()) {
    const shot = {frames, args}
    try {
      removeFrames(cwd)   // left by an interrupted run
      const detail = {capture:4000}
      const result = await execute(cwd, validation('visual', String(frames), tools, args), 180, undefined, detail)
      const last = existsSync(join(cwd, framesDir)) ? readdirSync(join(cwd, framesDir)).filter(file => /\.png$/i.test(file)).sort().at(-1) : null
      check(result === 'success' && last, result === 'success' ? 'No frame was written' : `The visual script ended with ${result}`)
      mkdirSync(dir, {recursive:true})
      copyFileSync(join(cwd, framesDir, last), join(dir, `${name}-${index + 1}.png`))
      shot.file = `${name}-${index + 1}.png`
    } catch (error) { shot.error = error.constructor === Error && !error.code ? error.message : 'Filesystem failure' }
    finally { try { removeFrames(cwd) } catch {} }
    taken.push(shot)
  }
  return taken
}
