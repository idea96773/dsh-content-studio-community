# Run on a clean Windows runner. Both the previous install and the data are synthetic.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('studio-release-rehearsal-' + [guid]::NewGuid().ToString('N'))
$priorAppData = $env:LOCALAPPDATA
try {
    $env:LOCALAPPDATA = $fixture
    $base = Join-Path $fixture 'DSHContentStudio/first-delivery'
    $pkg = Join-Path $base 'home/profiles/web/node_modules/dsh-wewrite'
    $installed = Join-Path $pkg 'lib'
    $storage = Join-Path $base 'home/storages'
    New-Item -ItemType Directory -Path $installed, $storage -Force | Out-Null
    New-Item -ItemType File -Path (Join-Path $base 'release.ready') | Out-Null
    Copy-Item -LiteralPath (Join-Path $repo 'package.json') -Destination $pkg
    $domainName = 'dsh_rehearsal.json'
    $domain = Join-Path $storage $domainName
    Set-Content -LiteralPath $domain -Value '{"schemaVersion":1,"tables":{"runs":{}}}' -Encoding utf8
    $before = (Get-FileHash -LiteralPath $domain).Hash
    $snapshot = & (Join-Path $repo 'scripts/backup-studio-state.ps1')
    $manifest = @(Get-Content -Raw -LiteralPath (Join-Path $snapshot 'manifest.json') | ConvertFrom-Json)
    $backupHash = (Get-FileHash -LiteralPath (Join-Path $snapshot $domainName)).Hash
    if ($manifest.Count -ne 1 -or $manifest[0].sha256 -ne $before -or $backupHash -ne $before) {
        throw 'The synthetic domain backup differs from its input or completion manifest.'
    }
    $contaminated = Join-Path $storage 'dsh_synthetic_contaminated.json'
    $marker = [guid]::NewGuid().ToString('N')
    # Escaped property name exercises semantic JSON validation of older backups.
    ('{"job":{"api\u004bey":"' + $marker + '"}}') | Set-Content -LiteralPath $contaminated -Encoding utf8
    $refused = $false
    try { & (Join-Path $repo 'scripts/backup-studio-state.ps1') | Out-Null }
    catch { if ($_.Exception.Message -match 'Credential material detected') { $refused = $true } else { throw } }
    if (!$refused) { throw 'Contaminated synthetic backup allowed.' }
    $leaks = Get-ChildItem -LiteralPath (Join-Path $base 'data-backups') -Recurse -File | Select-String -SimpleMatch $marker | Select-Object -First 1
    if ($leaks) { throw 'Synthetic marker found in backup.' }
    Remove-Item -LiteralPath $contaminated
    $files = @('client.js','index.js','shared.js','index.js.map','shared.js.map')
    $previous = @{}
    foreach ($name in $files) {
        $dest = Join-Path $installed $name
        Set-Content -LiteralPath $dest -Value ('previous fixture ' + $name)
        $previous[$name] = (Get-FileHash -LiteralPath $dest).Hash
    }
    $update = Join-Path $repo 'scripts/update-studio-build.ps1'
    & $update | Out-Null
    $backups = @(Get-ChildItem -LiteralPath (Join-Path $base 'runtime-backups') -Directory)
    if ($backups.Count -ne 1) { throw 'Expected one reversible runtime backup.' }
    foreach ($name in $files) {
        $built = (Get-FileHash -LiteralPath (Join-Path $repo ('lib/' + $name))).Hash
        if ((Get-FileHash -LiteralPath (Join-Path $installed $name)).Hash -ne $built) { throw "Update mismatch: $name" }
    }
    & $update -RestoreFrom $backups[0].FullName | Out-Null
    foreach ($name in $files) {
        if ((Get-FileHash -LiteralPath (Join-Path $installed $name)).Hash -ne $previous[$name]) {
            throw "Rollback mismatch: $name"
        }
    }
    if ((Get-FileHash -LiteralPath $domain).Hash -ne $before) { throw 'Updating code altered the data fixture.' }
    Write-Output 'Verified one synthetic domain backup, five updated and five restored runtime files on Windows.'
} finally {
    $env:LOCALAPPDATA = $priorAppData
    $resolved = (Resolve-Path -LiteralPath $fixture -ErrorAction SilentlyContinue).Path
    if ($resolved -and $resolved -eq [IO.Path]::GetFullPath($fixture) -and
        (Split-Path -Leaf $resolved) -match '^studio-release-rehearsal-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
