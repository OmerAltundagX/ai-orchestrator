import { check } from './plan.mjs'
import { shortId } from './queues.mjs'
import { resetTime, texts } from './summary.mjs'

// Text for people at a terminal: help, errors and the reports that are not about one queue's result.
// Scripts, pipes and --json keep getting the JSON report.
export const commands = ['help', 'manage', 'resume', 'summary', 'diagnose', 'merge', 'list', 'history', 'quota', 'workers', 'health', 'projects',
  'clean', 'lessons', 'gut', 'import', 'visual', 'pause-worker', 'enable-worker', 'goal', 'submit', 'task']
export const optionNames = ['execute', 'approve', 'tier', 'prepare', 'approve-task', 'max-tasks', 'max-attempts', 'max-manager-calls', 'project', 'json']

const names = {claude:'Claude', codex:'ChatGPT'}
const cli = 'node cli.mjs'
const cut = (text, size) => text.length > size ? text.slice(0, size - 1).trimEnd() + '…' : text

const languages = {
  en: {
    help:{
      intro:`Use: ${cli} <command>. Commands only show what they would do. Add --execute to do it.`,
      groups:[
        ['Give work', [
          ["manage '<goal>'", 'Plan and do a goal. --prepare only plans, --execute plans and works'],
          ['resume <job>', 'Show a saved job. --execute runs or continues it'],
          ["list add '<goal>'", 'Add a goal to the work list'],
          ['list, list run', 'Show the work list, or run its goals']]],
        ['See results', [
          ['summary <job>', 'What was done and what comes next'],
          ['diagnose <job>', 'Why a job stopped'],
          ['history', 'Recent jobs with their IDs'],
          ['quota, workers', 'Weekly limits left, and how each model did']]],
        ['Check and tidy up', [
          ['merge <job> ...', 'Join finished jobs with your project, tested in a copy first. Never pushes'],
          ['health', 'Is everything ready for a job?'],
          ['projects', 'Registered projects'],
          ['gut <test>', 'Run one test script, without AI'],
          ['clean', 'Remove the working copies of merged jobs'],
          ['lessons', 'What earlier jobs taught'],
          ['pause-worker <name>, enable-worker <name>', 'Give claude or codex no more tasks, or tasks again']]]],
      job:'<job> is the first 4 or more characters of its ID, or "last" for the latest job.',
      more:'Add --project NAME for a project other than the default, --json for the full report. All details: docs/REFERENCE.md'},
    health:{success:'READY', attention:'NEEDS ATTENTION', uncommitted:count => `Uncommitted files in the project: ${count}. A new job starts from the last commit and does not see them.`},
    issue:{lock:'Another job is running, or the lock of an old one is left.', git:'Git could not read the project.', lfs:'Git LFS does not work.',
      settings:"The project's own AI settings need a look.", project:'There is no project.godot in the project folder.', godot:'Godot was not found. Set "godot" in local/config.json.',
      gut:'GUT is not installed in the project.', bash:'Git Bash was not found. The screenshot script needs it.', visual:'The screenshot script was not found.',
      claude:'The Claude CLI was not found.', codex:'The Codex CLI was not found.', scheduling:'No model can take work. See quota.'},
    quota:{title:'Weekly limit left', left:value => value === null ? 'unknown' : `${value}%`, manual:'set by hand', noUse:'gets no work',
      short:(hours, left, resets) => `${hours}-hour limit: ${left}%${resets ? `, resets at ${resets}` : ''}`,
      routes:'Who gets the tasks', manager:'Manager', nobody:'nobody', tokens:'Average tokens per call', call:(input, output, calls) => `${input} in, ${output} out (${calls}x)`},
    tier:{economic:'easy', standard:'normal', powerful:'hard'},
    blocker:{'worker-paused':'paused by you', 'subscription-unverified':'subscription not confirmed in settings', 'overage-not-disabled':'paid overage not confirmed as off',
      'environment-override':'an API key or routing variable is set', paused:'limit used up', 'short-limit':'short limit used up', 'no-worker-tier':'no model in settings'},
    purpose:{worker:'task', correction:'correction', 'manager-plan':'plan', 'manager-review':'review', planner:'plan'},
    workers:{title:'How the models did', row:(done, all, minutes) => `${done} of ${all} done${minutes === null ? '' : `, ${minutes} min on average`}`, none:'No finished attempts yet.'},
    category:{validation:'tests only', docs:'docs', tests:'tests', game:'game'},
    history:{none:'No jobs yet.', merged:'merged', more:count => `${count} older not shown. All of them: ${cli} history --json`, skipped:count => `${count} saved jobs could not be read.`, look:`Details: ${cli} summary <ID>`},
    projects:{default:'default', missing:'missing', godotProject:'project.godot', gut:'GUT', git:'Git'},
    diagnose:{task:'Task', stage:'Where', reason:'Why', manager:'Manager', next:'Next', tests:(passing, count) => `${passing} of ${count} tests passed`,
      merged:'This job is already merged.', branchOnly:'Its working copy was removed, the branch is still there.', gone:'Its working copy and branch were removed. Start a new goal instead.', complete:'DONE'},
    stage:{review:'automatic check', gut:'tests', import:'Godot import', worker:'worker', manager:'manager', scope:'changed files', 'final-check':'final check'},
    reason:{'review-findings':'The automatic check found a problem in the change.', 'error-markers':'Godot printed errors while importing.', 'process-failed':'Godot stopped with an error.',
      'missing-or-incomplete-scan':'The Godot import output could not be read to the end.', 'incomplete-or-unverified':'The worker did not finish, or its answer could not be read.',
      'unexpected-changes':'Files changed that should not have.', 'correction-unchanged':'The correction changed nothing.', 'review-rejected':'The manager rejected the change.',
      'manager-failed':'The manager could not run.', quota:'A usage limit is used up, the weekly one or the one of some hours. See quota.', auth:'Sign-in failed.', model:'The model is not available.', launch:'The AI program could not start.',
      timeout:'Time ran out.', 'context-limit':'The task was too big for the model.', 'worker-failed':'The worker stopped with an error.', failed:'Tests failed.', unverified:'The test result could not be read.', success:'Not all tests ran.'},
    tool:{gut:'Tests', import:'Godot import', visual:'Screenshot script', success:'passed', failed:'failed', 'launch-error':'could not start', timeout:'ran out of time',
      took:seconds => `${seconds} s`, preview:'Nothing has run yet. Add --execute to run it.'},
    manage:{preview:(models, tasks, attempts, calls) => `Preview, nothing has started. Managers, tried in this order: ${models}. Limits: ${tasks} tasks, ${attempts} attempts, ${calls} manager calls.`,
      next:'Add --prepare to only plan, or --execute to plan and work.'},
    merge:{preview:(count, into) => `Would join ${count === 1 ? 'this job' : `these ${count} jobs`} with ${into}:`, files:count => `${count} file${count === 1 ? '' : 's'}`, added:'with commits added by hand',
      tests:names => `Tests that run first: ${names}`, execute:'Nothing was changed. To do it, add --execute.', done:into => `DONE: the work is on ${into} now.`,
      passed:count => `${count} test${count === 1 ? '' : 's'} passed on the joined work.`, before:'The project had not changed since, so the tests of the job still count.', none:'These jobs have no tests.',
      push:(root, into) => `Nothing was pushed. To do that: git -C "${root}" push origin ${into}`, clean:'To remove the working copies: node cli.mjs clean --execute',
      conflict:(job, files) => `NOT MERGED: job ${job} conflicts with the other changes in ${files}. Your project is as it was.`, failed:reason => `NOT MERGED: ${reason}. Your project is as it was.`},
    pause:{paused:name => `${name} gets no more tasks.`, enabled:name => `${name} can get tasks.`, preview:'Nothing was changed. To do it, add --execute.'},
    see:`All commands: ${cli} help`,
    error:text => text
  },
  tr: {
    help:{
      intro:`Kullanım: ${cli} <komut>. Komutlar önce yalnızca ne yapacağını gösterir. Gerçekten yapması için --execute ekle.`,
      groups:[
        ['İş ver', [
          ["manage '<hedef>'", 'Hedefi planlar ve yapar. --prepare yalnızca planlar, --execute planlayıp yapar'],
          ['resume <iş>', 'Kayıtlı işi gösterir. --execute başlatır ya da sürdürür'],
          ["list add '<hedef>'", 'İş listesine hedef ekler'],
          ['list, list run', 'İş listesini gösterir ya da hedefleri yapar']]],
        ['Sonuçlara bak', [
          ['summary <iş>', 'Ne yapıldı, sırada ne var'],
          ['diagnose <iş>', 'İş neden durdu'],
          ['history', 'Son işler ve kimlikleri'],
          ['quota, workers', 'Kalan haftalık limitler ve modellerin başarısı']]],
        ['Kontrol et, toparla', [
          ['merge <iş> ...', "Biten işleri bir kopyada test edip projene alır. GitHub'a göndermez"],
          ['health', 'Yeni iş için her şey hazır mı?'],
          ['projects', 'Kayıtlı projeler'],
          ['gut <test>', 'Tek bir testi yapay zekâ kullanmadan çalıştırır'],
          ['clean', 'Birleştirilmiş işlerin çalışma kopyalarını siler'],
          ['lessons', 'Önceki işlerden çıkan dersler'],
          ['pause-worker <ad>, enable-worker <ad>', 'claude ya da codex artık görev almasın, ya da yeniden alsın']]]],
      job:'<iş> yerine iş kimliğinin ilk 4 ya da daha çok karakterini, en son iş için "son" yaz.',
      more:'Varsayılan dışındaki bir proje için --project AD, tam rapor için --json ekle. Bütün ayrıntılar: docs/REFERENCE.md'},
    health:{success:'HAZIR', attention:'BAKILMASI GEREKİYOR', uncommitted:count => `Projede commit'lenmemiş ${count} dosya var. Yeni iş son commit'ten başlar, bunları görmez.`},
    issue:{lock:'Başka bir iş çalışıyor ya da eski bir işin kilidi kalmış.', git:'Git projeyi okuyamadı.', lfs:'Git LFS çalışmıyor.',
      settings:'Projenin kendi yapay zekâ ayarlarına bakmak gerekiyor.', project:'Proje klasöründe project.godot yok.', godot:'Godot bulunamadı. local/config.json içinde "godot" ayarını yaz.',
      gut:'Projede GUT kurulu değil.', bash:'Git Bash bulunamadı. Ekran görüntüsü betiği için gerekli.', visual:'Ekran görüntüsü betiği bulunamadı.',
      claude:'Claude programı bulunamadı.', codex:'Codex programı bulunamadı.', scheduling:'İş alabilecek model yok. quota komutuna bak.'},
    quota:{title:'Kalan haftalık limit', left:value => value === null ? 'bilinmiyor' : `%${value}`, manual:'elle yazılmış', noUse:'iş almıyor',
      short:(hours, left, resets) => `${hours} saatlik limit: %${left}${resets ? `, yenilenme ${resets}` : ''}`,
      routes:'Görevleri kim alıyor', manager:'Yönetici', nobody:'kimse', tokens:'Bir çağrının ortalama tokenı', call:(input, output, calls) => `${input} giriş, ${output} çıkış (${calls} çağrı)`},
    tier:{economic:'kolay', standard:'normal', powerful:'zor'},
    blocker:{'worker-paused':'sen durdurdun', 'subscription-unverified':'abonelik ayarlarda doğrulanmamış', 'overage-not-disabled':'ücretli aşımın kapalı olduğu doğrulanmamış',
      'environment-override':'bir API anahtarı ya da yönlendirme değişkeni tanımlı', paused:'limit bitti', 'short-limit':'kısa süreli limit doldu', 'no-worker-tier':'ayarlarda model yok'},
    purpose:{worker:'görev', correction:'düzeltme', 'manager-plan':'plan', 'manager-review':'inceleme', planner:'plan'},
    workers:{title:'Modellerin başarısı', row:(done, all, minutes) => `${done}/${all} bitti${minutes === null ? '' : `, ortalama ${minutes} dk`}`, none:'Henüz bitmiş deneme yok.'},
    category:{validation:'yalnızca test', docs:'belge', tests:'test', game:'oyun'},
    history:{none:'Henüz iş yok.', merged:'birleştirildi', more:count => `Daha eski ${count} iş gösterilmedi. Hepsi: ${cli} history --json`, skipped:count => `${count} iş kaydı okunamadı.`, look:`Ayrıntı: ${cli} summary <kimlik>`},
    projects:{default:'varsayılan', missing:'eksik', godotProject:'project.godot', gut:'GUT', git:'Git'},
    diagnose:{task:'Görev', stage:'Nerede', reason:'Neden', manager:'Yönetici', next:'Sırada', tests:(passing, count) => `${count} testten ${passing} tanesi geçti`,
      merged:'Bu iş zaten birleştirilmiş.', branchOnly:'Çalışma kopyası silinmiş, dalı duruyor.', gone:'Çalışma kopyası ve dalı silinmiş. Bunun yerine yeni bir hedef ver.', complete:'TAMAMLANDI'},
    stage:{review:'otomatik kontrol', gut:'testler', import:'Godot içe aktarması', worker:'işçi', manager:'yönetici', scope:'değişen dosyalar', 'final-check':'son kontrol'},
    reason:{'review-findings':'Otomatik kontrol değişiklikte bir sorun buldu.', 'error-markers':'Godot içe aktarırken hata yazdı.', 'process-failed':'Godot hatayla kapandı.',
      'missing-or-incomplete-scan':'Godot içe aktarma çıktısı sonuna kadar okunamadı.', 'incomplete-or-unverified':'İşçi görevi bitirmedi ya da yanıtı okunamadı.',
      'unexpected-changes':'Değişmemesi gereken dosyalar değişti.', 'correction-unchanged':'Düzeltme hiçbir şeyi değiştirmedi.', 'review-rejected':'Yönetici değişikliği reddetti.',
      'manager-failed':'Yönetici çalışamadı.', quota:'Kullanım limiti doldu, haftalık ya da kısa süreli. quota komutuna bak.', auth:'Oturum açılamadı.', model:'Model kullanılamıyor.', launch:'Yapay zekâ programı başlatılamadı.',
      timeout:'Süre doldu.', 'context-limit':'Görev model için fazla büyüktü.', 'worker-failed':'İşçi hatayla durdu.', failed:'Testler geçmedi.', unverified:'Test sonucu okunamadı.', success:'Testlerin hepsi çalışmadı.'},
    tool:{gut:'Testler', import:'Godot içe aktarması', visual:'Ekran görüntüsü betiği', success:'geçti', failed:'geçmedi', 'launch-error':'başlatılamadı', timeout:'süresi doldu',
      took:seconds => `${seconds} sn`, preview:'Henüz çalışmadı. Çalıştırmak için --execute ekle.'},
    manage:{preview:(models, tasks, attempts, calls) => `Önizleme, henüz bir şey başlamadı. Sırayla denenecek yöneticiler: ${models}. Sınırlar: ${tasks} görev, ${attempts} deneme, ${calls} yönetici çağrısı.`,
      next:'Yalnızca planlamak için --prepare, planlayıp yapmak için --execute ekle.'},
    merge:{preview:(count, into) => `${count} iş şu dala alınacak: ${into}`, files:count => `${count} dosya`, added:'sonradan elle eklenen commit var',
      tests:names => `Önce çalışacak testler: ${names}`, execute:'Henüz bir şey değişmedi. Yapmak için --execute ekle.', done:into => `TAMAMLANDI: iş artık ${into} dalında.`,
      passed:count => `Birleşmiş halde ${count} test geçti.`, before:'Proje o zamandan beri değişmemiş, işin kendi testleri geçerli.', none:'Bu işlerin testi yok.',
      push:(root, into) => `GitHub'a gönderilmedi. Göndermek için: git -C "${root}" push origin ${into}`, clean:'Çalışma kopyalarını silmek için: node cli.mjs clean --execute',
      conflict:(job, files) => `BİRLEŞTİRİLMEDİ: ${job} işi şu dosyalarda diğer değişikliklerle çakışıyor: ${files}. Projen olduğu gibi duruyor.`, failed:reason => `BİRLEŞTİRİLMEDİ: ${reason}. Projen olduğu gibi duruyor.`},
    pause:{paused:name => `${name} artık görev almıyor.`, enabled:name => `${name} görev alabilir.`, preview:'Hiçbir şey değişmedi. Yapmak için --execute ekle.'},
    see:`Bütün komutlar: ${cli} help`,
    error:text => {
      const [pattern, to] = turkishErrors.find(([pattern]) => pattern.test(text)) ?? []
      return pattern ? text.replace(pattern, to) : text
    }
  }
}

// Anything not listed stays in English.
const turkishErrors = [
  [/^Set "(parallel\w+)" in local\/config\.json to a number from 1 to (\d)$/, 'local/config.json içinde "$1" değerini 1 ile $2 arasında bir sayı yap'],
  [/^Unknown command "(.*?)"\. Did you mean "(.*?)"\?$/, '"$1" diye bir komut yok. "$2" mi demek istedin?'],
  [/^Unknown command "(.*)"$/, '"$1" diye bir komut yok'],
  [/^Unknown option "(.*?)"\. Did you mean "(.*?)"\?$/, '"$1" diye bir seçenek yok. "$2" mi demek istedin?'],
  [/^Unknown option "(.*)"$/, '"$1" diye bir seçenek yok'],
  [/^Check the value of "(.*)"$/, '"$1" seçeneğinin değerini kontrol et'],
  [/^Invalid arguments or configuration$/, 'Komut eksik ya da yanlış yazılmış, ya da ayarlar hatalı'],
  [/^Invalid input, configuration, history or filesystem access$/, 'Ayarlar, kayıtlar ya da dosyalar okunamadı'],
  [/^No saved job starts with "(.*)"$/, '"$1" ile başlayan kayıtlı iş yok'],
  [/^Several saved jobs start with "(.*)"\. Type more of the ID\.$/, '"$1" ile başlayan birden çok iş var. Kimliğin daha uzun bir kısmını yaz.'],
  [/^There is no saved job yet$/, 'Henüz kayıtlı iş yok'],
  [/^Name the job by its ID\. "last" is not accepted here\.$/, 'Burada "son" yazılamaz. İşin kimliğini yaz.'],
  [/^Specify a valid queue ID$/, 'Geçerli bir iş kimliği yaz'],
  [/^Specify a goal of up to 4000 characters on one line$/, 'Hedefi tek satırda ve en çok 4000 karakterle yaz'],
  [/^Use either --prepare or --execute$/, '--prepare ve --execute birlikte kullanılamaz, birini seç'],
  [/^Cannot acquire repository lock\. Another run is active \(process (\d+)\)\.$/, 'Şu anda başka bir iş çalışıyor (işlem $1). Bitmesini bekle.'],
  [/^Cannot acquire repository lock$/, 'Başka bir iş çalışıyor olabilir, local/lock kilidi alınamadı'],
  [/^The worktree of this queue was removed\. Start a new goal\.$/, 'Bu işin çalışma kopyası silinmiş. Yeni bir hedef ver.'],
  [/^Name the jobs to merge$/, 'Birleştirilecek işlerin kimliğini yaz'],
  [/^Name 1 to (\d) different jobs$/, '1 ile $1 arasında farklı iş yaz'],
  [/^These jobs belong to different projects$/, 'Bu işler farklı projelere ait'],
  [/^Check out the branch that should get the work first$/, 'Önce projede, işi alacak dala geç'],
  [/^The project is in the middle of another merge\. Finish that one first\.$/, 'Projede yarım kalmış bir birleştirme var. Önce onu bitir.'],
  [/^The project has staged changes\. Commit them first\.$/, "Projede commit'e hazırlanmış değişiklikler var. Önce onları commit'le."],
  [/^The project has uncommitted edits in files of this work: (.*)$/, "Bu işin dosyalarında commit'lenmemiş değişikliklerin var: $1"],
  [/^The project got new commits meanwhile\. Nothing was merged, run it again\.$/, "Bu arada projeye yeni commit geldi. Hiçbir şey birleştirilmedi, komutu yeniden çalıştır."],
  [/^Job (\w+) is not finished$/, '$1 işi bitmemiş'],
  [/^The branch of job (\w+) is gone$/, '$1 işinin dalı silinmiş'],
  [/^Job (\w+) is already merged$/, '$1 işi zaten birleştirilmiş'],
  [/^The branch of job (\w+) no longer has the reviewed commits$/, '$1 işinin dalında denetlenmiş commitler artık yok'],
  [/^Tests fail on the joined work: (.*)$/, 'birleşmiş halde şu testler geçmiyor: $1'],
  [/^No branch or worktree is left for this queue$/, 'Bu işin silinecek dalı ya da çalışma kopyası kalmamış'],
  [/^Unknown project (.*)\. List them with: projects$/, '$1 adında kayıtlı proje yok. Projeleri görmek için: projects'],
  [/^Several projects are registered\. Choose one with --project NAME\.$/, 'Birden çok proje kayıtlı. --project AD ile birini seç.'],
  [/^Register (?:a|at least one) project in local\/projects\.json$/, 'Önce local/projects.json içine bir proje kaydet'],
  [/^No eligible (?:manager )?model\..*$/, 'Çalışabilecek model yok. Limitlere ve ayarlara bakmak için: quota'],
  [/^No goal has this number$/, 'Listede bu numarada hedef yok'],
  [/^No lesson has this number$/, 'Bu numarada ders yok'],
  [/^The list holds at most (\d+) goals\. Remove finished ones first\.$/, 'Listeye en çok $1 hedef sığar. Önce bitenleri çıkar.'],
  [/^Potentially destructive or external operation \((".*")\)\. Handle manually\.$/, 'Bu işi elle yapmalısın, araç silme ve yayınlama gibi işleri yapmaz ($1)']
]

const wordsOf = language => Object.hasOwn(languages, language ?? '') ? languages[language] : languages.en

// Number of single-letter edits between two words.
function distance(a, b) {
  let row = Array.from({length:b.length + 1}, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

export function unknown(kind, word, known) {
  const shown = String(word).replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 40)
  const [near] = known.map(name => [name, distance(shown, name)]).filter(([name, edits]) => edits <= Math.min(2, name.length / 2)).sort((a, b) => a[1] - b[1])
  const dashes = kind === 'option' ? '--' : ''
  return `Unknown ${kind} "${dashes}${shown}"` + (near ? `. Did you mean "${dashes}${near[0]}"?` : '')
}

export function checkCommand(action) {
  check(commands.includes(action), unknown('command', action, commands))
}

// The option parser's own errors name internals; people need the option they typed.
export function optionError(error) {
  const option = /'--?([^\s'=<]+)/.exec(error.message)?.[1]
  if (!option || !String(error.code).startsWith('ERR_PARSE_ARGS')) return error
  return Error(error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? unknown('option', option, optionNames) : `Check the value of "--${option}"`)
}

export function errorText(message, language = 'en') {
  const t = wordsOf(language)
  const text = t.error(message)
  return /^(?:Unknown (?:command|option)|Invalid arguments|Specify a valid queue)/.test(message) ? `${text}\n${t.see}` : text
}

export function helpText(language = 'en') {
  const {help} = wordsOf(language)
  const lines = [help.intro]
  for (const [title, rows] of help.groups) {
    lines.push('', title)
    for (const [name, what] of rows) lines.push(name.length > 20 ? `  ${name}\n  ${''.padEnd(20)}  ${what}` : `  ${name.padEnd(20)}  ${what}`)
  }
  return [...lines, '', help.job, help.more].join('\n')
}

function healthText(report, t) {
  const lines = [`${t.health[report.result]}: ${report.project}  (${report.root})`]
  for (const issue of report.issues) lines.push(`  - ${t.issue[issue.name] ?? issue.hint}`)
  if (report.uncommitted) lines.push('', t.health.uncommitted(report.uncommitted))
  return lines.join('\n')
}

function limitLines(report, t, locale) {
  const lines = [t.quota.title]
  for (const row of report.providers) {
    const facts = [...(row.remainingSource === 'manual' && row.remainingPercent !== null ? [t.quota.manual] : []),
      ...(row.shortLimit ? [t.quota.short(Math.round(row.shortLimit.minutes / 60), row.shortLimit.remaining, resetTime(row.shortLimit.resets, locale))] : []),
      ...(row.blockers.length ? [`${t.quota.noUse}: ${row.blockers.map(name => t.blocker[name] ?? name).join(', ')}`] : [])]
    lines.push(`  ${names[row.provider].padEnd(8)} ${t.quota.left(row.remainingPercent)}${facts.length ? `  (${facts.join('; ')})` : ''}`)
  }
  return [...lines, '', `${t.quota.routes}: ` + Object.entries(report.routes).map(([tier, provider]) => `${t.tier[tier]} ${names[provider] ?? t.quota.nobody}`).join(', ')]
}

function quotaText(report, t, locale) {
  const lines = [...limitLines(report, t, locale), `${t.quota.manager}: ${report.manager.eligible[0] ?? t.quota.nobody}`]
  if (report.tokens.length) lines.push('', t.quota.tokens, ...report.tokens.slice(0, 8).map(row => `  ${row.model}, ${t.purpose[row.purpose] ?? row.purpose}: ` +
    t.quota.call(row.averageInput.toLocaleString(locale), row.averageOutput.toLocaleString(locale), row.calls)))
  return lines.join('\n')
}

function workersText(report, t, locale) {
  const rows = report.performance.toSorted((a, b) => b.attempts - a.attempts).map(row => `  ${row.model}, ${t.category[row.category] ?? row.category}: ` +
    t.workers.row(row.done, row.attempts, row.averageMs === null ? null : (row.averageMs / 60000).toLocaleString(locale, {maximumFractionDigits:1})))
  return [...limitLines(report, t, locale), '', t.workers.title, ...(rows.length ? rows : [`  ${t.workers.none}`])].join('\n')
}

function historyText(report, t, shared, limit = 15) {
  if (!report.jobs.length) return t.history.none
  const lines = report.jobs.slice(0, limit).map(job => {
    const date = job.created ? new Date(job.created).toLocaleDateString(shared.locale, {day:'2-digit', month:'short'}) : ''
    const state = `${shared.kind[job.state] ?? job.state}${job.merged ? `, ${t.history.merged}` : ''}`
    return `  ${shortId(job.id)}  ${date.padEnd(6)}  ${state}: ${cut(job.goal ?? job.tasks.join(', '), 90)}${job.project ? `  (${job.project})` : ''}`
  })
  lines.push('')
  if (report.jobs.length > limit) lines.push(t.history.more(report.jobs.length - limit))
  if (report.skipped.length) lines.push(t.history.skipped(report.skipped.length))
  return [...lines, t.history.look].join('\n')
}

function projectsText(report, t) {
  return report.projects.map(project => {
    const missing = ['godotProject', 'git', 'gut'].filter(key => !project[key]).map(key => t.projects[key])
    return `  ${project.name}${project.default ? ` (${t.projects.default})` : ''}: ${project.root}${missing.length ? `  ${t.projects.missing}: ${missing.join(', ')}` : ''}`
  }).join('\n')
}

function diagnoseText(report, t, shared) {
  const words = t.diagnose, place = report.preserved ?? {}
  const lines = [`${report.state === 'complete' ? words.complete : shared.kind[report.state] ?? report.state}: ${shortId(report.id)}`]
  const add = (label, text) => { if (text) lines.push(`${label}: ${text}`) }
  if (report.task) lines.push('')
  add(words.task, report.task)
  add(words.stage, t.stage[report.stage] ?? report.stage)
  add(words.reason, t.reason[report.reason] ?? (report.reason && shared.message(report.reason)))
  if (report.count > 0) lines.push(words.tests(report.passing ?? 0, report.count))
  add(words.manager, report.decision)
  if (report.cause && shared.cause[report.cause]) lines.push(shared.cause[report.cause])
  if (report.setAside) lines.push(shared.saved(report.setAside))
  const id = shortId(report.id)
  const steps = {...shared.steps, complete:shared.steps.success, blocked:shared.steps.recheck}
  const next = place.merged && report.state === 'complete' ? words.merged
    : place.worktree === false ? place.branch ? words.branchOnly : words.gone
    : (steps[report.state] ?? steps.other)(id, {task:report.task, message:report.stopMessage})
  return [...lines, '', `${words.next}: ${next}`].join('\n')
}

function mergeText(report, t) {
  const words = t.merge
  if (report.result === 'conflict') return words.conflict(shortId(report.job), report.conflicts.join(', '))
  if (report.result === 'failed') return words.failed(t.error(report.reason))
  const jobs = report.jobs.map(job => `  ${shortId(job.id)}  ${cut(job.goal ?? '', 90)}  (${[words.files(job.files), ...(job.added ? [words.added] : [])].join('; ')})`)
  if (report.dryRun) return [words.preview(report.jobs.length, report.into), ...jobs, '', report.selectors.length ? words.tests(report.selectors.join(', ')) : words.none, words.execute].join('\n')
  const count = report.tests.reduce((sum, test) => sum + test.passing, 0)
  return [words.done(report.into), ...jobs, '', report.testedBefore ? words.before : count ? words.passed(count) : words.none,
    words.push(report.root.replaceAll('\\', '/'), report.into), words.clean].join('\n')
}

function toolText(report, t) {
  if (report.dryRun) return `${t.tool[report.action]}: ${t.tool.preview}`
  const result = `${t.tool[report.action]} ${t.tool[report.result] ?? report.result} (${t.tool.took(Math.round(report.durationMs / 1000))})`
  return report.output?.trim() ? `${report.output.trim()}\n\n${result}` : result
}

// null for reports without a text of their own.
export function readableText(report, language = 'en') {
  const t = wordsOf(language), shared = texts(language)
  switch (report.action) {
    case 'health': return healthText(report, t)
    case 'quota': return quotaText(report, t, shared.locale)
    case 'workers': return workersText(report, t, shared.locale)
    case 'history': return historyText(report, t, shared)
    case 'projects': return projectsText(report, t)
    case 'diagnose': return diagnoseText(report, t, shared)
    case 'merge': return mergeText(report, t)
    case 'gut': case 'import': case 'visual': return toolText(report, t)
    case 'manage': return report.manager?.models ? `${t.manage.preview(report.manager.models.join(', '), report.maxTasks, report.maxAttempts, report.manager.maxCalls)}\n${t.manage.next}` : null
    case 'pause-worker': case 'enable-worker':
      return (report.dryRun ? t.pause.preview : (report.requestedPause ? t.pause.paused : t.pause.enabled)(names[report.provider]))
    default: return null
  }
}

const keysOf = (value, path = '') => value && typeof value === 'object'
  ? Object.keys(value).flatMap(key => keysOf(value[key], `${path}.${key}`)) : [path]
export const readableKeys = Object.fromEntries(Object.entries(languages).map(([name, t]) => [name, keysOf(t).sort()]))
