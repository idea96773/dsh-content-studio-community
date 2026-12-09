[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Fixture)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$lines = [IO.File]::ReadAllLines((Resolve-Path -LiteralPath $Fixture))
if ($lines.Length -ne 2 -or !$lines[0].StartsWith('dsh-owned-dpapi-v1:')) { throw 'Invalid portability fixture.' }
foreach ($part in @($lines[0].Substring('dsh-owned-dpapi-v1:'.Length), $lines[1])) {
  $bytes = [Convert]::FromBase64String($part)
  $refused = $false
  try { [void][Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser) }
  catch [Security.Cryptography.CryptographicException] { $refused = $true }
  if (!$refused) { throw 'Foreign user unexpectedly decrypted the CI fixture.' }
}
$marker = [guid]::NewGuid().ToByteArray()
$sealed = [Security.Cryptography.ProtectedData]::Protect($marker,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
$restored = [Security.Cryptography.ProtectedData]::Unprotect($sealed,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
if ([Convert]::ToBase64String($restored) -ne [Convert]::ToBase64String($marker)) { throw 'Fresh user enrollment failed.' }
Write-Output 'PASS both foreign envelopes refused; fresh CurrentUser enrollment passed.'
