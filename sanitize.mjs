import { homedir, userInfo } from 'node:os'

const rules = [
  [/\b(sk|rk|pk)-[A-Za-z0-9_-]{8,}/g, '[key]'],
  [/\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{8,}/g, '[token]'],
  [/\bAIza[0-9A-Za-z_-]{10,}/g, '[key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}(\.[A-Za-z0-9_-]*)?/g, '[jwt]'],
  [/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, '[email]'],
  [/\b(api[_-]?key|token|secret|password|passwd|authorization|cookie)\b\s*[:=]\s*\S+/gi, '$1=[redacted]'],
  [/\p{Cf}|[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, ' ']
]

// Bounded cleaner for CLI text. Also removes the supplied strings and local account details.
export function sanitize(text, hide = [], max = 300) {
  if (typeof text !== 'string') return ''
  let out = text
  const names = [...hide]
  try { names.push(homedir(), userInfo().username) } catch {}
  for (const s of names) {
    if (typeof s === 'string' && s.trim().length >= 3) out = out.split(s).join('[hidden]')
  }
  for (const [re, to] of rules) out = out.replace(re, to)
  out = out.replace(/\s+/g, ' ').trim()
  return out.length > max ? out.slice(0, max - 1) + '…' : out
}

// Models sometimes wrap a JSON reply in a ```json fence or a sentence. Accept the reply itself,
// the content of exactly one fenced block, or the single {...} span; callers still check every
// field strictly. Anything else, or several candidate blocks, is undefined.
export function parseReply(text) {
  if (typeof text !== 'string' || !text.trim()) return undefined
  const attempt = value => { try { return JSON.parse(value) } catch { return undefined } }
  const whole = attempt(text.trim())
  if (whole !== undefined) return whole
  const fences = [...text.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/gi)]
  if (fences.length === 1) return attempt(fences[0][1].trim())
  if (fences.length > 1) return undefined
  const first = text.indexOf('{'), last = text.lastIndexOf('}')
  return first >= 0 && last > first ? attempt(text.slice(first, last + 1)) : undefined
}
