import { sanitize } from './sanitize.mjs'

// Short, actionable reason for a failed CLI run. Reads only exit status and the sanitized
// stderr tail; never the prompt. The kinds drive messages, not automatic escalation.
export function failureReason(result, detail = {}) {
  const text = typeof detail.stderr === 'string' ? detail.stderr : ''
  const kinds = [
    ['quota', /rate.?limit|quota|usage limit|too many requests|\b429\b|capacity|overloaded/i, 'Subscription limit reached. Wait for the reset or lower remainingPercent.'],
    ['auth', /not logged in|log ?in|unauthori[sz]ed|\b401\b|\b403\b|expired|sign in/i, 'CLI is not signed in. Sign in interactively, then retry.'],
    ['context-limit', /context (?:length|window)|too long|token limit|maximum context/i, 'Input exceeded the model context. Narrow the goal or name specific files.'],
    ['model', /unknown model|model .*not (?:found|available|supported)|invalid model/i, 'Configured model is not available. Refresh the available list in local/config.json.']
  ]
  let kind = 'worker-failed'
  let hint = 'The CLI exited with an error. See errorSummary.'
  if (result === 'timeout') [kind, hint] = ['timeout', 'Timed out. Narrow the task or raise timeoutSeconds.']
  else if (result === 'launch-error') [kind, hint] = ['launch', `CLI could not start (${sanitize(String(detail.errorCode ?? ''), [], 40) || 'unknown'}). Check its install path.`]
  else for (const [k, re, h] of kinds) if (re.test(text)) { [kind, hint] = [k, h]; break }
  const out = { kind, hint }
  if (detail.exitCode != null) out.exitCode = detail.exitCode
  const summary = sanitize(text.slice(-1000), [], 200)
  if (summary) out.errorSummary = summary
  return out
}
