import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { diagnose } from './monitor.mjs'
import { shortId } from './queues.mjs'

// Short text for people, in English or Turkish ("language" in local/config.json). Scripts and
// agents keep getting the full JSON report. Text written by the models is shown as it came.
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
const resume = id => `node cli.mjs resume ${shortId(id)} --execute`

const limitList = (limits, show) => Object.entries(limits)
  .map(([provider, left]) => `${{claude:'Claude', codex:'ChatGPT'}[provider]} ${show(left)}`).join(', ')

// When a limit is renewed, in local time: the time alone when that is within a day.
export function resetTime(resets, locale) {
  const at = Date.parse(resets)
  if (!Number.isFinite(at)) return null
  return new Date(at).toLocaleString(locale, {hour:'2-digit', minute:'2-digit', hourCycle:'h23', ...(at - Date.now() < 86400000 ? {} : {day:'numeric', month:'short'})})
}

const shortList = (event, show) => Object.entries(event.short ?? {}).map(([provider, short]) =>
  `. ${show({claude:'Claude', codex:'ChatGPT'}[provider], short, Math.round(short.minutes / 60))}`).join('')

const languages = {
  en: {
    locale:'en-US',
    kind:{success:'SUCCESS', partial:'PARTIAL', prepared:'PREPARED', pending:'PENDING', approval:'APPROVAL', retry:'RETRY',
      scheduling:'SCHEDULING', budget:'BUDGET', blocked:'BLOCKED', interrupted:'INTERRUPTED', 'final-check':'FINAL-CHECK'},
    label:{done:'done', aside:'set aside', skipped:'skipped', pending:'pending', blocked:'blocked', failed:'failed', running:'running'},
    title:(done, all, project) => `${done} of ${plural(all, 'task')} done${project ? ` in ${project}` : ''}`,
    passed:count => `${plural(count, 'test')} passed`, corrected:'corrected once', checks:(met, all) => `${met} of ${all} checks confirmed`,
    played:(right, all) => `played the game, ${right} of ${all} steps as expected`, cutOff:from => `${from} was stopped by its limit, its edits were kept`, tookOver:from => `took over from ${from}`,
    needs:id => `needs ${id}`, testsOnly:'tests only', approved:'high risk, approved by the manager', unapproved:'high risk, needs your approval',
    unseen:'The screenshots do not show the change itself. Look at it in the game before you merge.',
    saved:path => `Changes saved in ${path}`, shots:paths => `Screenshots: ${paths}`,
    finalCheck:'Final check passed: earlier tests still pass on the last commit.',
    tokens:(input, cached, output, calls) => `Tokens: ${input} in (${cached} cached), ${output} out, ${plural(calls, 'AI call')}`,
    budget:(used, max) => `Budget: ${used} of ${max} attempts`, managerBudget:(used, max) => `, ${used} of ${max} manager calls`,
    branch:'Branch', changes:'Changes', next:'Next',
    cause:{tools:'A tool failed; the change itself may be fine.', work:'The change itself did not pass.'},
    message:text => text,
    steps:{
      success:id => `Review the branch. To join it with your project, tested first: node cli.mjs merge ${shortId(id)} --execute`,
      merged:() => 'Nothing, this job is already merged.',
      'merged-kept':() => 'This job is already merged. To remove its working copy: node cli.mjs clean --execute',
      gone:() => 'The working copy of this job was removed, so it cannot go on. Start a new goal instead.',
      recheck:id => `To check the changes again and correct them once: ${resume(id)}`,
      partial:id => `Review the branch and the set-aside changes. To try the set-aside tasks again: ${resume(id)}`,
      blocked:id => `See why: node cli.mjs diagnose ${shortId(id)}. To check the changes again and correct them once: ${resume(id)}`,
      prepared:id => `Review the tasks above, then run: ${resume(id)}`,
      pending:id => `Run it: ${resume(id)}`,
      approval:(id, stop) => `Review task ${stop.task}. To approve it: ${resume(id)} --approve-task ${stop.task}`,
      retry:id => `The worker could not run. When that is fixed: ${resume(id)}`,
      scheduling:id => `No worker is available. Check node cli.mjs quota, then: ${resume(id)}`,
      budget:(id, stop) => `A budget is used up. To go on, raise it: ${resume(id)} ${/^Manager/.test(stop?.message ?? '') ? '--max-manager-calls' : '--max-attempts'} NUMBER`,
      interrupted:id => `The run was interrupted, or is still active. To repeat the task: ${resume(id)}`,
      'final-check':id => `The final check was interrupted. Repeat it: ${resume(id)}`,
      other:id => `See node cli.mjs diagnose ${shortId(id)}`
    },
    clean:{
      result:{'would-remove':'can be removed', removed:'removed', kept:'kept', failed:'not removed'},
      reason:{unfinished:'not finished', 'unsaved-edits':'has uncommitted edits', 'not-merged':'not merged yet', 'checked-out':'branch is checked out elsewhere',
        filesystem:'files could not be removed'},
      none:'Nothing to clean up.', patch:path => typeof path === 'string' ? `change saved in ${path}` : 'its change will be saved first',
      execute:id => `To remove: node cli.mjs clean ${id ? id + ' ' : ''}--execute`,
      one:'To remove a kept one as well, after saving its change: node cli.mjs clean ID --execute'
    },
    lessons:{none:project => `No lessons yet for ${project}.`, some:(project, used) => `Lessons for ${project}. The first ${used} are given to planners and workers.`,
      forget:'To forget one: node cli.mjs lessons NUMBER --execute', forgotten:text => `Forgotten: ${text}`, would:text => `Would forget: ${text}\nTo do it, add --execute.`},
    list:{empty:'The list is empty. Add a goal: node cli.mjs list add "<goal>" --execute', state:{waiting:'WAITING', failed:'NOT PLANNED', unknown:'UNKNOWN', 'no-model':'NO MODEL'},
      added:goal => `Added: ${goal}`, removed:goal => `Removed from the list: ${goal}`, preview:'Nothing was saved. To do it, add --execute.',
      stopped:why => `The list stopped and keeps its place: ${why}`, run:'Run the waiting goals: node cli.mjs list run --execute',
      look:id => `node cli.mjs summary ${shortId(id)}`, notice:(done, attention) => [`${plural(done, 'goal')} finished`, attention ? `${attention} need${attention === 1 ? 's' : ''} your attention` : 'Review the branches when you are ready'],
      noticeStopped:'The work list stopped'},
    progress:{
      leftover:e => `Removed the empty working copy of a run that was cut off (${shortId(e.id)})`,
      'leftover-kept':e => `A run that was cut off left a working copy that needs a look: node cli.mjs clean ${shortId(e.id)}`,
      prepare:e => e.cached ? 'Preparing the assets in the background, from an earlier import'
        : 'Importing all assets in the background. This takes longer once and is kept for later jobs',
      merging:e => `Joining ${plural(e.jobs, 'job')} with ${e.into} in a copy`,
      'merge-tests':e => `Running ${plural(e.count, 'test script')} on the joined work`,
      planning:e => `Planning with ${e.model}`,
      manager:e => `${e.purpose === 'plan' ? 'Planning' : 'Reviewing'} with ${e.model}`,
      'manager-failed':e => `${e.model} could not run (${e.reason})`,
      recovered:e => `${e.task}: the last run was interrupted, starting this task again${e.path ? `. Partial changes saved in local/${e.path}` : ''}`,
      'commit-kept':e => `${e.task}: the last run was interrupted right after its commit. The commit is kept, nothing is repeated`,
      reopened:e => `Continuing a stopped job${e.reason ? `. It stopped because: ${e.reason}` : ''}`,
      rechecking:e => `${e.task}: checking the finished changes again, without a worker`,
      shots:e => `${e.task}: taking ${plural(e.count, 'screenshot')} of the game for the review`,
      'shots-before':e => `${e.task}: taking ${plural(e.count, 'screenshot')} of the game before the change`,
      play:e => `${e.task}: playing the game for the review (${plural(e.count, 'step')})`,
      'list-goal':e => `\nGoal ${e.number} of ${e.all}: ${e.goal}`,
      'list-overlap':e => `Goals ${e.other} and ${e.number} both changed ${e.files.join(', ')}. Merging both may conflict`,
      'list-memory':() => 'Too little free memory for another goal beside the running one. It starts when that one is done',
      'list-failed':e => `Goal ${e.number} could not run: ${e.reason}`,
      lesson:e => `Lesson kept for later jobs: ${e.text}`,
      uncommitted:e => `${plural(e.files, 'uncommitted file')} in the project left alone. This job starts from the last commit`,
      overlap:e => `Also changed in your project, so merging may conflict: ${e.files.join(', ')}`,
      limits:e => `Weekly limit left: ${limitList(e.limits, left => left === null ? 'unknown' : `${left}%`)}` + shortList(e, (name, short, hours) =>
        `${name}, ${hours}-hour limit: ${short.remaining}%${short.remaining || !short.resets ? '' : `, resets at ${resetTime(short.resets, 'en-US')}`}`),
      'manager-low':e => `ChatGPT weekly limit: ${e.remaining}% left, below ${e.minimum}%. ${e.model} is the manager now`,
      'manager-limit-unknown':e => `The ChatGPT weekly limit could not be read, continuing with ${e.model}`,
      scout:e => `Finding the code this goal is about (${e.model})`,
      scouted:e => `Found ${plural(e.cases, 'case')} in ${plural(e.files, 'file')}`,
      'scout-failed':() => 'The search for the code gave nothing usable, planning without it',
      quick:e => `One change in at most ${plural(e.files, 'file')}: no plan needed, the manager decides on the result`,
      planned:e => `Planned ${plural(e.tasks, 'task')}, job ${shortId(e.id)}`,
      ahead:e => `${e.task}: being written at the same time (${e.model}), it needs nothing from the current task`,
      'ahead-dropped':e => `${e.task}: what was written at the same time could not be used, writing it again`,
      running:e => e.ahead ? `${e.task}: its turn, taking over what ${e.model} wrote at the same time` : `${e.task}: working${e.model ? ` with ${e.model}` : ''}`,
      correction:e => `${e.task}: correcting with ${e.model}. ${e.reason}`,
      'cut-off':e => `${e.task}: ${e.provider} reached its usage limit while writing. Its edits are kept and checked`,
      'play-moved':e => e.scene ? `${e.task}: the play test starts in ${e.scene}, which reads its options` : `${e.task}: no scene reads the options of the play test, so it is left out`,
      failover:e => `${e.task}: ${e.from} could not run (${e.reason}), continuing with ${e.model}`,
      'set-aside':e => `${e.task}: set aside. ${e.reason}`,
      done:e => `${e.task}: done`
    }
  },
  tr: {
    locale:'tr-TR',
    kind:{success:'TAMAMLANDI', partial:'KISMEN TAMAMLANDI', prepared:'PLAN HAZIR', pending:'BEKLİYOR', approval:'ONAYIN GEREKİYOR',
      retry:'İŞÇİ ÇALIŞAMADI', scheduling:'UYGUN İŞÇİ YOK', budget:'SINIRA ULAŞILDI', blocked:'DURDU', interrupted:'YARIDA KESİLDİ',
      'final-check':'SON KONTROL YARIDA KALDI'},
    label:{done:'bitti', aside:'ayrıldı', skipped:'atlandı', pending:'bekliyor', blocked:'takıldı', failed:'olmadı', running:'yarım'},
    title:(done, all, project) => `${done}/${all} görev bitti${project ? ` (proje: ${project})` : ''}`,
    passed:count => `${count} test geçti`, corrected:'bir kez düzeltildi', checks:(met, all) => `${met}/${all} ölçüt doğrulandı`,
    played:(right, all) => `oyun oynandı, ${right}/${all} adım beklendiği gibi`, cutOff:from => `${from} limite takıldı, yazdıkları kullanıldı`, tookOver:from => `${from} çalışamayınca devraldı`,
    needs:id => `önce şu görev bitmeli: ${id}`, testsOnly:'yalnızca test', approved:'yüksek riskli, yönetici onayladı', unapproved:'yüksek riskli, onayın gerekiyor',
    unseen:"Ekran görüntülerinde değişikliğin kendisi görünmüyor. Birleştirmeden önce oyunda kendin bak.",
    saved:path => `Değişiklikler burada saklandı: ${path}`, shots:paths => `Ekran görüntüleri: ${paths}`,
    finalCheck:'Son kontrol geçti: önceki testler son halde de geçiyor.',
    tokens:(input, cached, output, calls) => `Token: ${input} giriş (${cached} önbellekten), ${output} çıkış, ${calls} AI çağrısı`,
    budget:(used, max) => `Kullanım: ${used}/${max} deneme`, managerBudget:(used, max) => `, ${used}/${max} yönetici çağrısı`,
    branch:'Dal', changes:'Değişiklikleri gör', next:'Sırada',
    cause:{tools:'Bir araç çalışmadı, değişikliğin kendisi doğru olabilir.', work:'Değişikliğin kendisi kontrolden geçmedi.'},
    message:text => turkishMessages.reduce((out, [from, to]) => out.replace(from, () => to), text),
    steps:{
      success:id => `Dalı incele. Önce test edip projene almak için: node cli.mjs merge ${shortId(id)} --execute`,
      merged:() => 'Yapılacak bir şey yok, bu iş zaten birleştirilmiş.',
      'merged-kept':() => 'Bu iş zaten birleştirilmiş. Çalışma kopyasını silmek için: node cli.mjs clean --execute',
      gone:() => 'Bu işin çalışma kopyası silinmiş, sürdürülemez. Bunun yerine yeni bir hedef ver.',
      recheck:id => `Değişiklikleri yeniden denetlemek ve bir kez düzeltmek için: ${resume(id)}`,
      partial:id => `Dalı ve ayrılan değişiklikleri incele. Ayrılan görevleri yeniden denemek için: ${resume(id)}`,
      blocked:id => `Nedenine bak: node cli.mjs diagnose ${shortId(id)}. Değişiklikleri yeniden denetlemek ve bir kez düzeltmek için: ${resume(id)}`,
      prepared:id => `Yukarıdaki görevleri incele, sonra çalıştır: ${resume(id)}`,
      pending:id => `Çalıştır: ${resume(id)}`,
      approval:(id, stop) => `Şu görevi incele: ${stop.task}. Onaylamak için: ${resume(id)} --approve-task ${stop.task}`,
      retry:id => `İşçi çalışamadı. Sorun giderilince: ${resume(id)}`,
      scheduling:id => `Uygun işçi yok. Önce bak: node cli.mjs quota. Sonra: ${resume(id)}`,
      budget:(id, stop) => `İzin verilen sınır doldu. Devam etmek için sınırı artır: ${resume(id)} ${/^Manager/.test(stop?.message ?? '') ? '--max-manager-calls' : '--max-attempts'} SAYI`,
      interrupted:id => `İş yarıda kesildi ya da hâlâ çalışıyor. Kaldığı görevden devam etmek için: ${resume(id)}`,
      'final-check':id => `Son kontrol yarıda kaldı. Tekrarla: ${resume(id)}`,
      other:id => `Ayrıntı: node cli.mjs diagnose ${shortId(id)}`
    },
    clean:{
      result:{'would-remove':'silinebilir', removed:'silindi', kept:'duruyor', failed:'silinemedi'},
      reason:{unfinished:'bitmemiş', 'unsaved-edits':"commit'lenmemiş değişiklik var", 'not-merged':'henüz birleştirilmemiş',
        'checked-out':'dal başka bir yerde açık', filesystem:'dosyalar silinemedi'},
      none:'Temizlenecek bir şey yok.', patch:path => typeof path === 'string' ? `değişiklik burada saklandı: ${path}` : 'önce değişikliği saklanacak',
      execute:id => `Silmek için: node cli.mjs clean ${id ? id + ' ' : ''}--execute`,
      one:'Duranlardan birini de, değişikliğini saklayıp silmek için: node cli.mjs clean KİMLİK --execute'
    },
    lessons:{none:project => `${project} için henüz ders yok.`, some:(project, used) => `${project} projesinin dersleri. İlk ${used} tanesi planlayana ve işçilere verilir.`,
      forget:'Birini silmek için: node cli.mjs lessons NUMARA --execute', forgotten:text => `Silindi: ${text}`, would:text => `Silinecek ders: ${text}\nSilmek için --execute ekle.`},
    list:{empty:'Liste boş. Hedef eklemek için: node cli.mjs list add "<hedef>" --execute', state:{waiting:'SIRADA', failed:'PLANLANAMADI', unknown:'BİLİNMİYOR', 'no-model':'YÖNETİCİ ÇALIŞAMADI'},
      added:goal => `Eklendi: ${goal}`, removed:goal => `Listeden çıkarıldı: ${goal}`, preview:'Henüz kaydedilmedi. Kaydetmek için --execute ekle.',
      stopped:why => `Liste durdu, kaldığı yer saklandı: ${why}`, run:'Sıradaki hedefleri çalıştırmak için: node cli.mjs list run --execute',
      look:id => `node cli.mjs summary ${shortId(id)}`, notice:(done, attention) => [`${done} hedef bitti`, attention ? `${attention} hedef sana bakmayı bekliyor` : 'Hazır olduğunda dalları inceleyebilirsin'],
      noticeStopped:'İş listesi durdu'},
    progress:{
      leftover:e => `Yarıda kesilen bir çalışmadan kalan boş çalışma kopyası silindi (${shortId(e.id)})`,
      'leftover-kept':e => `Yarıda kesilen bir çalışmadan kalan kopyaya bakman gerekiyor: node cli.mjs clean ${shortId(e.id)}`,
      prepare:e => e.cached ? 'Oyun dosyaları arka planda hazırlanıyor (önceki içe aktarmadan)'
        : 'Oyun dosyaları arka planda baştan içe aktarılıyor. Bu bir kez uzun sürer, sonraki işler için saklanır',
      merging:e => `${e.jobs} iş, bir kopyada ${e.into} dalıyla birleştiriliyor`,
      'merge-tests':e => `Birleşmiş halde ${e.count} test dosyası çalıştırılıyor`,
      planning:e => `Planlanıyor (${e.model})`,
      manager:e => `${e.purpose === 'plan' ? 'Planlanıyor' : 'İnceleniyor'} (${e.model})`,
      'manager-failed':e => `${e.model} çalışamadı (${e.reason})`,
      recovered:e => `${e.task}: önceki çalışma yarıda kesilmiş, görev baştan başlıyor${e.path ? `. Yarım değişiklikler burada saklandı: local/${e.path}` : ''}`,
      'commit-kept':e => `${e.task}: önceki çalışma tam commit'ten sonra kesilmiş. Commit geçerli, görev tekrarlanmıyor`,
      reopened:e => `Duran işe devam ediliyor${e.reason ? `. Durma nedeni: ${e.reason}` : ''}`,
      rechecking:e => `${e.task}: hazır değişiklikler yeniden denetleniyor, işçi çalışmıyor`,
      shots:e => `${e.task}: inceleme için oyundan ${e.count} ekran görüntüsü alınıyor`,
      'shots-before':e => `${e.task}: değişiklikten önce oyundan ${e.count} ekran görüntüsü alınıyor`,
      play:e => `${e.task}: inceleme için oyun oynanıyor (${e.count} adım)`,
      'list-goal':e => `\nHedef ${e.number}/${e.all}: ${e.goal}`,
      'list-overlap':e => `Hedef ${e.other} ve ${e.number} aynı dosyaları değiştirdi: ${e.files.join(', ')}. İkisini birleştirirken çakışabilir`,
      'list-memory':() => 'Boş bellek ikinci bir hedefi yan yana çalıştırmaya yetmiyor. Çalışan hedef bitince başlayacak',
      'list-failed':e => `Hedef ${e.number} çalıştırılamadı: ${e.reason}`,
      lesson:e => `Sonraki işler için ders yazıldı: ${e.text}`,
      uncommitted:e => `Projede commit'lenmemiş ${e.files} dosya var, onlara dokunulmuyor. İş son commit'ten başlıyor`,
      overlap:e => `Bu dosyalar senin klasöründe de değişmiş, birleştirirken çakışabilir: ${e.files.join(', ')}`,
      limits:e => `Kalan haftalık limit: ${limitList(e.limits, left => left === null ? 'okunamadı' : `%${left}`)}` + shortList(e, (name, short, hours) =>
        `${name}, ${hours} saatlik limit: %${short.remaining}${short.remaining || !short.resets ? '' : `, yenilenme ${resetTime(short.resets, 'tr-TR')}`}`),
      'manager-low':e => `ChatGPT haftalık limitinin %${e.remaining} kadarı kaldı (sınır %${e.minimum}). Yönetici artık ${e.model}`,
      'manager-limit-unknown':e => `ChatGPT haftalık limiti okunamadı, ${e.model} ile devam ediliyor`,
      scout:e => `Hedefle ilgili kod aranıyor (${e.model})`,
      scouted:e => `${e.cases} madde, ${e.files} dosyada bulundu`,
      'scout-failed':() => 'Kod araması kullanılabilir bir sonuç vermedi, onsuz planlanıyor',
      quick:e => `Tek parça iş (en çok ${e.files} dosya): plana gerek yok, yönetici sonuca bakıp karar verecek`,
      planned:e => `${e.tasks} görev planlandı, iş kimliği: ${shortId(e.id)}`,
      ahead:e => `${e.task}: aynı anda yazılıyor (${e.model}), şu anki göreve bağlı değil`,
      'ahead-dropped':e => `${e.task}: aynı anda yazılan değişiklik kullanılamadı, yeniden yazılıyor`,
      running:e => e.ahead ? `${e.task}: sıra bunda, ${e.model} modelinin aynı anda yazdığı değişiklik alınıyor` : `${e.task}: çalışılıyor${e.model ? ` (${e.model})` : ''}`,
      correction:e => `${e.task}: düzeltiliyor (${e.model}). ${e.reason}`,
      'cut-off':e => `${e.task}: ${e.provider} yazarken kullanım limitine takıldı. Yazdıkları saklandı, şimdi denetleniyor`,
      'play-moved':e => e.scene ? `${e.task}: oyun denemesi, seçenekleri okuyan ${e.scene} sahnesinde başlayacak` : `${e.task}: oyun denemesinin seçeneklerini okuyan sahne yok, deneme atlandı`,
      failover:e => `${e.task}: ${e.from} çalışamadı (${e.reason}), ${e.model} devam ediyor`,
      'set-aside':e => `${e.task}: ayrıldı. ${e.reason}`,
      done:e => `${e.task}: bitti`
    }
  }
}

// The orchestrator's own messages. Anything not listed stays in English.
const turkishMessages = [
  ['Manager rejected the change: ', 'Yönetici değişikliği reddetti: '],
  ['The correction changed nothing.', 'Düzeltme hiçbir şeyi değiştirmedi.'],
  ['Targeted GUT failed or ran without a verifiable passing summary', 'Testler geçmedi veya sonuçları doğrulanamadı'],
  ['Godot import process failed', 'Godot içe aktarması çalışmadı'],
  ['Godot import emitted errors', 'Godot içe aktarırken hata verdi'],
  ['Automatic review blocked scoped edits', 'Otomatik kontrol değişikliği durdurdu'],
  ['Worker produced no scoped edits', 'İşçi hiçbir dosyayı değiştirmedi'],
  ['The run was interrupted', 'Çalışma yarıda kesildi'],
  ['Worker did not complete', 'İşçi görevi tamamlayamadı'],
  ['Worker reported incomplete work', 'İşçi görevin tamamlanmadığını bildirdi'],
  ['Worker returned no verifiable completion status', 'İşçinin yanıtı okunamadı'],
  ['Changed-file limit exceeded', 'İzin verilenden fazla dosya değişti'],
  ['Another Git command is using this working copy, or one was cut off a moment ago. Try again in a few minutes.', 'Bu çalışma kopyasını başka bir git komutu kullanıyor ya da az önce biri yarıda kesildi. Birkaç dakika sonra yeniden dene.'],
  ['Unexpected Git change. Inspect the worktree manually.', 'Beklenmeyen bir dosya değişikliği var. Çalışma klasörünü kendin incele.'],
  ['Manager call budget exhausted before review', 'İnceleme için yönetici çağrısı kalmadı'],
  ['Manager call budget exhausted', 'Yönetici çağrısı sınırı doldu'],
  ['Manager call failed: ', 'Yönetici çalışamadı: '],
  ['No worker could run', 'Hiçbir işçi çalışamadı'],
  ['Final check failed: ', 'Son kontrol geçmedi: '],
  [' fails on the final commit', ' son halde geçmiyor']
]

export const texts = language => Object.hasOwn(languages, language ?? '') ? languages[language] : languages.en

export function readLanguage(local) {
  try { return JSON.parse(readFileSync(join(local, 'config.json'), 'utf8').replace(/^\uFEFF/, '')).language ?? 'en' }
  catch { return 'en' }
}

export function reportState(report) {
  if (report.stop) return report.stop.kind
  if (report.tasks.every(task => task.status === 'done')) return 'success'
  return report.result === 'prepared' ? 'prepared' : 'pending'
}

export function isQueueReport(report) {
  return Boolean(report?.id && report.branch && Array.isArray(report.tasks))
}

// `place` says where the work is now (whereIs in queues.mjs). Without it the worktree is there.
export function summarize(report, rows = [], language = 'en', place = null) {
  const t = texts(language)
  const number = value => value.toLocaleString(t.locale)
  const kind = reportState(report)
  const done = report.tasks.filter(task => task.status === 'done')
  const lines = [`${t.kind[kind] ?? kind}: ${t.title(done.length, report.tasks.length, report.project)}`, ...(report.goal ? [report.goal] : []), '']
  const aside = new Set()
  for (const task of report.tasks) {
    const blockedBy = task.dependsOn.find(dep => aside.has(dep))
    if (task.aside || blockedBy) aside.add(task.id)
    const run = task.runs?.at(-1)
    const facts = []
    let label = task.status
    if (task.status === 'done') {
      if (run?.model) facts.push(run.model)
      const tests = (task.tests ?? []).reduce((sum, test) => sum + test.count, 0)
      if (tests) facts.push(t.passed(tests))
      const checks = task.managerReview?.checks
      if (checks) facts.push(t.checks(checks.filter(check => check.met === 'yes').length, checks.length))
      const looked = (task.play?.steps ?? []).filter(step => step.ok !== undefined)
      if (looked.length) facts.push(t.played(looked.filter(step => step.ok).length, looked.length))
      if (task.correction) facts.push(t.corrected)
      if (task.cutOff) facts.push(t.cutOff(task.cutOff.provider))
      if (task.failover) facts.push(t.tookOver(task.failover.from))
    } else if (task.aside) label = 'aside'
    else if (blockedBy) { label = 'skipped'; facts.push(t.needs(blockedBy)) }
    else if (task.status === 'pending') {
      facts.push(task.files.join(', ') || t.testsOnly)
      if (task.risk === 'high') facts.push(task.managerApproval ? t.approved : t.unapproved)
    }
    lines.push(`  ${(t.label[label] ?? label).padEnd(9)}  ${task.id}${facts.length ? `  (${facts.join('; ')})` : ''}`)
    const why = task.error ?? (report.stop?.task === task.id ? report.stop.message : undefined)
    if (why && task.status !== 'done') lines.push(`             ${t.message(why)}`)
    const shots = [...(task.before?.shots ?? []), ...(task.shots ?? []), ...(task.play ? [task.play] : [])].flatMap(shot => shot.files ?? shot.file ?? []).map(file => `local/shots/${report.id}/${file}`)
    if (shots.length) lines.push(`             ${t.shots(shots.join(', '))}`)
    if (task.status === 'done' && task.managerReview?.seen === false) lines.push(`             ${t.unseen}`)
    if (task.aside) lines.push(`             ${t.saved(`local/${task.aside}`)}`)
  }
  lines.push('')
  if (report.stop?.message && !report.stop.task) lines.push(t.message(report.stop.message))
  const cause = ['blocked', 'partial'].includes(kind) ? t.cause[diagnose(report).cause] : undefined
  if (cause) lines.push(cause)
  if (report.finalCheck?.result === 'success') lines.push(t.finalCheck)
  const used = rows.filter(row => row.action === 'usage' && row.id === report.id)
  if (used.length) {
    const sum = key => number(used.reduce((total, row) => total + (row[key] ?? 0), 0))
    lines.push(t.tokens(sum('input'), sum('cached'), sum('output'), used.length))
  }
  lines.push(t.budget(report.attempts, report.maxAttempts) +
    (report.manager ? t.managerBudget(report.manager.calls, report.manager.maxCalls) : ''))
  const removed = place?.worktree === false
  if (done.length && report.worktree) {
    if (!removed || place.branch) lines.push(`${t.branch}: ${report.branch}`)
    if (!removed || place.branch || place.merged) lines.push(`${t.changes}: git -C "${(removed ? place.root : report.worktree).replaceAll('\\', '/')}" ` +
      `diff ${report.base.slice(0, 12)} ${report.head.slice(0, 12)}`)
  }
  const step = kind === 'success' && place?.merged ? removed ? 'merged' : 'merged-kept' : removed && !(kind === 'success' && place.branch) ? 'gone' : kind
  lines.push('', `${t.next}: ` + (t.steps[step] ?? t.steps.other)(report.id, report.stop))
  return lines.join('\n')
}

export function cleanText(report, language = 'en') {
  const t = texts(language)
  if (!report.items.length) return t.clean.none
  const lines = report.items.map(item => {
    const facts = [item.reason && (t.clean.reason[item.reason] ?? t.message(item.reason)), item.patch && t.clean.patch(item.patch)].filter(Boolean)
    return `  ${t.clean.result[item.result].padEnd(15)} ${item.id}  ${item.project}${facts.length ? `  (${facts.join('; ')})` : ''}`
  })
  const removable = report.items.filter(item => item.result === 'would-remove')
  if (removable.length) lines.push('', t.clean.execute(removable[0].patch ? removable[0].id : null))
  if (report.items.some(item => item.result === 'kept' && item.reason !== 'checked-out')) lines.push('', t.clean.one)
  return lines.join('\n')
}

export function lessonsText(report, language = 'en') {
  const t = texts(language).lessons
  if (report.forget) return (report.dryRun ? t.would : t.forgotten)(report.forget)
  if (!report.lessons.length) return t.none(report.project)
  return [t.some(report.project, report.used), '',
    ...report.lessons.map(item => `  ${String(item.number).padStart(2)}. ${item.text}  (${item.date}${item.times > 1 ? `, ${item.times}x` : ''})`), '', t.forget].join('\n')
}

export function listText(report, language = 'en') {
  const t = texts(language), lines = []
  if (report.added) lines.push(t.list.added(report.added))
  if (report.removed) lines.push(t.list.removed(report.removed))
  if (lines.length) lines.push(...(report.dryRun ? [t.list.preview] : []), '')
  if (!report.items.length) return [...lines, t.list.empty].join('\n')
  for (const item of report.items) {
    const state = t.list.state[item.state] ?? t.kind[item.state] ?? item.state
    lines.push(`  ${String(item.number).padStart(2)}. ${state}: ${item.goal}  (${item.project})`)
    if (item.error) lines.push(`      ${t.message(item.error)}`)
    if (item.id && item.state !== 'pending') lines.push(`      ${t.list.look(item.id)}`)
  }
  lines.push('')
  if (report.stopped) lines.push(t.list.stopped(t.message(report.stopped)))
  if (report.items.some(item => ['waiting', 'pending', 'interrupted', 'retry', 'scheduling', 'final-check', 'no-model'].includes(item.state))) lines.push(t.list.run)
  return lines.join('\n').trimEnd()
}

export function listNotice(report, language = 'en') {
  const t = texts(language), [title, text] = t.list.notice(report.done, report.attention)
  return report.stopped ? [t.list.noticeStopped, t.message(report.stopped)] : [title, text]
}

export function summaryFor(report, local, place = null) {
  let rows = []
  try { rows = readFileSync(join(local, 'history.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  return summarize(report, rows, readLanguage(local), place)
}

// One readable line per progress event; null for events that say nothing new to a person. Goals that
// run side by side have their number in front.
export function progressLine(event, language = 'en') {
  const t = texts(language)
  const shown = event.reason ? {...event, reason:t.message(event.reason)} : event
  const line = t.progress[event.phase]?.(shown) ?? null
  return line && event.goalNumber ? `[${event.goalNumber}] ${line}` : line
}
export const languageKeys = Object.fromEntries(Object.entries(languages).map(([name, t]) =>
  [name, ['kind', 'label', 'steps', 'cause', 'lessons', 'list', 'progress', 'clean'].flatMap(group => Object.keys(t[group]))
    .concat(Object.keys(t.list.state), Object.keys(t.clean.result), Object.keys(t.clean.reason)).concat(Object.keys(t)).sort()]))
