[CmdletBinding()]
param([string]$TrialDirectory)
$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'DSHContentStudio/base-0.5.6'
$candidate = Join-Path $env:LOCALAPPDATA 'DSHContentStudio/first-delivery'
if (Test-Path -LiteralPath (Join-Path $candidate 'release.ready') -PathType Leaf) { $base = $candidate }
if ($TrialDirectory) { $base = (Resolve-Path -LiteralPath $TrialDirectory).Path }
$storage = Join-Path $base 'home/storages'
$backupRoot = Join-Path $base 'data-backups'
$destination = Join-Path $backupRoot ([DateTime]::Now.ToString('yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8))

function Get-StateFiles {
  @(Get-ChildItem -LiteralPath $storage -File -Filter 'dsh_*.json' | Sort-Object Name)
}
function Get-StateManifest {
  @(Get-StateFiles | ForEach-Object {
    if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected redirected storage file.' }
    [pscustomobject]@{ name = $_.Name; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
  })
}
foreach ($path in @($base, (Join-Path $base 'home'), $storage, $backupRoot)) {
  if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected redirected storage directory.'
  }
}
$before = @(Get-StateManifest)
if ($before.Count -eq 0) { throw 'No Content Studio storage files found.' }
New-Item -ItemType Directory -Path $destination -Force | Out-Null
foreach ($entry in $before) {
  $copy = Join-Path $destination $entry.name
  # Validate the same bytes that are written. Legacy business records can predate the write guard.
  $bytes = [IO.File]::ReadAllBytes((Join-Path $storage $entry.name))
  $content = [Text.Encoding]::UTF8.GetString($bytes)
  $forbidden = '(?i)dsh-(owned|sector)-dpapi-v1:|\b(sk-[\w-]{12,}|r8_[\w-]{12,}|AIza[\w-]{20,}|Bearer\s+[^\s"]+)|"(api[_-]?key|app[_-]?secret|secret|password|access[_-]?(secret|token)|refresh[_-]?token|authorization|cookie|WEWRITE_IMG_\w+|WEWRITE_WECHAT_SECRET|WEWRITE_ZHIHU_ACCESS_SECRET)"\s*:\s*"[^"]+'
  if ($content -match $forbidden) { throw 'Credential material detected. Backup stopped.' }
  try {
    $parsed = ConvertFrom-Json -InputObject $content -ErrorAction Stop
    $normalized = ConvertTo-Json -InputObject $parsed -Depth 100 -Compress -WarningAction Stop
  } catch { throw 'Business storage JSON could not be safely checked. Backup stopped.' }
  if ($normalized -match $forbidden) { throw 'Credential material detected. Backup stopped.' }
  [IO.File]::WriteAllBytes($copy, $bytes)
  if ((Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash -ne $entry.sha256) {
    throw 'The source changed during backup. This snapshot has no completion manifest.'
  }
}
$after = @(Get-StateManifest)
if (Compare-Object $before $after -Property name,sha256) { throw 'Concurrent storage update. Retry the backup.' }
ConvertTo-Json -InputObject $before | Set-Content -LiteralPath (Join-Path $destination 'manifest.json') -Encoding utf8
Write-Output $destination
