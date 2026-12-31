import { readFileSync, lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'

const providers = ['claude', 'codex']
const tiers = ['economic', 'standard', 'powerful']
export function check(ok, message = 'Invalid arguments or configuration') {
  if (!ok) throw Error(message)
}

// Variable names only, never values: any of these means a non-subscription billing path.
export const billingEnv = {
  claude: ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY'],
  codex: ['OPENAI_API_KEY','CODEX_API_KEY']
}

// 'low' only for short documentation-style tasks with no hint of code, data, scope or
// side effects. Everything else, and anything unreadable, is 'high' (needs --approve).
export function classify(task) {
  if (typeof task !== 'string' || !task.trim() || task.length >= 160 || /[\x00-\x1f]/.test(task)) return 'high'
  if (!/\b(typos?|comments?|docs?|documentation|spelling|readme)\b/i.test(task)) return 'high'
  if (blocked.test(task) || complexWords.test(task) || scope.test(task)) return 'high'
  return 'low'
}
const blocked = /\b(push|reset|force[- ]push|install|uninstall|rearchitect|redesign architecture|delete|wipe|purge|deploy|publish|merge|rebase|release|upload|download|rename files?|remove files?|move files?|remove assets?)\b/i
const complexWords = /\b(refactor|migration|migrate|architecture|cross-file|system|save|network|security|rewrite)\b/i
const scope = /\b(rename|all|every|each|across|everywhere|repo|project|scripts?|code|data|assets?|scenes?|autoload|config|settings|credentials?|tokens?|passwords?|secrets?|billing|and then|also)\b|\.(gd|tscn|tres|json|csv|godot|sh|mjs|js)\b|[\\/]|\n/i

// What stays with a person: publishing, dependencies, Git integration and deleting project files. Words
// games use too (reset a timer, release a key, push an enemy, merge stacks, delete a save slot) count
// only together with what makes them such an operation. Code enforces the rest: workers have no shell,
// cannot write to Git and a deleted file stops the task. `classify` still treats every one as high risk.
const filler = "(?:\\W+(?!(?:when|if|on|after|before|from|in|once|while|as|and|or|that|then)\\b)[\\w'-]+){0,4}?\\W+"
const manual = [
  /\b(?:force[- ]push|install|uninstall|rearchitect|redesign architecture|deploy|publish|rebase|upload|download|(?:rename|remove|move) files?|remove assets?)\b/i,
  /\b(?:push|merge|reset)\b[^.;]*\b(?:git|github|branch(?:es)?|commits?|repo(?:sitory)?|upstream|pull requests?|work(?:ing )?tree)\b/i,
  /\bgit(?:hub)?\b[^.;]*\b(?:push|merge|reset|release|delete)\b/i,
  /\b(?:push|merge)\b[^.;]*\b(?:to|into|onto|with|from) (?:the )?(?:main|master|origin|remote)\b/i,
  /\b(?:push|merge) (?:(?:all|the|these|this|my|your|our) )*(?:changes?|code|work|project|game)\b/i,
  /\b(?:and|then) (?:push|merge)(?: (?:it|this|them|everything|all))?\s*(?:$|[.,;!])/i,
  /\b(?:hard reset|reset (?:--)?hard|reset (?:(?:the|this|my|whole|entire) )*(?:project|codebase))\b/i,
  /\brelease (?:(?:an?|the|this|new|public|next) )*(?:game|build|version|update|project|demo|app)\b/i,
  /\b(?:new|public|next|alpha|beta|steam) release\b|\brelease (?:it |this )?(?:on|to) (?:steam|itch|the public|players)\b/i,
  new RegExp(`\\b(?:delete|wipe|purge)\\b${filler}(?:(?<!\\bsave )(?:files?|folders?|director(?:y|ies))|scripts?|scenes?|assets?|repo(?:sitory)?|branch(?:es)?|commits?|project|codebase|code|everything|tests?|docs?|documentation|database|disk|drive|[\\w./-]+\\.(?:gd|tscn|tres|json|csv|md|txt|png|godot|sh))\\b`, 'i')
]
export function requireManual(task) {
  const found = manual.map(rule => rule.exec(task)?.[0]).find(Boolean)
  check(!found, `Potentially destructive or external operation ("${found?.trim().slice(0, 60)}"). Handle manually.`)
}

export function complexity(task) {
  if (complexWords.test(task) || task.length > 500) return 2
  if (task.length <= 240 && /\b(typos?|comments?|docs?|spelling|assertions?|readme|targeted gut|label text|display text)\b/i.test(task) &&
    !/\b(all|every|across|rewrite|also)\b/i.test(task)) return 0
  return 1
}

// Model tier only; it never feeds risk or approval (see classify and complexity). Long text
// alone does not escalate: only complexity keywords reach the powerful tier. A small scope
// (one or two files, short instruction, no broad words) takes the economic tier.
// Tests, docs and the README are cheap and low-impact in any Godot project.
export const lowCostPath = file => /^(?:tests?\/|docs\/|README\.md$)/.test(file)
export const testPath = file => /^tests?\//.test(file)
const broad = /\b(all|every|across|everywhere|rewrite|also|entire|whole)\b/i
const narrowCue = /\b(typos?|comments?|docs?|documentation|spelling|assertions?|readme|labels?|text|strings?|constants?|tooltips?|regression tests?|unit tests?|targeted gut|one|single|func|functions?|methods?|helpers?)\b/i
// GDScript's String type is not a wording cue.
const stringType = /\bString(?:Name)?\b/g
export function modelLevel(task, files = []) {
  if (complexWords.test(task)) return 2
  if (broad.test(task)) return 1
  const small = Array.isArray(files) && files.length >= 1 && files.length <= 2
  const lowCost = files.length && files.every(lowCostPath)
  if (task.length <= 400 && (small || !files.length) && (lowCost || narrowCue.test(task.replace(stringType, '')))) return 0
  return 1
}

export function recentAttempts(log) {
  let rows
  try { rows = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) }
  catch (error) { if (error.code !== 'ENOENT') throw error; rows = [] }
  const attempts = rows.filter(row => ['task','planner','manager'].includes(row.action)).slice(-40)
  check(attempts.every(row => providers.includes(row.provider) && [1,3,8].includes(row.estimatedUnits)),
    'Invalid scheduling history')
  return attempts
}

// remainingPercent is a manual number, null (unknown) or "auto": the share of the weekly limit that
// is left, read from the provider's own CLI. Until it is read, "auto" counts as unknown.
export function remainingOf(account) {
  const remaining = account.remainingPercent === 'auto' ? null : account.remainingPercent
  check(remaining === null || (Number.isFinite(remaining) && remaining >= 0 && remaining <= 100), 'Invalid remainingPercent')
  return remaining
}

// One reading of a provider's limits, {week, short}. A plain number is the week alone, null an unreadable limit.
export const limitsOf = reading => reading !== null && typeof reading === 'object' ? {week:reading.week ?? null, short:reading.short ?? null}
  : {week:reading ?? null, short:null}

// The limit of some hours is used up and has not been renewed since it was read. The week may have plenty left.
export const shortSpent = short => short?.remaining === 0 && !(Date.parse(short.resets) <= Date.now())

// Current readings for the providers set to "auto"; null where the limit could not be read.
export async function readLimits(config, read) {
  const auto = providers.filter(provider => config[provider]?.remainingPercent === 'auto')
  return Object.fromEntries(await Promise.all(auto.map(async provider => [provider, limitsOf(await read(provider))])))
}

export function applyLimits(config, limits) {
  const applied = {...config}
  for (const [provider, {week, short}] of Object.entries(limits)) applied[provider] = {...config[provider], remainingPercent:week, shortLimit:short}
  return applied
}

// An unknown limit gets full weight. The floor keeps a nearly empty limit from dividing by zero.
const weightOf = remaining => remaining === null ? 1 : Math.max(remaining, 0.1) / 100

export function workerConfig(config,local) {
  const effective = {...config}
  for (const provider of providers) {
    if (lstatSync(join(local,'paused-'+provider),{throwIfNoEntry:false}))
      effective[provider] = {...config[provider],economic:null,standard:null,powerful:null}
  }
  return effective
}

export function selection(text, {config, log, env}, tier, planner = false, files = []) {
  return plan(text, planner ? config : workerConfig(config,dirname(log)), recentAttempts(log), tier, env, planner, files)
}

export function plan(task, config, history, override, env = process.env, planner = false, files = [], only) {
  check(typeof task === 'string' && task.trim() && task.length <= 8000 && !/[\x00-\x1f]/.test(task))
  requireManual(task)
  const level = planner ? (override === 'powerful' ? 2 : 0) : modelLevel(task, files)
  const tier = override ?? tiers[level]
  check(tiers.includes(tier))
  const estimatedUnits = [1, 3, 8][tiers.indexOf(tier)]
  const seconds = config.timeoutSeconds
  check(Number.isInteger(seconds) && seconds >= 10 && seconds <= 3600)
  const candidates = []
  for (const provider of providers) {
    if (planner && provider !== 'codex') continue
    if (only && provider !== only) continue
    const p = config[provider]
    check(p && Array.isArray(p.available))
    for (const id of p.available) {
      check(typeof id === 'string' && /^[a-zA-Z0-9][\w.:-]{0,95}$/.test(id) &&
        !/^(sk-|ghp_|github_pat_|AIza)/i.test(id))
    }
    for (const key of tiers) {
      check(p[key] === null || p.available.includes(p[key]), 'Tier model missing from verified CLI list')
    }
    const remaining = remainingOf(p)
    // Fail closed: API keys, cloud-provider routing or paid overage mean this is not the subscription.
    if (billingEnv[provider].some(name => env[name]) || p.paidOverageEnabled !== false) continue
    const model = planner ? p.goalPlanner?.[tier] : p[tier]
    if (planner) check(model == null || p.available.includes(model), 'Planner model missing from verified CLI list')
    if (p.subscriptionVerified !== true || !model || remaining === 0 || shortSpent(p.shortLimit)) continue
    const used = history.filter(row => row.provider === provider)
      .reduce((sum, row) => sum + row.estimatedUnits, 0)
    check(Number.isSafeInteger(used) && used >= 0)
    candidates.push({ provider, model, score: (used + estimatedUnits) / weightOf(remaining) })
  }
  check(candidates.length, 'No eligible model. Check subscriptionVerified, paidOverageEnabled=false, remainingPercent and that no API-key or cloud-routing environment variable is set.')
  candidates.sort((a,b) => a.score - b.score)
  const best = candidates.filter(c => c.score === candidates[0].score)
  const { provider, model } = best[history.length % best.length]
  return { provider, model, tier, risk: classify(task), estimatedComplexity: tiers[level], estimatedUnits, seconds }
}

// Estimated units per provider in the rolling window (planner, manager and worker attempts).
export function providerUnits(history) {
  const units = {claude:0, codex:0}
  for (const row of history) units[row.provider] += row.estimatedUnits
  return units
}

// The manager runs on Codex, from codex.manager.primary, then codex.manager.fallback. Claude takes
// over from claude.manager when no Codex manager can run. Worker pause markers do not apply;
// billing overrides, unverified accounts, a zero quota and a used-up limit of some hours do. With codex.manager.minWeeklyPercent,
// askManager puts Claude first while less than that share of the ChatGPT weekly limit is left.
export function managerModels(config, env = process.env) {
  const models = []
  for (const provider of ['codex', 'claude']) {
    const p = config[provider]
    const m = p?.manager
    check(m === undefined || (m && typeof m === 'object' && !Array.isArray(m) &&
      Object.keys(m).every(key => ['primary','fallback',...(provider === 'codex' ? ['minWeeklyPercent'] : [])].includes(key))),
      'Invalid manager configuration')
    const minimum = m?.minWeeklyPercent
    check(minimum == null || (Number.isFinite(minimum) && minimum >= 0 && minimum <= 100), 'Invalid manager configuration')
    const named = [...new Set([m?.primary, m?.fallback].filter(model => model != null))]
    check(named.every(model => Array.isArray(p.available) && p.available.includes(model)),
      'Manager model missing from verified CLI list')
    if (!named.length || p.subscriptionVerified !== true || p.paidOverageEnabled !== false || p.remainingPercent === 0 || shortSpent(p.shortLimit) ||
      billingEnv[provider].some(name => env[name])) continue
    models.push(...named.map(model => ({provider, model})))
  }
  return models
}

// A manager route is a proposal. A tier above the rule estimate needs a written reason and is
// capped at one tier above it; without a reason the estimate applies. Code also requires an
// eligible subscription and keeps the rolling workload near each provider's fair share, which
// follows the limits that are left. With equal or unknown limits that is 50/50 and a provider may
// be balanceLimit units ahead of the other.
export const balanceLimit = 16
// `down` lists providers whose worker already failed to run in this session.
export function routeTask(task, {config, log, env, down = []}, proposal) {
  const effective = workerConfig(config, dirname(log))
  for (const provider of down) effective[provider] = {...effective[provider], economic:null, standard:null, powerful:null}
  const history = recentAttempts(log)
  const run = (tier, only) => plan(task.instruction, effective, history, tier, env, false, task.files, only)
  const rule = run()
  if (!proposal) return {...rule, route:{source:'rules'}}
  const adjusted = []
  const estimate = tiers.indexOf(rule.estimatedComplexity)
  const cap = Math.min(2, estimate + 1)
  let tier = proposal.tier
  if (tiers.indexOf(tier) > estimate && !proposal.reason) { tier = tiers[estimate]; adjusted.push('tier-unjustified') }
  else if (tiers.indexOf(tier) > cap) { tier = tiers[cap]; adjusted.push('tier-capped') }
  const attempt = only => { try { return run(tier, only) } catch { return null } }
  let chosen = attempt(proposal.provider)
  if (!chosen) adjusted.push('provider-ineligible')
  else {
    const other = providers.find(name => name !== proposal.provider)
    const alternative = attempt(other)
    const units = providerUnits(history)
    const own = units[proposal.provider] + chosen.estimatedUnits
    const [weight, otherWeight] = [proposal.provider, other].map(name => weightOf(remainingOf(config[name])))
    const fairShare = (own + units[other]) * weight / (weight + otherWeight)
    if (alternative && 2 * (own - fairShare) > balanceLimit) {
      chosen = alternative
      adjusted.push('balance')
    }
  }
  chosen ??= attempt()
  if (!chosen) { chosen = rule; adjusted.push('rules') }
  return {...chosen, route:{source:'manager', proposed:{...proposal}, ...(adjusted.length ? {adjusted} : {})}}
}
