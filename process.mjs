import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { dirname, join, isAbsolute } from 'node:path'
import { check } from './plan.mjs'

const win = process.platform === 'win32'
const env = process.env
const gitBin = join(env.ProgramFiles || 'C:/Program Files', 'Git', 'bin')
export const git = win ? join(gitBin, 'git.exe') : 'git'
const bash = win ? join(gitBin, 'bash.exe') : 'bash'
export const gutFailureTypes = 'engine,gut,push_error'
export const bashPath = bash

// `tools` carries the machine's Godot console (config "godot", or GODOT) and the project's GUT and
// visual settings (project.mjs). Nothing here names a particular game.
export function godotPath(tools = {}) {
  const godot = tools.godot ?? env.GODOT
  check(typeof godot === 'string' && isAbsolute(godot) && (!win || /\.exe$/i.test(godot)),
    'Set "godot" in local/config.json or GODOT to an absolute Godot console executable path')
  return godot
}

// Godot keeps user:// (saves, settings) under this folder. Tests get their own, so they can neither
// change the player's files nor meet another test run there. macOS has no such setting.
const userData = tools => tools.userData ? [{[win ? 'APPDATA' : 'XDG_DATA_HOME']:tools.userData}] : []

export function validation(action, arg, tools = {}, options = []) {
  const godot = godotPath(tools)
  if (action === 'gut') {
    check(arg === undefined || /^test_[a-z0-9_]+$/.test(arg))
    const hook = join(import.meta.dirname,'finish_audio.gd').replaceAll('\\','/')
    const script = 'res://' + (tools.gutScript ?? 'addons/gut/gut_cmdln.gd')
    // Pin GUT's error tracking on the command line so no .gutconfig.json can relax it: unexpected
    // engine, GUT and push_error errors fail the test that raised them; asserted ones are handled.
    return [godot, ['--headless','--path','.','-s',script,'-gdisable_colors','-gexit',
      ...(arg ? ['-gselect='+arg] : []), '-gpost_run_script='+hook,
      '-gfailure_error_types='+gutFailureTypes, ...(tools.gutDirs ?? []).map(dir => '-gdir='+dir)], ...userData(tools)]
  }
  if (action === 'visual') {
    check(tools.visual, 'No visual check is configured for this project (projects.json "visual")')
    check(arg === undefined || (/^[1-9]\d{0,2}$/.test(arg) && Number(arg)<=600))
    return [bash, [tools.visual, arg || '120', ...options], { GODOT: godot.replaceAll('\\','/'), ...userData(tools)[0] }]
  }
  if (action === 'play') {
    // A fixed frame rate makes every run take the same steps and lets the game run faster than real time.
    check(typeof arg === 'string' && isAbsolute(arg))
    return [godot, [...(options.window ? [] : ['--headless']), '--path','.','--fixed-fps','60','--disable-vsync','--audio-driver','Dummy',
      '-s',join(import.meta.dirname,'play.gd').replaceAll('\\','/'),'--',...options.args],
      {ORCHESTRATOR_PLAY:arg.replaceAll('\\','/'), ...userData(tools)[0]}]
  }
  check(action === 'import' && arg === undefined)
  return [godot, ['--headless','--path','.','--import'], ...userData(tools)]
}

// GUT prints a full log, with Godot's errors on stderr. Both streams are read as one log, as a
// test wrapper redirecting 2>&1 would, keeping what decides the outcome: numbered script-load
// error lines and everything from the run summary on. Of a very long summary, as many failing tests
// give, it keeps the start and the totals at the end. `detail.log` saves the raw combined log.
const gutLoadError = /SCRIPT ERROR|Parse Error|Failed to load|Could not (?:load|find)|\[GUT ERROR\]|Invalid call|Invalid access/
export function filterGut(streams, detail, limit = 8000) {
  const errors = []
  const summary = [], tail = []
  let number = 0, inSummary = false, size = 0
  const log = detail.log ? (mkdirSync(dirname(detail.log), {recursive:true}), createWriteStream(detail.log)) : null
  let logged = 0
  const take = line => {
    number++
    if (gutLoadError.test(line) && errors.length < 30) errors.push(`${number}:${line}`)
    if (line.includes('= Run Summary')) inSummary = true
    if (inSummary && !/^\s*$|^=+$/.test(line)) {
      size += line.length + 1
      if (size <= limit) summary.push(line)
      else {
        detail.truncated = true
        tail.push(line.slice(0, 300))
        if (tail.length > 20) tail.shift()
      }
    }
  }
  let open = streams.length
  let finished
  const written = new Promise(resolve => { finished = resolve })
  for (const stream of streams) {
    let pending = ''
    stream.setEncoding('utf8')
    stream.on('data', chunk => {
      if (log && logged < 4194304) { log.write(chunk); logged += chunk.length }
      const lines = (pending + chunk).split(/\r?\n/)
      pending = lines.pop()
      if (pending.length > 65536) { take(pending); pending = '' }
      lines.forEach(take)
    })
    stream.once('end', () => {
      if (pending) take(pending)
      if (--open) return
      detail.stdout = [...errors, ...summary, ...tail].join('\n') + '\n'
      if (log) log.end(finished)
      else finished()
    })
  }
  // Resolves once both streams ended and the raw log is flushed.
  return written
}

// Replaces Claude Code's general system prompt, which every turn would resend. The rules that
// matter here are in the task prompt and in the tool and permission flags.
const claudeSystem = readOnly => readOnly
  ? 'You review and plan work in a Godot 4 project. Follow the user message exactly. Use the read tools only when the given text is not enough. Return only the JSON it asks for.'
  : 'You are a coding worker in a Godot 4 project. Follow the user message exactly and match the style of the existing code. Read a file before editing it. Read all files you need in one step, make all edits in one step, and do not read a file again after editing it. Return only the JSON the user message asks for.'

// In a known project Claude Code adds CLAUDE.md and the person's private memory notes to every turn.
// The prompts already carry the project rules, and the notes are not meant for workers.
const claudeEnv = {CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1', CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'}

const claudeCli = win ? join(env.USERPROFILE ?? '','.local','bin','claude.exe') : 'claude'

// `bare`: a reply from the prompt alone, without tools. Codex has no such switch and is told so in the prompt.
// `images`: {dir, files} of screenshots a read-only manager should see. Claude opens them with Read,
// Codex gets them attached.
export function worker({provider, model, readOnly = false, images = null, bare = false}) {
  if (provider === 'claude') return [claudeCli,
    ['-p','--model',model,'--permission-mode',readOnly ? 'default' : 'acceptEdits','--no-session-persistence',
      '--output-format','json','--system-prompt',claudeSystem(readOnly),...(images ? ['--add-dir',images.dir] : []),
      '--strict-mcp-config','--disable-slash-commands','--setting-sources','project,local',
      '--tools',bare ? '' : readOnly ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Edit,Write',
      '--disallowed-tools',...(readOnly ? ['Edit','Write'] : []),'Bash','WebFetch','WebSearch','Agent','Task','NotebookEdit',
      'Edit(tools/ai-orchestrator/**)','Write(tools/ai-orchestrator/**)'], claudeEnv]
  // codex exec (0.179) does not inherit the top-level -a: without its own approval_policy the thread
  // asks a human, and exec rejects every such request, so even reading AGENTS.md fails. "never"
  // runs commands inside the sandbox and refuses escalation; auto_review would let a model approve it.
  // --ignore-user-config also drops [windows] sandbox, and without a Windows sandbox every command
  // is "blocked by policy" under approval "never". Name the elevated sandbox Codex already set up.
  const args = ['-a','never','exec','-c','approval_policy="never"',
    ...(win ? ['-c','windows.sandbox="elevated"'] : []),'--ephemeral','--ignore-user-config','--no-subagents',
    ...(images?.files ?? []).flatMap(file => ['-i',file]),
    '--sandbox',readOnly ? 'read-only' : 'workspace-write','--color','never','--json','--model',model,'-']
  return codexCli(args)
}

function codexCli(args) {
  return win ? [process.execPath,[join(env.APPDATA ?? '','npm','node_modules','@openai','codex','bin','codex.js'),...args]]
    : ['codex',args]
}

const godotError = /SCRIPT ERROR|Parse Error|[\r\n\u2028\u2029]ERROR:|Failed to load/i
const godotOverlap = 'Failed to load'.length - 1

// A fresh checkout can load project settings resources (a custom cursor, theme or font) before
// the import cache exists. In any Godot project these are the only diagnostics that qualify for
// one more import, and that second import must be strictly clean.
const resPath = "res:\\/\\/[\\w ./-]+"
const importedCache = /^ERROR: (?:Unable to open file: |Cannot open file '|Failed loading resource: )res:\/\/\.godot\/imported\/[\w.-]+-[a-f0-9]{32}\.[a-z0-9]+'?\.$/
const coldErrors = [
  importedCache,
  new RegExp(`^ERROR: Failed loading resource: ${resPath}\\.$`),
  new RegExp(`^ERROR: ${resPath}:\\d+ - Parse Error: \\[ext_resource\\] referenced non-existent resource at: ${resPath}\\.$`),
  new RegExp(`^ERROR: Error loading custom project theme '${resPath}'$`)
]

function classifyImport(stream) {
  const state = {onlyUI:true,missingCache:false}
  let pending = ''
  function inspect(line) {
    if (!godotError.test('\n'+line)) return
    if (!coldErrors.some(rule=>rule.test(line))) state.onlyUI = false
    if (importedCache.test(line) && !line.includes('Failed loading resource')) state.missingCache = true
  }
  stream.on('data',chunk=>{
    const lines = (pending+chunk).split(/[\r\n\u2028\u2029]/)
    pending = lines.pop()
    if (pending.length > 8192) { state.onlyUI = false; pending = '' }
    for (const line of lines) inspect(line)
  })
  stream.once('end',()=>inspect(pending))
  return state
}

export function scanGodotOutput(stream) {
  const scan = {ended:false, failed:false, marker:null}
  // Seed the overlap with a line break so ERROR: at the start of the stream matches.
  let overlap = '\n'
  stream.setEncoding('utf8')
  stream.on('data', chunk => {
    const text = overlap + chunk
    scan.marker ??= godotError.exec(text)?.[0].trim() ?? null
    overlap = text.slice(-godotOverlap)
  })
  stream.once('end', () => { scan.ended = true })
  stream.on('error', () => { scan.failed = true })
  return scan
}

// Forward only environment needed for native login, OS and tool discovery.
function limitedEnv(extra) {
  const childEnv = {}
  for (const key of ['PATH','PATHEXT','SystemRoot','COMSPEC','TEMP','TMP','HOME','USERPROFILE',
    'APPDATA','LOCALAPPDATA','ProgramFiles','ProgramFiles(x86)','ProgramData','USERNAME','LANG','XDG_RUNTIME_DIR']) {
    if (env[key]) childEnv[key] = env[key]
  }
  return { ...childEnv, ...extra }
}

// The CLIs and Godot processes running now. `watchChildren` reports every change, for the lock.
const children = new Set()
let onChildren = () => {}
export const watchChildren = callback => { onChildren = callback }
function track(child) {
  if (!child.pid) return
  const changed = () => onChildren([...children].map(({pid}) => pid))
  children.add(child)
  changed()
  child.once('close', () => { children.delete(child); changed() })
}
export function stopChildren() { for (const child of children) stopTree(child) }

// Stops a child with everything it started. False means that could not be confirmed.
function stopTree(child) {
  let confirmed = true
  if (win && child.pid && env.SystemRoot) {
    const killed = spawnSync(join(env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],
      {windowsHide:true,timeout:5000,stdio:'ignore'})
    confirmed = killed.status === 0
  } else if (!win && child.pid) {
    try { process.kill(-child.pid,'SIGKILL') } catch {}
  }
  if (child.pid) child.kill('SIGKILL')
  return confirmed
}

// What is left of the ChatGPT limits, from an account/rateLimits/read result: {week, short}. `week` is a
// percentage or null, `short` the window of some hours, {remaining, minutes, resets} or null. The windows
// are found by their length, because their position depends on the plan.
export function codexLimits(result) {
  const windows = [result?.rateLimits?.primary, result?.rateLimits?.secondary].filter(window => Number.isFinite(window?.usedPercent))
  const left = window => Math.min(100, Math.max(0, 100 - window.usedPercent))
  const week = windows.find(window => window.windowDurationMins === 10080)
  const short = windows.find(window => window.windowDurationMins > 0 && window.windowDurationMins < 1440)
  return {week:week ? left(week) : null, short:short ? {remaining:left(short), minutes:short.windowDurationMins,
    resets:Number.isFinite(short.resetsAt) ? new Date(short.resetsAt * 1000).toISOString() : null} : null}
}

// Asks the Codex CLI's app server for the account limits. No model runs and no quota is used.
// Resolves to null when the limits cannot be read.
export function readCodexLimits(seconds = 20, command = codexCli(['app-server'])) {
  return new Promise(resolve => {
    const child = spawn(command[0], command[1], {cwd:import.meta.dirname, env:limitedEnv(), shell:false,
      windowsHide:true, detached:!win, stdio:['pipe','pipe','ignore']})
    track(child)
    const send = message => child.stdin.write(JSON.stringify(message) + '\n')
    let pending = '', remaining = null
    const timer = setTimeout(() => { stopTree(child); child.stdout.destroy(); resolve(remaining) }, seconds*1000)
    child.stdin.on('error',()=>{})
    child.once('error',() => { clearTimeout(timer); resolve(null) })
    child.once('close',() => { clearTimeout(timer); resolve(remaining) })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      const lines = (pending + chunk).split('\n')
      pending = lines.pop()
      for (const line of lines) {
        let message
        try { message = JSON.parse(line) } catch { continue }
        if (message?.id === 1 && message.result) {
          send({method:'initialized'})
          send({id:2, method:'account/rateLimits/read'})
        } else if (message?.id === 1 || message?.id === 2) {
          remaining = message.id === 2 && message.result ? codexLimits(message.result) : null
          child.stdin.end()
        }
      }
    })
    send({id:1, method:'initialize', params:{clientInfo:{name:'ai-orchestrator', version:'1.0.0'}}})
  })
}

// The same for Claude, from the reply to /usage. The CLI has no structured field for it, so anything
// but the expected lines counts as unreadable. A session is a window of five hours.
export function claudeLimits(stdout) {
  let reply
  try { reply = JSON.parse(stdout) } catch { return null }
  if (reply?.is_error !== false || typeof reply.result !== 'string') return null
  const line = name => new RegExp(`^${name}: (\\d{1,3}(?:\\.\\d+)?)% used(.*)$`, 'm').exec(reply.result)
  const left = found => Math.max(0, 100 - Number(found[1]))
  const week = line('Current week \\(all models\\)'), short = line('Current session')
  // "resets Jan 1, 2027, 1:30am (Europe/Istanbul)": the time zone of this computer.
  const reset = /resets ([A-Z][a-z]{2} \d{1,2}), (\d{4}), (\d{1,2})(?::(\d{2}))?(am|pm)/.exec(short?.[2] ?? '')
  const time = reset ? Date.parse(`${reset[1]}, ${reset[2]} ${reset[3]}:${reset[4] ?? '00'} ${reset[5]}`) : NaN
  return week || short ? {week:week ? left(week) : null, short:short ? {remaining:left(short), minutes:300,
    resets:Number.isFinite(time) ? new Date(time).toISOString() : null} : null} : null
}

// /usage is answered by the CLI itself: no model runs and no quota is used.
export async function readClaudeLimits(seconds = 20, command = [claudeCli, ['-p','--no-session-persistence','--output-format','json',
  '--max-turns','1','--tools','','--strict-mcp-config','--setting-sources','project'], claudeEnv]) {
  const detail = {capture:65536}
  return await run(import.meta.dirname, command, seconds, '/usage', detail) === 'success' ? claudeLimits(detail.stdout) : null
}

export const readProviderLimits = provider => provider === 'claude' ? readClaudeLimits() : readCodexLimits()

// `detail` optionally requests bounded capture or a complete scan of both Godot import streams.
// While the process runs, `detail.stop` ends it early.
export function run(cwd, [exe,args,extra], seconds, input, detail = {}) {
  const childEnv = limitedEnv(extra)
  return new Promise(resolve => {
    const capture = detail.capture
    const pipeOutput = capture || detail.scanGodotImport || detail.gut
    const child = spawn(exe,args,{ cwd, env:childEnv, shell:false, windowsHide:true,
      detached:!win, stdio:['pipe',pipeOutput ? 'pipe' : input ? 'ignore' : 'inherit',pipeOutput || input ? 'pipe' : 'inherit'] })
    track(child)
    detail.stop = () => stopTree(child)
    child.once('close', () => { delete detail.stop })   // its process ID may belong to another program soon
    const scans = detail.scanGodotImport ? {
      stdout:scanGodotOutput(child.stdout), stderr:scanGodotOutput(child.stderr)
    } : null
    const kinds = scans && [classifyImport(child.stdout),classifyImport(child.stderr)]
    detail.stdout = ''
    if (detail.gut) filterGut([child.stdout, child.stderr], detail)
    else if (capture) {
      if (!scans) child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        const output = detail.stdout + chunk
        if (output.length > capture) detail.truncated = true
        detail.stdout = output.slice(-capture)
      })
    }
    detail.stderr = ''
    if (!detail.gut) child.stderr?.on('data',d=>{ detail.stderr = (detail.stderr + d).slice(-4000) })
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      if (!stopTree(child)) detail.terminationUncertain = true
      child.stdout?.destroy()
      child.stderr?.destroy()
    }, seconds*1000)
    child.stdin.on('error',()=>{})
    child.stdin.end(input)
    child.once('error',e=>{ clearTimeout(timer); detail.errorCode = String(e.code ?? ''); resolve('launch-error') })
    child.once('close',(code,signal)=>{
      clearTimeout(timer)
      detail.exitCode = code
      detail.signal = signal
      if (scans) {
        detail.coldUI = kinds.every(k=>k.onlyUI) && kinds.some(k=>k.missingCache)
        detail.godotImportScan = {
          complete:!expired && Object.values(scans).every(scan => scan.ended && !scan.failed),
          errors:Object.entries(scans).filter(([, scan]) => scan.marker)
            .map(([stream, scan]) => ({stream, marker:scan.marker}))
        }
      }
      resolve(expired ? 'timeout' : code === 0 ? 'success' : 'failed')
    })
  })
}
