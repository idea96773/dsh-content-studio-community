[CmdletBinding(DefaultParameterSetName='Update')]
param([Parameter(ParameterSetName='Restore', Mandatory=$true)][string]$RestoreFrom)
$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'DSHContentStudio\base-0.5.6'
$port=39856
$candidate=Join-Path $env:LOCALAPPDATA 'DSHContentStudio/first-delivery'
if (Test-Path -LiteralPath (Join-Path $candidate 'release.ready') -PathType Leaf) { $base=$candidate; $port=39865 }
. (Join-Path $PSScriptRoot 'studio-maintenance-lock.ps1')
$guard=Enter-StudioMaintenance $port
try {
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
  throw "Stop the studio on port $port before updating or restoring its code."
}
$profile=Join-Path $base 'home\profiles\web'
$target=Join-Path $profile 'node_modules\dsh-wewrite\lib'
$repo=Split-Path $PSScriptRoot
$backupRoot=Join-Path $base 'runtime-backups'
$source=Join-Path $repo 'lib'
if ($RestoreFrom) {
  $source=(Resolve-Path -LiteralPath $RestoreFrom).Path
  if (!(Split-Path $source).Equals($backupRoot,[StringComparison]::OrdinalIgnoreCase)) {throw '请选择独立写作台 runtime-backups 内的备份目录'}
}
$manifest=Get-Content -Raw -LiteralPath (Join-Path (Split-Path $target) 'package.json') | ConvertFrom-Json
if ($manifest.name -ne 'dsh-wewrite' -or $manifest.version -ne '0.5.6') {throw '当前目录不是已安装的 v0.5.6 底座'}
# Refuse redirected package folders. Hard-linked files are replaced by directory entry, never edited in place.
$cursor=Get-Item -LiteralPath $target
while ($cursor.FullName -ne (Split-Path $base)) {
  if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw '安装目录包含重定向，请先确认实际独立环境'}
  $cursor=$cursor.Parent
}
$files=@('client.js','index.js','shared.js','index.js.map','shared.js.map')
foreach ($name in $files) {
  if (!(Test-Path -LiteralPath (Join-Path $source $name) -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $target $name) -PathType Leaf)) {throw "缺少构建或已安装文件 $name"}
}
$tag=[Guid]::NewGuid().ToString('n')
$backup=Join-Path $backupRoot $tag
New-Item -ItemType Directory -Path $backup -Force | Out-Null
$applied=@()
try {
  foreach ($name in $files) {
    $dest=Join-Path $target $name
    $staged=Join-Path $target ('.studio-'+$tag+'-'+$name)
    [IO.File]::Copy((Join-Path $source $name),$staged)
    [IO.File]::Replace($staged,$dest,(Join-Path $backup $name))
    $applied+=$name
    if ((Get-FileHash -LiteralPath $dest).Hash -ne (Get-FileHash -LiteralPath (Join-Path $source $name)).Hash) {throw "写入校验失败 $name"}
  }
} catch {
  foreach ($name in $applied) {
    $rollback=Join-Path $target ('.restore-'+$tag+'-'+$name)
    [IO.File]::Copy((Join-Path $backup $name),$rollback)
    [IO.File]::Replace($rollback,(Join-Path $target $name),(Join-Path $backup ($name+'.failed')))
  }
  throw
}
Write-Output "已更新并核对五个构建文件。上一版备份位于 $backup"
} finally { Exit-StudioMaintenance $guard }
