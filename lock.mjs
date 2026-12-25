import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { uptime } from 'node:os'
import { join } from 'node:path'

// One run at a time: the directory `local/lock` is the lock and owner.json inside it names the
// process that holds it and the CLI processes it started. A lock whose processes are all gone
// (terminal closed, computer switched off) is taken over by the next run.
const ownerFile = dir => join(dir, 'owner.json')

function alive(pid, since) {
  if (since < Date.now() - uptime() * 1000 - 5000) return false   // from before the last restart
  try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' }
}

export function lockState(dir) {
  let owner
  try { owner = JSON.parse(readFileSync(ownerFile(dir), 'utf8')) }
  catch (error) {
    // No owner: free, or a lock made by hand or by an older version, which only a person can judge.
    if (error.code !== 'ENOENT') return {state:'unknown'}
    return {state:lstatSync(dir, {throwIfNoEntry:false}) ? 'unknown' : 'free'}
  }
  const pids = [owner.pid, ...(Array.isArray(owner.children) ? owner.children : [])]
  const since = Date.parse(owner.date)
  if (!pids.every(pid => Number.isSafeInteger(pid) && pid > 0) || !Number.isFinite(since)) return {state:'unknown'}
  const pid = pids.find(pid => alive(pid, since))
  return pid ? {state:'active', pid} : {state:'stale'}
}

export function recordOwner(dir, children = []) {
  writeFileSync(ownerFile(dir), JSON.stringify({pid:process.pid, children, date:new Date().toISOString()}))
}

export function acquireLock(dir) {
  const {state, pid} = lockState(dir)
  if (state === 'stale') {
    // Renaming is atomic, so only one of two waiting runs can take the old lock away.
    const old = `${dir}-stale-${process.pid}`
    try { renameSync(dir, old); releaseLock(old) } catch {}
  }
  try { mkdirSync(dir) }
  catch { throw Error('Cannot acquire repository lock' + (state === 'active' ? `. Another run is active (process ${pid}).` : '')) }
  recordOwner(dir)
}

export function releaseLock(dir) {
  try { unlinkSync(ownerFile(dir)) } catch (error) { if (error.code !== 'ENOENT') throw error }
  rmdirSync(dir)
}
