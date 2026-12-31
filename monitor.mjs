import { existsSync, readFileSync, statSync } from 'node:fs'
import { toolsFor } from './project.mjs'
import { join } from 'node:path'
import { applyLimits, check, plan, shortSpent, recentAttempts, remainingOf, billingEnv, workerConfig, managerModels } from './plan.mjs'
import { bashPath, godotPath, worker } from './process.mjs'
import { lockState } from './lock.mjs'
import { usesLfs } from './worktree.mjs'
import { measured } from './usage.mjs'
import { gitCommand, gitStatus, verifyAiSettings } from './worktree.mjs'

const providers = ['claude','codex']
const tiers = ['economic','standard','powerful']

export function readConfig(local) {
  return JSON.parse(readFileSync(join(local,'config.json'),'utf8').replace(/^\uFEFF/,''))
}

// `limits` holds current readings for providers set to "auto" (readLimits); without it they are unknown.
export function quota(local, env, limits = {}) {
  const configured = readConfig(local)
  const config = applyLimits(configured, limits)
  const attempts = recentAttempts(join(local,'history.jsonl'))
  const effective = workerConfig(config,local)
  const rows = providers.map(provider=>{
    const account = config[provider]
    const remaining = remainingOf(account)
    const blockers = []
    if (effective[provider] !== account) blockers.push('worker-paused')
    if (account.subscriptionVerified !== true) blockers.push('subscription-unverified')
    if (account.paidOverageEnabled !== false) blockers.push('overage-not-disabled')
    if (billingEnv[provider].some(key=>env[key])) blockers.push('environment-override')
    if (remaining === 0) blockers.push('paused')
    if (shortSpent(account.shortLimit)) blockers.push('short-limit')
    const enabled = tiers.filter(t=>account[t] != null)
    if (!enabled.length) blockers.push('no-worker-tier')
    const used = attempts.filter(row=>row.provider === provider)
    return {provider,remainingPercent:remaining,
      remainingSource:configured[provider].remainingPercent === 'auto' ? 'live' : 'manual',
      ...(account.shortLimit ? {shortLimit:account.shortLimit} : {}), blockers, configuredTiers:enabled,
      workerAttempts:used.filter(row=>row.action === 'task').length,
      planners:used.filter(row=>row.action === 'planner').length,
      managers:used.filter(row=>row.action === 'manager').length,
      estimatedUnits:used.reduce((sum,row)=>sum+row.estimatedUnits,0)}
  })
  const routes = {}
  for (const tier of tiers) {
    try { routes[tier] = plan('Check availability',effective,attempts,tier,env).provider }
    catch (error) {
      if (!error.message.startsWith('No eligible model')) throw Error('Invalid worker configuration')
      routes[tier] = null
    }
  }
  const manager = {configured:['codex','claude'].flatMap(p=>[config[p]?.manager?.primary,config[p]?.manager?.fallback]).filter(m=>m != null),
    eligible:managerModels(config,env).map(m=>m.model)}
  let log = []
  try { log = readFileSync(join(local,'history.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  return {action:'quota',dryRun:true,window:40,attempts:attempts.length,providers:rows,routes,manager,tokens:measured(log),
    note:'remainingPercent is the weekly limit left (live) or a manual snapshot. shortLimit is the live limit of some hours, which can run out first. Null means unknown. Units estimate CLI workload; tokens are averages per call reported by the CLIs (input includes cached). Both exclude interactive Codex manager usage.'}
}

export function health(project, local, env, {gitRun=gitCommand, isFile=path=>statSync(path).isFile()}={}) {
  const root = project.root
  const issues = []
  const probe = (name,test,hint)=>{
    try { if (test()) return true } catch {}
    issues.push({name,hint})
    return false
  }
  probe('lock',()=>['free','stale'].includes(lockState(join(local,'lock')).state),'Check for active jobs before inspecting the lock.')
  let changes
  probe('git',()=>{ changes = gitStatus(gitRun,root); return true },'Check Git and repository access.')
  if (usesLfs(root)) probe('lfs',()=>gitRun(root,['lfs','version']).includes('git-lfs'),'Check Git LFS installation.')
  probe('settings',()=>{ verifyAiSettings(root); return true },'Review project CLI or MCP overrides.')
  probe('project',()=>isFile(join(root,'project.godot')),'The project root must contain project.godot.')
  let tools
  probe('godot',()=>{
    tools = toolsFor(JSON.parse(readFileSync(join(local,'config.json'),'utf8').replace(/^\uFEFF/,'')),project,env)
    return isFile(godotPath(tools))
  },'Set "godot" in local/config.json or GODOT to the Godot console executable.')
  probe('gut',()=>isFile(join(root,...project.gutScript.split('/'))),'Install GUT in the project or set gutScript in projects.json.')
  if (project.visual) {
    probe('bash',()=>isFile(bashPath),'Install Git for Windows; the visual check runs through Git Bash.')
    probe('visual',()=>isFile(join(root,...project.visual.split('/'))),'Check the visual script set in projects.json.')
  }
  for (const provider of providers) probe(provider,()=>{
    const [exe,args] = worker({provider})
    return isFile(exe) && (exe !== process.execPath || isFile(args[0]))
  },'Check the '+provider+' installation used by the runner.')
  let routes
  probe('scheduling',()=>{
    routes = quota(local,env).routes
    return Object.values(routes).some(Boolean)
  },'Check local configuration, history and quota blockers.')
  return {action:'health',dryRun:true,project:project.name,root,result:issues.length?'attention':'success',issues,uncommitted:changes?.length ?? null,routes,
    note:'Offline checks only. New queues start from the last commit; uncommitted files are not part of them. Sign-in, available assets and live limits are unverified.'}
}

const hints = {
  approval:'Review the exact task scope and obtain explicit approval.',
  budget:'Review remaining tasks and attempt history. To go on, resume with a higher --max-attempts or --max-manager-calls.',
  scheduling:'Inspect health and quota reports for unavailable tiers or subscription restrictions.',
  interrupted:'The run was interrupted, or is still active (see health). Resume the queue to repeat the task; its partial edits are saved first.',
  blocked:'Inspect the preserved worktree and scope. Resuming checks the finished edits again and allows one more correction. Edits outside the task scope must be removed by hand first.',
  partial:'Review the set-aside changes listed under setAside. The other tasks are committed on the branch. Resume the queue to try the set-aside tasks again.',
  'final-check':'The final check was interrupted. Resume the queue to repeat it.',
  retry:'Review the worker failure and remaining budget before considering a retry.',
  complete:'Review the branch diff and validation evidence before integration.',
  pending:'Review the saved plan and prerequisites before execution.'
}

const workerHints = {
  quota:'Run quota to see which limit is used up and when it resets.',
  auth:'Verify subscription sign-in and overage settings.',
  model:'Check verified model IDs for the selected tier.',
  launch:'Inspect the worker installation with health.',
  timeout:'Check for surviving processes and review task size.',
  'context-limit':'Review the input size and narrow the task.',
  'worker-failed':'Inspect the sanitized worker error in the queue preview.'
}

// Did a tool break, or is the work itself wrong? 'unclear' when the record does not settle it.
export function stopCause(info) {
  const {stage, reason} = info
  if (!['blocked', 'partial', 'retry'].includes(info.state)) return undefined
  if (stage === 'gut') return ['success', 'failed', 'unverified'].includes(reason) && info.count > 0
    ? info.passing < info.count ? 'work' : 'tools' : ['success', 'failed'].includes(reason) ? 'unclear' : 'tools'
  if (['process-failed', 'missing-or-incomplete-scan', 'manager-failed', 'quota', 'auth', 'model', 'launch', 'timeout', 'worker-failed'].includes(reason)) return 'tools'
  return ['review-findings', 'error-markers', 'review-rejected', 'correction-unchanged', 'unexpected-changes', 'context-limit'].includes(reason) || stage === 'final-check'
    ? 'work' : 'unclear'
}

// present: {worktree, branch} as found on disk now; worktree is null when the queue never made one.
export function diagnose(report, present) {
  const found = diagnoseQueue(report)
  const cause = stopCause(found)
  const result = {...found, ...(cause ? {cause} : {}), ...(report.stop?.message ? {stopMessage:report.stop.message} : {})}
  if (!present) return result
  const output = {...result, preserved:present}
  if (present.worktree !== false) return output
  const gone = present.branch
    ? 'The worktree was removed. Inspect the branch with git instead.'
    : 'The worktree and branch were removed. Only the queue record and logs remain.'
  output.next = ({
    blocked: gone + ' Do not resume this queue.',
    interrupted: gone + ' Do not resume this queue.',
    complete: present.branch ? 'Review the branch diff and validation evidence before integration.'
      : gone + ' Check whether its commits reached the main branch before relying on this result.'
  })[result.state] ?? gone
  if (output.inspect) output.inspect = output.inspect
    .replace(' in the preserved worktree', ` in the queue record and local/logs/${report.id}`)
    .replace(' and the preserved diff', present.branch ? ' and the branch diff' : '')
  return output
}

function diagnoseQueue(report) {
  const task = report.tasks.find(t=>t.id === report.stop?.task) ?? report.tasks.find(t=>t.status !== 'done')
  const state = report.stop?.kind ?? (task ? 'pending' : 'complete')
  check(Object.hasOwn(hints,state),'Unknown queue state')
  const output = {action:'diagnose',dryRun:true,id:report.id,branch:report.branch,state,
    task:task?.id,attempts:report.attempts,maxAttempts:report.maxAttempts,next:hints[state]}
  if (task?.aside) output.setAside = 'local/' + task.aside
  if (/^Final check failed/.test(report.stop?.message ?? '')) return {...output,stage:'final-check',
    reason:report.stop.message,tests:report.finalCheck?.tests,
    inspect:'Tasks passed one by one but not together. Review the branch commits and local/logs/'+report.id+'.'}
  const failed = task?.tests?.find(test=>test.result !== 'success')
  const imp = task?.import
  if (task?.review?.passed === false) return {...output,stage:'review',reason:'review-findings',
    inspect:'Inspect review findings by file and line in the queue preview.'}
  if (failed) return {...output,stage:'gut',selector:failed.selector,exitCode:failed.exitCode,
    count:failed.count,passing:failed.passing,reason:failed.result,
    inspect:'Review the targeted GUT summary and script errors in the preserved worktree.'}
  if (imp && (imp.result !== 'success' || imp.exitCode !== 0 || !imp.scanComplete || imp.errors?.length))
    return {...output,stage:'import',exitCode:imp.exitCode,
      reason:imp.result !== 'success' || imp.exitCode !== 0 ? 'process-failed' :
        imp.errors?.length ? 'error-markers' : 'missing-or-incomplete-scan',
      inspect:'Check Godot import diagnostics. Exit code alone does not establish success.'}
  if (state === 'scheduling' || state === 'budget') return output
  if (Object.hasOwn(workerHints,task?.worker?.reason)) return {...output,stage:'worker',
    reason:task.worker.reason,exitCode:task.worker.exitCode,inspect:workerHints[task.worker.reason]}
  if (state === 'blocked' || state === 'partial') {
    const msg = report.stop.message ?? ''
    if (/^Manager rejected/.test(msg)) return {...output,stage:'manager',reason:'review-rejected',
      decision:task?.managerReview?.reason ?? task?.correction?.reason,inspect:'Read the manager reason and the preserved diff before resuming.'}
    if (/^Manager /.test(msg)) return {...output,stage:'manager',reason:'manager-failed',
      inspect:'Check the manager models, quota snapshots and sign-in of Codex and Claude.'}
    if (/^Worker /.test(msg)) return {...output,stage:'worker',reason:'incomplete-or-unverified',
      ...(task?.worker?.responseSample ? {responseSample:task.worker.responseSample} : {})}
    if (/^(Unexpected Git change|Changed-file limit|Validation changed)/.test(msg))
      return {...output,stage:'scope',reason:'unexpected-changes'}
    if (/The correction changed nothing/.test(msg)) return {...output,stage:task?.correction?.source,reason:'correction-unchanged',
      inspect:'Read the correction reason and the preserved diff before resuming.'}
  }
  return output
}
