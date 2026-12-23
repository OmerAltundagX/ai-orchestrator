// Runs an AI CLI in its JSON mode and unwraps the envelope: `detail.stdout` becomes the final reply
// and `detail.usage` the token counts the CLI reported. Output without an envelope stays as it is.
const envelopeCapture = 4000000
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0

export function unwrap(provider, stdout) {
  const parse = line => { try { return JSON.parse(line) } catch { return null } }
  if (provider === 'claude') {
    const reply = parse(String(stdout ?? '').trim())
    if (reply?.type !== 'result') return null
    const u = reply.usage ?? {}
    const cached = count(u.cache_read_input_tokens)
    return {text:typeof reply.result === 'string' ? reply.result : '', failed:reply.is_error === true,
      usage:{input:count(u.input_tokens) + count(u.cache_creation_input_tokens) + cached, cached,
        output:count(u.output_tokens), turns:count(reply.num_turns)}}
  }
  // The first line can be cut off by the capture limit; the reply and usage come last.
  const events = String(stdout ?? '').split('\n').map(parse).filter(event => typeof event?.type === 'string')
  const done = events.filter(event => event.type === 'turn.completed')
  const errors = events.filter(event => ['error', 'turn.failed'].includes(event.type))
  const replies = events.filter(event => event.type === 'item.completed' && event.item?.type === 'agent_message')
  if (!done.length && !errors.length && !replies.length) return null
  const sum = key => done.reduce((total, event) => total + count(event.usage?.[key]), 0)
  const failed = !done.length && errors.length > 0
  return {text:failed ? errors.map(event => event.message ?? event.error?.message ?? '').join(' ') : String(replies.at(-1)?.item.text ?? ''),
    failed, usage:{input:sum('input_tokens'), cached:sum('cached_input_tokens'), output:sum('output_tokens'), turns:done.length}}
}

export async function runAi(execute, cwd, provider, command, seconds, prompt, detail) {
  const limit = detail.capture
  detail.capture = envelopeCapture
  let result = await execute(cwd, command, seconds, prompt, detail)
  const reply = unwrap(provider, detail.stdout)
  if (reply) {
    detail.usage = reply.usage
    detail.truncated = false
    detail.stdout = reply.text
    // The CLIs report limits and sign-in problems inside the envelope, not on stderr.
    if (reply.failed) {
      detail.stderr = `${detail.stderr ?? ''}\n${reply.text}`
      if (result === 'success') result = 'failed'
    }
  }
  if (String(detail.stdout ?? '').length > limit) {
    detail.truncated = true
    detail.stdout = detail.stdout.slice(-limit)
  }
  return result
}

// Totals per provider and purpose from the usage rows in history.jsonl.
export function measured(rows, last = 100) {
  const groups = new Map()
  for (const row of rows.filter(row => row.action === 'usage').slice(-last)) {
    const key = `${row.provider} ${row.model} ${row.purpose}`
    const group = groups.get(key) ?? {provider:row.provider, model:row.model, purpose:row.purpose, calls:0, input:0, cached:0, output:0}
    group.calls++
    for (const field of ['input', 'cached', 'output']) group[field] += count(row[field])
    groups.set(key, group)
  }
  return [...groups.values()].map(({calls, input, cached, output, ...group}) => ({...group, calls,
    averageInput:Math.round(input / calls), averageCached:Math.round(cached / calls), averageOutput:Math.round(output / calls)}))
    .sort((a, b) => b.calls * b.averageInput - a.calls * a.averageInput)
}
