function Enter-StudioMaintenance([int]$Port) {
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $mutex = New-Object Threading.Mutex($false, ('Local\DSHContentStudio.Maintenance.' + $sid + '.' + $Port))
  try {
    try { $owned = $mutex.WaitOne([TimeSpan]::FromSeconds(45)) }
    catch [Threading.AbandonedMutexException] { $owned = $true }
    if (!$owned) { throw 'Another launcher or maintenance operation still owns this installation.' }
    return $mutex
  } catch { $mutex.Dispose(); throw }
}
function Exit-StudioMaintenance($Mutex) {
  if ($Mutex) { $Mutex.ReleaseMutex(); $Mutex.Dispose() }
}
