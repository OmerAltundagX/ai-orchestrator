// Lets at most `limit` jobs run at once; the others wait in the order they came.
export function turns(limit) {
  let running = 0
  const waiting = []
  return async job => {
    if (running >= limit) await new Promise(resolve => waiting.push(resolve))
    else running++
    try { return await job() }
    finally {
      // The place goes straight to the next one, so nobody can slip in between.
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
