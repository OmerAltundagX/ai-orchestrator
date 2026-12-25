import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check } from './plan.mjs'
import { validation } from './process.mjs'
import { sanitize } from './sanitize.mjs'
import { option } from './visual.mjs'

// Playing the game for the manager's review (projects.json "play"). The manager writes a short list
// of steps when it plans; after the tests pass play.gd carries them out in the running game and the
// manager reads what happened. Steps are data: input, waiting, pictures, and reading or setting a property.
export const maxSteps = 20
export const maxPlaySeconds = 30
const maxPictures = 3
const tests = ['==', '!=', '<', '>', '<=', '>=', 'changed', 'same', 'increased', 'decreased']
const target = /^(?:group:[\w-]{1,60}|\/root(?:\/[\w @.-]{1,60}){1,12}|\w[\w .-]{0,59})$/
// position:x, or a theme override such as theme_override_styles/fill:bg_color:g
const property = /^[A-Za-z_]\w{0,60}(?:\/\w{1,60}){0,2}(?::[A-Za-z_]\w{0,40}){0,2}$/
const action = /^[\w./-]{1,60}$/
const duration = value => typeof value === 'number' && value >= 0.05 && value <= 5
const plain = value => typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && value.length <= 100)
const keysOf = (step, ...keys) => Object.keys(step).sort().join() === keys.sort().join()

function usable(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return false
  if (Object.hasOwn(step, 'press')) return keysOf(step, 'press', 'seconds') && duration(step.seconds) &&
    Array.isArray(step.press) && step.press.length >= 1 && step.press.length <= 4 && step.press.every(name => typeof name === 'string' && action.test(name))
  if (Object.hasOwn(step, 'click')) return keysOf(step, 'click') && Array.isArray(step.click) && step.click.length === 2 &&
    step.click.every(value => Number.isInteger(value) && value >= 0 && value <= 8000)
  if (Object.hasOwn(step, 'wait')) return keysOf(step, 'wait') && duration(step.wait)
  if (Object.hasOwn(step, 'shot')) return keysOf(step, 'shot') && step.shot === true
  if (Object.hasOwn(step, 'set')) return keysOf(step, 'set', 'property', 'value') && typeof step.set === 'string' && target.test(step.set) &&
    typeof step.property === 'string' && property.test(step.property) && plain(step.value)
  if (Object.hasOwn(step, 'note')) return keysOf(step, 'note', 'property') && target.test(step.note) && property.test(step.property)
  if (!Object.hasOwn(step, 'check') || typeof step.check !== 'string' || !target.test(step.check)) return false
  if (['exists', 'missing'].includes(step.test)) return keysOf(step, 'check', 'test')
  if (!tests.includes(step.test) || !property.test(step.property)) return false
  if (tests.indexOf(step.test) >= 6) return keysOf(step, 'check', 'property', 'test')
  return keysOf(step, 'check', 'property', 'test', 'value') &&
    plain(step.value)
}

// null unless every step is usable: a list with a hole in it would prove nothing.
export function readPlay(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).every(key => ['scene', 'args', 'steps'].includes(key))) return null
  const {scene, args = [], steps} = raw
  if (scene !== undefined && !(typeof scene === 'string' && /^res:\/\/[\w./ -]{1,160}\.tscn$/.test(scene) && !scene.includes('..'))) return null
  if (!Array.isArray(args) || args.length > 12 || !args.every(arg => typeof arg === 'string' && option.test(arg))) return null
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps || !steps.every(usable)) return null
  if (steps.filter(step => step.shot).length > maxPictures ||
    steps.reduce((sum, step) => sum + (step.seconds ?? step.wait ?? 0), 0) > maxPlaySeconds) return null
  if (!steps.some(step => step.check || step.shot)) return null   // nothing to look at
  return structuredClone({...(scene ? {scene} : {}), ...(args.length ? {args} : {}), steps})
}

// What a step list can name: the main scene, the input actions and the autoloads of project.godot.
export function playHelp(root, project) {
  if (!project?.play) return null
  try {
    const text = readFileSync(join(root, 'project.godot'), 'utf8')
    const section = name => new RegExp(`^\\[${name}\\]\\r?\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm').exec(text)?.[1] ?? ''
    const names = (body, line) => [...body.matchAll(line)].map(match => match[1]).slice(0, 80)
    return {mainScene:/^run\/main_scene="([^"\n]{1,200})"/m.exec(text)?.[1] ?? null,
      actions:names(section('input'), /^([\w./-]{1,60})=\{/gm), autoloads:names(section('autoload'), /^(\w{1,60})="/gm).map(name => '/root/' + name)}
  } catch { return null }
}

export const playPrompt = help => `

Play test: for a task whose effect a player can cause or see in the running game (movement, fighting, a menu, a dialog, a counter),
also return "plays":{"<task-id>":{"scene":"res://scenes/x.tscn","args":["--option=value"],"steps":[...]}} in the same object. After the tests pass
the orchestrator starts the game, does the steps in order and shows you the outcome in the review. "scene" and "args" are optional; without a scene
the main scene starts. Prefer a debug or level scene that needs no menu; the game starts without a save. Steps, at most ${maxSteps} and ${maxPlaySeconds} seconds together:
{"press":["move_right"],"seconds":1} holds input actions; {"click":[480,270]} clicks at viewport pixels; {"wait":0.5};
{"note":"group:player","property":"position:x"} remembers a value; {"check":"group:player","property":"position:x","test":"increased"} compares with the
note (increased, decreased, changed, same) or with "value" (==, !=, <, >, <=, >=); {"check":"ShopWindow","test":"exists"} or "missing"; {"shot":true} takes a picture, at most ${maxPictures}.
{"set":"/root/GameState","property":"health","value":20} gives a number, true/false or text property another value. Use it only to reach a state that the change
needs and that is slow to reach by playing (low health, an empty purse), then wait a moment.
A method set_<property> of that node is used if there is one; otherwise a screen that waits for a signal may not notice, so check what it shows. Never set what the change itself should bring about.
A node is named by "group:<group>", an absolute path from /root or its unique name. Read the scripts for real names; a wrong one proves nothing.
Leave out tasks that only change tests, docs or rules that unit tests cover. This project has (data): ${JSON.stringify(help)}`

// Empties the user folder of an earlier play, so each one starts like a new player. Compiled
// shaders stay: without them every start takes much longer.
function emptyFolder(dir) {
  if (!lstatSync(dir, {throwIfNoEntry:false})?.isDirectory()) return
  for (const entry of readdirSync(dir, {withFileTypes:true})) {
    if (['shader_cache', 'vulkan'].includes(entry.name)) continue
    const path = join(dir, entry.name)
    // Not rmSync: see setAside in worktree.mjs.
    if (entry.isDirectory()) { emptyFolder(path); try { rmdirSync(path) } catch {} }
    else unlinkSync(path)
  }
}

const instruction = (step, path) => step.press ? {do:'press', actions:step.press, seconds:step.seconds}
  : step.click ? {do:'click', x:step.click[0], y:step.click[1]} : step.wait ? {do:'wait', seconds:step.wait}
  : step.shot ? {do:'shot', path} : step.note ? {do:'note', node:step.note, property:step.property}
  : step.set ? {do:'set', node:step.set, property:step.property, value:step.value}
  : {do:'look', node:step.check, property:step.property ?? '', test:step.test, value:step.value ?? null}

// {steps:[{...step, ok?, value?, was?, error?}], files, errors, error?}. A play that could not run is
// reported to the manager, not treated as a defect.
export async function playThrough({play, cwd, dir, shotDir, name, execute, tools}) {
  const outcome = {steps:[], files:[], errors:[]}
  try {
    mkdirSync(dir, {recursive:true})
    mkdirSync(shotDir, {recursive:true})
    const own = {...tools, ...(tools.userData ? {userData:tools.userData + '-play'} : {})}
    if (own.userData) { emptyFolder(own.userData); mkdirSync(own.userData, {recursive:true}) }
    const plan = join(dir, name + '.json'), result = join(dir, name + '-result.json')
    if (existsSync(result)) unlinkSync(result)
    const pictures = play.steps.map((step, index) => step.shot ? `${name}-play-${index + 1}.png` : null)
    writeFileSync(plan, JSON.stringify({scene:play.scene ?? '', result:result.replaceAll('\\', '/'),
      steps:play.steps.map((step, index) => instruction(step, pictures[index] && join(shotDir, pictures[index]).replaceAll('\\', '/')))}))
    const detail = {capture:64000}
    const ended = await execute(cwd, validation('play', plan, own, {args:play.args ?? [], window:pictures.some(Boolean)}), 180, undefined, detail)
    const lines = `${detail.stdout ?? ''}\n${detail.stderr ?? ''}`.split(/\r?\n/)
    outcome.errors = [...new Set(lines.flatMap((line, index) => /SCRIPT ERROR|Parse Error/.test(line)
      ? [sanitize(line + ' ' + (lines[index + 1] ?? ''), [cwd], 240)] : []))].slice(0, 5)
    const read = existsSync(result) ? JSON.parse(readFileSync(result, 'utf8')) : null
    const results = Array.isArray(read?.results) ? read.results.slice(0, play.steps.length) : []
    outcome.steps = results.map((found, index) => ({...play.steps[index],
      ...Object.fromEntries(['ok', 'value', 'was', 'error'].filter(key => found?.[key] !== undefined)
        .map(key => [key === 'value' ? 'found' : key, typeof found[key] === 'string' ? sanitize(found[key], [cwd], 160) : found[key]]))}))
    outcome.files = pictures.filter((file, index) => file && index < results.length && existsSync(join(shotDir, file)))
    check(!read?.error, sanitize(String(read?.error), [cwd], 200))
    check(ended === 'success' && read?.finished === true, `The game ended with ${ended} after ${results.length} of ${play.steps.length} steps`)
  } catch (error) { outcome.error = error.constructor === Error && !error.code ? error.message : 'Filesystem failure' }
  return outcome
}
