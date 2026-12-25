import { spawn } from 'node:child_process'
import { join } from 'node:path'

// A desktop notice for work that ran unattended. The text travels in the environment, never inside
// a command, and a notice that cannot be shown is no error.
const toast = `$ErrorActionPreference='Stop'
[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime] | Out-Null
$xml=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$text=$xml.GetElementsByTagName('text')
$text.Item(0).AppendChild($xml.CreateTextNode($env:NOTICE_TITLE)) | Out-Null
$text.Item(1).AppendChild($xml.CreateTextNode($env:NOTICE_TEXT)) | Out-Null
$app='{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))`

export function noticeCommand(platform = process.platform, env = process.env) {
  if (platform === 'win32') return [join(env.SystemRoot ?? 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', toast]]
  if (platform === 'darwin') return ['osascript', ['-e',
    'display notification (system attribute "NOTICE_TEXT") with title (system attribute "NOTICE_TITLE")']]
  return ['sh', ['-c', 'exec notify-send -- "$NOTICE_TITLE" "$NOTICE_TEXT"']]
}

export function notify(title, text) {
  return new Promise(resolve => {
    try {
      const [command, args] = noticeCommand()
      const child = spawn(command, args, {stdio:'ignore', windowsHide:true, timeout:15000,
        env:{...process.env, NOTICE_TITLE:title.slice(0, 100), NOTICE_TEXT:text.slice(0, 200)}})
      child.once('error', () => resolve(false))
      child.once('close', code => resolve(code === 0))
    } catch { resolve(false) }
  })
}
