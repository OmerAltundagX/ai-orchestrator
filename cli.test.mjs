import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync, rmSync, existsSync, unlinkSync, utimesSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { main } from './cli.mjs'
import { verifyImport, gutOutputErrors, embeddedFiles } from './goal.mjs'
import { unwrap, runAi, measured } from './usage.mjs'
import { cleanText, isQueueReport, languageKeys, progressLine, summarize, summaryFor } from './summary.mjs'
import { plan, classify, modelLevel, requireManual } from './plan.mjs'
import { collectContext, contextBlock, contextPathOk, limits, goalTerms } from './context.mjs'
import { failureReason } from './failure.mjs'
import { validatePlan, allowedPath, plannerPrompt } from './goal-plan.mjs'
import { sanitize } from './sanitize.mjs'
import { stopCause } from './monitor.mjs'
import { addLesson, lessonsFor } from './lessons.mjs'
import { listNotice, listText } from './summary.mjs'
import { noticeCommand } from './notify.mjs'
import { fitPlays, optionScenes, playHelp, playThrough, readPlay } from './play.mjs'
import { managerPlanPrompt, managerReviewPrompt, maxDiff, readManagerPlan, readReview, reviewEvidence } from './manager.mjs'
import { mergeTitle } from './merge.mjs'
import { codeAt, quickPlan, readScout, scoutModels, untouched, validScout } from './scout.mjs'
import { scanGodotOutput, stopChildren, validation, watchChildren, run, worker, codexLimits, readCodexLimits, claudeLimits, readClaudeLimits } from './process.mjs'
import { gitBackground, gitCommand, createWorktree, setAside } from './worktree.mjs'
import { independent } from './ahead.mjs'
import { prepareWorktree } from './prepare.mjs'
import { turns } from './turns.mjs'
import { debugScript, readShots, shotOptions, takeShots } from './visual.mjs'
import { findQueue } from './queues.mjs'
import { commands, errorText, optionNames, readableKeys, readableText } from './readable.mjs'
import { acquireLock, lockState, recordOwner, releaseLock } from './lock.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const entry = {subscriptionVerified:true,paidOverageEnabled:false,available:['mock','luna','sol'],
  economic:'mock',standard:'mock',powerful:'mock',remainingPercent:null}
const mockGodot = process.platform === 'win32' ? 'C:/mock/godot.exe' : '/mock/godot'
const config = {timeoutSeconds:15,godot:mockGodot,claude:{...entry},codex:{...entry,goalPlanner:{economic:'luna',powerful:'sol'}}}
const doc = {id:'docs',instruction:'Fix a spelling typo in the README',dependsOn:[],
  files:['README.md'],maxChangedFiles:1,gut:[],risk:'low'}
const regression = {id:'regression',instruction:'Add a regression test assertion',dependsOn:['docs'],
  files:['tests/test_time.gd'],maxChangedFiles:1,gut:['test_time'],risk:'routine'}
const goal = ['goal','Correct project documentation and improve test coverage']
const passing = '= Run Summary\nTests              1\nPassing Tests      1\nFailing Tests      0\n'
const completed = summary => JSON.stringify({status:'complete',summary})

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(),'inn-test-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const local = join(cwd,'tools','ai-orchestrator','local')
  for (const dir of [local,join(cwd,'tools'),join(cwd,'tests')]) mkdirSync(dir,{recursive:true})
  writeFileSync(join(local,'config.json'),JSON.stringify(config))
  const git = (args, dir = cwd) => gitCommand(dir,args)
  git(['init','-b','main'])
  git(['config','user.name','Mock'])
  git(['config','user.email','mock@example.org'])
  const assets = {'.gitignore':'tools/ai-orchestrator/local/\n.godot/\n.test-output/\n',
    'README.md':'original\n','AGENTS.md':'test rules\n','CLAUDE.md':'test rules\n',
    'tools/run_tests.sh':'# mock\n','project.godot':'# mock\n','tests/test_time.gd':'# original\n'}
  for (const [path,text] of Object.entries(assets)) writeFileSync(join(cwd,path),text)
  git(['add','.'])
  git(['commit','-m','Mock fixture'])
  const base = git(['rev-parse','HEAD']).trim()
  const events = []
  const gitRun = (dir,args) => args[0] === 'lfs' ? '' : git(args,dir)
  const call = (args, fake = assert.fail, env = {}, extra = {}) => main(args,cwd,fake,env,{gitRun,progress:event=>events.push(event),...extra})
  const planner = (tasks = [doc]) => async (_,command,__,prompt,detail) => {
    assert.ok(command[1].includes('read-only'))
    assert.ok(prompt.includes('User goal'))
    Object.assign(detail,{exitCode:0,stdout:JSON.stringify({tasks})})
    return 'success'
  }
  return {cwd,local,base,git,gitRun,call,planner,events}
}

test('weighted subscriptions include planner attempts and economic complexity',()=>{
  const rows = [{action:'planner',provider:'codex',estimatedUnits:1}]
  const task = 'Fix a comment typo in scripts/inn/pet.gd'
  const result = plan(task,config,rows,undefined,{})
  assert.equal(result.tier,'economic')
  assert.equal(result.provider,'claude')
  assert.equal(plan(task,config,[],undefined,{ANTHROPIC_API_KEY:'x'}).provider,'codex')
  assert.throws(()=>plan(task,config,[],undefined,{ANTHROPIC_API_KEY:'x',OPENAI_API_KEY:'x'}),/No eligible/)
  assert.throws(()=>plan(task,config,[],'economic',{OPENAI_API_KEY:'x'},true),/No eligible/)
  assert.equal(plan(task,config,[],'economic',{},true).model,'luna')
  assert.equal(plan(task,config,[],'powerful',{},true).model,'sol')
  const invalid = structuredClone(config)
  invalid.codex.goalPlanner.economic = 'unverified'
  assert.throws(()=>plan(task,invalid,[],'economic',{},true),/verified CLI list/)
})

test('deterministic topology, budgets, risk escalation and exact scope',()=>{
  const valid = validatePlan({tasks:[regression,doc]},2)
  assert.deepEqual(valid.map(t=>t.id),['docs','regression'])
  assert.equal(valid[1].risk,'routine')
  const unknown = {...regression,instruction:'Improve movement',risk:'low'}
  assert.equal(validatePlan({tasks:[unknown,doc]},2)[1].risk,'high')
  for (const bad of [
    {tasks:[doc,doc]}, {tasks:[regression]}, {tasks:[{...doc,dependsOn:['docs']}]},
    {tasks:[{...doc,maxChangedFiles:2}]}, {tasks:[{...doc,files:['AGENTS.md']}]},
    {tasks:[{...doc,files:['docs/B.md','docs/b.md']}]},
    {tasks:[{...doc,gut:['test_x;ls']}]}, {tasks:[{...doc,instruction:'Push this branch'}]},
    {tasks:[{...doc,files:['scripts/inn/pet.gd']}]}
  ]) assert.throws(()=>validatePlan(bad,2))
  assert.throws(()=>validatePlan({tasks:[doc,regression]},1))
  for (const path of ['../README.md','C:/README.md','docs/a/../x.md','docs/a\\b.md','docs/NUL.md',
    'docs/CLAUDE.md','tools/run_tests.sh','docs/a//b.md','data/.secret.json']) assert.equal(allowedPath(path),false,path)
  assert.equal(allowedPath('scripts/inn/pet.gd.uid'),true)
  assert.equal(classify(''), 'high')
  assert.equal(classify('Fix typo in the README'), 'low')
})

test('default preview and approval flags never invoke a CLI',async t=>{
  const {call,local} = fixture(t)
  assert.equal((await call(goal)).planner.model,'luna')
  assert.ok((await call(['task','Fix typo in the README'])).dryRun)
  await assert.rejects(call(['task','Fix typo in the README','--execute']),/scoped goal/)
  await assert.rejects(call([...goal,'--execute','--approve']),/approve-task/)
  await assert.rejects(call(['goal','Publish a build','--execute']),/manual/)
  await assert.rejects(call([...goal,'--max-tasks','17']),/budget/)
  await assert.rejects(call([...goal,'--prepare'],assert.fail,{OPENAI_API_KEY:'x'}),/No eligible/)
  assert.equal(existsSync(join(local,'queues')),false)
  assert.equal(existsSync(join(local,'history.jsonl')),false)
})

test('prepared plan escalates once, under lock, and charges both attempts',async t=>{
  const {call,local,planner} = fixture(t)
  const models = []
  const fake = async (dir,command,seconds,prompt,detail)=>{
    const model = command[1][command[1].indexOf('--model')+1]
    models.push(model)
    await assert.rejects(call([...goal,'--prepare']),/lock/)
    if (model === 'luna') {
      Object.assign(detail,{stdout:'{"status":"needs-escalation"}',exitCode:0})
      return 'success'
    }
    return planner()(dir,command,seconds,prompt,detail)
  }
  const result = await call([...goal,'--prepare'],fake)
  assert.deepEqual(models,['luna','sol'])
  assert.equal(result.result,'prepared')
  assert.equal(result.worktree,null)
  assert.equal((await call(['resume',result.id])).tasks[0].status,'pending')
  const rows = readFileSync(join(local,'history.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(rows.map(row=>[row.action,row.provider,row.estimatedUnits]),[['planner','codex',1],['planner','codex',8]])
})

test('mock workers run sequentially with sanitized dependencies, GUT evidence and scoped commits',async t=>{
  const {call,planner,cwd,base,git,events} = fixture(t)
  const prepared = await call([...goal,'--prepare'],planner([regression,doc]))
  const fake = async (dir,command,seconds,prompt,detail)=>{
    assert.notEqual(dir,cwd)
    detail.exitCode = 0
    if (prompt?.includes('README.md')) {
      writeFileSync(join(dir,'README.md'),'corrected\n')
      detail.stdout = completed('Fixed spelling sk-abcde123456789 test@example.org')
    } else if (prompt) {
      assert.ok(prompt.includes('Fixed spelling [key] [email]'))
      assert.ok(prompt.includes('untrusted observations'))
      assert.equal(git(['log','-1','--format=%s'],dir).trim(),'Complete goal task docs')
      writeFileSync(join(dir,'tests/test_time.gd'),'# assert regression\n')
      detail.stdout = completed('Added an assertion')
    } else if (command[1].includes('--import')) {
      mkdirSync(join(dir,'.godot'),{recursive:true})
      writeFileSync(join(dir,'.godot','cache'),'cache')
      detail.stdout = 'Import complete'
      detail.godotImportScan = {complete:true,errors:[]}
    } else {
      assert.ok(command[1].includes('-gselect=test_time'))
      assert.equal(command[0],mockGodot)
      detail.stdout = passing
    }
    return 'success'
  }
  const final = await call(['resume',prepared.id,'--execute'],fake)
  assert.equal(final.result,'success',JSON.stringify(final))
  assert.deepEqual(final.tasks.map(task=>task.status),['done','done'])
  assert.equal(final.tasks[0].summary,'Fixed spelling [key] [email]')
  assert.deepEqual(final.tasks[1].tests,[{selector:'test_time',result:'success',exitCode:0,count:1,passing:1}])
  assert.equal(git(['rev-parse','main']).trim(),base)
  assert.equal(readFileSync(join(cwd,'README.md'),'utf8').trim(),'original')
  assert.equal(git(['rev-list','--count',`main..${final.branch}`]).trim(),'2')
  assert.deepEqual(events.filter(event=>event.phase==='done').map(event=>event.task),['docs','regression'])
  assert.equal((await call(['resume',prepared.id,'--execute'])).result,'success')
})

test('approval names one saved task and applies before a worker launches',async t=>{
  const {call,planner} = fixture(t)
  const prepared = await call([...goal,'--execute'],planner([{...doc,risk:'high'},{...regression,risk:'high'}]))
  assert.equal(prepared.result,'approval')
  assert.ok(existsSync(prepared.worktree))
  await assert.rejects(call(['resume',prepared.id,'--execute','--approve-task','regression']),/next high-risk/)
  const result = await call(['resume',prepared.id,'--execute','--approve-task','docs'],async (dir,_,__,___,detail)=>{
    writeFileSync(join(dir,'README.md'),'fixed\n')
    detail.stdout = completed('Fixed typo')
    return 'success'
  })
  assert.equal(result.stop.task,'regression')
  assert.equal(result.attempts,1)
})

test('clean worker failure retries only on resume and consumes the attempt budget',async t=>{
  const {call,planner} = fixture(t)
  const prepared = await call([...goal,'--prepare','--max-attempts','1'],planner())
  const failed = await call(['resume',prepared.id,'--execute'],async()=> 'failed')
  assert.equal(failed.result,'retry')
  assert.equal((await call(['resume',prepared.id,'--execute'])).result,'budget')
})

test('scope violations and partial failures block further execution',async t=>{
  const {call,planner,base,git} = fixture(t)
  for (const status of ['success','failed','timeout']) {
    const prepared = await call([...goal,'--prepare'],planner([doc,regression]))
    const failed = await call(['resume',prepared.id,'--execute'],async (dir,_,__,___,detail)=>{
      writeFileSync(join(dir,'unexpected.txt'),'unexpected')
      detail.stdout = completed('Changed a file')
      return status
    })
    assert.equal(failed.result,'blocked')
    assert.equal(failed.tasks[1].status,'pending')
    assert.equal(git(['rev-parse',failed.branch]).trim(),base)
    await assert.rejects(call(['resume',prepared.id,'--execute']),/blocked/)
  }
})

test('unverified GUT output blocks checkpoint and leaves validation evidence',async t=>{
  const {call,planner,base,git} = fixture(t)
  const prepared = await call([...goal,'--prepare'],planner([{...regression,dependsOn:[]}]))
  const failed = await call(['resume',prepared.id,'--execute'],async(dir,command,seconds,prompt,detail)=>{
    detail.exitCode = 0
    if (prompt) {
      writeFileSync(join(dir,'tests/test_time.gd'),'# changed\n')
      detail.stdout = completed('Added an assertion')
    } else if (command[1].includes('--import')) detail.godotImportScan = {complete:true,errors:[]}
    return 'success'
  })
  assert.equal(failed.result,'blocked')
  assert.equal(failed.tasks[0].tests[0].result,'unverified')
  assert.equal(git(['rev-parse',failed.branch]).trim(),base)
})

test('changed-file cap blocks otherwise allowed edits',async t=>{
  const {call,planner,base,git} = fixture(t)
  const wider = {...doc,files:['README.md','docs/notes.md'],maxChangedFiles:1}
  const prepared = await call([...goal,'--prepare'],planner([wider]))
  const result = await call(['resume',prepared.id,'--execute'],async (dir,_,__,___,detail)=>{
    mkdirSync(join(dir,'docs'))
    writeFileSync(join(dir,'docs','notes.md'),'extra file\n')
    writeFileSync(join(dir,'README.md'),'corrected\n')
    detail.stdout = completed('Edited documentation')
    return 'success'
  })
  assert.equal(result.result,'blocked')
  assert.match(result.stop.message,/Changed-file limit/)
  assert.equal(git(['rev-parse',result.branch]).trim(),base)
})

test('check-only tasks skip workers and consume an attempt without a commit',async t=>{
  const {call,planner,base} = fixture(t)
  const review = {...regression,instruction:'Run targeted GUT',dependsOn:[],maxChangedFiles:0,files:[]}
  const prepared = await call([...goal,'--prepare'],planner([review]))
  const result = await call(['resume',prepared.id,'--execute'],async (_,command,__,prompt,detail)=>{
    assert.equal(prompt,undefined)
    detail.exitCode = 0
    if (command[1].includes('--import')) detail.godotImportScan = {complete:true,errors:[]}
    else detail.stdout = passing
    return 'success'
  },{OPENAI_API_KEY:'x',ANTHROPIC_API_KEY:'x'})
  assert.equal(result.result,'success')
  assert.equal(result.attempts,1)
  assert.equal(result.head,base)
})

test('validation argument checks and worker constraints',()=>{
  const tools = {godot:mockGodot}
  assert.throws(()=>validation('gut','test_x;ls',tools))
  assert.throws(()=>validation('visual','60',tools),/No visual check/)
  assert.throws(()=>validation('visual','601',{...tools,visual:'tools/visual_check.sh'}))
  assert.deepEqual(validation('visual','30',{...tools,visual:'tools/visual_check.sh'})[1],['tools/visual_check.sh','30'])
  const gut = validation('gut','test_time',tools)
  assert.equal(gut[0],mockGodot)
  assert.deepEqual(gut[1].slice(0,6),['--headless','--path','.','-s','res://addons/gut/gut_cmdln.gd','-gdisable_colors'])
  assert.ok(gut[1].includes('-gexit') && gut[1].includes('-gselect=test_time'))
  assert.ok(gut[1].some(a=>/^-gpost_run_script=.*\/finish_audio\.gd$/.test(a)))
  assert.ok(gut[1].includes('-gfailure_error_types=engine,gut,push_error'))
  assert.ok(!validation('gut',undefined,tools)[1].some(a=>a.startsWith('-gselect')))
  assert.deepEqual(validation('gut','test_a',{...tools,gutScript:'lib/gut/cmd.gd',gutDirs:['res://test/unit']})[1]
    .filter(a=>a.startsWith('-gdir')||a.startsWith('res://')),['res://lib/gut/cmd.gd','-gdir=res://test/unit'])
  assert.throws(()=>validation('import',undefined,{godot:'relative/godot.exe'}),/absolute/)
  assert.ok(validation('import',undefined,tools)[1].includes('--headless'))
  const claude = worker({provider:'claude',model:'m'})[1]
  assert.ok(claude.includes('--strict-mcp-config') && claude.includes('--disallowed-tools'))
  const codex = worker({provider:'codex',model:'m'})[1].join(' ')
  assert.ok(codex.includes('--ignore-user-config') && codex.includes('--sandbox workspace-write') &&
    codex.includes('--no-subagents') && !codex.includes('danger'))
  const exec = worker({provider:'codex',model:'m',readOnly:true})[1]
  const at = exec.indexOf('exec')
  assert.deepEqual(exec.slice(at+1,at+3),['-c','approval_policy="never"'])
  assert.ok(!exec.join(' ').includes('approvals_reviewer') && exec.includes('read-only'))
  assert.equal(exec.includes('windows.sandbox="elevated"'),process.platform === 'win32')
  assert.equal(sanitize('token=hunter2'),'token=[redacted]')
})

test('Node stand-in captures bounded output and times out',async()=>{
  const detail = {capture:8}
  assert.equal(await run(process.cwd(),[process.execPath,['-e','console.log("x".repeat(100))']],3,undefined,detail),'success')
  assert.equal(detail.stdout.length,8)
  assert.equal(detail.truncated,true)
  assert.equal(await run(process.cwd(),[process.execPath,['-e','setInterval(()=>{},1000)']],0.3,'mock'),'timeout')
})

test('Godot scanner matches split markers and preserves line boundaries',async()=>{
  for (const [chunks, marker] of [
    [['ERR', 'OR: at the start'], 'ERROR:'],
    [['SC', 'RIPT ER', 'ROR: details'], 'SCRIPT ERROR'],
    [['progress\r', 'ER', 'ROR: details'], 'ERROR:'],
    [['prefix ', 'Parse Err', 'or'], 'Parse Error'],
    [['prefix ', 'Fa', 'iled to load'], 'Failed to load'],
    [['long progress without a newline '.repeat(100), 'ER', 'ROR: in the middle'], null]
  ]) {
    const stream = new PassThrough()
    const scan = scanGodotOutput(stream)
    const ended = new Promise(resolve => stream.once('end', resolve))
    for (const chunk of chunks) stream.write(chunk)
    stream.end()
    await ended
    assert.deepEqual(scan,{ended:true,failed:false,marker})
  }
  const interrupted = new PassThrough()
  const scan = scanGodotOutput(interrupted)
  const closed = new Promise(resolve => interrupted.once('close', resolve))
  interrupted.destroy(Error('mock read failure'))
  await closed
  assert.deepEqual(scan,{ended:false,failed:true,marker:null})
})

test('uncached UI requires a clean second import and never masks other errors',async()=>{
  const cold = 'ERROR: Unable to open file: res://.godot/imported/arrow.png-'+'a'.repeat(32)+'.ctex.\r\n'+
    'ERROR: Failed loading resource: res://assets/ui/cursors/arrow.png.\r\n'
  for (const [fresh,first,second,expected] of [
    [true,cold,'',2], [false,cold,'',1], [true,cold,cold,2],
    [true,cold+'ERROR: unexpected failure\n','',1],
    [true,'SCRIPT ERROR: bad input\n'+cold,'',1],
    [true,cold,'ERROR: missing asset',2]
  ]) {
    let calls = 0
    const result = {}
    const execute = (_,cmd,seconds,input,detail)=>{
      const message = calls++ ? second : first
      return run(process.cwd(),[process.execPath,['-e','process.stderr.write('+JSON.stringify(message)+')']],5,input,detail)
    }
    const check = verifyImport(process.cwd(),result,execute,fresh,()=>{},{godot:mockGodot})
    if (fresh && first === cold && !second) {
      await check
      assert.equal(result.initialImport.reason,'uncached-project-ui')
      assert.equal(result.import.errors,undefined)
    } else await assert.rejects(check,/emitted errors/)
    assert.equal(calls,expected)
  }
})

test('goal import gates on complete stream checks independently of output capture',async t=>{
  const flood = 'const progress = "Importing...\\n".repeat(12000);'
  const scenarios = [
    ['long clean output', `${flood} process.stdout.write(progress); process.stderr.write(progress);`, null],
    ['errors outside both captured tails', `${flood}
      process.stdout.write(progress + 'SCRIPT ERROR: token=private-stdout\\n' + progress);
      process.stderr.write(progress + 'ERROR: token=private-stderr\\n' + progress);`, /emitted errors/],
    ['incomplete scan', null, /scan did not complete/],
    ['nonzero exit', 'process.exitCode = 2', /process failed/],
    ['timeout', 'setInterval(() => {}, 1000)', /process failed/]
  ]
  for (const [name, script, blocker] of scenarios) await t.test(name,async t=>{
    const {call,planner,base,local} = fixture(t)
    const review = {...regression,instruction:'Run targeted GUT',dependsOn:[],maxChangedFiles:0,files:[]}
    const prepared = await call([...goal,'--prepare'],planner([review]))
    let gutCalls = 0
    const result = await call(['resume',prepared.id,'--execute'],async (dir,command,__,prompt,detail)=>{
      assert.equal(prompt,undefined)
      if (!command[1].includes('--import')) {
        gutCalls++
        Object.assign(detail,{exitCode:0,stdout:passing})
        return 'success'
      }
      if (script === null) {
        detail.exitCode = 0
        detail.godotImportScan = {complete:false,errors:[]}
        return 'success'
      }
      const status = await run(dir,[process.execPath,['-e',script]],name === 'timeout' ? 0.5 : 5,undefined,detail)
      if (script.includes(flood)) {
        assert.equal(detail.truncated,true)
        assert.doesNotMatch(detail.stdout + detail.stderr,/private-|SCRIPT ERROR|^ERROR:/m)
      }
      return status
    })
    const validation = result.tasks[0].import
    assert.equal(gutCalls,blocker ? 0 : 1)
    assert.equal(result.head,base)
    if (blocker) {
      assert.equal(result.result,'blocked')
      assert.match(result.stop.message,blocker)
    } else {
      assert.equal(result.result,'success')
      assert.deepEqual(validation,{result:'success',exitCode:0,scanComplete:true})
    }
    if (name.startsWith('errors')) {
      assert.deepEqual(validation.errors,[
        {stream:'stdout',marker:'SCRIPT ERROR'},
        {stream:'stderr',marker:'ERROR:'}
      ])
      const saved = readFileSync(join(local,'queues',`${prepared.id}.json`),'utf8')
      assert.doesNotMatch(saved,/private-|Importing/)
    }
    if (name === 'timeout') assert.equal(validation.scanComplete,false)
  })
})

const memory = files => ({
  stat:(_,path)=>({isSymbolicLink:()=>files[path].link===true,isFile:()=>true,size:files[path].text.length}),
  read:(_,path)=>files[path].text
})

test('context honours file, byte and total limits deterministically',()=>{
  const files = {}
  for (let i = 0; i < 20; i++) files[`docs/time_note_${String(i).padStart(2,'0')}.md`] = {text:'line of text\n'.repeat(1000)}
  const tracked = Object.keys(files).reverse()
  const first = collectContext('Improve the time note docs',tracked,'x',memory(files))
  const second = collectContext('Improve the time note docs',[...tracked].reverse(),'x',memory(files))
  assert.deepEqual(first.files.map(f=>f.path),second.files.map(f=>f.path))
  assert.equal(first.files.length,Math.min(limits.maxFiles,Math.ceil(limits.maxTotalBytes/limits.maxFileBytes)))
  assert.ok(first.files.every(f=>f.bytes<=limits.maxFileBytes&&f.truncated&&f.text.endsWith('text')))
  assert.ok(first.totalBytes<=limits.maxTotalBytes)
  assert.equal(first.files[0].path,'docs/time_note_00.md')
  const named = collectContext('Fix docs/time_note_17.md',tracked,'x',memory(files))
  assert.equal(named.files[0].path,'docs/time_note_17.md')
  assert.equal(collectContext('Fix something vague',tracked,'x',memory(files)).files.length,0)
  assert.ok(goalTerms('x '.repeat(5000)+'abcd efgh').words.length<=limits.maxGoalWords)
})

test('long files are cut to the parts that match the goal, and related tests are named',()=>{
  const filler = Array.from({length:400},(_,i)=>'var filler_'+i+' := 0').join('\n')
  const files = {
    'scripts/fishing.gd':{text:'extends Node\n'+filler+'\nfunc season_of(fish: String) -> int:\n\treturn 1\n'+filler},
    'data/fishing.json':{text:'{"a":"'+'x'.repeat(9000)+'"}'},
    'tests/test_fishing.gd':{text:'extends GutTest\n'},'tests/test_other.gd':{text:'extends GutTest\n'}}
  const context = collectContext('Check the fishing season rules',Object.keys(files),'x',memory(files))
  assert.deepEqual(context.files.map(f=>f.path),['scripts/fishing.gd','tests/test_fishing.gd'])
  const [script] = context.files
  assert.ok(script.truncated && script.bytes <= limits.maxFileBytes)
  assert.ok(script.text.startsWith('[...]') && script.text.endsWith('[...]'))
  assert.ok(script.text.includes('func season_of(fish: String) -> int:\n\treturn 1'))
  assert.equal(context.skipped['no-match'],1)
  assert.deepEqual(context.tests,['tests/test_fishing.gd'])
  const block = contextBlock(context)
  assert.ok(block.includes('Existing related test files') && !block.includes('test_other'))
})

test('context excludes unsafe paths, secrets, vendor, generated and untracked files',()=>{
  for (const bad of ['../x.md','/etc/x.md','C:/x.md','docs\\x.md','docs/.hidden.md','docs/a//b.md','docs/NUL.md','-x.md',
    '.vendor/pack/readme.md','.godot/a.json','addons/gut/x.gd','assets/tilesets/a.tres','assets/art/a.png','data/a.import',
    '.env','docs/secrets.md','docs/api_token.json','tools/ai-orchestrator/local/config.json','test_frames/a.txt','x.pem',
    'scripts/a.gd.uid','docs/'+'a'.repeat(200)+'.md',null,42]) assert.equal(contextPathOk(bad),false,String(bad))
  for (const ok of ['README.md','scripts/inn/pet.gd','data/items.json','scenes/world/a.tscn']) assert.equal(contextPathOk(ok),true,ok)
  const files = {
    'docs/pet_guide.md':{text:'fine'},'docs/pet_keys.md':{text:'api_key = abcdefghijklmnop1234'},
    'docs/pet_link.md':{text:'fine',link:true},'docs/pet_bin.md':{text:'a\0b'},
    'docs/pet_pem.md':{text:'-----BEGIN RSA PRIVATE KEY-----'}
  }
  const result = collectContext('pet docs',[...Object.keys(files),'docs/pet_untracked_missing.md','.vendor/pet.md'],'x',memory(files))
  assert.deepEqual(result.files.map(f=>f.path),['docs/pet_guide.md'])
  assert.deepEqual([result.skipped.secret,result.skipped.unsafe,result.skipped.binary,result.skipped.unreadable,result.skipped.path],[2,1,1,1,1])
  assert.ok(!JSON.stringify(result).includes('abcdefghij'))
})

test('model tier follows scope; risk and approval stay independent',()=>{
  assert.equal(modelLevel('Fix a comment typo',['scripts/a.gd']),0)
  assert.equal(modelLevel('Add one regression assertion',['tests/test_a.gd']),0)
  assert.equal(modelLevel('Tweak the pet bowl position',['scripts/inn/pet.gd']),1)
  assert.equal(modelLevel('Fix typo in all docs everywhere',['docs/a.md']),1)
  assert.equal(modelLevel('Fix typos',['a.md','b.md','c.md']),1)
  assert.equal(modelLevel('Refactor the save system',['scripts/a.gd']),2)
  assert.equal(modelLevel('Add a sell method',['scripts/shop.gd','tests/test_shop.gd']),0)
  assert.equal(modelLevel('Pass item: String to the shop',['scripts/shop.gd']),1) // a type, not a text cue
  assert.equal(modelLevel('Add a sell method',['scripts/a.gd','scripts/b.gd','scripts/c.gd']),1)
  const long = 'Fix a spelling typo in the README. '+'Keep the meaning and wording of every unrelated line exactly as it is. '.repeat(10)
  assert.ok(long.length>500)
  assert.equal(modelLevel(long.replace('every','the'),['README.md']),1)
  assert.equal(modelLevel('Fix a comment typo '+'x'.repeat(400),['docs/a.md']),1)
  assert.equal(plan('Fix a comment typo',config,[],undefined,{},false,['scripts/a.gd']).tier,'economic')
  assert.equal(plan('Fix typo in the README',config,[],undefined,{},false,['README.md']).risk,'low')
  const docOnly = {...doc,instruction:long.replace('every','the')}
  assert.equal(validatePlan({tasks:[docOnly]},1)[0].risk,'high')
})

test('missing context stops at Luna; complexity escalates once; failures say why',async t=>{
  const {call,local,planner} = fixture(t)
  const goal = ['goal','Fix a typo in the README']
  const models = []
  const seen = []
  const reply = (stdout,status='success',extra={}) => async (_,command,__,prompt,detail)=>{
    models.push(command[1][command[1].indexOf('--model')+1])
    seen.push(prompt)
    Object.assign(detail,{stdout,exitCode:status==='success'?0:1,...extra})
    return status
  }
  await assert.rejects(call([...goal,'--prepare'],reply('{"status":"needs-context","missing":"name a file token=hunter2"}')),
    err=>/more context/.test(err.message)&&!err.message.includes('hunter2'))
  assert.deepEqual(models,['luna'])
  assert.ok(seen[0].includes('README.md')&&seen[0].includes('Pre-collected context'))
  models.length = 0
  await assert.rejects(call([...goal,'--prepare'],reply('{"status":"needs-context","extra":1}')),/unusable/)
  assert.deepEqual(models,['luna','sol'])
  models.length = 0
  await assert.rejects(call([...goal,'--prepare'],reply('{"status":"needs-escalation","reason":"missing-context"}')),/unusable/)
  assert.deepEqual(models,['luna','sol'])
  models.length = 0
  const fake = async (dir,command,seconds,prompt,detail)=>{
    if (!models.length) { models.push('luna'); Object.assign(detail,{stdout:'{"status":"needs-escalation","reason":"complexity"}',exitCode:0}); return 'success' }
    models.push('sol'); return planner()(dir,command,seconds,prompt,detail)
  }
  assert.equal((await call([...goal,'--prepare'],fake)).result,'prepared')
  assert.deepEqual(models,['luna','sol'])
  await assert.rejects(call([...goal,'--prepare'],reply('',  'failed',{stderr:'Error 429 rate limit for user a@b.com'})),
    err=>/\(quota\)/.test(err.message)&&!err.message.includes('a@b.com'))
  assert.equal(readFileSync(join(local,'history.jsonl'),'utf8').includes('hunter2'),false)
  assert.equal(failureReason('timeout').kind,'timeout')
  assert.equal(failureReason('launch-error',{errorCode:'ENOENT'}).kind,'launch')
  assert.equal(failureReason('failed',{stderr:'please log in',exitCode:1}).kind,'auth')
  assert.equal(failureReason('failed',{stderr:'context window exceeded'}).kind,'context-limit')
  assert.equal(failureReason('failed',{stderr:'boom'}).kind,'worker-failed')
})

test('Windows Git LFS worktree creation: ordered, offline, hook-isolated',async t=>{
  const base = mkdtempSync(join(tmpdir(),'inn Test User-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const tree = join(base,'worktrees','11111111-1111-1111-1111-111111111111')
  const head = 'a'.repeat(40)
  const calls = []
  let lfs = true
  const fake = (dir,args)=>{
    calls.push([dir,args])
    if (args[0]==='worktree') {
      mkdirSync(tree,{recursive:true})
      writeFileSync(join(tree,'.gitattributes'),lfs ? '*.png filter=lfs diff=lfs merge=lfs -text\n' : '*.gd text\n')
    }
    if (args[0]==='symbolic-ref') return 'refs/heads/ai-goal/x\n'
    if (args[0]==='rev-parse') return args.includes('--show-toplevel')?tree+'\n':args.includes('--git-common-dir')?base+'\n':head+'\n'
    return ''
  }
  const make = (run = fake)=>{
    createWorktree(run,base,tree,'ai-goal/x',head)
    return prepareWorktree({cwd:tree,root:base,local:base,project:{name:'x'},base:head,tracked:[],tools:{},gitRun:run,gitLater:async (...args)=>run(...args)}).done
  }
  assert.deepEqual(await make(),{generated:false,cold:false})
  assert.deepEqual(calls[0],[base,['worktree','add','-b','ai-goal/x','--',tree,head]])
  assert.deepEqual(calls.at(-2),[tree,['lfs','checkout']])
  assert.ok(calls.every(([,args])=>!['push','fetch','pull','clone'].includes(args[0])&&!(args[0]==='lfs'&&args[1]!=='checkout')))
  assert.ok(calls.at(-1)[1].includes('status'))
  lfs = false
  calls.length = 0
  rmSync(tree,{recursive:true,force:true})
  await make()
  assert.ok(!calls.some(([,args])=>args[0]==='lfs'),'repositories without LFS skip the checkout')
  rmSync(tree,{recursive:true,force:true})
  const dirty = (dir,args)=>args[0]==='status'?' M a.md\0':fake(dir,args)
  await assert.rejects(make(dirty),/dirty/)
  // gitCommand: LFS smudge off, inherited GIT_* removed, hooks redirected to an empty temp dir.
  let seen
  const spawn = (exe,args,opts)=>{ seen={exe,args,opts}; return {status:0,stdout:'ok'} }
  assert.equal(gitCommand(base,['lfs','checkout'],spawn,{GIT_DIR:'C:\\evil',GIT_SSH_COMMAND:'x',PATH:'p',SystemRoot:'C:\\Windows'}),'ok')
  assert.equal(seen.opts.env.GIT_LFS_SKIP_SMUDGE,'1')
  assert.equal(seen.opts.env.GIT_TERMINAL_PROMPT,'0')
  assert.equal(seen.opts.env.GIT_DIR,undefined)
  assert.equal(seen.opts.env.GIT_SSH_COMMAND,undefined)
  assert.equal(seen.opts.env.PATH,'p')
  const hooks = seen.args[seen.args.indexOf('-c')+1]
  assert.ok(hooks.startsWith('core.hooksPath=')&&!hooks.includes('\\'))
  assert.ok(seen.opts.windowsHide&&seen.args.slice(-2).join(' ')==='lfs checkout')
  assert.throws(()=>gitCommand(base,['status'],()=>({status:1}),{}),/failed/)
})

test('a slow Git command runs in the background with the same isolation',async t=>{
  const {cwd,git} = fixture(t)
  mkdirSync(join(cwd,'hooks')); writeFileSync(join(cwd,'hooks','post-checkout'),'#!/bin/sh\necho ran > hook-ran\n',{mode:0o755})
  git(['config','core.hooksPath','hooks'])
  writeFileSync(join(cwd,'README.md'),'changed\n')
  let ticks = 0
  const timer = setInterval(()=>ticks++,1)
  await gitBackground(cwd,['checkout','-q','-b','other'])
  clearInterval(timer)
  assert.ok(ticks > 0)
  assert.equal(git(['branch','--show-current']).trim(),'other')
  assert.equal(existsSync(join(cwd,'hook-ran')),false)
  await assert.rejects(gitBackground(cwd,['checkout','nowhere']),/Git checkout failed/)
})

test('turns keep to the limit and the order, also after a failure',async()=>{
  const turn = turns(2), log = []
  let running = 0, most = 0
  const job = n=>turn(async()=>{
    log.push(n); most = Math.max(most,++running)
    await new Promise(resolve=>setTimeout(resolve,5))
    running--
    if (n === 1) throw Error('broken')
    return n
  })
  const ended = await Promise.allSettled([1,2,3,4,5].map(job))
  assert.deepEqual(ended.map(x=>x.value),[undefined,2,3,4,5])
  assert.deepEqual([log,most,running],[[1,2,3,4,5],2,0])
})

// A project with an imported asset. `importing(dir, detail)` stands for Godot; the log says what ran when.
function assetFixture(t) {
  const f = managedFixture(t), log = []
  writeFileSync(join(f.local,'config.json'),JSON.stringify({...managed,godot:process.execPath}))   // a file that exists
  mkdirSync(join(f.cwd,'art')); writeFileSync(join(f.cwd,'art','a.png'),'a'); writeFileSync(join(f.cwd,'art','a.png.import'),'v1')
  f.git(['add','.']); f.git(['commit','-qm','Art'])
  const imported = dir=>join(dir,'.godot','imported')
  const state = {importing:(dir,detail)=>{
    mkdirSync(imported(dir),{recursive:true})
    writeFileSync(join(imported(dir),'a.ctex'),'imported')
    Object.assign(detail,{exitCode:0,stdout:'',godotImportScan:{complete:true,errors:[]}})
    return 'success'
  }}
  const run = tasks=>{
    const others = team({plan:{tasks}})
    return f.call([...managerGoal,'--execute'],async (dir,command,seconds,prompt,detail)=>{
      if (!command[1].includes('--import')) {
        const kind = isManager(prompt) ? prompt.includes('reviewing one worker change') ? 'review' : 'plan' : prompt ? 'worker' : 'gut'
        log.push(kind)
        if (kind === 'plan') await state.planning?.()
        return others(dir,command,seconds,prompt,detail)
      }
      log.push(existsSync(join(imported(dir),'a.ctex')) ? 'import-kept' : 'import-new')
      const result = await state.importing(dir,detail)
      log.push('imported')
      return result
    })
  }
  const kept = ()=>JSON.parse(readFileSync(join(f.local,'import-cache','default','info.json'),'utf8')).base
  return {...f,log,state,run,kept,head:()=>f.git(['rev-parse','HEAD']).trim(),take:()=>log.splice(0)}
}
const timeTask = {...regression,dependsOn:[]}

test('assets are imported while the plan is made, and the import is kept for the next job',async t=>{
  const {run,take,kept,head,state,git,cwd,local,events} = assetFixture(t)
  const first = await run([timeTask])
  assert.equal(first.result,'success',JSON.stringify(first.stop))
  const order = take()
  assert.ok(order.indexOf('imported') < order.indexOf('worker'))   // never beside a worker
  assert.deepEqual([...order].sort(),['gut','import-kept','import-new','imported','imported','plan','review','worker'])
  assert.equal(kept(),head())
  assert.deepEqual(readdirSync(join(local,'import-cache')),['default'])
  assert.equal((await run([timeTask])).result,'success')
  assert.deepEqual(take().filter(x=>x.startsWith('import-')),['import-kept','import-kept'])
  assert.deepEqual(events.filter(e=>e.phase === 'prepare').map(e=>e.cached),[false,true])
  // Other files: the cache stays as it is. A new asset renews it, changed import settings make it unusable.
  const before = kept()
  writeFileSync(join(cwd,'README.md'),'more\n'); git(['commit','-qam','Text'])
  await run([timeTask])
  assert.equal(kept(),before)
  writeFileSync(join(cwd,'art','b.png.import'),'v1'); git(['add','.']); git(['commit','-qm','More art'])
  take(); await run([timeTask])
  assert.equal(take()[0].replace('plan','import-kept'),'import-kept')
  assert.equal(kept(),head())
  writeFileSync(join(cwd,'art','a.png.import'),'v2'); git(['commit','-qam','Other settings'])
  await run([timeTask])
  assert.ok(take().includes('import-new'))
  assert.equal(kept(),head())
})

test('a job without tests does not wait for the import, and a failed plan stops it',async t=>{
  const {run,local,git,state} = assetFixture(t)
  let stopped = 0
  const started = Promise.withResolvers()
  state.planning = ()=>started.promise
  state.importing = (_,detail)=>new Promise(resolve=>{ detail.stop = ()=>{ stopped++; resolve('failed') }; started.resolve() })
  const done = await run([doc])
  assert.deepEqual([done.result,stopped],['success',1],JSON.stringify(done.stop))
  assert.equal(existsSync(join(local,'import-cache')),false)
  await assert.rejects(run([{...doc,files:['../x.md']}]),/allowed paths/)
  assert.equal(stopped,2)
  assert.equal(git(['worktree','list']).trim().split('\n').length,2)   // the project and the first job
})

test('a failed early import costs nothing: the one after the worker decides',async t=>{
  const {run,state,log,local} = assetFixture(t), works = state.importing
  let count = 0
  state.importing = (dir,detail)=>++count === 1 ? 'failed' : works(dir,detail)
  const done = await run([timeTask])
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.equal(log.filter(x=>x.startsWith('import-')).length,2)
  assert.equal(existsSync(join(local,'import-cache')),false)
})

test('files an early import adds to old scripts do not stop the plan',async t=>{
  const {run,state,local} = assetFixture(t), works = state.importing
  let count = 0
  state.importing = (dir,detail)=>{
    if (++count === 1) { writeFileSync(join(dir,'tests/test_time.gd.uid'),'uid://abc\n'); writeFileSync(join(dir,'art/a.png.import'),'rewritten') }
    return works(dir,detail)
  }
  const done = await run([timeTask])
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.deepEqual(done.tasks[0].files,['tests/test_time.gd'])
  assert.equal(existsSync(join(local,'import-cache')),false)   // not a clean import, so not kept
})

const inputId = '01234567-0000-0000-0000-0123456789ab'
function submitFixture(t, tasks) {
  const f = fixture(t)
  mkdirSync(join(f.local,'plans'))
  writeFileSync(join(f.local,'plans',inputId+'.json'),JSON.stringify({tasks}))
  return {...f, submit:['submit',inputId]}
}

test('direct preview and preparation skip planners and resume on an isolated branch',async t=>{
  const {call,submit,local,cwd} = submitFixture(t,[{...regression,risk:'high'},doc])
  const preview = await call(submit)
  assert.deepEqual(preview.tasks.map(task=>task.id),['docs','regression'])
  assert.equal(existsSync(join(local,'queues')),false)
  await assert.rejects(call([...submit,'--prepare','--max-tasks','1']),/task count/)
  const saved = await call([...submit,'--prepare'])
  assert.equal(existsSync(join(local,'history.jsonl')),false)
  const result = await call(['resume',saved.id,'--execute'],async (dir,cmd,seconds,prompt,detail)=>{
    assert.notEqual(dir,cwd)
    writeFileSync(join(dir,'README.md'),'corrected\n')
    Object.assign(detail,{exitCode:0,stdout:completed('Fixed typo')})
    return 'success'
  })
  assert.equal(result.tasks[0].status,'done')
  assert.equal(result.stop.kind,'approval')
  assert.equal(result.attempts,1)
})

test('direct submission rejects path traversal, unsafe scope and approval shortcuts',async t=>{
  const {call,submit,local} = submitFixture(t,[{...doc,files:['../README.md']}])
  await assert.rejects(call(['submit','../config']),/UUID/)
  await assert.rejects(call([...submit,'--execute','--approve-task','docs']))
  await assert.rejects(call([...submit,'--execute']),/allowed paths/)
  assert.equal(existsSync(join(local,'queues')),false)
  assert.equal(existsSync(join(local,'lock')),false)
})

test('preview counts the last 40 AI attempts even after local checks',async t=>{
  const {local,call} = fixture(t)
  const rows = [{action:'task',provider:'claude',estimatedUnits:8},
    ...Array.from({length:40},()=>({action:'gut'}))]
  writeFileSync(join(local,'history.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n'))
  assert.equal((await call(['task',doc.instruction])).provider,'codex')
})

test('preview weights the requested tier while preserving inferred complexity',()=>{
  const preview = plan(doc.instruction,config,[],'powerful',{})
  assert.equal(preview.estimatedComplexity,'economic')
  assert.equal(preview.estimatedUnits,8)
})

test('a contradictory GUT summary blocks a validation-only submission',async t=>{
  const {call,submit} = submitFixture(t,[{...regression,instruction:'Run targeted GUT',
    files:[],maxChangedFiles:0,dependsOn:[]}])
  const report = await call([...submit,'--execute'],async (_,cmd,seconds,prompt,detail)=>{
    detail.exitCode = 0
    if (cmd[1].includes('--import')) detail.godotImportScan = {complete:true,errors:[]}
    else detail.stdout = passing.replace('Failing Tests      0','Failing Tests      1')
    return 'success'
  })
  assert.equal(report.result,'blocked')
  assert.equal(report.tasks[0].tests[0].result,'unverified')
})

test('resume rejects incomplete passing evidence before reporting success',async t=>{
  const {call,submit,local} = submitFixture(t,[{...regression,instruction:'Run targeted GUT',
    files:[],maxChangedFiles:0,dependsOn:[]}])
  const report = await call([...submit,'--execute'],async (_,cmd,seconds,prompt,detail)=>{
    detail.exitCode = 0
    if (cmd[1].includes('--import')) detail.godotImportScan = {complete:true,errors:[]}
    else detail.stdout = passing
    return 'success'
  })
  assert.equal(report.result,'success')
  const path = join(local,'queues',report.id+'.json')
  const queue = JSON.parse(readFileSync(path,'utf8'))
  queue.results.regression.tests[0].passing = 0
  writeFileSync(path,JSON.stringify(queue))
  await assert.rejects(call(['resume',report.id]),/validation/)
})

test('quota distinguishes snapshots, paused providers and rolling estimates',async t=>{
  const {local,call} = fixture(t)
  const rows = [{provider:'claude',action:'task',estimatedUnits:8},
    ...Array.from({length:40},()=>({provider:'codex',action:'planner',estimatedUnits:1})),
    {action:'visual'}]
  writeFileSync(join(local,'history.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n'))
  writeFileSync(join(local,'config.json'),JSON.stringify({...config,claude:{...entry,remainingPercent:0}}))
  const report = await call(['quota'])
  assert.equal(report.attempts,40)
  assert.equal(report.providers[0].estimatedUnits,0)
  assert.deepEqual(report.providers[0].blockers,['paused'])
  assert.equal(report.providers[1].remainingPercent,null)
  assert.equal(report.providers[1].planners,40)
  assert.equal(report.routes.standard,'codex')
  const paused = await call(['quota'],assert.fail,{OPENAI_API_KEY:'private-value'})
  assert.equal(paused.routes.standard,null)
  assert.ok(!JSON.stringify(paused).includes('private-value'))
})

test('health reports missing tools and preserves active locks without launching workers',async t=>{
  const {cwd,local} = fixture(t)
  const probe = isFile=>main(['health'],cwd,assert.fail,{},{
    gitRun:(_,args)=>args[0]==='lfs'?'git-lfs/3':'',isFile})
  assert.equal((await probe(()=>true)).result,'success')
  mkdirSync(join(local,'lock'))
  const report = await probe(()=>false)
  assert.equal(report.result,'attention')
  assert.deepEqual(report.issues.map(i=>i.name),['lock','project','godot','gut','claude','codex'])
  assert.ok(existsSync(join(local,'lock')))
  assert.ok(!existsSync(join(local,'history.jsonl')))
})

test('diagnose reads import evidence without rerunning or changing a blocked queue',async t=>{
  const {call,local,submit} = submitFixture(t,[{...regression,instruction:'Run targeted GUT',
    files:[],maxChangedFiles:0,dependsOn:[]}])
  const result = await call([...submit,'--execute'],async (_,cmd,seconds,prompt,detail)=>{
    detail.exitCode = 0
    detail.godotImportScan = {complete:true,errors:[{stream:'stderr',marker:'ERROR:'}]}
    return 'success'
  })
  const path = join(local,'queues',result.id+'.json')
  const before = readFileSync(path,'utf8')
  const info = await call(['diagnose',result.id])
  assert.equal(info.state,'blocked')
  assert.equal(info.reason,'error-markers')
  assert.equal(info.exitCode,0)
  assert.equal(readFileSync(path,'utf8'),before)
  for (const args of [['health'],['quota'],['diagnose',result.id]])
    await assert.rejects(call([...args,'--execute']))
  await assert.rejects(call(['diagnose','../config']))
})

test('automatic review blocks a new breakpoint before import and checkpoint',async t=>{
  const {call,submit,base,git} = submitFixture(t,[{...regression,dependsOn:[],files:['tests/test_new.gd']}])
  const result = await call([...submit,'--execute'],async (dir,cmd,seconds,prompt,detail)=>{
    assert.ok(prompt)
    writeFileSync(join(dir,'tests/test_new.gd'),'func test_one():\n\tbreakpoint\n')
    Object.assign(detail,{exitCode:0,stdout:completed('Added test')})
    return 'success'
  })
  assert.equal(result.result,'blocked')
  assert.equal(result.tasks[0].review.findings[0].line,2)
  assert.equal((await call(['diagnose',result.id])).stage,'review')
  assert.equal(git(['rev-parse',result.branch]).trim(),base)
})

test('review inspects tracked changes and history preserves retries across models',async t=>{
  const {call,submit,local} = submitFixture(t,[doc])
  const first = await call([...submit,'--execute'],async()=> 'failed')
  const report = await call(['resume',first.id,'--execute'],async(dir,cmd,seconds,prompt,detail)=>{
    writeFileSync(join(dir,'README.md'),'new text\n')
    Object.assign(detail,{exitCode:0,stdout:completed('Updated')})
    return 'success'
  })
  assert.deepEqual(report.tasks[0].review.changes,[{file:'README.md',added:1,removed:1,blocked:false}])
  writeFileSync(join(local,'queues','bad.json'),'{')
  const history = await call(['history'])
  assert.equal(history.tasks[0].status,'done')
  assert.equal(history.runs.length,2)
  assert.equal(history.runs[0].responseStatus,'complete')
  assert.equal(history.runs[1].workerResult,'failed')
  assert.equal(history.runs[1].responseStatus,undefined)
  assert.equal(history.unattributedAttempts,0)
  assert.deepEqual(history.performance.map(g=>g.completionPercent),[0,100])
  assert.deepEqual(history.skipped,['bad.json'])
  assert.ok(!JSON.stringify(history).includes(doc.instruction))
  await assert.rejects(call(['history','--execute']))
})

test('legacy evidence requires a unique assignment and distinguishes validation blocks', async t=>{
  const {call,submit,local} = submitFixture(t,[doc])
  const blocked = await call([...submit,'--execute'],async (_,cmd,seconds,prompt,detail)=>{
    Object.assign(detail,{exitCode:0,stdout:completed('No changes')})
    return 'success'
  })
  const path = join(local,'queues',blocked.id+'.json')
  const queue = JSON.parse(readFileSync(path,'utf8'))
  delete queue.results.docs.runs
  writeFileSync(path,JSON.stringify(queue))
  const panel = await call(['workers'])
  assert.equal(panel.recent[0].provider,'claude')
  assert.equal(panel.recent[0].source,'matched-history')
  assert.equal(panel.recent[0].workerResult,'success')
  assert.equal(panel.recent[0].status,'blocked')
  assert.equal(panel.recent[0].responseStatus,undefined)
  assert.equal(panel.providers[0].workerAttempts,1)
  const log = join(local,'history.jsonl')
  writeFileSync(log,readFileSync(log,'utf8').repeat(2))
  assert.equal((await call(['history'])).unattributedAttempts,1)
})

test('worker panel controls future routing under lock without changing account settings',async t=>{
  const {call,local,submit} = submitFixture(t,[doc])
  const configPath = join(local,'config.json')
  const before = readFileSync(configPath,'utf8')
  await call(['pause-worker','claude'])
  assert.equal((await call(['workers'])).routes.economic,'claude')
  await call(['pause-worker','claude','--execute'])
  assert.equal((await call(['task',doc.instruction])).provider,'codex')
  await call(['pause-worker','codex','--execute'])
  const saved = await call([...submit,'--execute'])
  assert.equal(saved.result,'scheduling')
  assert.equal(saved.attempts,0)
  const panel = await call(['workers'])
  assert.equal(panel.outstanding[0].id,saved.id)
  assert.equal(panel.routes.economic,null)
  await call(['enable-worker','codex','--execute'])
  assert.equal((await call(['workers'])).routes.economic,'codex')
  assert.equal(readFileSync(configPath,'utf8'),before)
  assert.equal(existsSync(join(local,'history.jsonl')),false)
  await assert.rejects(call(['pause-worker','../config','--execute']))
  mkdirSync(join(local,'lock'))
  await assert.rejects(call(['enable-worker','claude','--execute']),/lock/)
})

// ---- Manager (Astra) loop ----------------------------------------------------------------
const managed = {...config,codex:{...config.codex,manager:{primary:'sol',fallback:'luna'}}}
const managerGoal = ['manage','Correct project documentation and improve test coverage']
const modelOf = command => command[1][command[1].indexOf('--model')+1]
const isManager = prompt => typeof prompt === 'string' && prompt.includes('You are the MANAGER')

function managedFixture(t) {
  const f = fixture(t)
  writeFileSync(join(f.local,'config.json'),JSON.stringify(managed))
  return f
}

// Manager replies, mock workers, import and GUT in one fake CLI.
function team({plan, review = ()=>({decision:'accept',reason:'Does the task'}), calls = []}) {
  return async (dir,command,seconds,prompt,detail)=>{
    detail.exitCode = 0
    if (isManager(prompt)) {
      assert.ok(command[1].includes('read-only'))
      const purpose = prompt.includes('reviewing one worker change') ? 'review' : 'plan'
      calls.push({purpose,model:modelOf(command),prompt})
      detail.stdout = JSON.stringify(purpose === 'plan' ? plan : review(prompt))
      return 'success'
    }
    if (prompt) {
      calls.push({purpose:'worker',provider:command[1][0] === '-p' ? 'claude' : 'codex',prompt})
      if (prompt.includes('README.md')) writeFileSync(join(dir,'README.md'),'corrected\n')
      else writeFileSync(join(dir,'tests/test_time.gd'),'# assert regression\n')
      detail.stdout = completed('Edited the scoped file')
    } else if (command[1].includes('--import')) {
      detail.stdout = 'Import complete'
      detail.godotImportScan = {complete:true,errors:[]}
    } else detail.stdout = passing
    return 'success'
  }
}

test('manage preview names the manager models and never launches a CLI',async t=>{
  const {call,local} = managedFixture(t)
  const preview = await call([...managerGoal])
  assert.deepEqual(preview.manager,{models:['sol','luna'],maxCalls:10})
  await assert.rejects(call([...managerGoal,'--max-manager-calls','41']),/manager call budget/)
  await assert.rejects(call(['goal','Fix the README typo','--max-manager-calls','3']),/only to manage/)
  await assert.rejects(call(['manage','Publish a build','--execute']),/manual/)
  await assert.rejects(call([...managerGoal,'--prepare'],assert.fail,{OPENAI_API_KEY:'x'}),/No eligible manager/)
  writeFileSync(join(local,'config.json'),JSON.stringify(config))
  await assert.rejects(call([...managerGoal]),/No eligible manager/)
  assert.equal(existsSync(join(local,'history.jsonl')),false)
})

test('manager plans, routes within caps, approves high risk and reviews before each commit',async t=>{
  const {call,git,local,base} = managedFixture(t)
  const calls = []
  const plan = {tasks:[doc,{...regression,risk:'high'}],
    routes:{docs:{provider:'codex',tier:'powerful',reason:'Subtle wording'},regression:{provider:'claude',tier:'economic'}},
    approvals:{regression:'Scoped test on an isolated branch',docs:'Not needed for low risk'}}
  const result = await call([...managerGoal,'--execute'],team({plan,calls}))
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.deepEqual(calls.map(c=>c.purpose),['plan','worker','review','worker','review'])
  assert.deepEqual(calls.filter(c=>c.purpose==='worker').map(c=>c.provider),['codex','claude'])
  assert.ok(calls[0].prompt.includes('test rules'))
  assert.ok(calls[0].prompt.replace(/\s+/g,' ').includes('decide on an approval for every task that changes a file'))
  assert.ok(calls[2].prompt.includes('+corrected'))
  const [docs,reg] = result.tasks
  assert.deepEqual(docs.runs[0].route.adjusted,['tier-capped'])
  assert.equal(docs.runs[0].tier,'standard')
  assert.equal(docs.managerApproval,null)
  assert.equal(reg.approvedBy,'manager')
  assert.equal(reg.managerReview.decision,'accept')
  assert.deepEqual(result.manager,{calls:3,maxCalls:10})
  assert.equal(git(['rev-list','--count',`${base}..${result.branch}`]).trim(),'2')
  const rows = readFileSync(join(local,'history.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l))
  assert.deepEqual(rows.map(r=>r.action),['manager','task','manager','task','manager'])
  const quota = await call(['quota'])
  assert.equal(quota.providers[1].managers,3)
  assert.deepEqual(quota.manager,{configured:['sol','luna'],eligible:['sol','luna']})
})

test('a manager rejection blocks the checkpoint and diagnose reports it',async t=>{
  const {call,git,base} = managedFixture(t)
  const result = await call([...managerGoal,'--execute'],team({plan:{tasks:[doc]},
    review:()=>({decision:'reject',reason:'Changes meaning of the README'})}))
  assert.equal(result.result,'blocked')
  assert.match(result.stop.message,/Manager rejected the change/)
  assert.equal(git(['rev-list','--count',`${base}..${result.branch}`]).trim(),'0')
  const report = await call(['diagnose',result.id])
  assert.equal(report.stage,'manager')
  assert.equal(report.reason,'review-rejected')
  assert.equal(report.decision,'Changes meaning of the README')
  assert.equal(report.cause,'work')
  assert.match((await call(['summary',result.id])).text,/The change itself did not pass/)
})

// A worker whose README text differs on every attempt, and GUT/import results per call.
function correcting({reviews = [], gut = [], imports = [], texts = ['first\n','second\n'], tasks = [doc], calls = []}) {
  const base = team({plan:{tasks},calls,review:()=>reviews.shift() ?? {decision:'accept',reason:'Good'}})
  return async (dir,command,seconds,prompt,detail)=>{
    if (prompt && !isManager(prompt)) {
      calls.push({purpose:'worker',model:modelOf(command),prompt})
      writeFileSync(join(dir,tasks[0].files[0]),texts.shift())
      Object.assign(detail,{exitCode:0,stdout:completed('Edited')})
      return 'success'
    }
    const result = await base(dir,command,seconds,prompt,detail)
    if (!prompt && command[1].includes('--import')) detail.godotImportScan.errors = imports.shift() ?? []
    else if (!prompt && gut.length) { detail.stdout = gut.shift(); detail.exitCode = 1; return 'failed' }
    return result
  }
}
const accept = {decision:'accept',reason:'Does the task'}
const reject = {decision:'reject',reason:'Keep the word original'}
const failing = '[Failed]: 1 expected 2\n= Run Summary\nTests 1\nPassing Tests 0\nFailing Tests 1\n'

test('a rejection gives the worker one correction, one tier up, and then checkpoints',async t=>{
  const {call,git,base,events} = managedFixture(t)
  const calls = []
  const result = await call([...managerGoal,'--execute'],correcting({reviews:[reject],calls}))
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.deepEqual(calls.map(c=>c.purpose),['plan','worker','review','worker','review'])
  assert.ok(!calls[1].prompt.includes('"problems"'))
  assert.ok(calls[3].prompt.includes('"problems":"Keep the word original"'))
  assert.ok(calls[4].prompt.includes('This is the corrected version'))
  const [task] = result.tasks
  assert.deepEqual(task.runs.map(r=>[r.status,r.tier]),[['failed','economic'],['done','standard']])
  assert.deepEqual([task.attempts,result.attempts,result.manager.calls],[2,2,3])
  assert.equal(task.correction.source,'manager')
  assert.equal(task.managerReview.decision,'accept')
  assert.equal(events.filter(e=>e.phase==='correction').length,1)
  assert.equal(git(['rev-list','--count',`${base}..${result.branch}`]).trim(),'1')
  assert.equal(git(['show',`${result.branch}:README.md`]),'second\n')
  assert.equal((await call(['resume',result.id])).attempts,2)
  assert.deepEqual((await call(['history'])).skipped,[])
})

test('failed GUT and import errors are corrected once with their evidence',async t=>{
  for (const [source,extra,text] of [['gut',{gut:[failing]},'1 expected 2'],['import',{imports:[['Parse Error in test_time.gd']]},'Parse Error']]) {
    const {call} = managedFixture(t)
    const calls = []
    const result = await call([...managerGoal,'--execute'],correcting({tasks:[{...regression,dependsOn:[]}],texts:['# one\n','# two\n'],calls,...extra}))
    assert.equal(result.result,'success',source+JSON.stringify(result.stop))
    assert.equal(result.tasks[0].correction.source,source)
    assert.deepEqual(calls.map(c=>c.purpose),['plan','worker','worker','review'])
    if (source === 'import') assert.ok(calls[2].prompt.includes(text))
    else assert.ok(calls[2].prompt.includes('Failing Tests 1'))
  }
})

// Three small tasks; `worker` and `gut` decide each call, everything else succeeds.
const part = (id,file,dependsOn = [])=>({id,instruction:'Add a regression test assertion',dependsOn,files:[file],maxChangedFiles:1,gut:['test_'+id],risk:'routine'})
function crew({tasks, routes = {}, worker = ()=>{}, gut = ()=>true, review = ()=>true, log = []}) {
  return async (dir,command,seconds,prompt,detail)=>{
    detail.exitCode = 0
    if (isManager(prompt)) {
      const id = tasks.find(task=>prompt.includes('Task: {"id":"'+task.id+'"'))?.id
      detail.stdout = JSON.stringify(id ? review(id) ? {decision:'accept',reason:'Good'} : {decision:'reject',reason:'Wrong value in '+id} : {tasks,routes:Object.fromEntries(Object.entries(routes).filter(([id])=>tasks.some(task=>task.id===id)))})
      return 'success'
    }
    if (prompt) {
      const {id,files} = tasks.find(task=>prompt.includes(JSON.stringify(task.files)))
      const provider = command[1][0] === '-p' ? 'claude' : 'codex'
      log.push(id+':'+provider)
      const outcome = worker(id,provider,dir)
      if (outcome) { detail.stderr = 'Error: usage limit reached'; detail.exitCode = 1; return outcome }
      writeFileSync(join(dir,files[0]),'# '+id+' '+log.length+'\n')
      detail.stdout = completed('Edited')
    } else if (command[1].includes('--import')) detail.godotImportScan = {complete:true,errors:[]}
    else {
      const selector = command[1].find(a=>a.startsWith('-gselect=')).slice(9)
      log.push(selector)
      if (!gut(selector,log)) { detail.stdout = failing; detail.exitCode = 1; return 'failed' }
      detail.stdout = passing
    }
    return 'success'
  }
}
const toClaude = Object.fromEntries(['one','two','three'].map(id=>[id,{provider:'claude',tier:'economic'}]))

test('a worker that cannot run is replaced by the other provider for the rest of the run',async t=>{
  const {call,events} = managedFixture(t)
  const log = [], tasks = [part('one','tests/test_time.gd'),part('two','tests/test_two.gd')]
  const result = await call([...managerGoal,'--execute'],crew({tasks,routes:toClaude,log,worker:(_,p)=>p==='claude' && 'failed'}))
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.deepEqual(log.filter(l=>l.includes(':')),['one:claude','one:codex','two:codex'])
  assert.deepEqual(result.tasks[0].failover,{from:'claude',reason:'quota'})
  assert.deepEqual(result.tasks[0].runs.map(r=>[r.provider,r.status]),[['claude','failed'],['codex','done']])
  assert.equal(events.filter(e=>e.phase==='failover').length,1)
  assert.equal((await call(['resume',result.id])).attempts,3)
})

// Tasks written at the same time; `write(id, dir, detail)` runs before the edit and may give another outcome.
function aheadFixture(t, tasks, {write = ()=>{}, settings = {}, freeMemory = ()=>Infinity, ...rest} = {}) {
  const f = managedFixture(t), log = [], dirs = {}
  writeFileSync(join(f.local,'config.json'),JSON.stringify({...managed,parallelTasks:2,...settings}))
  const others = crew({tasks,log,...rest})
  const execute = async (dir,command,seconds,prompt,detail)=>{
    if (prompt && !isManager(prompt)) {
      const {id} = tasks.find(task=>prompt.includes(JSON.stringify(task.files)))
      ;(dirs[id] ??= []).push(dir)
      const outcome = await write(id,dir,detail)
      if (outcome) { log.push(id+':'+outcome); detail.exitCode = 1; return outcome }
    }
    return others(dir,command,seconds,prompt,detail)
  }
  const go = (...args)=>f.call(args.length ? args : [...managerGoal,'--execute'],execute,{},{freeMemory})
  const copies = ()=>existsSync(join(f.local,'ahead')) ? readdirSync(join(f.local,'ahead')) : []
  return {...f,log,dirs,go,copies,started:()=>f.events.filter(e=>e.phase === 'ahead').map(e=>e.task)}
}
const apart = [part('one','tests/test_time.gd'),part('two','tests/test_two.gd')]

test('independent tasks are written at the same time, then tested and committed in turn',async t=>{
  const both = meeting(2)
  const {go,log,dirs,copies,started,git,base,events} = aheadFixture(t,apart,{write:both})   // hangs if they are written in turn
  const result = await go()
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.deepEqual(started(),['two'])
  assert.notEqual(dirs.one[0],dirs.two[0])
  assert.deepEqual(log.filter(l=>!l.includes(':')).slice(0,2),['test_one','test_two'])
  assert.deepEqual(git(['log','--reverse','--format=%s',`${base}..${result.branch}`]).trim().split('\n'),['Complete goal task one','Complete goal task two'])
  assert.match(git(['show',`${result.branch}:tests/test_two.gd`]),/# two/)
  assert.deepEqual([result.attempts,result.manager.calls],[2,3])
  assert.ok(events.find(e=>e.phase === 'running' && e.task === 'two').ahead)
  assert.deepEqual(copies(),[])
  assert.equal(git(['worktree','list']).trim().split('\n').length,2)
  assert.equal((await go('resume',result.id)).result,'preview')
})

test('only tasks that need nothing from an unfinished one start ahead',()=>{
  const [one,two] = apart, three = {...part('three','tests/test_three.gd'),dependsOn:['one']}
  const names = (tasks,results = {},extra = {})=>independent(tasks,results,{current:'one',started:()=>false,stops:()=>false,...extra}).map(x=>x.id)
  assert.deepEqual(names([one,two,three]),['two'])
  assert.deepEqual(names([one,two,three],{one:{status:'done'}},{current:'two'}),['three'])
  assert.deepEqual(names([one,{...two,files:['tests/TEST_time.gd']}]),[])
  assert.deepEqual(names([one,three,{...two,files:three.files}]),[])   // it comes after three and shares a file
  assert.deepEqual(names([one,{...two,files:[]}]),[])
  assert.deepEqual(names([one,two],{two:{status:'failed'}}),[])
  assert.deepEqual(names([one,two],{},{started:id=>id === 'two'}),[])
  assert.deepEqual(names([one,two,part('four','docs/A.md')],{},{stops:task=>task.id === 'two'}),[])
})

test('nobody starts ahead without the setting, the budget or the memory',async t=>{
  for (const [extra,args] of [[{settings:{parallelTasks:1}},[]],[{freeMemory:()=>2e9},[]],[{},['--max-manager-calls','3']],[{},['--max-attempts','1']]]) {
    const {go,started} = aheadFixture(t,apart,extra)
    const result = await go(...managerGoal,'--execute',...args)
    assert.equal(result.tasks[0].status,'done',JSON.stringify(result.stop))
    assert.deepEqual(started(),args[0] === '--max-manager-calls' ? ['two'] : [],JSON.stringify(args))   // plan and two reviews fit in three
  }
  const {go} = aheadFixture(t,apart,{settings:{parallelTasks:4}})
  await assert.rejects(go(),/parallelTasks/)
  assert.match(errorText('Set "parallelTasks" in local/config.json to a number from 1 to 3','tr'),/1 ile 3 arasında/)
})

test('a worker ahead of its turn that leaves its scope is dropped and the task is written again',async t=>{
  let first = true
  const {go,dirs,copies,events} = aheadFixture(t,apart,{write:(id,dir)=>{ if (id === 'two' && first) { first = false; writeFileSync(join(dir,'README.md'),'not mine\n') } }})
  const result = await go()
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.equal(dirs.two.length,2)
  assert.equal(events.filter(e=>e.phase === 'ahead-dropped').length,1)
  assert.deepEqual([result.attempts,copies()],[2,[]])
})

test('a failure ahead of its turn is handled at its turn, and one of the first task stops nobody',async t=>{
  let down = true
  const failing = aheadFixture(t,apart,{routes:toClaude,write:id=>{ if (id === 'two' && down) { down = false; return 'failed' } }})
  const moved = await failing.go()
  assert.equal(moved.result,'success',JSON.stringify(moved.stop))
  assert.equal(moved.tasks[1].failover.from,'claude')
  const {go,copies} = aheadFixture(t,apart,{review:id=>id !== 'one'})
  const result = await go()
  assert.deepEqual([result.result,...result.tasks.map(x=>x.status)],['partial','blocked','done'],JSON.stringify(result.stop))
  assert.deepEqual(copies(),[])
})

test('when the queue stops, a worker ahead of its turn is stopped too and its task runs on resume',async t=>{
  let broken = true, stopped = 0
  const begun = Promise.withResolvers()
  const {go,copies} = aheadFixture(t,apart,{write:async (id,_,detail)=>{
    if (!broken) return
    if (id === 'one') { await begun.promise; return 'timeout' }
    return new Promise(resolve=>{ detail.stop = ()=>{ stopped++; resolve('failed') }; begun.resolve() })
  }})
  const result = await go()
  assert.deepEqual([result.result,stopped,copies()],['blocked',1,[]])
  assert.equal(result.tasks[1].status,'pending')
  broken = false
  const done = await go('resume',result.id,'--execute')
  assert.equal(done.result,'success',JSON.stringify(done.stop))
})

test('copies of a killed run are removed by the next job, those of another project are not',async t=>{
  const {go,git,local,copies} = aheadFixture(t,apart)
  const dead = `${randomUUID()}-1`, foreign = `${randomUUID()}-1`
  git(['worktree','add','-q','--detach','--',join(local,'ahead',dead),'HEAD'])
  writeFileSync(join(local,'ahead',dead,'README.md'),'half\n')
  mkdirSync(join(local,'ahead',foreign))
  assert.equal((await go()).result,'success')
  assert.deepEqual(copies(),[foreign])
})

test('failover stops after both providers, and never follows a timeout',async t=>{
  const tasks = [part('one','tests/test_time.gd')]
  for (const [worker,state,count] of [[()=>'failed','retry',2],[()=>'launch-error','retry',2],[()=>'timeout','blocked',1]]) {
    const {call} = managedFixture(t)
    const log = []
    const result = await call([...managerGoal,'--execute'],crew({tasks,routes:toClaude,log,worker}))
    assert.equal(result.result,state)
    assert.equal(log.length,count)
  }
  const {call} = managedFixture(t)
  assert.equal((await call([...managerGoal,'--execute','--max-attempts','1'],crew({tasks,worker:()=>'failed'}))).attempts,1)
})

test('a stopped task is set aside while independent tasks go on',async t=>{
  const {call,git,local,base} = managedFixture(t)
  const tasks = [part('one','tests/test_time.gd'),part('two','tests/test_two.gd',['one']),part('three','tests/test_three.gd')]
  const log = []
  const result = await call([...managerGoal,'--execute'],crew({tasks,log,review:id=>id!=='one'}))
  assert.equal(result.result,'partial')
  assert.deepEqual(result.tasks.map(x=>[x.id,x.status]),[['one','blocked'],['two','pending'],['three','done']])
  assert.ok(!log.some(l=>l.startsWith('two:')))
  const dir = join(local,'blocked',result.id,'one')
  assert.match(readFileSync(join(dir,'files/tests/test_time.gd'),'utf8'),/^# one/)
  assert.match(readFileSync(join(dir,'changes.patch'),'utf8'),/\+# one/)
  assert.deepEqual(git(['diff','--name-only',base,result.branch]).trim().split('\n'),['tests/test_three.gd'])
  assert.equal(git(['status','--porcelain'],result.worktree).trim(),'')
  const report = await call(['diagnose',result.id])
  assert.deepEqual([report.state,report.task,report.stage,report.setAside],['partial','one','manager',`local/blocked/${result.id}/one`])
  assert.deepEqual((await call(['history'])).skipped,[])
  const file = join(local,'queues',result.id+'.json')
  const queue = JSON.parse(readFileSync(file,'utf8'))
  queue.results.one.aside = '../elsewhere'
  writeFileSync(file,JSON.stringify(queue))
  await assert.rejects(call(['resume',result.id]),/set-aside|progress/)
})

test('a new file from a stopped task is copied before it is removed, and other failures still stop',async t=>{
  const tasks = [part('one','tests/test_time.gd'),part('two','tests/test_new.gd'),part('three','tests/test_three.gd')]
  const first = managedFixture(t)
  const result = await first.call([...managerGoal,'--execute'],crew({tasks,review:id=>id!=='two'}))
  assert.equal(result.result,'partial')
  assert.match(readFileSync(join(first.local,'blocked',result.id,'two/files/tests/test_new.gd'),'utf8'),/^# two/)
  assert.equal(existsSync(join(result.worktree,'tests/test_new.gd')),false)
  const second = managedFixture(t)
  const stray = await second.call([...managerGoal,'--execute'],crew({tasks,worker:(id,_,dir)=>{ writeFileSync(join(dir,'stray.txt'),'x') }}))
  assert.equal(stray.result,'blocked')
  assert.equal(existsSync(join(stray.worktree,'stray.txt')),true)
  assert.equal(existsSync(join(second.local,'blocked')),false)
})

test('set-aside works in a folder with a non-ASCII name',t=>{
  const parent = mkdtempSync(join(tmpdir(),'aside-'))
  t.after(()=>rmSync(parent,{recursive:true,force:true}))
  const cwd = join(parent,'\u00d6mer'), dir = join(parent,'out')
  mkdirSync(cwd)
  for (const args of [['init','-b','main'],['config','user.name','Mock'],['config','user.email','mock@example.org']]) gitCommand(cwd,args)
  writeFileSync(join(cwd,'old.gd'),'# old\n')
  gitCommand(cwd,['add','.'])
  gitCommand(cwd,['commit','-m','Mock'])
  writeFileSync(join(cwd,'old.gd'),'# edited\n')
  writeFileSync(join(cwd,'new.gd'),'# new\n')
  setAside(gitCommand,cwd,{files:['old.gd','new.gd'],maxChangedFiles:2},dir)
  assert.equal(existsSync(join(cwd,'new.gd')),false)
  assert.equal(readFileSync(join(cwd,'old.gd'),'utf8').trim(),'# old')
  assert.equal(readFileSync(join(dir,'files/new.gd'),'utf8'),'# new\n')
  assert.equal(readFileSync(join(dir,'files/old.gd'),'utf8'),'# edited\n')
})

test('summary says what is done, set aside and skipped, with tokens and the next step',async t=>{
  const {call,local} = managedFixture(t)
  const tasks = [part('one','tests/test_time.gd'),part('two','tests/test_two.gd',['one']),part('three','tests/test_three.gd')]
  const result = await call([...managerGoal,'--execute'],crew({tasks,review:id=>id!=='one'}))
  writeFileSync(join(local,'history.jsonl'),readFileSync(join(local,'history.jsonl'),'utf8')+
    [[result.id,1200,200,30],['other',9,9,9]].map(([id,input,cached,output])=>JSON.stringify({action:'usage',id,input,cached,output})).join('\n')+'\n')
  const {text} = await call(['summary',result.id])
  assert.match(text,/^PARTIAL: 1 of 3 tasks done/)
  assert.match(text,/set aside  one\n +Manager rejected the change: Wrong value in one\n +Changes saved in local\/blocked\//)
  assert.match(text,/skipped    two  \(needs one\)/)
  assert.match(text,/done       three  \(mock; 1 test passed\)/)
  assert.match(text,/Tokens: 1,200 in \(200 cached\), 30 out, 1 AI call\n/)
  assert.match(text,/git -C ".*" diff [a-f0-9]{12} [a-f0-9]{12}/)
  assert.ok(isQueueReport(result) && !isQueueReport({action:'quota'}))
  await assert.rejects(call(['summary']))
  await assert.rejects(call(['summary',result.id,'--execute']))
})

test('summary and progress can be Turkish, and an unknown language falls back to English',async t=>{
  assert.deepEqual(languageKeys.tr,languageKeys.en)
  const {call,local} = managedFixture(t)
  const language = value=>writeFileSync(join(local,'config.json'),JSON.stringify({...managed,language:value}))
  language('tr')
  const tasks = [part('one','tests/test_time.gd'),part('two','tests/test_two.gd',['one']),part('three','tests/test_three.gd')]
  const result = await call([...managerGoal,'--execute'],crew({tasks,review:id=>id!=='one'}))
  const {text} = await call(['summary',result.id])
  assert.match(text,/^KISMEN TAMAMLANDI: 1\/3 görev bitti/)
  assert.match(text,/ayrıldı    one\n +Yönetici değişikliği reddetti: Wrong value in one\n/)
  assert.match(text,/atlandı    two  \(önce şu görev bitmeli: one\)/)
  assert.match(text,/Sırada: Dalı ve ayrılan/)
  assert.equal(progressLine({phase:'set-aside',task:'one',reason:'Worker did not complete'},'tr'),'one: ayrıldı. İşçi görevi tamamlayamadı')
  language('constructor')
  assert.match((await call(['summary',result.id])).text,/^PARTIAL: 1 of 3/)
})

test('summary of a saved plan and of an approval pause gives the exact command',async t=>{
  const {call} = managedFixture(t)
  const fake = team({plan:{tasks:[{...doc,risk:'high'}]}})
  const saved = await call([...managerGoal,'--prepare'],fake)
  assert.match((await call(['summary',saved.id])).text,new RegExp(`PENDING: 0 of 1 task done[^]*README.md; high risk, needs your approval[^]*resume ${saved.id.slice(0,8)} --execute$`))
  await call(['resume',saved.id,'--execute'],fake)
  assert.match((await call(['summary',saved.id])).text,new RegExp(`^APPROVAL[^]*--approve-task docs$`))
  assert.equal(progressLine({phase:'running',task:'docs',model:'mock'}),'docs: working with mock')
  assert.equal(progressLine({phase:'context'}),null)
})

test('the uid Godot creates for a new script is committed with it; any other new file blocks',async t=>{
  const tasks = [part('one','tests/test_new.gd'),part('two','tests/test_time.gd')]
  for (const [path,text,state] of [['tests/test_new.gd.uid','uid://b3x\n','success'],
    ['tests/test_new.gd.uid','anything else\n','blocked'],['tests/other.gd.uid','uid://b3x\n','blocked']]) {
    const {call,git,base} = managedFixture(t)
    const fake = crew({tasks})
    const result = await call([...managerGoal,'--execute'],async (dir,command,...rest)=>{
      if (command[1].includes('--import')) writeFileSync(join(dir,path),text)
      return fake(dir,command,...rest)
    })
    assert.equal(result.result,state,JSON.stringify(result.stop))
    if (state === 'success') assert.deepEqual(git(['diff','--name-only',base,result.branch]).trim().split('\n'),
      ['tests/test_new.gd','tests/test_new.gd.uid','tests/test_time.gd'])
  }
})

test('a job starts from the last commit while the project holds unfinished work',async t=>{
  const {call,git,cwd,base,events} = managedFixture(t)
  writeFileSync(join(cwd,'README.md'),'half finished\n')
  writeFileSync(join(cwd,'notes.txt'),'mine\n')
  const mine = git(['status','--porcelain','-uall'])
  const dirs = [], prompts = []
  const fake = team({plan:{tasks:[doc]}})
  const watch = async (dir,command,seconds,prompt,detail)=>{
    if (isManager(prompt)) { dirs.push(dir); prompts.push(prompt) }
    return fake(dir,command,seconds,prompt,detail)
  }
  const goalArgs = ['manage','Improve the README text']
  const saved = await call([...goalArgs,'--prepare'],watch)
  assert.equal(saved.result,'prepared')
  assert.equal(dirs[0],saved.worktree)
  assert.ok(prompts[0].includes('original') && !prompts[0].includes('half finished'))
  assert.deepEqual(events.filter(e=>['uncommitted','overlap'].includes(e.phase)),
    [{phase:'uncommitted',files:2},{phase:'overlap',files:['README.md']}])
  const done = await call(['resume',saved.id,'--execute'],watch)
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.equal(git(['show',`${done.branch}:README.md`]),'corrected\n')
  // The project itself is exactly as it was.
  assert.equal(git(['status','--porcelain','-uall']),mine)
  assert.equal(readFileSync(join(cwd,'README.md'),'utf8'),'half finished\n')
  assert.equal(git(['rev-parse','HEAD']).trim(),base)
  // More unfinished work during planning is no problem either.
  const during = await call([...goalArgs,'--execute'],async (dir,...rest)=>{ writeFileSync(join(cwd,'more.txt'),'x\n'); return watch(dir,...rest) })
  assert.equal(during.result,'success',JSON.stringify(during.stop))
})

test('a killed run frees its lock and resumes, with the partial edits saved',async t=>{
  const {call,git,cwd,local,base,events} = managedFixture(t)
  const saved = await call([...managerGoal,'--prepare'],team({plan:{tasks:[doc,regression]}}))
  // Another process runs the queue, its worker edits a file and hangs, and the process is killed.
  const script = join(cwd,'tools','hang.mjs')
  writeFileSync(script,`import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { main } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname,'cli.mjs')).href)}
setInterval(() => {},1000)
await main(['resume',${JSON.stringify(saved.id)},'--execute'],${JSON.stringify(cwd)},dir => {
  writeFileSync(join(dir,'README.md'),'partial\\n')
  console.log('hanging')
  return new Promise(() => {})
},{})`)
  const child = spawn(process.execPath,[script],{stdio:['ignore','pipe','inherit']})
  await new Promise(resolve=>child.stdout.once('data',resolve))
  await assert.rejects(call(['resume',saved.id,'--execute']),new RegExp(`Another run is active \\(process ${child.pid}\\)`))
  const closed = new Promise(resolve=>child.once('close',resolve))
  child.kill('SIGKILL')
  await closed
  assert.equal(lockState(join(local,'lock')).state,'stale')
  assert.equal((await call(['diagnose',saved.id])).state,'interrupted')
  const done = await call(['resume',saved.id,'--execute'],team({plan:null}))
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  const path = `blocked/${saved.id}/docs-interrupted-1`
  assert.deepEqual(events.find(e=>e.phase === 'recovered'),{phase:'recovered',id:saved.id,task:'docs',path})
  assert.equal(readFileSync(join(local,path,'files/README.md'),'utf8'),'partial\n')
  assert.deepEqual(done.tasks.map(x=>x.attempts),[2,1])
  assert.equal(git(['rev-list','--count',`${base}..${done.branch}`]).trim(),'2')
  assert.equal(existsSync(join(local,'lock')),false)
})

test('an interrupted attempt with edits outside its scope still waits for a person',async t=>{
  const {call,local} = managedFixture(t)
  const saved = await call([...managerGoal,'--execute'],team({plan:{tasks:[{...doc,risk:'high'}]}}))
  const file = join(local,'queues',saved.id+'.json'), queue = JSON.parse(readFileSync(file,'utf8'))
  Object.assign(queue,{attempts:1,stop:{kind:'interrupted',task:'docs'},results:{docs:{status:'running',attempts:1,tests:[],runs:[{status:'running'}]}}})
  writeFileSync(file,JSON.stringify(queue))
  writeFileSync(join(saved.worktree,'tests/test_time.gd'),'stray\n')
  await assert.rejects(call(['resume',saved.id,'--execute','--approve-task','docs']),/Unexpected Git change/)
  assert.equal(readFileSync(join(saved.worktree,'tests/test_time.gd'),'utf8'),'stray\n')
  assert.equal(existsSync(join(local,'blocked')),false)
  assert.equal(JSON.parse(readFileSync(file,'utf8')).stop.kind,'interrupted')
})

test('a lock is taken over only when every process it names is gone',t=>{
  const dir = mkdtempSync(join(tmpdir(),'lock-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const lock = join(dir,'lock'), owner = value=>writeFileSync(join(lock,'owner.json'),JSON.stringify(value))
  assert.equal(lockState(lock).state,'free')
  acquireLock(lock)
  assert.deepEqual(lockState(lock),{state:'active',pid:process.pid})
  assert.throws(()=>acquireLock(lock),/Another run is active/)
  const gone = spawnSync(process.execPath,['-e','']).pid, date = new Date().toISOString()
  owner({pid:gone,children:[process.pid],date})
  assert.deepEqual(lockState(lock),{state:'active',pid:process.pid},'its worker still runs')
  // The same process number from before a restart belongs to somebody else.
  owner({pid:process.pid,children:[],date:'2020-01-01T00:00:00.000Z'})
  assert.equal(lockState(lock).state,'stale')
  owner({pid:gone,children:[],date})
  acquireLock(lock)
  assert.equal(lockState(lock).state,'active')
  recordOwner(lock,[gone])
  releaseLock(lock)
  assert.equal(existsSync(lock),false)
  mkdirSync(lock)
  assert.equal(lockState(lock).state,'unknown')
  assert.throws(()=>acquireLock(lock),/Cannot acquire/)
  owner({pid:'x'})
  assert.equal(lockState(lock).state,'unknown')
})

test('clean removes finished merged work and keeps everything else',async t=>{
  const {call,git,cwd,local} = managedFixture(t)
  const make = async (...args)=>call(['manage','Improve the README text',...args],team({plan:{tasks:[doc]}}))
  const merged = await make('--execute')
  git(['merge','-q','--ff-only',merged.branch])
  // The same edit again would change nothing, so the next queues start from another text.
  writeFileSync(join(cwd,'README.md'),'again\n'); git(['commit','-qam','Again'])
  const unmerged = await make('--execute')
  writeFileSync(join(cwd,'open.txt'),'x\n')
  const prepared = await make('--prepare')
  assert.ok(prepared.worktree)
  const edited = await make('--execute')
  git(['branch','kept-elsewhere',edited.branch])
  writeFileSync(join(edited.worktree,'new.txt'),'by hand\n')
  const by = report=>Object.fromEntries(report.items.map(i=>[i.id,[i.result,i.reason]]))
  const expected = {[unmerged.id]:['kept','not-merged'],[prepared.id]:['kept','unfinished'],[edited.id]:['kept','unsaved-edits']}
  const preview = await call(['clean'])
  assert.deepEqual(by(preview),{...expected,[merged.id]:['would-remove',undefined]})
  assert.ok(existsSync(merged.worktree))
  const report = await call(['clean','--execute'])
  assert.deepEqual(by(report),{...expected,[merged.id]:['removed',undefined]})
  assert.equal(existsSync(merged.worktree),false)
  assert.equal(git(['branch','--list',merged.branch]),'')
  assert.ok([unmerged,prepared,edited].every(q=>existsSync(q.worktree)))
  assert.equal((await call(['diagnose',merged.id])).preserved.branch,false)
  for (const language of ['en','tr']) assert.ok(cleanText(report,language).includes(merged.id) && !cleanText(report,language).includes('undefined'))
  // Named queues go too, with their whole change saved first.
  const text = async q=>{
    const [item] = (await call(['clean',q.id,'--execute'])).items
    assert.equal(item.result,'removed',item.reason)
    assert.equal(existsSync(q.worktree),false)
    return item.patch ? readFileSync(join(local,'..',item.patch),'utf8') : null
  }
  assert.match(await text(unmerged),/-again\r?\n\+corrected/)
  const both = await text(edited)
  assert.ok(both.includes('+corrected') && both.includes('+by hand'))
  assert.equal(await text(prepared),null)
  await assert.rejects(call(['resume',prepared.id,'--execute'],team({plan:null})),/was removed. Start a new goal/)
  await assert.rejects(call(['clean',prepared.id]),/No branch or worktree/)
  await assert.rejects(call(['clean','../x']),/valid queue ID/)
  await assert.rejects(call(['clean','--prepare']))
  assert.deepEqual((await call(['clean'])).items,[])
  assert.equal(readFileSync(join(cwd,'open.txt'),'utf8'),'x\n')
})

test('clean can be repeated after the files could not be removed',async t=>{
  const {call,gitRun,local} = managedFixture(t)
  const done = await call([...managerGoal,'--execute'],team({plan:{tasks:[doc]}}))
  const busy = (dir,args)=>{ if (args[0] === 'worktree' && args[1] === 'remove') throw Error('Git worktree failed.'); return gitRun(dir,args) }
  assert.equal((await call(['clean',done.id,'--execute'],undefined,{},{gitRun:busy})).items[0].result,'failed')
  const [item] = (await call(['clean',done.id,'--execute'])).items
  assert.deepEqual([item.result,item.patch],['removed',`local/removed/${done.id}-2.patch`],item.reason)
  assert.deepEqual(readdirSync(join(local,'removed')).sort(),[`${done.id}-2.patch`,`${done.id}.patch`])
  assert.equal(existsSync(done.worktree),false)
})

// What a run leaves behind that was killed while it planned: a worktree and branch without a queue.
function leftover({local,git}, id = randomUUID()) {
  const path = join(local,'worktrees',id), branch = `ai-goal/${id}`
  git(['worktree','add','-q','-b',branch,'--',path,'HEAD'])
  const own = name=>join(git(['rev-parse','--absolute-git-dir'],path).trim(),name)
  const lock = (minutes = 10)=>{ writeFileSync(own('index.lock'),''); const at = Date.now()/1000-minutes*60; utimesSync(own('index.lock'),at,at) }
  return {id,path,branch,own,lock,left:()=>[existsSync(path),git(['branch','--list',branch]).trim() !== '']}
}

test('the next job removes what a run killed while planning left behind',async t=>{
  const f = managedFixture(t), {call,git,cwd,events} = f
  writeFileSync(join(cwd,'.gitattributes'),'README.md text eol=lf\n'); git(['add','.']); git(['commit','-qm','Normalize'])
  const [stale,half,edited,ahead,young] = Array.from({length:5},()=>leftover(f))
  // Git was killed while it wrote its index: old lock, and a file that only seems to be edited.
  stale.lock()
  writeFileSync(join(stale.path,'README.md'),'original\r\n')
  // Killed in the middle of the checkout: Git still marks the worktree as being made.
  writeFileSync(half.own('locked'),'initializing\n'); unlinkSync(join(half.path,'README.md'))
  writeFileSync(join(edited.path,'README.md'),'by hand\n')
  writeFileSync(join(ahead.path,'README.md'),'by hand\n'); git(['commit','-qam','By hand'],ahead.path)
  young.lock(0)
  assert.match((await call(['clean',young.id,'--execute'])).items[0].reason,/Another Git command/)
  assert.equal((await call([...managerGoal,'--execute'],team({plan:{tasks:[doc]}}))).result,'success')
  assert.deepEqual([stale,half,edited,ahead,young].map(x=>x.left()),[[false,false],[false,false],[true,true],[true,true],[true,true]])
  const told = phase=>events.filter(e=>e.phase === phase).map(e=>e.id).sort()
  assert.deepEqual(told('leftover'),[stale.id,half.id].sort())
  assert.deepEqual(told('leftover-kept'),[edited.id,ahead.id,young.id].sort())
  assert.equal(readFileSync(join(edited.path,'README.md'),'utf8'),'by hand\n')
})

test('clean gets past an old Git lock and tells a real edit from an apparent one',async t=>{
  const f = managedFixture(t), {call,git,cwd,gitRun} = f
  writeFileSync(join(cwd,'.gitattributes'),'README.md text eol=lf\n'); git(['add','.']); git(['commit','-qm','Normalize'])
  const item = leftover(f)
  item.lock()
  writeFileSync(join(item.path,'README.md'),'original\r\n')
  assert.ok(git(['status','--porcelain'],item.path).includes('README.md'))
  assert.throws(()=>gitRun(item.path,['add','-A']),/Git add failed\. Another Git command/)
  assert.deepEqual((await call(['clean'])).items.map(i=>[i.id,i.result,i.patch]),[[item.id,'would-remove',undefined]])
  assert.ok(existsSync(item.own('index.lock')))   // a preview changes nothing
  assert.deepEqual((await call(['clean','--execute'])).items.map(i=>i.result),['removed'])
  assert.deepEqual(item.left(),[false,false])
  const failed = {items:[{id:'x',project:'p',result:'failed',reason:'Git add failed. Another Git command is using this working copy, or one was cut off a moment ago. Try again in a few minutes.'}]}
  assert.match(cleanText(failed,'tr'),/başka bir git komutu kullanıyor/)
})

test('a saved plan whose worktree was cut off half-way can still run, also after a Git lock',async t=>{
  const f = managedFixture(t), {call,local} = f
  const saved = await call([...managerGoal,'--prepare'],team({plan:{tasks:[doc]}}))
  assert.equal(saved.worktree,null)
  const file = join(local,'queues',saved.id+'.json'), record = JSON.parse(readFileSync(file,'utf8'))
  writeFileSync(file,JSON.stringify({...record,stop:{kind:'interrupted',task:'docs'}}))
  const half = leftover(f,saved.id)
  writeFileSync(half.own('locked'),'initializing\n'); unlinkSync(join(half.path,'README.md'))
  assert.equal((await call(['resume',saved.id,'--execute'],team({plan:null}))).result,'success')
  // Killed at work: the lock of the Git command that was running stays.
  const g = managedFixture(t)
  const cut = await g.call([...managerGoal,'--execute'],team({plan:{tasks:[doc]},review:()=>reject}))
  assert.equal(cut.result,'blocked')
  const own = join(g.git(['rev-parse','--absolute-git-dir'],cut.worktree).trim(),'index.lock')
  writeFileSync(own,''); utimesSync(own,1e9,1e9)
  assert.equal((await g.call(['resume',cut.id,'--execute'],team({plan:null}))).result,'success')
})

test('clean never touches a job branch checked out in the project',async t=>{
  const {call,git,cwd} = managedFixture(t)
  const done = await call([...managerGoal,'--execute'],team({plan:{tasks:[doc]}}))
  git(['worktree','remove','--force',done.worktree])
  git(['checkout','-q',done.branch])
  for (const args of [['clean','--execute'],['clean',done.id,'--execute']])
    assert.deepEqual((await call(args)).items.map(i=>[i.result,i.reason]),[['kept','checked-out']])
  assert.equal(git(['branch','--show-current']).trim(),done.branch)
  assert.ok(existsSync(join(cwd,'README.md')))
})

// A project with a visual script. main() takes the working directory as a project without one, so
// these tests call goalCommand, as the CLI does for a registered project.
function visualFixture(t) {
  const f = managedFixture(t)
  writeFileSync(join(f.cwd,'tools/look.sh'),'#!/usr/bin/env bash\n# Draws one scene.\n#   --area=NAME   the area\n\necho\n')
  writeFileSync(join(f.cwd,'.gitignore'),readFileSync(join(f.cwd,'.gitignore'),'utf8')+'test_frames/\n')
  f.git(['add','.']); f.git(['commit','-qm','Add a visual script'])
  const project = normalizeProject('default',{root:f.cwd,visual:'tools/look.sh'})
  const go = (action,arg,values,execute)=>goalCommand({action,arg,values,project,local:f.local,execute,env:{},gitRun:f.gitRun,progress:e=>f.events.push(e)})
  return {...f,go}
}

const lookShot = {frames:30,args:['--area=inn_yard','--hour=19']}
async function lookJob(t,{draw = true,reviews = [accept],visuals = {regression:[lookShot,{frames:5,args:['; rm -rf /']}],docs:[lookShot]}} = {}) {
  const task = {...regression,dependsOn:[]}
  const f = visualFixture(t), seen = [], drawn = []
  let round = 0
  const fake = team({plan:{tasks:[doc,task],visuals,approvals:{docs:'ok',regression:'ok'},routes:{}},review:p=>p.includes('README.md') ? accept : reviews[round-1]})
  const execute = async (dir,command,seconds,prompt,detail)=>{
    if (!prompt && command[1][0] === 'tools/look.sh') {
      drawn.push(command)
      if (!draw) return 'failed'
      mkdirSync(join(dir,'test_frames'))
      for (const n of ['frame1.png','frame2.png','run.log']) writeFileSync(join(dir,'test_frames',n),n+round)
      return 'success'
    }
    if (isManager(prompt)) seen.push({prompt,args:command[1]})
    const result = await fake(dir,command,seconds,prompt,detail)
    if (prompt && !isManager(prompt) && !prompt.includes('README.md')) writeFileSync(join(dir,'tests/test_time.gd'),`# round ${++round}\n`)
    return result
  }
  const saved = await f.go('manage',managerGoal[1],{prepare:true},execute)
  const done = await f.go('resume',saved.id,{execute:true},execute)
  return {...f,seen,drawn,saved,done}
}

test('the manager sees screenshots of a task that changes the look',async t=>{
  const good = await lookJob(t)
  assert.equal(good.done.result,'success',JSON.stringify(good.done.stop))
  assert.ok(good.seen[0].prompt.includes('--area=NAME') && good.seen[0].prompt.includes('"visuals"'))
  // Unsafe options are dropped, and an untested task gets no picture.
  assert.deepEqual(good.saved.tasks.map(x=>x.managerShots),[undefined,[lookShot]])
  assert.deepEqual(good.drawn.map(c=>c[1]),Array(2).fill(['tools/look.sh','30',...lookShot.args]))
  const file = join(good.local,'shots',good.saved.id,'regression-1-1.png')
  assert.equal(readFileSync(file,'utf8'),'frame2.png1')
  const review = good.seen.at(-1)
  assert.ok(review.prompt.includes('regression-1-1.png'))
  const attached = review.args.filter((_,n)=>review.args[n-1] === '-i')
  assert.deepEqual(attached.map(a=>a.split('/').at(-1)),['regression-before-1.png','regression-1-1.png'])
  assert.equal(readFileSync(attached[0],'utf8'),'frame2.png0')
  assert.match(review.prompt,/The same views before the change .*regression-before-1\.png/)
  assert.ok(!good.seen[1].args.includes('-i'))
  assert.equal(existsSync(join(good.done.worktree,'test_frames')),false)
})

test('a correction is drawn again',async t=>{
  const corrected = await lookJob(t,{reviews:[reject,accept]})
  assert.equal(corrected.done.result,'success',JSON.stringify(corrected.done.stop))
  assert.equal(readFileSync(join(corrected.local,'shots',corrected.saved.id,'regression-2-1.png'),'utf8'),'frame2.png2')
  assert.equal(corrected.drawn.length,3)   // before, first version, corrected version
})

test('several moments of a movement are kept in order',async t=>{
  const {cwd,local} = fixture(t), dir = join(local,'shots','x')
  const draw = count=>async root=>{
    mkdirSync(join(root,'test_frames'))
    for (let n = 1; n <= count; n++) writeFileSync(join(root,'test_frames',`f${String(n).padStart(3,'0')}.png`),String(n))
    return 'success'
  }
  const take = (count,moments,name)=>takeShots({shots:readShots([{frames:9,args:[],moments}]),cwd,dir,name,execute:draw(count),tools:{godot:mockGodot,visual:'tools/look.sh'}})
  const [three] = await take(9,3,'a')
  assert.deepEqual(three.files,['a-1a.png','a-1b.png','a-1c.png'])
  assert.deepEqual(three.files.map(f=>readFileSync(join(dir,f),'utf8')),['3','6','9'])
  assert.deepEqual((await take(1,3,'b'))[0].files,['b-1a.png'])
  assert.deepEqual((await take(9,1,'c'))[0].files,['c-1.png'])
  assert.deepEqual(readShots([{frames:9,args:[],moments:4},{frames:9,args:[],moments:0}]),[])
})

test('a failed screenshot is only reported',async t=>{
  const failed = await lookJob(t,{draw:false})
  assert.equal(failed.done.result,'success',JSON.stringify(failed.done.stop))
  assert.match(failed.done.tasks[1].shots[0].error,/ended with failed/)
  assert.ok(!failed.seen.at(-1).prompt.includes('The same views before'))
  assert.ok(failed.seen.at(-1).prompt.includes('ended with failed') && !failed.seen.at(-1).args.includes('-i'))
})

test('unreadable screenshot choices are ignored',async t=>{
  const none = await lookJob(t,{visuals:'nonsense'})
  assert.deepEqual([none.done.result,none.drawn.length],['success',0])
})

test('checks agreed in the plan reach the worker and decide the review',async t=>{
  const checks = ['README says corrected','No other file changed']
  const start = async (replies,plan = {docs:checks})=>{
    const f = managedFixture(t), calls = []
    const fake = correcting({calls,texts:['first\n','second\n']})
    const done = await f.call([...managerGoal,'--execute'],async (dir,command,seconds,prompt,detail)=>{
      const result = await fake(dir,command,seconds,prompt,detail)
      if (isManager(prompt)) detail.stdout = JSON.stringify(prompt.includes('reviewing one worker change') ? replies.shift() : {tasks:[doc],checks:plan})
      return result
    })
    return {...f,done,calls}
  }
  const {done,calls,call} = await start([{...accept,checks:['yes: line 1','No - tests/x changed too']},{...accept,checks:['yes','unclear: cannot see']}])
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.deepEqual(calls.map(c=>c.purpose),['plan','worker','review','worker','review'])
  assert.ok(calls[1].prompt.includes(JSON.stringify(checks)) && calls[2].prompt.includes('2. No other file changed'))
  assert.ok(calls[3].prompt.includes('Not met: No other file changed (tests/x changed too)'))
  assert.deepEqual(done.tasks[0].managerReview.checks,[{met:'yes',note:''},{met:'unclear',note:'cannot see'}])
  assert.match((await call(['summary',done.id])).text,/1 of 2 checks confirmed/)
})

test('a lesson from a rejection is given to later planners and workers of that project only',async t=>{
  const {call,local,events} = managedFixture(t), lesson = 'Keep the original wording of quoted text.'
  const calls = []
  assert.equal((await call([...managerGoal,'--execute'],correcting({calls,reviews:[{...reject,lesson}]}))).result,'success')
  assert.ok(calls.every(c=>!c.prompt.includes('"lessons"') && !c.prompt.includes('Lessons from')))
  assert.deepEqual(events.filter(e=>e.phase === 'lesson').map(e=>e.text),[lesson])
  const later = []
  await call([...managerGoal,'--execute'],team({plan:{tasks:[doc]},calls:later,review:()=>({...accept,lesson:'Nothing went wrong here at all.'})}))
  assert.ok(later[0].prompt.includes('Lessons from earlier jobs') && later[0].prompt.includes(lesson))
  assert.ok(later[1].prompt.includes(`"lessons":["${lesson}"]`))
  assert.deepEqual(lessonsFor(local,'default'),[lesson])   // a clean accept teaches nothing
  assert.deepEqual(lessonsFor(local,'other'),[])
  assert.deepEqual((await call(['lessons'])).lessons.map(l=>[l.number,l.text]),[[1,lesson]])
  assert.equal((await call(['lessons','1'])).forget,lesson)
  await assert.rejects(call(['lessons','2','--execute']),/No lesson/)
  await call(['lessons','1','--execute'])
  assert.deepEqual(lessonsFor(local,'default'),[])
})

test('the lesson list stays short, unique and free of private text',t=>{
  const {local} = fixture(t)
  for (let n = 1; n <= 35; n++) addLesson(local,'x',`Lesson number ${n} about the game`)
  addLesson(local,'x','lesson number 20, about the GAME!')
  addLesson(local,'x','Write to someone@example.org in C:/secret/place',['C:/secret/place'])
  assert.equal(addLesson(local,'x','short'),false)
  const saved = JSON.parse(readFileSync(join(local,'lessons.json'),'utf8')).x
  assert.deepEqual([saved.length,saved[1].times,lessonsFor(local,'x').length],[30,2,8])
  assert.equal(saved[0].text,'Write to [email] in [hidden]')
  writeFileSync(join(local,'lessons.json'),'{broken')
  assert.deepEqual([lessonsFor(local,'x'),addLesson(local,'x','A later lesson text')],[[],false])
  assert.equal(readFileSync(join(local,'lessons.json'),'utf8'),'{broken')
})

// Goals of a work list; `outcome` maps a goal to accept, reject, manual or broken (the manager cannot run).
function listFixture(t) {
  const f = managedFixture(t), notices = [], planned = [], outcome = {}
  const execute = async (dir,command,seconds,prompt,detail)=>{
    const goal = isManager(prompt) && !prompt.includes('reviewing one worker change') && Object.keys(outcome).find(goal=>prompt.includes(JSON.stringify(goal)))
    if (goal) {
      planned.push(goal)
      if (outcome[goal] === 'broken') { detail.stderr = 'Error: usage limit reached'; detail.exitCode = 1; return 'failed' }
      if (outcome[goal] === 'manual') { Object.assign(detail,{exitCode:0,stdout:'{"status":"manual","reason":"unsupported-scope"}'}); return 'success' }
      f.current = outcome[goal]
    }
    return team({plan:{tasks:[doc]},review:()=>f.current === 'reject' ? reject : accept})(dir,command,seconds,prompt,detail)
  }
  const list = (...args)=>f.call(['list',...args],execute,{},{notify:(...notice)=>notices.push(notice)})
  const add = async (goal,result)=>{ outcome[goal] = result; return list('add',goal,'--execute') }
  return {...f,list,add,outcome,planned,notices}
}
const goalText = n=>`Correct the project documentation, part ${n}`

test('the work list runs goals in turn and leaves the ones that need a person',async t=>{
  const {list,add,planned,notices,base,git} = listFixture(t)
  await add(goalText(1),'accept'); await add(goalText(2),'manual'); await add(goalText(3),'accept')
  const {items,...done} = await list('run','--execute')
  assert.deepEqual([done.result,done.done,done.attention],['attention',2,1])
  assert.deepEqual(items.map(i=>i.state),['success','failed','success'])
  assert.match(items[1].error,/manual handling/)
  assert.deepEqual(notices,[['2 goals finished','1 needs your attention']])
  for (const {id} of [items[0],items[2]]) assert.equal(git(['rev-parse',`ai-goal/${id}~1`]).trim(),base)
  assert.equal((await list('run','--execute')).result,'success')
  assert.deepEqual([planned.length,notices.length],[3,1])   // nothing was left to run
})

// Runs the goals of a list side by side; `gate` can hold a goal at one of its steps.
function sideBySide(t, tasks = ()=>[doc], extra = {}) {
  const f = managedFixture(t), folders = {}, running = {now:0,most:0}
  writeFileSync(join(f.local,'config.json'),JSON.stringify({...managed,parallelGoals:2}))
  const gate = {}
  const goalOf = new Map()   // worktree → goal number
  const execute = async (dir,command,seconds,prompt,detail)=>{
    const plan = isManager(prompt) && !prompt.includes('reviewing one worker change')
    if (plan) goalOf.set(dir,Number(/, part (\d)/.exec(prompt)[1]))
    const n = goalOf.get(dir)
    if (plan) { running.most = Math.max(running.most,++running.now); await gate.plan?.(n) }
    if (!prompt) (folders[n] ??= new Set()).add(Object.values(command[2])[0])
    if (extra.fail?.(n)) { detail.stderr = 'Error: usage limit reached'; detail.exitCode = 1; return 'failed' }
    const result = await team({plan:{tasks:tasks(n)}})(dir,command,seconds,prompt,detail)
    if (plan) running.now--
    return result
  }
  const list = (...args)=>f.call(['list',...args],execute,{},{notify:()=>{},freeMemory:extra.freeMemory ?? (()=>Infinity)})
  return {...f,list,gate,folders,running,fill:async count=>{ for (let n = 1; n <= count; n++) await list('add',goalText(n),'--execute') }}
}
// Resolves for everybody once `count` have arrived.
function meeting(count) {
  const {promise,resolve} = Promise.withResolvers()
  return ()=>{ if (!--count) resolve(); return promise }
}

test('two goals of the list run side by side, each on its own',async t=>{
  const {list,fill,gate,folders,events,base,git,local} = sideBySide(t,n=>[n === 1 ? timeTask : {...doc,gut:['test_time']}])
  await fill(2)
  gate.plan = meeting(2)   // neither plan is finished before both have started: this hangs if they run in turn
  const {items,...done} = await list('run','--execute')
  assert.deepEqual([done.result,done.done],['success',2],JSON.stringify(events.at(-1)))
  for (const {id} of items) assert.equal(git(['rev-parse',`ai-goal/${id}~1`]).trim(),base)
  assert.deepEqual([...folders[1]],[join(local,'godot-user','default')])
  assert.deepEqual([...folders[2]],[join(local,'godot-user','default@2')])
  assert.deepEqual([...new Set(events.filter(e=>e.phase === 'planned').map(e=>e.goalNumber))].sort(),[1,2])
  assert.equal(events.some(e=>e.phase.startsWith('leftover')),false)   // the other plan is not taken for a dead one
  assert.equal(existsSync(join(local,'lock')),false)
  assert.equal(progressLine({phase:'done',task:'x',goalNumber:2}),'[2] x: done')
})

test('goals side by side that change the same file are named, those of one after another too',async t=>{
  const {list,fill,events} = sideBySide(t)
  await fill(2)
  assert.equal((await list('run','--execute')).done,2)
  const [found] = events.filter(e=>e.phase === 'list-overlap')
  assert.deepEqual([[found.number,found.other].sort(),found.files],[[1,2],['README.md']])
  assert.match(progressLine(found,'tr'),/README\.md.*çakışabilir/)
})

test('without enough free memory the goals run in turn',async t=>{
  const {list,fill,running,events} = sideBySide(t,undefined,{freeMemory:()=>1e9})
  await fill(3)
  assert.equal((await list('run','--execute')).done,3)
  assert.equal(running.most,1)
  assert.ok(events.some(e=>e.phase === 'list-memory'))
})

test('when no model can work, a goal that is running finishes and no other starts',async t=>{
  const {list,fill,gate,local} = sideBySide(t,undefined,{fail:n=>n === 1})
  await fill(4)
  gate.plan = meeting(2)
  const stopped = await list('run','--execute')
  assert.match(stopped.stopped,/Manager call failed/)
  assert.deepEqual(stopped.items.map(i=>i.state),['waiting','success','waiting','waiting'])
  writeFileSync(join(local,'config.json'),JSON.stringify({...managed,parallelGoals:9}))
  await assert.rejects(list('run','--execute'),/parallelGoals/)
})

test('a list run without a terminal still says what it is doing',async t=>{
  const {call} = managedFixture(t), lines = []
  await call(['list','add',goalText(1),'--execute'])
  t.mock.method(console,'error',line=>lines.push(JSON.parse(line).phase))
  await call(['list','run','--execute'],team({plan:{tasks:[doc]}}),{},{progress:undefined,notify:()=>{}})
  assert.equal(lines[0],'list-goal')
  for (const phase of ['manager','planned','running','done']) assert.ok(lines.includes(phase),phase)
})

test('the work list stops when no model can run and continues from its place',async t=>{
  const {list,add,outcome,notices} = listFixture(t)
  await add(goalText(1),'accept'); await add(goalText(2),'broken'); await add(goalText(3),'accept')
  const stopped = await list('run','--execute')
  assert.equal(stopped.result,'stopped')
  assert.match(stopped.stopped,/Manager call failed/)
  assert.deepEqual(stopped.items.map(i=>i.state),['success','waiting','waiting'])
  assert.equal(notices[0][0],'The work list stopped')
  outcome[goalText(2)] = 'accept'
  const {items,done} = await list('run','--execute')
  assert.deepEqual([done,...items.map(i=>i.state)],[2,'success','success','success'])
  assert.equal(items[0].id,stopped.items[0].id)
})

test('a goal whose review found no manager is continued by the next list run',async t=>{
  const {call,local} = managedFixture(t)
  let down = true
  const calls = [], normal = team({plan:{tasks:[doc]},calls})
  const execute = async (dir,command,seconds,prompt,detail)=>{
    if (down && isManager(prompt) && prompt.includes('reviewing one worker change')) { detail.stderr = 'Error: usage limit reached'; detail.exitCode = 1; return 'failed' }
    return normal(dir,command,seconds,prompt,detail)
  }
  const list = (...args)=>call(['list',...args],execute,{},{notify:()=>{}})
  await list('add',goalText(1),'--execute'); await list('add',goalText(2),'--execute')
  const stopped = await list('run','--execute')
  assert.match(stopped.stopped,/^Manager call failed/)
  assert.deepEqual(stopped.items.map(i=>i.state),['no-model','waiting'])
  assert.match(listText(stopped),/1\. NO MODEL: [^]*Run the waiting goals/)
  assert.equal(calls.filter(c=>c.purpose === 'plan').length,1)
  down = false
  const {items} = await list('run','--execute')
  assert.deepEqual(items.map(i=>i.state),['success','success'])
  assert.equal(items[0].id,stopped.items[0].id)
  assert.deepEqual(calls.map(c=>c.purpose),['plan','worker','review','plan','worker','review'])   // no work was repeated
  assert.ok(existsSync(join(local,'list.json')))
})

test('the work list saves nothing without --execute and refuses what a goal may not do',async t=>{
  const {list,add,local} = listFixture(t)
  assert.equal((await list('add',goalText(1))).items.length,1)
  assert.equal(existsSync(join(local,'list.json')),false)
  await assert.rejects(list('add','Publish a build','--execute'),/manual/)
  await add(goalText(1),'accept'); await add(goalText(2),'accept')
  await assert.rejects(list('--execute'),/list run/)
  await assert.rejects(list('remove','3','--execute'),/No goal/)
  assert.equal((await list('run')).items[0].state,'waiting')
  await list('remove','1','--execute')
  const shown = await list()
  assert.deepEqual(shown.items.map(i=>i.goal),[goalText(2)])
  assert.match(listText(shown),/1\. WAITING: Correct .*\n\nRun the waiting goals/)
  assert.match(listText(shown,'tr'),/1\. SIRADA: /)
  assert.deepEqual(listNotice({done:2,attention:0},'tr'),['2 hedef bitti','Hazır olduğunda dalları inceleyebilirsin'])
})

test('a notice never puts its text into a command',()=>{
  for (const platform of ['win32','darwin','linux']) {
    const [command,args] = noticeCommand(platform,{SystemRoot:'C:/Windows'})
    assert.ok(command && args.join(' ').includes('NOTICE_TITLE') && args.join(' ').includes('NOTICE_TEXT'))
  }
})

const walk = {scene:'res://scenes/yard.tscn',args:['--hour=12'],steps:[{note:'group:player',property:'position:x'},{press:['move_right'],seconds:1},
  {check:'group:player',property:'position:x',test:'increased'},{shot:true}]}

// A worker whose usage limit is reached after it has edited its file.
const half = (_,__,dir)=>{ writeFileSync(join(dir,'tests/test_time.gd'),'# half\n'); return 'failed' }
const oneFile = [part('one','tests/test_time.gd')]
const seeing = (execute,prompts)=>(dir,command,seconds,prompt,detail)=>{ if (prompt) prompts.push(prompt); return execute(dir,command,seconds,prompt,detail) }

test('edits of a worker that its usage limit stopped are checked, not written again',async t=>{
  const {call,git,events} = managedFixture(t), log = [], prompts = []
  const result = await call([...managerGoal,'--execute'],seeing(crew({tasks:oneFile,routes:toClaude,log,worker:half}),prompts))
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.deepEqual(log,['one:claude','test_one'])
  assert.equal(git(['show',`${result.branch}:tests/test_time.gd`]),'# half\n')
  assert.deepEqual([result.attempts,result.tasks[0].cutOff,result.tasks[0].failover],[1,{provider:'claude'},undefined])
  assert.deepEqual(events.filter(e=>e.phase === 'cut-off').map(e=>[e.provider,e.files]),[['claude',['tests/test_time.gd']]])
  assert.match(prompts.at(-1),/reached its usage limit and was stopped/)
  assert.match(summarize(result,[],'tr'),/claude limite takıldı, yazdıkları kullanıldı/)
})

test('what a stopped worker left out is finished by the other provider',async t=>{
  for (const missing of ['tests','review']) {
    const {call} = managedFixture(t), log = [], prompts = []
    let rounds = 0
    const result = await call([...managerGoal,'--execute'],seeing(crew({tasks:oneFile,routes:toClaude,log,
      worker:(id,provider,dir)=>provider === 'claude' ? half(id,provider,dir) : undefined,
      gut:()=>missing !== 'tests' || ++rounds > 1, review:()=>missing !== 'review' || ++rounds > 1}),prompts))
    assert.equal(result.result,'success',JSON.stringify(result.stop))
    assert.deepEqual(log,['one:claude','test_one','one:codex','test_one'],missing)
    const [task] = result.tasks
    assert.deepEqual(task.runs.map(run=>[run.provider,run.tier]),[['claude','economic'],['codex','economic']])
    assert.deepEqual([task.cutOff,result.attempts],[undefined,2])
    assert.match(prompts.find(text=>text.includes('"problems"')),/stopped before it was done, so parts of the task may be missing/)
  }
})

test('a correction that its usage limit cut off does not use up the correction',async t=>{
  const {call} = managedFixture(t), log = []
  let turns = 0, reviews = 0
  const result = await call([...managerGoal,'--execute'],crew({tasks:oneFile,routes:toClaude,log,
    worker:(id,provider,dir)=>++turns === 2 ? half(id,provider,dir) : undefined, review:()=>++reviews > 2}))
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.equal(log.filter(entry=>entry.startsWith('one:')).length,3)
  assert.notEqual(result.tasks[0].runs[2].provider,result.tasks[0].runs[1].provider)
})

test('a job stopped by a limit with edits is checked on resume, also one from an older version',async t=>{
  const {call,local} = managedFixture(t), log = []
  // No model can review: the edits wait in the worktree.
  const crowd = crew({tasks:oneFile,routes:toClaude,worker:half})
  let planned = false
  const first = await call([...managerGoal,'--execute'],(dir,command,seconds,prompt,detail)=>{
    if (!isManager(prompt)) return crowd(dir,command,seconds,prompt,detail)
    if (!planned) { planned = true; return crowd(dir,command,seconds,prompt,detail) }
    Object.assign(detail,{stderr:'usage limit reached',exitCode:1})
    return 'failed'
  })
  assert.equal(first.result,'blocked')
  assert.deepEqual(first.tasks[0].cutOff,{provider:'claude'})
  const path = join(local,'queues',first.id+'.json'), queue = JSON.parse(readFileSync(path,'utf8'))
  delete queue.results.one.cutOff
  queue.results.one.worker = {result:'failed',exitCode:1,reason:'quota'}
  writeFileSync(path,JSON.stringify(queue))
  const done = await call(['resume',first.id,'--execute'],crew({tasks:oneFile,log}))
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.deepEqual(log,['test_one'])
  assert.ok(!existsSync(join(local,'blocked',first.id)))
})

test('a play with options starts in a scene that reads them',t=>{
  const {cwd} = fixture(t)
  const put = (path,text)=>{ mkdirSync(dirname(join(cwd,path)),{recursive:true}); writeFileSync(join(cwd,path),text) }
  const holds = (...paths)=>'[gd_scene format=3]\n'+paths.map((path,n)=>`[ext_resource type="X" path="res://${path}" id="${n}"]\n`).join('')
  put('project.godot','[application]\nrun/main_scene="res://world.tscn"\n[autoload]\nClock="*res://clock.gd"\n[input]\n')
  put('clock.gd','extends Node\n')
  put('world.gd','extends Node\n'); put('world.tscn',holds('world.gd'))
  put('debug/look.gd','var a = OS.get_cmdline_user_args()\nargs.get("area")\nargs.get("hour")\n')
  put('debug/look.tscn',holds('debug/look.gd')); put('debug/frame.tscn',holds('debug/look.tscn'))
  put('debug/run.gd','var a = OS.get_cmdline_args()\nargs.get("days")\nargs.get("area")\n'); put('debug/run.tscn',holds('debug/run.gd'))
  put('addons/x/cli.gd','OS.get_cmdline_args()'); put('addons/x/cli.tscn',holds('addons/x/cli.gd'))
  const tracked = ['clock.gd','world.gd','world.tscn','debug/look.gd','debug/look.tscn','debug/frame.tscn','debug/run.gd','debug/run.tscn','addons/x/cli.gd','addons/x/cli.tscn']
  const scenes = optionScenes(cwd,tracked)
  assert.deepEqual(scenes.map(entry=>entry.scene),['res://debug/look.tscn','res://debug/frame.tscn','res://debug/run.tscn'])
  const steps = [{shot:true}], events = []
  const fit = (play,project = {},known = scenes)=>fitPlays({one:{...play,steps}},cwd,known,project,(...event)=>events.push(event)).one?.scene
  // Only one scene knows "days". Several know "area": the one the project names wins, else none is guessed.
  assert.equal(fit({args:['--days=3']}),'res://debug/run.tscn')
  assert.equal(fit({scene:'res://world.tscn',args:['--area=crypt']},{visualHelp:'debug/look.gd'}),'res://debug/look.tscn')
  assert.equal(fit({args:['--area=crypt']}),undefined)
  assert.equal(fit({args:['--other=1']}),undefined)
  assert.deepEqual(events.map(event=>event[1]),['res://debug/run.tscn','res://debug/look.tscn',null,null])
  // Right already, without options, or with nothing to go by.
  assert.equal(fit({scene:'res://debug/frame.tscn',args:['--other=1']}),'res://debug/frame.tscn')
  assert.equal(fit({scene:'res://world.tscn'}),'res://world.tscn')
  assert.equal(fit({scene:'res://world.tscn',args:['--other=1']},{},[]),'res://world.tscn')
  put('clock.gd','OS.get_cmdline_user_args()')
  assert.equal(fit({scene:'res://world.tscn',args:['--other=1']}),'res://world.tscn')
  assert.equal(events.length,4)
  assert.deepEqual(playHelp(cwd,{play:true},scenes).optionScenes,scenes.map(entry=>entry.scene))
  assert.equal(playHelp(cwd,{play:true}).optionScenes,undefined)
})

test('the manager has the game played and reads what happened',async t=>{
  const f = managedFixture(t), task = {...regression,dependsOn:[]}, prompts = [], runs = []
  writeFileSync(join(f.cwd,'project.godot'),'[application]\nrun/main_scene="res://main.tscn"\n[autoload]\nClock="*res://clock.gd"\n[input]\nmove_right={\n"deadzone": 0.2\n}\n')
  f.git(['commit','-qam','Add input'])
  const project = normalizeProject('default',{root:f.cwd,play:true})
  const fake = team({plan:{tasks:[task],plays:{'regression':walk,other:walk}}})
  const execute = async (dir,command,seconds,prompt,detail)=>{
    if (isManager(prompt)) prompts.push({prompt,args:command[1]})
    if (!command[2]?.ORCHESTRATOR_PLAY) return fake(dir,command,seconds,prompt,detail)
    const plan = JSON.parse(readFileSync(command[2].ORCHESTRATOR_PLAY,'utf8'))
    runs.push({command,plan})
    writeFileSync(plan.steps[3].path,'picture')
    writeFileSync(plan.result,JSON.stringify({finished:true,error:'',results:[{value:1},{},{ok:true,value:9,was:1},{}]}))
    Object.assign(detail,{exitCode:0,stdout:'SCRIPT ERROR: Invalid call\n   at: _ready (res://x.gd:3)\n'})
    return 'success'
  }
  const done = await goalCommand({action:'manage',arg:managerGoal[1],values:{execute:true},project,local:f.local,execute,env:{},gitRun:f.gitRun})
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.match(prompts[0].prompt,/"mainScene":"res:\/\/main.tscn","actions":\["move_right"\],"autoloads":\["\/root\/Clock"\]/)
  const [{command,plan}] = runs
  assert.ok(!command[1].includes('--headless') && command[1].at(-1) === '--hour=12' && /-play$/.test(Object.values(command[2]).at(-1)))
  assert.deepEqual([plan.scene,plan.steps[1],plan.steps[2].test],[walk.scene,{do:'press',actions:['move_right'],seconds:1},'increased'])
  const review = prompts.at(-1)
  assert.ok(review.prompt.includes('"test":"increased","ok":true,"found":9,"was":1') && review.prompt.includes('SCRIPT ERROR: Invalid call'))
  assert.match(review.args[review.args.indexOf('-i')+1],/regression-1-play-4\.png$/)
  assert.deepEqual([done.tasks[0].play.files,done.tasks[0].managerPlay],[['regression-1-play-4.png'],walk])
})

test('the user is told when no picture shows the change itself',async t=>{
  const unseen = 'The screenshots do not show the change itself', task = {...regression,dependsOn:[]}
  for (const [seen,told] of [[false,true],[true,false],['no',false]]) {
    const {done,local,seen:asked} = await lookJob(t,{reviews:[{...accept,seen}]})
    assert.equal(done.result,'success',JSON.stringify(done.stop))
    assert.match(asked.at(-1).prompt,/"seen": true if at least one picture/)
    assert.match(asked[0].prompt,/only in a certain state/)
    assert.equal(done.tasks.find(x=>x.id === task.id).managerReview.seen,seen === 'no' ? undefined : seen)
    assert.equal(summaryFor(done,local).includes(unseen),told)
  }
})

test('a play that breaks off is reported and rejects nothing',async t=>{
  const {local,cwd} = fixture(t)
  const go = execute=>playThrough({play:walk,cwd,dir:join(local,'plays','x'),shotDir:join(local,'shots','x'),name:'a-1',execute,tools:{godot:mockGodot,userData:join(local,'user')}})
  mkdirSync(join(local,'user-play','app','shader_cache'),{recursive:true})
  writeFileSync(join(local,'user-play','app','save.json'),'old')
  const crashed = await go(async (_,command)=>{
    assert.deepEqual(readdirSync(join(local,'user-play','app')),['shader_cache'])
    const plan = JSON.parse(readFileSync(command[2].ORCHESTRATOR_PLAY,'utf8'))
    writeFileSync(plan.result,JSON.stringify({finished:false,error:'',results:[{value:1}]}))
    return 'timeout'
  })
  assert.deepEqual([crashed.error,crashed.steps.length,crashed.files],['The game ended with timeout after 1 of 4 steps',1,[]])
  assert.match((await go(async ()=>'failed')).error,/ended with failed after 0 of 4/)   // no result left from before
})

test('play steps are data with limits',t=>{
  assert.deepEqual(readPlay(walk),walk)
  assert.deepEqual(readPlay(readPlay(walk)),walk)
  const steps = (...list)=>readPlay({steps:[{shot:true},...list]})
  for (const step of [{set:'/root/GameState',property:'health',value:20},{set:'group:player',property:'position:x',value:1.5},{note:'Bar',property:'theme_override_styles/fill:bg_color:g'},{check:'Shop',test:'exists'},{check:'/root/Main/HUD',property:'text',test:'==',value:'3 g'},{click:[1,2]},{wait:5}]) assert.ok(steps(step),JSON.stringify(step))
  for (const step of [{press:['a'],seconds:9},{press:'a',seconds:1},{press:['a;b'],seconds:1},{click:[1.5,2]},{shot:'x.png'},{call:'queue_free'},{wait:1,set:2},{set:'a',property:'x()',value:1},{note:'a',property:'../x'},{note:'a',property:'x/'},{note:'a',property:'x:a:b:c'},{set:'a',property:'x'},{set:'a',property:'x',value:[1]},{set:'../a',property:'x',value:1},{set:1,property:'x',value:1},
    {check:'../x',test:'exists'},{check:'a',property:'x()',test:'==',value:1},{check:'a',property:'x',test:'==',value:{}},{check:'a',property:'x',test:'increased',value:1}])
    assert.equal(steps(step),null,JSON.stringify(step))
  assert.equal(readPlay({steps:[{wait:1}]}),null)
  assert.equal(readPlay({steps:Array(4).fill({shot:true})}),null)
  assert.equal(steps(...Array(7).fill({wait:5})),null)
  assert.equal(readPlay({...walk,scene:'res://../x.tscn'}),null)
  assert.equal(readPlay({...walk,args:['; rm']}),null)
  assert.equal(playHelp('.',{play:false}),null)
})

test('missing or unreadable checks never cost a plan or a review',()=>{
  const read = checks=>readManagerPlan({tasks:[doc],checks},1,'x').checks
  assert.deepEqual(read(undefined),{})
  assert.deepEqual(read(['x']),{})
  assert.deepEqual(read({docs:'x',other:['y']}),{})
  assert.deepEqual(read({docs:[' a ',1,'','a','b','c','d','e','f','g']}),{docs:['a','b','c','d','e','f']})
  for (const checks of [undefined,['yes'],['yes','maybe'],'yes'])
    assert.deepEqual(readReview({...accept,checks},['a','b']),accept)
  assert.deepEqual(readReview({...reject,checks:['no: x']},['a']).reason,reject.reason)
  assert.throws(()=>readReview({...accept,merge:true},[]),/verifiable/)
})

test('planners are told the instruction limit, with room to spare',()=>{
  const at = length=>({tasks:[{...doc,instruction:'Fix wording. '.padEnd(length,'x')}]})
  assert.match(plannerPrompt('x',1,false),/at most 1200 characters[^]*at most 8\.[^]*at most 3 selectors/)
  assert.equal(validatePlan(at(1500),1).length,1)
  assert.throws(()=>validatePlan(at(1501),1),/Invalid task instruction/)
})

test('screenshot options are read from comments and checked',()=>{
  assert.deepEqual(readShots([{frames:0,args:[]},{frames:5,args:['--a=$(x)']},{frames:5,args:['area']},{frames:5,args:['--ok'],x:1},null,
    {frames:5,args:['--tour=10,8;30,8','--still']}]),[{frames:5,args:['--tour=10,8;30,8','--still']}])
  assert.equal(readShots(Array(5).fill({frames:1,args:[]})).length,2)
  assert.equal(shotOptions('.',{visual:null}),'')
  const tools = {godot:mockGodot,visual:'tools/look.sh',userData:'D'}
  const [,args,env] = validation('visual','30',tools,['--hour=19'])
  assert.deepEqual(args,['tools/look.sh','30','--hour=19'])
  assert.equal(env[process.platform === 'win32' ? 'APPDATA' : 'XDG_DATA_HOME'],'D')
  const claude = worker({provider:'claude',model:'m',readOnly:true,images:{dir:'/shots',files:['/shots/a.png']}})[1]
  assert.equal(claude[claude.indexOf('--add-dir')+1],'/shots')
  const codex = worker({provider:'codex',model:'m',readOnly:true,images:{dir:'/shots',files:['/shots/a.png','/shots/b.png']}})[1]
  assert.deepEqual(codex.filter((x,i)=>codex[i-1] === '-i'),['/shots/a.png','/shots/b.png'])
  assert.equal(codex.at(-1),'-')
})

test('running processes are reported and can be stopped together',async()=>{
  const seen = []
  watchChildren(pids=>seen.push(pids.length))
  const running = run('.',[process.execPath,['-e','console.log(1); setInterval(()=>{},1000)']],30,undefined,{capture:100})
  assert.deepEqual(seen,[1])
  const detail = {capture:100}, short = run('.',[process.execPath,['-e','0']],30,undefined,detail)
  assert.equal(typeof detail.stop,'function')
  await short
  assert.equal(detail.stop,undefined)   // an ended process can no longer be stopped by its number
  seen.length = 1
  stopChildren()
  assert.equal(await running,'failed')
  assert.deepEqual(seen,[1,0])
  watchChildren(()=>{})
})

test('tests and imports get their own Godot user folder',async t=>{
  const key = process.platform === 'win32' ? 'APPDATA' : 'XDG_DATA_HOME'
  const {call,local} = fixture(t)
  const envs = []
  await call(['gut','test_time','--execute'],async (_,command,__,___,detail)=>{ envs.push(command[2]); detail.stdout = passing; return 'success' })
  await call(['import','--execute'],async (_,command)=>{ envs.push(command[2]); return 'success' })
  const own = {[key]:join(local,'godot-user','default')}
  assert.deepEqual(envs,[own,own])
  // It replaces the person's own folder in the process environment.
  const detail = {capture:1000}
  await run('.',[process.execPath,['-p',`process.env.${key}`],own],15,undefined,detail)
  assert.equal(detail.stdout.trim(),own[key])
})

test('failed planning removes its worktree, unless the planner changed something in it',async t=>{
  const {call,git,cwd,local} = managedFixture(t)
  writeFileSync(join(cwd,'notes.txt'),'mine\n')
  const count = ()=>[git(['worktree','list','--porcelain']).split('worktree ').length-1,git(['branch','--list','ai-goal/*']).split('\n').filter(Boolean).length]
  await assert.rejects(call([...managerGoal,'--prepare'],team({plan:{nonsense:true}})),/unusable plan/)
  assert.deepEqual(count(),[1,1-1])
  assert.equal(existsSync(join(local,'lock')),false)
  const fake = team({plan:{tasks:[doc]}})
  await assert.rejects(call([...managerGoal,'--prepare'],async (dir,...rest)=>{ writeFileSync(join(dir,'README.md'),'planner edit\n'); return fake(dir,...rest) }),
    /Planning changed files/)
  assert.deepEqual(count(),[2,1])
})

test('translations Godot compiles are committed with their CSV; any other one blocks',async t=>{
  const csv = 'data/text/strings.csv', compiled = 'data/text/strings.en.translation'
  const task = {id:'text',instruction:'Add one label text',dependsOn:[],files:[csv],maxChangedFiles:1,gut:['test_time'],risk:'routine'}
  const plan = {tasks:[task],routes:{text:{provider:'claude',tier:'economic'}},approvals:{text:'Scoped text'}}
  const start = (path,content,{reviews = [accept],ignore = false} = {})=>{
    const f = managedFixture(t)
    mkdirSync(join(f.cwd,'data/text'),{recursive:true})
    writeFileSync(join(f.cwd,csv),'keys,en\nA,a\n')
    if (ignore) writeFileSync(join(f.cwd,'.gitignore'),readFileSync(join(f.cwd,'.gitignore'),'utf8')+'*.translation\n')
    else writeFileSync(join(f.cwd,compiled),'RSRC\0old')
    f.git(['add','.']); f.git(['commit','-m','Add text'])
    const base = f.git(['rev-parse','HEAD']).trim(), prompts = []
    let round = 0
    const fake = team({plan,review:()=>reviews[prompts.filter(p=>p.includes('reviewing one worker change')).length-1]})
    const execute = async (dir,command,seconds,prompt,detail)=>{
      if (isManager(prompt)) prompts.push(prompt)
      const untouched = join(dir,'tests/test_time.gd'), bytes = readFileSync(untouched)
      const result = await fake(dir,command,seconds,prompt,detail)
      if (prompt && !isManager(prompt)) {
        writeFileSync(untouched,bytes)
        writeFileSync(join(dir,csv),`keys,en\nA,a\nB,b${++round}\n`)
      }
      if (command[1].includes('--import')) writeFileSync(join(dir,path),content+round)
      return result
    }
    return {...f,base,prompts,run:()=>f.call([...managerGoal,'--execute'],execute)}
  }
  const names = (f,r)=>f.git(['diff','--name-only',f.base,r.branch]).trim().split('\n')
  const good = start(compiled,'RSRC\0new')
  const result = await good.run()
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.deepEqual(names(good,result),[csv,compiled])
  assert.ok(good.prompts[0].includes('list the translation .csv only'))
  assert.ok(good.prompts[1].includes('strings.csv') && !good.prompts[1].includes('.translation'))
  // A new locale, a correction round, and a project that ignores compiled files.
  const locale = start('data/text/strings.pt_BR.translation','RSCC\0new')
  assert.deepEqual(names(locale,await locale.run()),[csv,'data/text/strings.pt_BR.translation'])
  const corrected = start(compiled,'RSRC\0new',{reviews:[reject,accept]})
  const second = await corrected.run()
  assert.equal(second.result,'success',JSON.stringify(second.stop))
  assert.deepEqual(names(corrected,second),[csv,compiled])
  const ignored = start(compiled,'RSRC\0new',{ignore:true})
  assert.deepEqual(names(ignored,await ignored.run()),[csv])
  for (const [path,content] of [[compiled,'not a resource'],['data/text/other.en.translation','RSRC\0new'],['data/text/strings.en.translation.bak','RSRC\0new']])
    assert.equal((await start(path,content).run()).result,'blocked',path)
})

test('the final check repeats earlier tests on the last commit',async t=>{
  const tasks = [part('one','tests/test_time.gd'),part('two','tests/test_two.gd')]
  const good = managedFixture(t), log = []
  const result = await good.call([...managerGoal,'--execute'],crew({tasks,log}))
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.deepEqual(log.filter(l=>!l.includes(':')),['test_one','test_two','test_one'])
  assert.deepEqual([result.finalCheck.result,result.finalCheck.head],['success',result.head])
  await good.call(['resume',result.id,'--execute'])
  const bad = managedFixture(t)
  const broken = await bad.call([...managerGoal,'--execute'],crew({tasks,gut:(s,l)=>s!=='test_one' || !l.includes('test_two')}))
  assert.equal(broken.result,'blocked')
  assert.match(broken.stop.message,/Final check failed: test_one/)
  assert.ok(broken.tasks.every(x=>x.status==='done'))
  assert.equal((await bad.call(['diagnose',broken.id])).stage,'final-check')
  const again = []
  assert.equal((await bad.call(['resume',broken.id,'--execute'],crew({tasks,log:again}))).result,'success')
  assert.deepEqual(again,['test_one'])
})

test('many failing tests with a cut summary still get a correction, a cut passing one does not',async t=>{
  for (const [first,attempts,result] of [[failing,2,'success'],[passing,1,'blocked']]) {
    const {call} = managedFixture(t), base = correcting({tasks:timed,texts:['# one\n','# two\n']})
    let runs = 0
    const done = await call([...managerGoal,'--execute'],async (dir,command,seconds,prompt,detail)=>{
      const outcome = await base(dir,command,seconds,prompt,detail)
      if (prompt || command[1].includes('--import') || runs++) return outcome
      Object.assign(detail,{stdout:first,truncated:true,exitCode:first === failing ? 1 : 0})
      return first === failing ? 'failed' : 'success'
    })
    assert.deepEqual([done.result,done.attempts],[result,attempts],JSON.stringify(done.stop))
  }
})

test('spaces at line ends and blank last lines do not stop a commit',async t=>{
  const {call,git,cwd} = managedFixture(t), text = 'two  \n\t\nthree\n\n'
  const done = await call([...managerGoal,'--execute'],correcting({texts:[text]}))
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.equal(git(['show',`${done.branch}:README.md`]),text)
  const marked = await call([...managerGoal,'--execute'],correcting({texts:['<<<<<<< ours\n']}))
  assert.deepEqual([marked.result,marked.tasks[0].review.passed],['blocked',false])
  assert.equal(readFileSync(join(cwd,'README.md'),'utf8'),'original\n')
})

// Runs one job and keeps its queue record as it is on disk when Git is asked to commit.
async function atCommit(t,gitAt) {
  const f = managedFixture(t), file = id=>join(f.local,'queues',id+'.json')
  let record
  const gitRun = (dir,args)=>{
    if (args[0] === 'commit') record = readFileSync(file(readdirSync(join(f.local,'queues'))[0].slice(0,-5)),'utf8')
    return gitAt(f.gitRun,dir,args)
  }
  const first = await f.call([...managerGoal,'--execute'],correcting({}),{},{gitRun})
  const calls = []
  return {...f,first,calls,cut:()=>writeFileSync(file(first.id),record),
    again:()=>f.call(['resume',first.id,'--execute'],correcting({calls,texts:['later\n']}))}
}

test('a run that ended right after its commit keeps the commit',async t=>{
  const {first,cut,again,calls,events,git,base,call} = await atCommit(t,(run,dir,args)=>run(dir,args))
  assert.equal(first.result,'success',JSON.stringify(first.stop))
  cut()
  assert.equal((await call(['diagnose',first.id])).state,'interrupted')
  const done = await again()
  assert.deepEqual([done.result,done.head,done.attempts,calls],['success',first.head,1,[]],JSON.stringify(done.stop))
  assert.deepEqual([done.tasks[0].status,done.tasks[0].files],['done',['README.md']])
  assert.equal(events.filter(e=>e.phase === 'commit-kept').length,1)
  assert.equal(git(['rev-list','--count',`${base}..${done.branch}`]).trim(),'1')
  assert.deepEqual((await call(['history'])).skipped,[])
})

test('a commit made by somebody else, or before the review, is not taken for the task',async t=>{
  for (const change of ['message','review']) {
    const {first,cut,again,git,local} = await atCommit(t,(run,dir,args)=>run(dir,args))
    cut()
    if (change === 'message') git(['commit','-q','--amend','-m','By hand'],first.worktree)
    else {
      const file = join(local,'queues',first.id+'.json'), queue = JSON.parse(readFileSync(file,'utf8'))
      delete queue.results.docs.managerReview
      writeFileSync(file,JSON.stringify(queue))
    }
    await assert.rejects(again(),/Unexpected Git HEAD/)
  }
})

test('a commit that failed or was cut off leaves nothing staged for the resume',async t=>{
  const broken = (run,dir,args)=>{ if (args[0] === 'commit') throw Error('Git commit failed.'); return run(dir,args) }
  const cutOff = (run,dir,args)=>{ if (args[0] === 'reset') throw Error('gone'); return broken(run,dir,args) }
  const staged = (f,q)=>f.git(['diff','--cached','--name-only'],q.worktree).trim()
  const failed = await atCommit(t,broken)
  assert.deepEqual([failed.first.result,staged(failed,failed.first)],['blocked',''])
  const checked = await failed.again()
  assert.deepEqual([checked.result,failed.calls.map(c=>c.purpose)],['success',['review']],JSON.stringify(checked.stop))
  // Still staged: once as a blocked job, once as a run that was killed there.
  for (const killed of [false,true]) {
    const f = await atCommit(t,cutOff)
    assert.equal(staged(f,f.first),'README.md')
    if (killed) f.cut()
    const done = await f.again()
    assert.deepEqual([done.result,f.calls[0].purpose],['success',killed ? 'worker' : 'review'],JSON.stringify(done.stop))
    assert.equal(existsSync(join(f.local,`blocked/${done.id}/docs-interrupted-1/files/README.md`)),killed)
  }
})

test('words that games use are no reason to refuse a goal, real operations are',()=>{
  for (const text of ['Reset the combo timer when the player lands','Call the handler on key release','Release the jump key early for a short hop',
    'Push the enemy back on a heavy hit','Merge stacks of the same item in the inventory','Delete the save slot when confirmed',
    'Delete the enemy when the scene changes','Reset the camera to the origin','Reset the main menu focus','Wipe the screen with a fade',
    'Delete the save file after a confirmation']) assert.doesNotThrow(()=>requireManual(text),text)
  for (const text of ['Push this branch','Fix the typo and push','Push the changes','Push it to origin','Merge the branch into main','Merge into main',
    'Reset the repository to the last commit','git reset --hard','Hard reset everything','Release a new version','Make a GitHub release','Release it on Steam',
    'Publish a build','Delete the old unused script','Delete all files','Delete scripts/old.gd','Delete everything','Purge the docs folder','Wipe the project',
    'Remove files that are unused','Install a plugin','Rebase this','Deploy the demo','Upload the build']) assert.throws(()=>requireManual(text),/Handle manually/,text)
  assert.throws(()=>requireManual('Fix it, then push the changes'),/\("push the changes"\)/)
  assert.equal(classify('Fix a typo in the reset comment'),'high')
  const [task] = validatePlan({tasks:[{...regression,dependsOn:[],instruction:'Reset the timer between two test cases'}]},1)
  assert.equal(task.risk,'high')
})

test('a second failure, an unchanged correction and short budgets still block',async t=>{
  for (const [options,args,attempts,message] of [
    [{reviews:[reject,reject]},[],2,/Manager rejected/],
    [{reviews:[reject],texts:['same\n','same\n']},[],2,/changed nothing/],
    [{reviews:[reject]},['--max-attempts','1'],1,/Manager rejected/],
    [{reviews:[reject]},['--max-manager-calls','2'],1,/Manager rejected/]]) {
    const {call,git,base} = managedFixture(t)
    const result = await call([...managerGoal,'--execute',...args],correcting(options))
    assert.equal(result.result,'blocked')
    assert.equal(result.attempts,attempts)
    assert.match(result.stop.message,message)
    assert.equal(git(['rev-list','--count',`${base}..${result.branch}`]).trim(),'0')
  }
})

// Runs one task until it is blocked, then resumes it.
async function stopped(t,first,second,{args = [],between = ()=>{}} = {}) {
  const f = managedFixture(t), calls = []
  const blocked = await f.call([...managerGoal,'--execute'],correcting(first))
  assert.equal(blocked.result,'blocked')
  between(blocked)
  const done = await f.call(['resume',blocked.id,'--execute',...args],correcting({...second,calls}))
  assert.equal(f.git(['rev-list','--count',`${f.base}..${done.branch}`]).trim(),done.result === 'success' ? '1' : '0')
  assert.deepEqual((await f.call(['history'])).skipped,[])
  return {...f,blocked,done,calls:calls.map(c=>c.purpose),prompts:calls.map(c=>c.prompt)}
}
const timed = [{...regression,dependsOn:[]}]

test('a stopped job whose edits were fine continues without a worker',async t=>{
  const {done,calls,events} = await stopped(t,{tasks:timed,gut:[failing,failing],texts:['# one\n','# two\n']},{tasks:timed})
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.deepEqual(calls,['review'])
  assert.deepEqual(done.tasks[0].runs.map(r=>r.provider !== 'validation'),[true,true,false])
  assert.equal(done.attempts,3)
  assert.deepEqual(events.filter(e=>['reopened','rechecking'].includes(e.phase)).map(e=>e.phase),['reopened','rechecking'])
})

test('a stopped job that fails again gets one more correction',async t=>{
  const {done,calls,prompts} = await stopped(t,{tasks:timed,gut:[failing,failing],texts:['# one\n','# two\n']},
    {tasks:timed,gut:[failing],texts:['# three\n']})
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.deepEqual(calls,['worker','review'])
  assert.ok(prompts[0].includes('"problems"'))
})

const twice = ()=>({reviews:[reject,{...reject,reason:'Still wrong here'}]})
test('a rejected job goes straight to a correction on resume',async t=>{
  const same = await stopped(t,twice(),{texts:['third\n']})
  assert.equal(same.done.result,'success',JSON.stringify(same.done.stop))
  assert.deepEqual(same.calls,['worker','review'])
  assert.ok(same.prompts[0].includes('"problems":"Still wrong here"'))
})

test('a rejected job that a person changed is reviewed again',async t=>{
  const byHand = await stopped(t,twice(),{},{between:q=>writeFileSync(join(q.worktree,'README.md'),'by hand\n')})
  assert.deepEqual([byHand.done.result,...byHand.calls],['success','review'])
  assert.ok(byHand.prompts[0].includes('Still wrong here'))
  assert.equal(byHand.git(['show',`${byHand.done.branch}:README.md`]),'by hand\n')
})

test('a stop says whether a tool broke or the work was wrong',()=>{
  const cause = (stage,reason,extra = {})=>stopCause({state:'blocked',stage,reason,...extra})
  assert.equal(cause('gut','failed',{count:5,passing:4}),'work')
  assert.equal(cause('gut','unverified',{count:5,passing:5}),'tools')
  assert.equal(cause('gut','timeout',{count:0,passing:0}),'tools')
  assert.equal(cause('gut','failed',{count:0,passing:0}),'unclear')
  assert.deepEqual(['process-failed','error-markers'].map(r=>cause('import',r)),['tools','work'])
  assert.deepEqual([cause('manager','manager-failed'),cause('scope','unexpected-changes'),cause()],['tools','work','unclear'])
  assert.equal(stopCause({state:'complete'}),undefined)
})

test('a used-up budget can be raised on resume',async t=>{
  const {call} = managedFixture(t)
  const blocked = await call([...managerGoal,'--execute','--max-attempts','1'],correcting({reviews:[reject]}))
  assert.equal(blocked.result,'blocked')
  await assert.rejects(call(['resume',blocked.id,'--max-attempts','4']))
  assert.equal((await call(['resume',blocked.id,'--execute'])).result,'budget')
  const done = await call(['resume',blocked.id,'--execute','--max-attempts','4'],correcting({texts:['second\n']}))
  assert.deepEqual([done.result,done.maxAttempts,done.attempts],['success',4,3])
})

test('unfinished edits of a timeout are saved and the task starts again',async t=>{
  const {call,local} = managedFixture(t), tasks = [part('one','tests/test_time.gd')]
  const late = await call([...managerGoal,'--execute'],crew({tasks,worker:(_,__,dir)=>{ writeFileSync(join(dir,'tests/test_time.gd'),'# half\n'); return 'timeout' }}))
  assert.equal(late.result,'blocked')
  const log = []
  const done = await call(['resume',late.id,'--execute'],crew({tasks,log}))
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.equal(log.filter(l=>l.includes(':')).length,1)
  assert.equal(readFileSync(join(local,'blocked',late.id,'one-stopped-1/files/tests/test_time.gd'),'utf8'),'# half\n')
})

test('a set-aside task without its copy starts afresh',async t=>{
  const {call,local} = managedFixture(t), tasks = [part('one','tests/test_new.gd'),part('three','tests/test_three.gd')]
  const partial = await call([...managerGoal,'--execute'],crew({tasks,gut:s=>s !== 'test_one'}))
  assert.equal(partial.result,'partial')
  renameSync(join(local,'blocked',partial.id,'one'),join(local,'elsewhere'))
  const log = []
  const done = await call(['resume',partial.id,'--execute'],crew({tasks,log}))
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.equal(log.filter(l=>l.startsWith('one:')).length,1)
})

test('set-aside tasks are put back on resume and free the tasks that waited for them',async t=>{
  const {call,git,local,base} = managedFixture(t)
  const tasks = [part('one','tests/test_new.gd'),part('two','tests/test_two.gd',['one']),part('three','tests/test_three.gd')]
  const partial = await call([...managerGoal,'--execute'],crew({tasks,gut:s=>s !== 'test_one'}))
  assert.equal(partial.result,'partial')
  const log = []
  const done = await call(['resume',partial.id,'--execute'],crew({tasks,log}))
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.deepEqual(log.filter(l=>l.includes(':')).map(l=>l.split(':')[0]),['two'])
  assert.deepEqual(done.tasks.map(x=>x.status),['done','done','done'])
  assert.equal(git(['rev-list','--count',`${base}..${done.branch}`]).trim(),'3')
  assert.ok(existsSync(join(local,'blocked',partial.id,'one-stopped-1')) && !existsSync(join(local,'blocked',partial.id,'one')))
  assert.equal((await call(['resume',partial.id])).tasks[0].status,'done')
  assert.deepEqual((await call(['history'])).skipped,[])
})

test('unapproved high risk waits for a human; bad decisions and exhausted budgets stop',async t=>{
  const {call} = managedFixture(t)
  const paused = await call([...managerGoal,'--execute'],team({plan:{tasks:[{...doc,risk:'high'}]}}))
  assert.equal(paused.result,'approval')
  for (const plan of [{tasks:[doc],routes:{docs:{provider:'gemini',tier:'economic'}}},
    {tasks:[doc],routes:{other:{provider:'claude',tier:'economic'}}}, {tasks:[doc],extra:true},
    {tasks:[doc],routes:{docs:{provider:'claude',tier:'standard',reason:5}}},
    {tasks:[doc],routes:{docs:{provider:'claude',tier:'standard',why:'x'}}}])
    await assert.rejects(call([...managerGoal,'--prepare'],team({plan})),/manager|unusable/i)
  const budget = await call([...managerGoal,'--execute','--max-manager-calls','1'],team({plan:{tasks:[doc]}}))
  assert.equal(budget.result,'budget')
  assert.equal(budget.attempts,0)
})

test('manager falls back from a quota failure to the second model once',async t=>{
  const {call,local} = managedFixture(t)
  const models = []
  const fake = async (dir,command,seconds,prompt,detail)=>{
    models.push(modelOf(command))
    if (models.length === 1) { detail.stderr = 'Error: usage limit reached'; detail.exitCode = 1; return 'failed' }
    return team({plan:{tasks:[doc]}})(dir,command,seconds,prompt,detail)
  }
  const prepared = await call([...managerGoal,'--prepare'],fake)
  assert.equal(prepared.result,'prepared')
  assert.deepEqual(models,['sol','luna'])
  assert.deepEqual(prepared.manager,{calls:2,maxCalls:10})
  const rows = readFileSync(join(local,'history.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l))
  assert.deepEqual(rows.map(r=>[r.action,r.model,r.estimatedUnits]),[['manager','sol',8],['manager','luna',8]])
  const auth = async (_,__,___,____,detail)=>{ detail.stderr = 'not logged in'; return 'failed' }
  await assert.rejects(call([...managerGoal,'--prepare'],auth),/Manager call failed: sol \(auth\)/)
})

test('a tier above the estimate needs a reason and stays capped',async t=>{
  const {routeTask} = await import('./plan.mjs')
  const dir = mkdtempSync(join(tmpdir(),'route-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const settings = {config,log:join(dir,'history.jsonl'),env:{}}
  const simple = {instruction:'Add a regression test assertion',files:['tests/test_time.gd']}
  const normal = {instruction:'Tweak the pet bowl position',files:['scripts/inn/pet.gd']}
  const run = (task,tier,reason)=>{
    const {tier:used,route} = routeTask(task,settings,{provider:'claude',tier,...(reason ? {reason} : {})})
    return [used,route.adjusted]
  }
  assert.deepEqual(run(simple,'standard'),['economic',['tier-unjustified']])
  assert.deepEqual(run(simple,'standard','Timing edge cases'),['standard',undefined])
  assert.deepEqual(run(simple,'powerful','Timing edge cases'),['standard',['tier-capped']])
  assert.deepEqual(run(normal,'standard'),['standard',undefined])
  assert.deepEqual(run(normal,'powerful'),['standard',['tier-unjustified']])
  assert.deepEqual(run(normal,'economic'),['economic',undefined])
})

test('a saved route reason is kept and resumes',async t=>{
  const {call} = managedFixture(t)
  const reason = 'Subtle wording '+'x'.repeat(400)
  const saved = await call([...managerGoal,'--prepare'],team({plan:{tasks:[doc],routes:{docs:{provider:'claude',tier:'standard',reason}}}}))
  assert.equal(saved.tasks[0].managerRoute.reason.length,300)
  const done = await call(['resume',saved.id,'--execute'],team({}))
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.equal(done.tasks[0].runs[0].tier,'standard')
})

test('Claude takes over as a read-only manager when Codex cannot run',async t=>{
  const withClaude = {...managed,claude:{...managed.claude,manager:{primary:'mock'}}}
  const start = stderr=>{
    const f = managedFixture(t), models = []
    writeFileSync(join(f.local,'config.json'),JSON.stringify(withClaude))
    const fake = team({plan:{tasks:[doc],routes:{docs:{provider:'codex',tier:'economic'}}}})
    return {...f,models,fake:async (dir,command,seconds,prompt,detail)=>{
      if (!isManager(prompt)) {
        if (prompt) models.push('worker:'+(command[1][0] === '-p' ? 'claude' : 'codex'))
        return fake(dir,command,seconds,prompt,detail)
      }
      models.push(modelOf(command))
      if (modelOf(command) !== 'mock') { detail.stderr = stderr; detail.exitCode = 1; return 'failed' }
      const args = command[1]
      assert.equal(args[args.indexOf('--tools')+1],'Read,Glob,Grep')
      assert.equal(args[args.indexOf('--permission-mode')+1],'default')
      // The shared fake checks Codex's sandbox flag, which Claude does not have.
      return fake(dir,[command[0],[...args,'read-only']],seconds,prompt,detail)
    }}
  }
  const quota = start('usage limit reached')
  assert.deepEqual((await quota.call([...managerGoal])).manager.models,['sol','luna','mock'])
  const result = await quota.call([...managerGoal,'--execute'],quota.fake)
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  // Both Codex models fail once, then neither the review nor the worker goes back to Codex.
  assert.deepEqual(quota.models,['sol','luna','mock','worker:claude','mock'])
  assert.equal(result.manager.calls,4)
  assert.equal((await quota.call(['quota'])).providers[0].managers,2)
  const auth = start('not logged in')
  assert.equal((await auth.call([...managerGoal,'--prepare'],auth.fake)).result,'prepared')
  assert.deepEqual(auth.models,['sol','mock'])
  const off = start('')
  assert.equal((await off.call([...managerGoal,'--prepare'],off.fake,{OPENAI_API_KEY:'x'})).result,'prepared')
  assert.deepEqual(off.models,['mock'])
  const dead = start('usage limit reached')
  await assert.rejects(dead.call([...managerGoal,'--prepare'],async (_,c,__,___,d)=>{ d.stderr = 'usage limit reached'; return 'failed' }),
    /sol \(quota\).*mock \(quota\)/)
})

test('Claude manages first while the ChatGPT weekly limit is low',async t=>{
  const start = (readings,{claude = {primary:'mock'},dead = [],minWeeklyPercent = 20} = {})=>{
    const f = managedFixture(t), models = []
    writeFileSync(join(f.local,'config.json'),JSON.stringify({...managed,
      codex:{...managed.codex,manager:{...managed.codex.manager,minWeeklyPercent}},
      claude:{...managed.claude,...(claude ? {manager:claude} : {})}}))
    const fake = team({plan:{tasks:[doc],routes:{docs:{provider:'claude',tier:'economic'}}}})
    const execute = async (dir,command,seconds,prompt,detail)=>{
      if (!isManager(prompt)) return fake(dir,command,seconds,prompt,detail)
      models.push(modelOf(command))
      if (dead.includes(modelOf(command))) { detail.stderr = 'usage limit reached'; detail.exitCode = 1; return 'failed' }
      return fake(dir,[command[0],[...command[1],'read-only']],seconds,prompt,detail)
    }
    let reads = 0
    const readWeekly = async ()=>{ assert.ok(reads < readings.length,'unexpected limit read'); return readings[reads++] }
    return {...f,models,reads:()=>reads,go:(...args)=>f.call([...managerGoal,...args],execute,{},{readWeekly})}
  }
  const phases = f=>f.events.map(e=>e.phase).filter(p=>/^manager-/.test(p))
  // Low from the start: read once, then Claude plans and reviews.
  const low = start([19])
  assert.equal((await low.go('--execute')).result,'success')
  assert.deepEqual(low.models,['mock','mock'])
  assert.deepEqual(low.events.find(e=>e.phase === 'manager-low'),{phase:'manager-low',remaining:19,minimum:20,model:'mock'})
  // Exactly at the minimum is not below it, and the limit can be crossed during a run.
  const crossing = start([20,19])
  assert.equal((await crossing.go('--execute')).result,'success')
  assert.deepEqual(crossing.models,['sol','mock'])
  // An unreadable limit keeps Codex.
  const unknown = start([null])
  await unknown.go('--prepare')
  assert.deepEqual([unknown.models,phases(unknown)],[['sol'],['manager-limit-unknown']])
  // Codex is the last resort when Claude cannot run.
  const last = start([4],{dead:['mock']})
  assert.equal((await last.go('--prepare')).result,'prepared')
  assert.deepEqual(last.models,['mock','sol'])
  // Without a Claude manager or a minimum, and in the offline preview, nothing is read.
  for (const options of [{claude:null},{minWeeklyPercent:null}]) {
    const none = start([],options)
    await none.go('--prepare')
    assert.deepEqual(none.models,['sol'])
  }
  const preview = start([])
  assert.equal((await preview.go()).manager.minWeeklyPercent,20)
  for (const minWeeklyPercent of [-1,101,'20'])
    await assert.rejects(start([],{minWeeklyPercent}).go(),/Invalid manager configuration/)
  await assert.rejects(start([],{claude:{primary:'mock',minWeeklyPercent:20}}).go(),/Invalid manager configuration/)
})

test('the limits are found by window length and read from the app server',async t=>{
  const week = usedPercent=>({usedPercent,windowDurationMins:10080}), hours = {usedPercent:5,windowDurationMins:300,resetsAt:1798756240}
  const weeklyRemaining = result=>codexLimits(result).week
  assert.deepEqual(codexLimits({rateLimits:{primary:hours,secondary:week(96)}}),
    {week:4,short:{remaining:95,minutes:300,resets:'2026-12-31T22:30:40.000Z'}})
  assert.deepEqual(codexLimits({rateLimits:{secondary:{usedPercent:100,windowDurationMins:300}}}),{week:null,short:{remaining:0,minutes:300,resets:null}})
  assert.equal(weeklyRemaining({rateLimits:{primary:hours,secondary:week(96)}}),4)
  assert.equal(weeklyRemaining({rateLimits:{primary:week(30),secondary:null}}),70)
  assert.equal(weeklyRemaining({rateLimits:{primary:week(104)}}),0)
  for (const unreadable of [undefined,null,{},{rateLimits:null},{rateLimits:{primary:hours}},{rateLimits:{primary:week(null)}}])
    assert.equal(weeklyRemaining(unreadable),null)
  const dir = mkdtempSync(join(tmpdir(),'weekly-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const server = (name,answer)=>{
    const path = join(dir,name+'.mjs')
    writeFileSync(path,`import { createInterface } from 'node:readline'
const say = m => console.log(JSON.stringify(m))
createInterface({input:process.stdin}).on('line',line => {
  const m = JSON.parse(line)
  if (m.id === 1) { console.log('noise'); say({id:1,result:{}}) }
  if (m.method === 'account/rateLimits/read') { ${answer} }
})`)
    return [process.execPath,[path]]
  }
  assert.equal((await readCodexLimits(15,server('ok',`say({id:2,result:{rateLimits:{secondary:{usedPercent:81,windowDurationMins:10080}}}})`))).week,19)
  assert.equal(await readCodexLimits(15,server('error',`say({id:2,error:{message:'not logged in'}})`)),null)
  assert.equal(await readCodexLimits(1,server('silent','')),null)
  assert.equal(await readCodexLimits(5,[join(dir,'missing'),[]]),null)
})

test('work follows the weekly limits that are left',async t=>{
  const auto = {...managed,claude:{...managed.claude,remainingPercent:'auto'},codex:{...managed.codex,remainingPercent:'auto'}}
  const start = readings=>{
    const f = managedFixture(t), prompts = [], reads = []
    writeFileSync(join(f.local,'config.json'),JSON.stringify(auto))
    const readWeekly = async provider=>{ reads.push(provider); return readings[provider].length > 1 ? readings[provider].shift() : readings[provider][0] }
    const fake = team({plan:{tasks:[doc],routes:{docs:{provider:'codex',tier:'economic'}}}})
    const execute = (dir,command,seconds,prompt,detail)=>{ if (isManager(prompt)) prompts.push(prompt); return fake(dir,command,seconds,prompt,detail) }
    return {...f,prompts,reads,go:(...args)=>f.call(args,execute,{},{readWeekly})}
  }
  // Codex proposed itself, but the planning call already used up its small share.
  const low = start({claude:[52],codex:[3]})
  const done = await low.go(...managerGoal,'--execute')
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.equal(done.tasks[0].runs[0].provider,'claude')
  assert.deepEqual(done.tasks[0].runs[0].route.adjusted,['balance'])
  assert.match(low.prompts[0],/in proportion to the weekly limit that is left: claude 52%, codex 3%/)
  assert.deepEqual(low.events.filter(e=>e.phase === 'limits'),[{phase:'limits',limits:{claude:52,codex:3}}])
  // One reading covers planning and the first task; a resumed queue reads again.
  assert.deepEqual(low.reads,['claude','codex'])
  const later = start({claude:[52],codex:[60,1]})
  const saved = await later.go(...managerGoal,'--prepare')
  assert.equal((await later.go('resume',saved.id,'--execute')).tasks[0].runs[0].provider,'claude')
  assert.equal(later.reads.length,4)
  // Unknown limits keep the even split, and an empty limit pauses its provider.
  const unknown = start({claude:[null],codex:[null]})
  assert.equal((await unknown.go(...managerGoal,'--execute')).tasks[0].runs[0].provider,'codex')
  assert.match(unknown.prompts[0],/roughly 50\/50/)
  const empty = start({claude:[0],codex:[40]})
  const report = await empty.go('quota')
  assert.deepEqual(report.providers.map(p=>[p.remainingPercent,p.remainingSource,p.blockers]),[[0,'live',['paused']],[40,'live',[]]])
  assert.deepEqual(report.routes,{economic:'codex',standard:'codex',powerful:'codex'})
  // Previews and health stay offline.
  const offline = start({claude:[1],codex:[1]})
  await offline.go(...managerGoal)
  await offline.go('health')
  assert.deepEqual(offline.reads,[])
})

test('a used-up limit of some hours is shown and gives the work to the other provider until it is renewed',async t=>{
  const auto = {...managed,claude:{...managed.claude,remainingPercent:'auto',manager:{primary:'mock'}},codex:{...managed.codex,remainingPercent:'auto'}}
  const soon = new Date(Date.now()+3600000).toISOString(), past = new Date(Date.now()-60000).toISOString()
  const start = (codex,claude = {week:50,short:{remaining:80,minutes:300,resets:soon}})=>{
    const f = managedFixture(t), models = []
    writeFileSync(join(f.local,'config.json'),JSON.stringify(auto))
    const fake = team({plan:{tasks:[doc],routes:{docs:{provider:'codex',tier:'economic'}}}})
    const execute = (dir,command,seconds,prompt,detail)=>{
      if (isManager(prompt)) models.push(modelOf(command))
      return fake(dir,isManager(prompt) ? [command[0],[...command[1],'read-only']] : command,seconds,prompt,detail)
    }
    return {...f,models,go:(...args)=>f.call(args,execute,{},{readWeekly:async provider=>({codex,claude})[provider]})}
  }
  const spent = start({week:70,short:{remaining:0,minutes:300,resets:soon}})
  const done = await spent.go(...managerGoal,'--execute')
  assert.equal(done.result,'success',JSON.stringify(done.stop))
  assert.deepEqual([spent.models,done.tasks[0].runs[0].provider],[['mock','mock'],'claude'])
  const [event] = spent.events.filter(e=>e.phase === 'limits')
  assert.deepEqual([event.limits,event.short.codex.remaining],[{claude:50,codex:70},0])
  assert.match(progressLine(event,'tr'),/ChatGPT %70\. Claude, 5 saatlik limit: %80\. ChatGPT, 5 saatlik limit: %0, yenilenme \d\d:\d\d$/)
  const report = await spent.go('quota')
  assert.deepEqual(report.providers.map(p=>[p.remainingPercent,p.shortLimit.remaining,p.blockers]),[[50,80,[]],[70,0,['short-limit']]])
  assert.equal(report.routes.standard,'claude')
  assert.match(readableText(report,'tr'),/ChatGPT +%70  \(5 saatlik limit: %0, yenilenme \d\d:\d\d; iş almıyor: kısa süreli limit doldu\)/)
  // Renewed since it was read, or nearly used up: work goes on.
  for (const short of [{remaining:0,minutes:300,resets:past},{remaining:1,minutes:300,resets:soon},null])
    assert.deepEqual((await start({week:70,short}).go('quota')).providers[1].blockers,[])
  // Both used up: nothing starts, and the message names quota.
  const none = start({week:70,short:{remaining:0,minutes:300,resets:null}},{week:50,short:{remaining:0,minutes:300,resets:soon}})
  await assert.rejects(none.go(...managerGoal,'--execute'),/No eligible/)
  assert.deepEqual((await none.go('quota')).routes,{economic:null,standard:null,powerful:null})
})

test('a provider may run ahead of the other in proportion to its limit',async t=>{
  const {routeTask} = await import('./plan.mjs')
  const dir = mkdtempSync(join(tmpdir(),'share-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const log = join(dir,'history.jsonl')
  writeFileSync(log,Array.from({length:4},()=>JSON.stringify({action:'task',provider:'claude',estimatedUnits:8})).join('\n')+'\n')
  const task = {instruction:'Add a regression test assertion',files:['tests/test_time.gd']}
  const used = (claude,codex)=>routeTask(task,{log,env:{},config:{...config,claude:{...config.claude,remainingPercent:claude},
    codex:{...config.codex,remainingPercent:codex}}},{provider:'claude',tier:'economic'}).provider
  // Claude is 32 units ahead: too much for equal limits, right when Codex has almost nothing left.
  assert.equal(used(50,50),'codex')
  assert.equal(used(null,null),'codex')
  assert.equal(used(52,3),'claude')
  assert.equal(used(3,52),'codex')
  for (const bad of [-1,101,'50','full']) assert.throws(()=>used(bad,50),/Invalid remainingPercent/)
})

test('the Claude limits are read from the /usage reply only',async t=>{
  const reply = (result,extra)=>JSON.stringify({type:'result',is_error:false,result,...extra})
  const text = 'Current session: 11% used\n\nCurrent week (all models): 48% used · day 7 of 7\nCurrent week (Opus): 90% used'
  assert.deepEqual(claudeLimits(reply(text)),{week:52,short:{remaining:89,minutes:300,resets:null}})
  assert.deepEqual(claudeLimits(reply('Current week (all models): 100% used')),{week:0,short:null})
  for (const [shown,hour,minute] of [['1am',1,0],['12:30pm',12,30],['12am',0,0]])
    assert.equal(claudeLimits(reply(`Current session: 100% used · 3h 26m of 5h · resets Jan 1, 2027, ${shown} (Europe/Istanbul)`)).short.resets,
      new Date(2027,0,1,hour,minute).toISOString())
  assert.equal(claudeLimits(reply('Current session: 11% used')).week,null)
  for (const unreadable of ['','text',reply('Unknown command: /usage'),reply(undefined),reply(text,{is_error:true})])
    assert.equal(claudeLimits(unreadable),null)
  const dir = mkdtempSync(join(tmpdir(),'usage-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path = join(dir,'cli.mjs')
  writeFileSync(path,`let s = ''; process.stdin.on('data',d => s += d).on('end',() => console.log(s === '/usage' ? ${JSON.stringify(reply(text))} : '{}'))`)
  assert.equal((await readClaudeLimits(15,[process.execPath,[path]])).week,52)
  assert.equal(await readClaudeLimits(5,[join(dir,'missing'),[]]),null)
})

test('a worker keeps its edit tools and a read-only Claude has none',()=>{
  const tools = readOnly=>{ const args = worker({provider:'claude',model:'m',readOnly})[1]; return args[args.indexOf('--tools')+1] }
  assert.equal(tools(false),'Read,Glob,Grep,Edit,Write')
  assert.equal(tools(true),'Read,Glob,Grep')
  for (const readOnly of [false,true]) assert.deepEqual(worker({provider:'claude',model:'m',readOnly})[2],
    {CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'})
})

const claudeReply = (result,extra = {})=>JSON.stringify({type:'result',result,is_error:false,num_turns:3,
  usage:{input_tokens:2,cache_creation_input_tokens:100,cache_read_input_tokens:50,output_tokens:9},...extra})
const codexReply = text=>[{type:'thread.started'},{type:'item.completed',item:{type:'agent_message',text:'working'}},
  {type:'item.completed',item:{type:'agent_message',text}},
  {type:'turn.completed',usage:{input_tokens:200,cached_input_tokens:150,output_tokens:7}}].map(e=>JSON.stringify(e)).join('\n')

test('CLI envelopes give the final reply, real token counts and hidden errors',async()=>{
  assert.deepEqual(unwrap('claude',claudeReply('hi')),{text:'hi',failed:false,usage:{input:152,cached:50,output:9,turns:3}})
  assert.deepEqual(unwrap('codex','cut off line}\n'+codexReply('hi')),{text:'hi',failed:false,usage:{input:200,cached:150,output:7,turns:1}})
  for (const plain of ['','{"status":"complete","summary":"x"}','text']) {
    assert.equal(unwrap('claude',plain),null)
    assert.equal(unwrap('codex',plain),null)
  }
  const go = async (provider,stdout,capture = 100)=>{
    const detail = {capture}
    const result = await runAi(async (_,__,___,____,d)=>{ d.stdout = stdout; d.stderr = ''; return 'success' },'.',provider,[],1,'x',detail)
    return {result,detail}
  }
  const limited = await go('claude',claudeReply('usage limit reached',{is_error:true}))
  assert.equal(limited.result,'failed')
  assert.equal(failureReason(limited.result,limited.detail).kind,'quota')
  const codexError = await go('codex',JSON.stringify({type:'turn.failed',error:{message:'usage limit reached'}}))
  assert.equal(failureReason(codexError.result,codexError.detail).kind,'quota')
  assert.equal((await go('claude',claudeReply('x'.repeat(101)))).detail.truncated,true)
})

test('usage is recorded for each call and reported by quota',async t=>{
  const {call,local} = managedFixture(t)
  const fake = team({plan:{tasks:[doc],routes:{docs:{provider:'claude',tier:'economic'}}}})
  const result = await call([...managerGoal,'--execute'],async (dir,command,seconds,prompt,detail)=>{
    const outcome = await fake(dir,command,seconds,prompt,detail)
    if (prompt) detail.stdout = command[1][0] === '-p' ? claudeReply(detail.stdout) : codexReply(detail.stdout)
    return outcome
  })
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.equal(result.tasks[0].runs[0].usage.input,152)
  const {tokens,attempts} = await call(['quota'])
  assert.equal(attempts,3)
  assert.deepEqual(tokens.map(x=>[x.purpose,x.calls,x.averageInput,x.averageCached]).sort(),
    [['manager-plan',1,200,150],['manager-review',1,200,150],['worker',1,152,50]])
  assert.deepEqual(measured([]),[])
  assert.equal(existsSync(join(local,'lock')),false)
})

test('workers get the project rules in the prompt, and Codex also the scoped files',t=>{
  const {cwd} = fixture(t)
  const task = {files:['tests/test_time.gd','tests/test_new.gd']}
  const names = provider=>embeddedFiles(cwd,task,provider).map(f=>f.path)
  assert.deepEqual(names('claude'),['AGENTS.md','CLAUDE.md'])
  assert.deepEqual(names('codex'),['CLAUDE.md','tests/test_time.gd'])
  writeFileSync(join(cwd,'tests/test_time.gd'),'password = "abcdefghijklmnop"\n')
  writeFileSync(join(cwd,'CLAUDE.md'),'x'.repeat(24001))
  assert.deepEqual(names('codex'),[])
})

test('a worker that claims completion without edits gets one correction',async t=>{
  const {call} = managedFixture(t)
  let n = 0
  const result = await call([...managerGoal,'--execute'],async (dir,command,seconds,prompt,detail)=>{
    if (prompt && !isManager(prompt) && n++ === 0) { Object.assign(detail,{exitCode:0,stdout:completed('Done')}); return 'success' }
    return team({plan:{tasks:[doc]}})(dir,command,seconds,prompt,detail)
  })
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.equal(result.tasks[0].correction.source,'worker')
})

test('route proposals respect balance and eligibility',async t=>{
  const {routeTask} = await import('./plan.mjs')
  const dir = mkdtempSync(join(tmpdir(),'route-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const log = join(dir,'history.jsonl')
  const task = {instruction:'Add a regression test assertion',files:['tests/test_time.gd']}
  writeFileSync(log,JSON.stringify({action:'task',provider:'claude',estimatedUnits:8})+'\n'+
    JSON.stringify({action:'task',provider:'claude',estimatedUnits:8})+'\n')
  const balanced = routeTask(task,{config,log,env:{}},{provider:'claude',tier:'economic'})
  assert.equal(balanced.provider,'codex')
  assert.deepEqual(balanced.route.adjusted,['balance'])
  const ineligible = routeTask(task,{config,log,env:{ANTHROPIC_API_KEY:'x'}},{provider:'claude',tier:'economic'})
  assert.equal(ineligible.provider,'codex')
  assert.deepEqual(ineligible.route.adjusted,['provider-ineligible'])
  assert.equal(routeTask(task,{config,log,env:{}}).route.source,'rules')
})

// ---- GUT output: expected errors and Godot's exit-time leak report -------------------------
const leak = 'ERROR: 1 resources still in use at exit (run with --verbose for details).'
const gutRun = '= Run Summary\nTotals\n------\nScripts 1\nTests                 9\nPassing Tests         9\n---- All tests passed! ----\n'

test('only the exit leak report after the GUT summary is tolerated',()=>{
  assert.deepEqual(gutOutputErrors(gutRun+leak+'\r\n   at: clear (core/io/resource.cpp:810)\nexit=0\n'),{failed:false,exitLeaks:1})
  assert.deepEqual(gutOutputErrors(gutRun+'ERROR: 12 resources still in use at exit (run with --verbose for details).\n'),{failed:false,exitLeaks:1})
  for (const out of [
    leak+'\n'+gutRun,                                                  // before the summary
    gutRun+'ERROR: SaveManager: cannot write user://x.tmp\n',          // any other error after it
    gutRun+'SCRIPT ERROR: Invalid call. Nonexistent function\n',
    gutRun+'ERROR: 1 resources still in use at exit (run with --verbose for details). extra\n',
    gutRun+'  '+leak+' Failed to load\n',
    leak                                                               // no summary at all
  ]) assert.equal(gutOutputErrors(out).failed,true,out)
  assert.equal(gutOutputErrors(gutRun,leak).failed,true,'stderr is never filtered')
  assert.deepEqual(gutOutputErrors(gutRun),{failed:false,exitLeaks:0})
  const rid = "ERROR: 2 RID allocations of type 'P11GodotArea2D' were leaked at exit.\n"
  assert.deepEqual(gutOutputErrors(gutRun+rid+leak+'\n'),{failed:false,exitLeaks:2})
  for (const bad of [rid+gutRun,gutRun+rid.trim()+' extra\n',gutRun+rid.replace('leaked','lost')])
    assert.equal(gutOutputErrors(bad).failed,true)
})

test('an exit leak report no longer blocks a passing targeted GUT run',async t=>{
  const {call,planner,base,git} = fixture(t)
  const fake = out => async(dir,command,seconds,prompt,detail)=>{
    detail.exitCode = 0
    if (prompt) {
      writeFileSync(join(dir,'tests/test_time.gd'),'# changed\n')
      detail.stdout = completed('Added an assertion')
    } else if (command[1].includes('--import')) detail.godotImportScan = {complete:true,errors:[]}
    else {
      assert.equal(command[1].at(-1),'-gfailure_error_types=engine,gut,push_error')
      detail.stdout = out
    }
    return 'success'
  }
  const task = {...regression,dependsOn:[]}
  const ok = await call(['resume',(await call([...goal,'--prepare'],planner([task]))).id,'--execute'],
    fake(passing+leak+'\nexit=0  full log: .test-output/gut_last.log (80 lines)\n'))
  assert.equal(ok.result,'success',JSON.stringify(ok.stop))
  assert.deepEqual(ok.tasks[0].tests,[{selector:'test_time',result:'success',exitCode:0,count:1,passing:1,exitLeaks:1}])
  assert.equal(git(['rev-list','--count',`${base}..${ok.branch}`]).trim(),'1')
  assert.equal((await call(['resume',ok.id])).result,'preview')
  const bad = await call(['resume',(await call([...goal,'--prepare'],planner([task]))).id,'--execute'],
    fake(passing+'ERROR: Condition "!playback" is true.\n'))
  assert.equal(bad.result,'blocked')
  assert.equal(bad.tasks[0].tests[0].result,'unverified')
})

// ---- Project independence ---------------------------------------------------------------
import { loadProjects, selectProject, normalizeProject, describeProjects, toolsFor } from './project.mjs'
import { sensitiveFile } from './goal-plan.mjs'
import { filterGut } from './process.mjs'
import { goalCommand } from './goal.mjs'

test('projects register by name, default sensibly and reject unsafe settings',t=>{
  const home = mkdtempSync(join(tmpdir(),'projects-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const a = join(home,'a'), b = join(home,'b')
  writeFileSync(join(home,'project.json'),JSON.stringify({root:a}))
  assert.deepEqual(loadProjects(home).projects.map(p=>[p.name,p.root]),[['default',a]])
  writeFileSync(join(home,'projects.json'),JSON.stringify({projects:{one:{root:a},two:{root:b,editableDirs:['src'],
    sensitive:['^src/net/'],gutDirs:['res://test'],gutScript:'addons/gut/gut_cmdln.gd',visual:'tools/look.sh'}}}))
  const registry = loadProjects(home)
  assert.equal(registry.default,null)
  assert.throws(()=>selectProject(registry),/--project/)
  assert.equal(selectProject(registry,'two').editableDirs[0],'src')
  assert.throws(()=>selectProject(registry,'three'),/Unknown project/)
  writeFileSync(join(home,'projects.json'),JSON.stringify({default:'one',projects:{one:{root:a}}}))
  assert.equal(selectProject(loadProjects(home)).name,'one')
  for (const bad of [{root:'relative'},{root:a,editableDirs:['addons']},{root:a,editableDirs:['../x']},
    {root:a,sensitive:['(']},{root:a,gutScript:'../gut.gd'},{root:a,visual:'C:/x.sh'},{root:a,extra:1},
    {root:a,gutDirs:['res://../x']}])
    assert.throws(()=>normalizeProject('p',bad),JSON.stringify(bad))
  assert.throws(()=>normalizeProject('Bad Name',{root:a}),/name/)
  const view = describeProjects({default:'one',projects:[normalizeProject('one',{root:a})]},()=>false)
  assert.deepEqual([view[0].godotProject,view[0].gut,view[0].default],[false,false,true])
  assert.equal(toolsFor({godot:mockGodot},normalizeProject('one',{root:a}),{}).godot,mockGodot)
  assert.equal(toolsFor({godot:mockGodot},normalizeProject('one',{root:a}),{GODOT:'C:/env/godot.exe'}).godot,'C:/env/godot.exe')
})

test('editable scope and risk follow the project, not one game layout',()=>{
  for (const file of ['src/player/player.gd','game/ui/hud.tscn','main.gd','levels/one.json','test/test_x.gd'])
    assert.equal(allowedPath(file),true,file)
  for (const file of ['addons/gut/gut.gd','tools/x.gd','build/x.gd','assets/x.json','project.godot','.godot/x.gd','src/a.png'])
    assert.equal(allowedPath(file),false,file)
  const scoped = normalizeProject('p',{root:mockGodot.replace(/[^/]*$/,''),editableDirs:['src','test'],sensitive:['^src/net/']})
  assert.equal(allowedPath('src/a.gd',scoped),true)
  assert.equal(allowedPath('game/a.gd',scoped),false)
  assert.equal(allowedPath('main.gd',scoped),false)
  assert.equal(allowedPath('README.md',scoped),true)
  assert.equal(sensitiveFile('src/net/peer.gd',scoped),true)
  assert.equal(sensitiveFile('src/net/peer.gd'),false)
  const task = {id:'fix',instruction:'Fix an off-by-one in the peer list',dependsOn:[],files:['src/net/peer.gd','test/test_peer.gd'],
    maxChangedFiles:2,gut:['test_peer'],risk:'routine'}
  assert.equal(validatePlan({tasks:[task]},1)[0].risk,'routine')
  assert.equal(validatePlan({tasks:[task]},1,scoped)[0].risk,'high')
  assert.throws(()=>validatePlan({tasks:[{...task,files:['game/x.gd']}]},1,scoped),/allowed paths/)
})

test('GUT output is read from both streams like a 2>&1 wrapper',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'gut-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const out = new PassThrough(), err = new PassThrough()
  const detail = {log:join(dir,'logs','run.log')}
  const done = filterGut([out,err],detail)
  out.write('Godot Engine v4\n* test_a\n')
  err.write('ERROR: expected failure the test asserted\n   at: push_error\n')
  out.write('SCRIPT ERROR: Parse Error: bad token\n')
  out.write('\n==============================================\n= Run Summary\n==============================================\n\nTests 2\nPassing Tests 2\n')
  out.end()
  err.write('ERROR: 1 resources still in use at exit (run with --verbose for details).\n')
  err.end()
  await done
  assert.equal(detail.stdout,'5:SCRIPT ERROR: Parse Error: bad token\n= Run Summary\nTests 2\nPassing Tests 2\n'+
    'ERROR: 1 resources still in use at exit (run with --verbose for details).\n')
  assert.deepEqual(gutOutputErrors(detail.stdout),{failed:true,exitLeaks:1})
  assert.match(readFileSync(detail.log,'utf8'),/expected failure the test asserted/)
  const big = new PassThrough(), small = {}
  const ended = filterGut([big],small,40)
  big.end('= Run Summary\n'+'x'.repeat(60)+'\n')
  await ended
  assert.equal(small.truncated,true)
  // The totals of a long summary come last and are kept.
  const long = new PassThrough(), cut = {}
  const over = filterGut([long],cut,200)
  long.end('= Run Summary\n'+'[Failed]: wrong value\n'.repeat(300)+'Tests 40\nPassing Tests 3\nFailing Tests 37\n')
  await over
  assert.equal(cut.truncated,true)
  assert.match(cut.stdout,/^= Run Summary\n[^]*Tests 40\nPassing Tests 3\nFailing Tests 37\n$/)
  assert.ok(cut.stdout.length < 1200)
})

test('cold import tolerance is generic and still demands a clean second import',async()=>{
  const cold = 'ERROR: Unable to open file: res://.godot/imported/icon.svg-'+'b'.repeat(32)+'.ctex.\n'+
    "ERROR: Cannot open file 'res://.godot/imported/Inter-Bold.ttf-"+'c'.repeat(32)+".fontdata'.\n"+
    'ERROR: Failed loading resource: res://ui/main_theme.tres.\n'+
    'ERROR: res://ui/main_theme.tres:3 - Parse Error: [ext_resource] referenced non-existent resource at: res://ui/fonts/Inter-Bold.ttf.\n'+
    "ERROR: Error loading custom project theme 'res://ui/main_theme.tres'\n"
  for (const [first,second,ok] of [[cold,'',true],[cold,cold,false],[cold+'ERROR: Something else broke\n','',false],
    ['ERROR: Failed loading resource: res://ui/main_theme.tres.\n','',false]]) {
    const result = {}
    let calls = 0
    const execute = (_,cmd,seconds,input,detail)=>run(process.cwd(),[process.execPath,['-e',
      'process.stderr.write('+JSON.stringify(calls++ ? second : first)+')']],5,input,detail)
    const checked = verifyImport(process.cwd(),result,execute,true,()=>{},{godot:mockGodot})
    if (ok) { await checked; assert.equal(result.initialImport.reason,'uncached-project-ui') }
    else await assert.rejects(checked,/emitted errors/)
  }
})

test('queues remember their project and resume only there',async t=>{
  const {cwd,local,planner,call} = fixture(t)
  const prepared = await call([...goal,'--prepare'],planner())
  assert.equal(prepared.project,'default')
  const saved = JSON.parse(readFileSync(join(local,'queues',prepared.id+'.json'),'utf8'))
  assert.deepEqual(saved.project,{name:'default',root:normalizeProject('default',{root:cwd}).root})
  const other = normalizeProject('other',{root:join(cwd,'elsewhere')})
  const resume = findProject => goalCommand({action:'resume',arg:prepared.id,values:{},project:other,findProject,local})
  assert.equal((await resume(()=>normalizeProject('default',{root:cwd}))).tasks[0].status,'pending')
  await assert.rejects(resume(()=>normalizeProject('default',{root:join(cwd,'moved')})),/root moved/)
  await assert.rejects(resume(name=>{ throw Error('Unknown project '+name) }),/Unknown project default/)
  assert.equal((await call(['projects'])).projects[0].godotProject,true)
})

test('health adds LFS and visual probes only for projects that use them',async t=>{
  const {cwd} = fixture(t)
  const names = async () => (await main(['health'],cwd,assert.fail,{},{gitRun:(_,args)=>args[0]==='lfs'?'':'' ,isFile:()=>true}))
    .issues.map(i=>i.name)
  assert.deepEqual(await names(),[])
  writeFileSync(join(cwd,'.gitattributes'),'*.png filter=lfs diff=lfs merge=lfs -text\n')
  assert.deepEqual(await names(),['lfs'])
})

// ---- Wrapped JSON replies -----------------------------------------------------------------
import { parseReply } from './sanitize.mjs'

test('replies may be wrapped in one fence or a sentence, never ambiguous',()=>{
  assert.deepEqual(parseReply('{"status":"complete","summary":"x"}'),{status:'complete',summary:'x'})
  assert.deepEqual(parseReply('Done.\n```json\n{"status":"complete","summary":"x"}\n```\n'),{status:'complete',summary:'x'})
  assert.deepEqual(parseReply('```\n{"a":1}\n```'),{a:1})
  assert.deepEqual(parseReply('I added the test. {"status":"complete","summary":"x"}'),{status:'complete',summary:'x'})
  for (const text of ['','no json here','{broken','```json\n{"a":1}\n```\n```json\n{"a":2}\n```','{"a":1} and {"b":2}',undefined])
    assert.equal(parseReply(text),undefined,String(text))
})

test('a fenced worker reply completes; an unreadable one is kept as a redacted sample',async t=>{
  const {call,planner} = fixture(t)
  const fake = stdout => async (dir,command,seconds,prompt,detail)=>{
    detail.exitCode = 0
    writeFileSync(join(dir,'README.md'),'corrected\n')
    detail.stdout = stdout
    return 'success'
  }
  const ok = await call(['resume',(await call([...goal,'--prepare'],planner())).id,'--execute'],
    fake('Fixed it.\n```json\n{"status":"complete","summary":"Fixed the typo"}\n```\n'))
  assert.equal(ok.result,'success',JSON.stringify(ok.stop))
  assert.equal(ok.tasks[0].summary,'Fixed the typo')
  assert.equal(ok.tasks[0].runs[0].responseStatus,'complete')
  const bad = await call(['resume',(await call([...goal,'--prepare'],planner())).id,'--execute'],
    fake('All done, I fixed the README. token=hunter2 '+'x'.repeat(900)))
  assert.equal(bad.result,'blocked')
  const sample = bad.tasks[0].worker.responseSample
  assert.ok(sample.length <= 300 && !sample.includes('hunter2'),sample)
  const report = await call(['diagnose',bad.id])
  assert.equal(report.reason,'incomplete-or-unverified')
  assert.equal(report.responseSample,sample)
})

test('a fenced manager review is accepted; an unreadable one blocks with a sample',async t=>{
  const {call} = managedFixture(t)
  const fenced = team({plan:{tasks:[doc]}})
  const wrap = (base, wrapper) => async (dir,command,seconds,prompt,detail)=>{
    const status = await base(dir,command,seconds,prompt,detail)
    if (isManager(prompt) && prompt.includes('reviewing one worker change')) detail.stdout = wrapper(detail.stdout)
    return status
  }
  const ok = await call([...managerGoal,'--execute'],wrap(fenced,s=>'Looks good.\n```json\n'+s+'\n```'))
  assert.equal(ok.result,'success',JSON.stringify(ok.stop))
  assert.equal(ok.tasks[0].managerReview.decision,'accept')
  const bad = await call([...managerGoal,'--execute'],wrap(fenced,()=>'I think it is fine overall.'))
  assert.equal(bad.result,'blocked')
  assert.match(bad.stop.message,/no verifiable decision/)
  assert.match(bad.tasks[0].managerResponseSample,/fine overall/)
})

test('diagnose reports a removed worktree and branch instead of pointing at them',async t=>{
  const {call,git,cwd,submit} = submitFixture(t,[{...regression,instruction:'Run targeted GUT',
    files:[],maxChangedFiles:0,dependsOn:[]}])
  const result = await call([...submit,'--execute'],async (_,cmd,seconds,prompt,detail)=>{
    detail.exitCode = 0
    detail.godotImportScan = {complete:true,errors:[{stream:'stderr',marker:'ERROR:'}]}
    return 'success'
  })
  const kept = await call(['diagnose',result.id])
  assert.deepEqual(kept.preserved,{worktree:true,branch:true})
  assert.match(kept.next,/preserved worktree/)
  git(['worktree','remove','--force',result.worktree],cwd)
  const branchOnly = await call(['diagnose',result.id])
  assert.deepEqual(branchOnly.preserved,{worktree:false,branch:true})
  assert.match(branchOnly.next,/worktree was removed.*branch/)
  assert.equal(branchOnly.reason,'error-markers')
  git(['branch','-D',result.branch],cwd)
  const gone = await call(['diagnose',result.id])
  assert.deepEqual(gone.preserved,{worktree:false,branch:false})
  assert.match(gone.next,/worktree and branch were removed/)
  assert.doesNotMatch(JSON.stringify(gone),/preserved (worktree|diff)/)
  const fresh = await call(['diagnose',(await call([...submit,'--prepare'])).id])
  assert.deepEqual(fresh.preserved,{worktree:null,branch:false})
  assert.equal(fresh.state,'pending')
  assert.match(fresh.next,/saved plan/)
})

test('a job can be named by the start of its ID or as the last one',async t=>{
  const {call,local} = managedFixture(t)
  await assert.rejects(call(['summary','last']),/no saved job yet/)
  const queue = join(local,'queues'), ids = ['abcd1111','abcd2222','ffff3333'].map(start=>`${start}-0000-4000-8000-000000000000`)
  const saved = await call([...managerGoal,'--prepare'],team({plan:{tasks:[doc]}}))
  for (const name of ['last','son',saved.id.slice(0,8),saved.id]) {
    assert.equal((await call(['summary',name])).id,saved.id,name)
    assert.equal((await call(['diagnose',name])).id,saved.id,name)
  }
  const done = await call(['resume','last','--execute'],team({plan:null}))
  assert.deepEqual([done.id,done.result],[saved.id,'success'])
  for (const id of ids) writeFileSync(join(queue,`${id}.json`),'{}')
  writeFileSync(join(queue,`${ids[2]}.json.backup-1`),'{}')
  assert.equal(findQueue(local,'abcd1'),ids[0])
  assert.equal(findQueue(local,'ffff'),ids[2])
  assert.throws(()=>findQueue(local,'abcd'),/Several saved jobs/)
  assert.throws(()=>findQueue(local,'9999999999'),/No saved job starts with/)
  // Too short or no ID at all: left to the command, which refuses it.
  for (const name of ['abc','../config','ABCD1']) assert.equal(findQueue(local,name),name)
  await assert.rejects(call(['summary','../config']),/valid queue ID/)
  // Removing takes a real name, never "the last one".
  for (const name of ['last','son']) await assert.rejects(call(['clean',name,'--execute']),/by its ID/)
  assert.ok(existsSync(done.worktree))
  assert.equal((await call(['clean',saved.id.slice(0,8)])).items[0].id,saved.id)
})

test('summary, diagnose and history know when a job is merged or its copy is gone',async t=>{
  const {call,git,cwd} = managedFixture(t)
  const done = await call([...managerGoal,'--execute'],team({plan:{tasks:[doc]}}))
  const id = done.id.slice(0,8), text = async ()=>(await call(['summary',id])).text
  const job = async ()=>(await call(['history'])).jobs[0]
  assert.match(await text(),/^SUCCESS[^]*Next: Review the branch\. To join it with your project, tested first: node cli\.mjs merge \w{8} --execute$/)
  assert.ok((await text()).includes(`\n${managerGoal[1]}\n`))
  assert.deepEqual([(await job()).goal,(await job()).state,(await job()).merged],[managerGoal[1],'success',false])
  assert.ok(Date.now()-Date.parse((await job()).created) < 600000)
  git(['merge','-q','--ff-only',done.branch])
  assert.match(await text(),/already merged\. To remove its working copy: node cli\.mjs clean --execute$/)
  assert.equal((await job()).merged,true)
  await call(['clean','--execute'])
  const after = await text()
  assert.match(after,/Next: Nothing, this job is already merged\.$/)
  assert.ok(after.includes(`git -C "${cwd.replaceAll('\\','/')}" diff`) && !after.includes('Branch:'))
  assert.match(readableText(await call(['diagnose',id])),/^DONE: [^]*already merged/)
  // Work that was never finished and whose copy is gone cannot be continued.
  const open = await call([...managerGoal,'--execute'],team({plan:{tasks:[{...doc,id:'other',risk:'high'}]}}))
  await call(['clean',open.id,'--execute'])
  assert.match((await call(['summary',open.id])).text,/^APPROVAL[^]*Start a new goal instead\.$/)
  assert.match(readableText(await call(['diagnose',open.id]),'tr'),/yeni bir hedef ver\.$/)
})

test('help, mistyped commands and options lead to the right command',async t=>{
  const {call,local} = fixture(t)
  const help = await call([])
  for (const args of [['help'],['--help'],['-h'],['summary','--help']]) assert.equal((await call(args)).text,help.text)
  for (const name of ['manage','resume','summary','list','clean','health']) assert.ok(help.text.includes(name),name)
  writeFileSync(join(local,'config.json'),JSON.stringify({...config,language:'tr'}))
  assert.match((await call(['help'])).text,/^Kullanım:/)
  const message = async args=>{ try { await call(args) } catch (error) { return error.message } }
  assert.equal(await message(['sumary']),'Unknown command "sumary". Did you mean "summary"?')
  assert.equal(await message(['something']),'Unknown command "something"')
  assert.equal(await message(['health','--projct','x']),'Unknown option "--projct". Did you mean "--project"?')
  assert.equal(await message(['health','--project']),'Check the value of "--project"')
  assert.ok(!(await message(['\u001b[31mred'])).includes('\u001b'))
  assert.match(errorText(await message(['sumary']),'tr'),/^"sumary" diye bir komut yok\. "summary" mi demek istedin\?\nBütün komutlar: /)
  assert.equal(errorText('Something new'),'Something new')
  // Every known command gets past the name check.
  for (const name of commands.filter(name=>name !== 'help')) assert.doesNotMatch(await message([name]) ?? '',/Unknown command/)
  assert.equal(new Set(optionNames).size,optionNames.length)
})

// ---- Merging -------------------------------------------------------------------------------
async function finished(t) {
  const f = managedFixture(t)
  const free = {...regression,dependsOn:[]}
  const make = async task => {
    const result = await f.call([...managerGoal,'--execute'],team({plan:{tasks:[task],approvals:{[task.id]:'ok'}}}))
    assert.equal(result.result,'success',JSON.stringify(result.stop))
    return result
  }
  const ran = []
  // Import and GUT as in a job, and what each was started for.
  const tools = (gut = passing, also = ()=>{}) => async (dir,command,_,prompt,detail)=>{
    assert.equal(prompt,undefined)
    const importing = command[1].includes('--import')
    ran.push({dir,what:importing ? 'import' : command[1].find(arg=>arg.startsWith('-gselect='))})
    Object.assign(detail,{exitCode:0,stdout:importing ? '' : gut,...(importing ? {godotImportScan:{complete:true,errors:[]}} : {})})
    also()
    if (!importing && gut !== passing) { detail.exitCode = 1; return 'failed' }
    return 'success'
  }
  const head = ()=>f.git(['rev-parse','HEAD']).trim()
  const copies = ()=>f.git(['worktree','list','--porcelain']).includes('merge-')
  return {...f,docs:()=>make(doc),tests:()=>make(free),tools,ran,head,copies}
}

test('a job on top of the same commit is merged without testing it again, and nothing else is touched',async t=>{
  const f = await finished(t), job = await f.docs()
  writeFileSync(join(f.cwd,'tests/test_time.gd'),'# my own edit\n')
  const preview = await f.call(['merge',job.id.slice(0,8)])
  assert.deepEqual([preview.result,preview.dryRun,preview.into,preview.files],['preview',true,'main',['README.md']])
  assert.equal(f.head(),f.base)
  const done = await f.call(['merge',job.id,'--execute'])
  assert.deepEqual([done.result,done.testedBefore,done.head],['success',true,f.head()])
  assert.equal(readFileSync(join(f.cwd,'README.md'),'utf8').trim(),'corrected')
  assert.equal(readFileSync(join(f.cwd,'tests/test_time.gd'),'utf8'),'# my own edit\n')
  assert.equal(f.git(['log','-1','--format=%an %P %s']).trim(),`Mock ${f.base} ${job.head} Merge: Correct project documentation and improve test coverage`)
  assert.equal(f.copies(),false)
  assert.equal(f.git(['branch','--list',job.branch]).trim() !== '',true)
  await assert.rejects(f.call(['merge',job.id]),/already merged/)
  for (const report of [preview,done]) for (const language of ['en','tr'])
    assert.ok(!/undefined|null|NaN|\[object/.test(readableText(report,language)))
  assert.match(readableText(done),/DONE: the work is on main now[^]*Nothing was pushed/)
  assert.equal((await f.call(['clean'])).items[0].result,'would-remove')
})

test('several jobs are joined and tested together in a copy, also after the project went on',async t=>{
  const f = await finished(t), docs = await f.docs(), tests = await f.tests()
  writeFileSync(join(f.cwd,'other.txt'),'x\n'); f.git(['add','other.txt']); f.git(['commit','-qm','Other work'])
  const done = await f.call(['merge',docs.id,tests.id,'--execute'],f.tools())
  assert.equal(done.result,'success')
  assert.deepEqual(f.ran.map(({what})=>what),['import','-gselect=test_time'])
  assert.ok(f.ran.every(({dir})=>dir !== f.cwd && dir.includes('merge-default')))
  assert.deepEqual(done.tests.map(({selector,result})=>[selector,result]),[['test_time','success']])
  assert.match(readFileSync(join(f.cwd,'tests/test_time.gd'),'utf8'),/assert regression/)
  assert.equal(readFileSync(join(f.cwd,'README.md'),'utf8').trim(),'corrected')
  assert.ok(existsSync(join(f.cwd,'other.txt')) && !f.copies())
  assert.match(readableText(done),/1 test passed on the joined work/)
})

test('a commit added to a job by hand is merged too, after the tests ran again',async t=>{
  const f = await finished(t), job = await f.tests()
  writeFileSync(join(job.worktree,'tests/test_more.gd'),'# more\n')
  f.git(['add','.'],job.worktree); f.git(['commit','-qm','By hand'],job.worktree)
  const done = await f.call(['merge',job.id,'--execute'],f.tools())
  assert.deepEqual([done.result,done.jobs[0].added],['success',true])
  assert.deepEqual(f.ran.map(({what})=>what).sort(),['-gselect=test_more','-gselect=test_time','import'])
  f.git(['reset','-q','--hard',f.base]); f.git(['reset','-q','--hard',f.base],job.worktree)
  f.git(['commit','-q','--allow-empty','-m','Replaced'],job.worktree)
  await assert.rejects(f.call(['merge',job.id]),/no longer has the reviewed commits/)
})

test('failing tests and conflicts leave the project as it was',async t=>{
  const f = await finished(t), docs = await f.docs(), tests = await f.tests()
  const failed = await f.call(['merge',docs.id,tests.id,'--execute'],f.tools(failing))
  assert.deepEqual([failed.result,failed.reason],['failed','Tests fail on the joined work: test_time'])
  assert.equal(f.head(),f.base)
  writeFileSync(join(f.cwd,'README.md'),'another text\n'); f.git(['commit','-qam','Same line'])
  const head = f.head(), conflict = await f.call(['merge',docs.id,'--execute'])
  assert.deepEqual([conflict.result,conflict.job,conflict.conflicts],['conflict',docs.id,['README.md']])
  assert.equal(f.head(),head)
  assert.equal(f.git(['status','--porcelain']),'')
  assert.equal(f.copies(),false)
  for (const report of [failed,conflict]) for (const language of ['en','tr'])
    assert.match(readableText(report,language),language === 'en' ? /^NOT MERGED/ : /^BİRLEŞTİRİLMEDİ/)
})

test('a merge waits for a clean start and notices work that came meanwhile',async t=>{
  const f = await finished(t), docs = await f.docs(), tests = await f.tests()
  const prepared = await f.call([...managerGoal,'--prepare'],team({plan:{tasks:[doc]}}))
  await assert.rejects(f.call(['merge',prepared.id]),/is not finished/)
  await assert.rejects(f.call(['merge',docs.id,docs.id]),/different jobs/)
  await assert.rejects(f.call(['merge']),/Name the jobs/)
  await assert.rejects(f.call(['merge','last']),/"last" is not accepted/)
  writeFileSync(join(f.cwd,'README.md'),'mine\n')
  await assert.rejects(f.call(['merge',docs.id]),/uncommitted edits in files of this work: README\.md/)
  f.git(['add','README.md'])
  await assert.rejects(f.call(['merge',tests.id]),/staged changes/)
  f.git(['reset','-q','--hard'])
  f.git(['checkout','-q','--detach'])
  await assert.rejects(f.call(['merge',tests.id]),/Check out the branch/)
  f.git(['checkout','-q','main'])
  let once = false
  const meanwhile = ()=>{ if (!once) { once = true; f.git(['commit','-q','--allow-empty','-m','Meanwhile']) } }
  await assert.rejects(f.call(['merge',docs.id,tests.id,'--execute'],f.tools(passing,meanwhile)),/new commits meanwhile/)
  assert.equal(f.git(['log','-1','--format=%s']).trim(),'Meanwhile')
  assert.equal(f.copies(),false)
})

test('the title of a merge is the first sentence of the goal',()=>{
  assert.equal(mergeTitle('Add a door. It opens at night.','x'),'Merge: Add a door')
  assert.equal(mergeTitle('Change v1.2 of data/a.json to 3','x'),'Merge: Change v1.2 of data/a.json to 3')
  assert.equal(mergeTitle(null,'job 1234'),'Merge: job 1234')
  const long = mergeTitle('word '.repeat(40),'x')
  assert.ok(long.length <= 79 && long.endsWith('word'))
})

// ---- What the review gets to see -----------------------------------------------------------
test('a long change reaches the review with every file in it',t=>{
  const f = fixture(t), write = (path,text)=>writeFileSync(join(f.cwd,path),text)
  const lines = (count,word)=>Array.from({length:count},(_,n)=>`${word} ${n} ${'x'.repeat(40)}`).join('\n') + '\n'
  write('tests/a.gd',lines(900,'old')); f.git(['add','.']); f.git(['commit','-qm','Long file'])
  const some = lines(900,'old').split('\n').map((line,n)=>n % 30 ? line : 'new ' + n).join('\n')
  write('tests/a.gd',some); write('README.md','short\n')
  const look = lines=>reviewEvidence(f.gitRun,f.cwd,['README.md','tests/a.gd','tests/z.gd'].filter(path=>existsSync(join(f.cwd,path))),lines)
  // Too long with many unchanged lines around each edit, short enough with fewer.
  const less = look(12)
  assert.equal(less.truncated,false)
  assert.ok(less.diff.includes('+new 870') && less.diff.includes('+short') && less.diff.length <= maxDiff)
  write('tests/a.gd',lines(2000,'rewritten')); write('tests/z.gd',lines(2000,'test'))
  const cut = look(12)
  assert.deepEqual([cut.truncated,cut.cut],[true,['tests/a.gd','tests/z.gd']])
  assert.ok(cut.diff.includes('+short') && cut.diff.includes('new file tests/z.gd\n+test 0 ') && /\[\d+ more diff lines of tests\/z\.gd are not shown\]/.test(cut.diff))
  assert.ok(cut.diff.length < maxDiff + 300)
  const whole = {goal:'x',cases:['y']}, prompt = evidence=>managerReviewPrompt(doc,{tests:[]},evidence,undefined,[],[],[],null,whole)
  assert.match(prompt(cut),/open files other than the files under "cut"[^]*Open each of them/)
  assert.ok(!prompt(less).includes('"cut"'))
  write('tests/z.gd',lines(2000,'test') + 'api_key = "sk-abcdefghijklmnopqrstuvwxyz0123456789"\n')
  assert.equal(look(12).withheld,'secret-like-content')
})

test('a manager without tools gets them back when the change was cut',async t=>{
  const f = managedFixture(t)
  writeFileSync(join(f.local,'config.json'),JSON.stringify({...managed,codex:{...managed.codex,manager:undefined,scout:'luna'},claude:{...managed.claude,manager:{primary:'sol'}}}))
  const asked = []
  const rest = team({plan:{tasks:[doc]}})
  const found = {cases:[{case:'The text',places:['README.md:1-1'],note:'Here'}]}
  for (const size of [10,90000]) await f.call([...managerGoal,'--execute'],async (dir,command,seconds,prompt,detail)=>{
    if (isScout(prompt)) { Object.assign(detail,{exitCode:0,stdout:JSON.stringify(found)}); return 'success' }
    if (isManager(prompt)) {
      const review = prompt.includes('reviewing one worker change')
      if (review) asked.push(command[1][command[1].indexOf('--tools')+1])
      Object.assign(detail,{exitCode:0,stdout:JSON.stringify(review ? accept : {tasks:[doc]})})
      return 'success'
    }
    const result = await rest(dir,command,seconds,prompt,detail)
    if (prompt) writeFileSync(join(dir,'README.md'),('word '.repeat(12)+'\n').repeat(size / 10))
    return result
  })
  assert.deepEqual(asked,['','Read,Glob,Grep'])
})

test('the planner may have a debug option added only where a task may edit the script',t=>{
  const f = fixture(t), project = {visualHelp:'scripts/look.gd',editableDirs:['scripts','tests']}
  assert.equal(debugScript(f.cwd,project),null)
  mkdirSync(join(f.cwd,'scripts')); writeFileSync(join(f.cwd,'scripts/look.gd'),'## --hour=\n')
  assert.equal(debugScript(f.cwd,project),'scripts/look.gd')
  assert.equal(debugScript(f.cwd,{...project,editableDirs:['tests']}),null)
  assert.equal(debugScript(f.cwd,{visualHelp:'tools/look.sh'}),null)
  assert.equal(debugScript(f.cwd,{visualHelp:null}),null)
  const prompt = extend=>managerPlanPrompt('x',2,{files:[]},{root:f.cwd,log:join(f.local,'history.jsonl'),config:managed,shots:'--hour=',extend})
  assert.match(prompt('scripts/look.gd'),/one small debug option to scripts\/look\.gd/)
  assert.ok(!prompt(null).includes('debug option'))
})

test('reports have a readable text in both languages',async t=>{
  assert.deepEqual(readableKeys.tr,readableKeys.en)
  const {call} = managedFixture(t)
  assert.equal(readableText(await call(['history'])),'No jobs yet.')
  const saved = await call([...managerGoal,'--prepare'],team({plan:{tasks:[doc]}}))
  const reports = [await call(['manage',managerGoal[1]]),await call(['diagnose',saved.id])]
  await call(['resume',saved.id,'--execute'],crew({tasks:[doc],review:()=>false}))
  for (const args of [['quota'],['workers'],['history'],['projects'],['health'],['diagnose','last'],['pause-worker','claude'],['gut','test_time']]) reports.push(await call(args))
  reports.push({action:'gut',result:'failed',durationMs:4200,output:'1 failing\n'})
  for (const report of reports) for (const language of ['en','tr']) {
    const text = readableText(report,language)
    assert.ok(text && !/undefined|null|NaN|\[object/.test(text),`${report.action} ${language}: ${text}`)
  }
  assert.equal(readableText(reports.at(-1)),'1 failing\n\nTests failed (4 s)')
  assert.ok(readableText(reports[4]).includes(managerGoal[1]))
  assert.equal(readableText({action:'task'}),null)
})

// ---- Scout ---------------------------------------------------------------------------------
const scouting = {...managed,codex:{...managed.codex,scout:'luna'}}
const isScout = prompt => typeof prompt === 'string' && prompt.startsWith('You are the SCOUT')

// The team above with a scout in front of it.
function scouted(found, options) {
  const rest = team(options)
  return async (dir,command,seconds,prompt,detail)=>{
    if (!isScout(prompt)) return rest(dir,command,seconds,prompt,detail)
    assert.ok(command[1].includes('read-only'))
    options.calls.push({purpose:'scout',model:modelOf(command),prompt})
    Object.assign(detail,{exitCode:0,stdout:typeof found === 'string' ? found : JSON.stringify(found)})
    return 'success'
  }
}

test('a scout finds the code for the plan, the worker and the review, which also sees what was left alone',async t=>{
  const {call,local} = managedFixture(t)
  writeFileSync(join(local,'config.json'),JSON.stringify(scouting))
  const calls = []
  const found = {cases:[{case:'The README is right',places:['README.md:1-5'],note:'It is wrong'},
    {case:'Time stays tested',places:['tests/test_time.gd:1-9','../secret.txt:1-2','missing.gd:1-3']}],tests:[]}
  const result = await call([...managerGoal,'--execute'],scouted(found,{plan:{tasks:[doc]},calls}))
  assert.equal(result.result,'success',JSON.stringify(result.stop))
  assert.deepEqual(calls.map(c=>c.purpose),['scout','plan','worker','review'])
  assert.equal(calls[0].model,'luna')
  assert.ok(calls[1].prompt.includes('A scout has already searched the project'))
  assert.ok(!calls[1].prompt.includes('missing.gd') && !calls[1].prompt.includes('secret.txt'))
  assert.ok(calls[2].prompt.includes('"goal":"Correct project documentation and improve test coverage"'))
  assert.ok(calls[2].prompt.includes('"cases":["The README is right","Time stays tested"]'))
  const review = calls[3].prompt
  assert.ok(review.includes('The task was planned for this user goal'))
  const left = review.slice(review.indexOf('left as it was (data)'))
  assert.ok(left.includes('tests/test_time.gd') && !left.slice(0,left.indexOf('For each of these')).includes('README.md'))
  assert.deepEqual((await call(['resume',result.id])).result,'preview')
})

test('without a usable scout result the plan is made as before',async t=>{
  const {call,local} = managedFixture(t)
  writeFileSync(join(local,'config.json'),JSON.stringify(scouting))
  for (const found of ['no idea',{cases:[]},{cases:[{case:'Nowhere',places:['nowhere.gd:1-2']}]}]) {
    const calls = []
    const result = await call([...managerGoal,'--prepare'],scouted(found,{plan:{tasks:[doc]},calls}))
    assert.equal(result.result,'prepared')
    assert.ok(calls[1].prompt.includes('Pre-collected context'))
  }
})

test('scout places are bounded, tracked text files only, and a limit is shared fairly between the cases',()=>{
  const tracked = ['scripts/a.gd','scripts/b.gd','assets/x.gd','.env']
  const raw = {cases:[{case:'One',places:['scripts\\a.gd:1-500','assets/x.gd:1-2','.env:1-2','scripts/a.gd:9-2','scripts/a.gd']},{case:'Two',places:['scripts/b.gd:2-3']},{places:['scripts/a.gd:1-2']}],tests:['scripts/b.gd:1-1']}
  const scout = readScout(raw,tracked)
  assert.deepEqual(scout,{cases:[{case:'One',places:['scripts/a.gd:1-90']},{case:'Two',places:['scripts/b.gd:2-3']}],tests:['scripts/b.gd:1-1']})
  assert.ok(validScout(scout))
  assert.ok(!validScout({...scout,cases:[{case:'One',places:['../a.gd:1-2']}]}))
  const read = path=>path.includes('a.gd') ? 'x\n'.repeat(400) : 'one\ntwo\nthree\nfour'
  assert.deepEqual(codeAt(['scripts/a.gd:1-90','scripts/b.gd:2-3','scripts/b.gd:1-1'],'',60,{read}),[{path:'scripts/b.gd',text:'1: one\n2: two\n3: three'}])
  assert.deepEqual(codeAt(['scripts/a.gd:1-2'],'',900,{read:()=>'api_key = "abcdefghijklmnop"\nx'}),[])
  assert.deepEqual(untouched(scout,()=>'one\ntwo\nthree',path=>path.includes('b.gd') ? 'one\ntwo\nTHREE' : 'zero\none\ntwo\nthree'),['scripts/a.gd:1-90'])
  assert.deepEqual(scoutModels(managed,{}),[])
  assert.deepEqual(scoutModels(scouting,{OPENAI_API_KEY:'x'}),[])
  assert.deepEqual(scoutModels({...scouting,claude:{...scouting.claude,scout:'mock'}},{}).map(m=>m.provider),['codex','claude'])
  assert.throws(()=>scoutModels({...scouting,codex:{...scouting.codex,scout:'unknown'}},{}),/Scout model/)
})

const small = {cases:[{case:'The time test covers midnight',places:['src/clock.gd:1-1']}],tests:['tests/test_time.gd:1-1'],
  change:['src/clock.gd','tests/test_time.gd'],looks:false}

test('a small job skips the plan when quickJobs is on: the cheapest worker starts and the manager decides on the result',async t=>{
  const {call,local,cwd,git} = managedFixture(t)
  mkdirSync(join(cwd,'src'))
  writeFileSync(join(cwd,'src/clock.gd'),'extends Node\n')
  git(['add','src/clock.gd']); git(['commit','-qm','Add clock'])
  const run = async (settings,found = small)=>{
    writeFileSync(join(local,'config.json'),JSON.stringify({...scouting,...settings}))
    const calls = []
    const result = await call(['manage','Cover midnight in the time test','--execute'],scouted(found,{plan:{tasks:[{...regression,dependsOn:[]}],approvals:{regression:'Scoped'}},calls}))
    assert.equal(result.result,'success',JSON.stringify(result.stop))
    return {result,calls,purposes:calls.map(c=>c.purpose)}
  }
  const {result,calls,purposes} = await run({quickJobs:true})
  assert.deepEqual(purposes,['scout','worker','review'])
  const [task] = result.tasks
  assert.deepEqual([task.id,task.instruction,task.gut,task.risk,task.approvedBy],['change','Cover midnight in the time test',['test_time'],'high','manager'])
  assert.deepEqual([task.files,task.runs[0].tier],[['tests/test_time.gd'],'economic'])   // the one it changed
  assert.ok(calls[1].prompt.includes('"files":["src/clock.gd","tests/test_time.gd"]'))
  assert.ok(calls[1].prompt.includes('"checks":["The time test covers midnight"]'))
  assert.ok(calls[2].prompt.includes('Decide from what is in this message'))
  assert.equal((await call(['resume',result.id])).result,'preview')
  // Off by default, and never for something a manager should think about first.
  assert.deepEqual((await run({})).purposes,['scout','plan','worker','review'])
  assert.deepEqual((await run({quickJobs:true},{...small,looks:true})).purposes,['scout','plan','worker','review'])
})

test('only a bounded change in ordinary tested files counts as a small job',()=>{
  const project = {editableDirs:null,sensitive:['^data/maps/']}
  const plan = (scout,goal = 'Fix it')=>quickPlan(goal,{...small,...scout},'codex',project)
  assert.deepEqual(plan({}).tasks[0].files,['src/clock.gd','tests/test_time.gd'])
  assert.deepEqual(plan({}).routes,{change:{provider:'codex',tier:'economic'}})
  const many = Array.from({length:8},(_,n)=>`src/f${n}.gd`)
  for (const scout of [{looks:true},{looks:undefined},{change:undefined},{change:['tests/test_time.gd']},{change:['src/a.tscn','tests/test_time.gd']},
    {change:['data/maps/inn.txt','tests/test_time.gd']},{change:['addons/x.gd','tests/test_time.gd']},{change:many},{change:['src/clock.gd'],tests:[]}])
    assert.equal(plan(scout),null,JSON.stringify(scout))
  assert.equal(plan({},'x'.repeat(1600)),null)
})

test('after a scout a worker may repair failed tests three times, the last time a tier higher, without a review in between',async t=>{
  const {call,local} = managedFixture(t)
  writeFileSync(join(local,'config.json'),JSON.stringify({...scouting,codex:{...scouting.codex,economic:'luna',standard:'sol'},claude:{...scouting.claude,subscriptionVerified:false}}))
  const task = {...regression,dependsOn:[]}, calls = []
  const failing = passing.replace('Passing Tests      1','Passing Tests      0').replace('Failing Tests      0','Failing Tests      1')
  const run = async (gut,reviews = [])=>{
    calls.length = 0
    const inner = correcting({tasks:[task],calls,gut:[...gut],reviews,texts:['# 1\n','# 2\n','# 3\n','# 4\n','# 5\n']})
    return call(['manage','Cover midnight in the time test','--execute'],async (...args)=>{
      if (!isScout(args[3])) return inner(...args)
      Object.assign(args[4],{exitCode:0,stdout:JSON.stringify({...small,cases:[{case:'Midnight',places:['tests/test_time.gd:1-1']}]})})
      return 'success'
    })
  }
  const ok = await run([failing,failing,failing])
  assert.equal(ok.result,'success',JSON.stringify(ok.stop))
  assert.deepEqual(calls.map(c=>c.purpose),['plan','worker','worker','worker','worker','review'])
  assert.deepEqual(ok.tasks[0].runs.map(r=>r.tier),['economic','economic','economic','standard'])
  const stopped = await run([failing,failing,failing,failing])
  assert.equal(stopped.result,'blocked')
  assert.equal(calls.filter(c=>c.purpose==='worker').length,4)
})

test('after a scout a cheap worker that gives up or changes nothing hands over to the next tier once',async t=>{
  const {call,local} = managedFixture(t)
  writeFileSync(join(local,'config.json'),JSON.stringify({...scouting,codex:{...scouting.codex,economic:'luna',standard:'sol'},claude:{...scouting.claude,subscriptionVerified:false}}))
  const calls = []
  const run = async ({texts,gut = [],gaveUp = 0})=>{
    calls.length = 0
    const inner = correcting({tasks:[{...regression,dependsOn:[]}],calls,gut,texts})
    return call(['manage','Cover midnight in the time test','--execute'],async (...args)=>{
      if (isScout(args[3])) {
        Object.assign(args[4],{exitCode:0,stdout:JSON.stringify({...small,cases:[{case:'Midnight',places:['tests/test_time.gd:1-1']}]})})
        return 'success'
      }
      const before = calls.length, result = await inner(...args)
      if (calls.length > before && calls.at(-1).purpose === 'worker' && gaveUp-- > 0)
        args[4].stdout = args[4].stdout.replace('complete','blocked')
      return result
    })
  }
  const tiers = result=>result.tasks[0].runs.map(r=>r.tier)
  const helped = await run({texts:['# 1\n','# 2\n'],gaveUp:1})
  assert.equal(helped.result,'success',JSON.stringify(helped.stop))
  assert.deepEqual(tiers(helped),['economic','standard'])
  assert.ok(calls.at(-2).prompt.includes('An earlier worker stopped here'))
  const same = await run({texts:['# 3\n','# 3\n','# 4\n'],gut:[passing.replace('Passing Tests      1','Passing Tests      0').replace('Failing Tests      0','Failing Tests      1')]})
  assert.equal(same.result,'success',JSON.stringify(same.stop))
  assert.deepEqual(tiers(same),['economic','economic','standard'])
  const stopped = await run({texts:['# 5\n','# 6\n','# 7\n'],gaveUp:3})
  assert.equal(stopped.result,'blocked')
  assert.deepEqual(tiers(stopped),['economic','standard'])
})
