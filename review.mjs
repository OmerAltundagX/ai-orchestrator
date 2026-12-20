import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// inspectEdits has already checked paths, file types and the change budget.
export function reviewChanges(gitRun, cwd, files) {
  const tracked = new Set(gitRun(cwd,['ls-files','-z','--',...files]).split('\0'))
  const findings = []
  const changes = []
  for (const file of files) {
    const text = readFileSync(join(cwd,file),'utf8')
    const flag = (rule,line=0,severity='error')=>{
      if (findings.length < 50) findings.push({file,line,rule,severity})
      if (severity === 'error') blocked = true
    }
    let blocked = false
    if (!text.trim()) flag('empty-file')
    if (text.includes('\0')) flag('binary-content')
    if (file.endsWith('.json')) {
      try { JSON.parse(text.replace(/^\uFEFF/,'')) } catch { flag('invalid-json') }
    }
    let added = 0, removed = 0, line = 0
    const inspect = value=>{
      line++
      added++
      if (/^(<{7}|={7}|>{7})( |$)/.test(value)) flag('conflict-marker',line)
      if (file.endsWith('.gd') && /^\s*breakpoint\b/.test(value)) flag('debug-breakpoint',line)
      if (file.endsWith('.gd') && /^\s*(print|print_debug)\s*\(/.test(value)) flag('debug-output',line,'warning')
    }
    if (tracked.has(file)) {
      const diff = gitRun(cwd,['diff','--no-ext-diff','--no-textconv','--unified=0','HEAD','--',file])
      let hunk = false
      for (const row of diff.split(/\r?\n/)) {
        const header = /^@@ -[\d,]+ \+(\d+)/.exec(row)
        if (header) { line = Number(header[1])-1; hunk = true }
        else if (hunk && row.startsWith('+')) inspect(row.slice(1))
        else if (hunk && row.startsWith('-')) removed++
        else if (hunk && row.startsWith(' ')) line++
      }
      if (!hunk) flag('no-reviewable-diff')
    } else if (text) text.replace(/\n$/,'').split(/\r?\n/).forEach(inspect)
    changes.push({file,added,removed,blocked})
  }
  return {changes,findings,passed:!changes.some(change=>change.blocked)}
}
