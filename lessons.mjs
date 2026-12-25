import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check } from './plan.mjs'
import { sanitize } from './sanitize.mjs'

// What went wrong in earlier jobs of a project, in one line each: local/lessons.json. Planners and
// workers get the newest few, so the list stays short on purpose. The text comes from models and is
// passed on as data only.
export const maxLessons = 8        // given to a model
const maxKept = 30                 // kept per project
const maxLength = 180
const file = local => join(local, 'lessons.json')

function readAll(local) {
  const path = file(local)
  if (!lstatSync(path, {throwIfNoEntry:false})) return {}
  const data = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  check(data && typeof data === 'object' && !Array.isArray(data) && Object.values(data).every(list => Array.isArray(list) &&
    list.every(item => item && typeof item.text === 'string')), 'Invalid local/lessons.json')
  return data
}

function writeAll(local, data) {
  writeFileSync(file(local) + '.tmp', JSON.stringify(data, null, 2) + '\n')
  renameSync(file(local) + '.tmp', file(local))
}

const listOf = (data, project) => Object.hasOwn(data, project) ? data[project] : []

export function lessonsFor(local, project) {
  try { return listOf(readAll(local), project).slice(0, maxLessons).map(item => sanitize(item.text, [], maxLength)).filter(Boolean) }
  catch { return [] }   // an unreadable list must not stop a job; the lessons command reports it
}

// Newest first. The same lesson again moves to the front instead of filling the list.
export function addLesson(local, project, text, hide = []) {
  const clean = sanitize(text, hide, maxLength)
  if (clean.length < 12) return false
  try {
    const data = readAll(local), key = value => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const list = listOf(data, project)
    const same = list.find(item => key(item.text) === key(clean))
    const entry = {date:new Date().toISOString().slice(0, 10), text:clean, times:(same?.times ?? 0) + 1}
    writeAll(local, {...data, [project]:[entry, ...list.filter(item => item !== same)].slice(0, maxKept)})
    return true
  } catch { return false }
}

// `lessons` lists them; `lessons NUMBER --execute` forgets one.
export function lessonsCommand({local, project, arg, execute}) {
  const data = readAll(local), list = listOf(data, project)
  const report = {action:'lessons', dryRun:!execute, project, used:maxLessons}
  if (arg === undefined) {
    check(!execute, 'Name the number of the lesson to forget')
    return {...report, lessons:list.map((item, index) => ({number:index + 1, ...item}))}
  }
  const index = /^[1-9]\d?$/.test(arg) ? Number(arg) - 1 : -1
  check(list[index], 'No lesson has this number')
  if (execute) writeAll(local, {...data, [project]:list.filter((_, n) => n !== index)})
  return {...report, forget:list[index].text}
}
