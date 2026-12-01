[CmdletBinding()]
param([switch]$Initialize,[switch]$AccountPreflight,[switch]$CompleteAccounts)
$ErrorActionPreference = 'Stop'
if (@(@($Initialize,$AccountPreflight,$CompleteAccounts) | Where-Object { $_ }).Count -gt 1) { throw 'Choose one operation only.' }
$repo = Split-Path -Parent $PSScriptRoot
$program = Join-Path $PSScriptRoot 'initialize-member-synthetic.cjs'
$accountsMode=$AccountPreflight -or $CompleteAccounts
$previewMode=if ($accountsMode) { '--accounts-preview' } else { '--preview' }
$previousConsoleEncoding = [Console]::OutputEncoding
try {
  # Windows PowerShell 5.1 otherwise may decode the Chinese migration text
  # using the console's legacy code page, invalidating the reviewed snapshot.
  [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
  $reviewedPreview = (& node.exe $program $previewMode | Out-String)
} finally { [Console]::OutputEncoding = $previousConsoleEncoding }
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Output $reviewedPreview
if (-not ($Initialize -or $accountsMode)) { return }
if ($CompleteAccounts) {
  if ((Read-Host 'No other administrator operation may run. Confirm account-only creation: type COMPLETE MEMBER ACCOUNTS') -cne 'COMPLETE MEMBER ACCOUNTS') { throw 'Cancelled; no connection made.' }
} elseif ($Initialize) {
  if ((Read-Host 'Confirm this scope once: type INITIALIZE MEMBER') -cne 'INITIALIZE MEMBER') { throw 'Initialization cancelled; no connection made.' }
}
function PlainText([Security.SecureString]$Value) {
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}
function WriteUtf8Input($Process, [string]$Text) {
  # .NET Framework's redirected StandardInput writer can use the ANSI code page.
  # Bypass that writer so Chinese SQL and non-ASCII passwords reach Node intact.
  $bytes=[Text.Encoding]::UTF8.GetBytes($Text)
  try {
    $Process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
    $Process.StandardInput.BaseStream.Flush()
  } finally {
    [Array]::Clear($bytes,0,$bytes.Length)
    $Process.StandardInput.Close()
  }
}
$adminPassword=$null; $roPassword=$null; $appPassword=$null; $payload=$null; $child=$null; $childStarted=$false
try {
  $admin=Read-Host 'Isolated MySQL administrator account'
  $adminPassword=Read-Host 'Administrator password' -AsSecureString
  $request=@{admin=$admin;adminPassword=(PlainText $adminPassword);reviewedPreview=$reviewedPreview}
  if (-not $AccountPreflight) {
    $roPassword=Read-Host 'New readonly password (24+ characters)' -AsSecureString
    $appPassword=Read-Host 'New member app password (24+ characters, different)' -AsSecureString
    $request.ro=(PlainText $roPassword); $request.app=(PlainText $appPassword)
  }
  if ($CompleteAccounts) { $request.exclusiveAdminConfirmed=$true }
  $payload=$request | ConvertTo-Json -Compress
  $request.Clear(); $request=$null
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=(Get-Command node.exe -ErrorAction Stop).Source
  $operationMode=if ($AccountPreflight) { '--account-preflight' } elseif ($CompleteAccounts) { '--complete-accounts' } else { '--initialize' }
  $start.Arguments='"'+$program+'" '+$operationMode
  $start.WorkingDirectory=$repo; $start.UseShellExecute=$false; $start.CreateNoWindow=$true
  $start.RedirectStandardInput=$true; $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
  $start.StandardOutputEncoding=[Text.Encoding]::UTF8; $start.StandardErrorEncoding=[Text.Encoding]::UTF8
  $child=New-Object Diagnostics.Process; $child.StartInfo=$start
  [void]$child.Start()
  $childStarted=$true
  $stdout=$child.StandardOutput.ReadToEndAsync(); $stderr=$child.StandardError.ReadToEndAsync()
  WriteUtf8Input $child $payload
  $payload=$null
  $child.WaitForExit()
  $result=$stdout.Result.Trim()
  $summary=$result | ConvertFrom-Json -ErrorAction Stop
  if ($summary.status -notin @('PASS','FAIL','READ_ONLY_RESTORE_UNVERIFIED')) { throw 'Invalid safe summary' }
  $protectionConfirmed=if ($AccountPreflight) { $summary.readOnlyConfirmed -eq $true } else { $summary.readOnlyRestored -eq $true }
  if (($summary.status -eq 'PASS') -and (($child.ExitCode -ne 0) -or (-not $protectionConfirmed) -or $stderr.Result.Trim())) { throw 'Success capture is not verified' }
  Write-Output ($summary | ConvertTo-Json -Compress -Depth 5)
  if ($summary.status -ne 'PASS') { exit 1 }
  exit 0
} catch {
  if ($childStarted -and (-not $AccountPreflight)) {
    Write-Output '{"status":"READ_ONLY_RESTORE_UNVERIFIED","errorClass":"READ_ONLY_RESTORE_UNVERIFIED","failedStage":"interactive_capture","readOnlyRestored":false,"partialArtifactsMayExist":true,"manualReadOnlyCheckRequired":true,"automaticRetry":false}'
  } else {
    Write-Output '{"status":"FAIL","errorClass":"interactive_launch_or_readonly_capture_failed","partialArtifactsMayExist":false,"automaticRetry":false}'
  }
  exit 1
} finally {
  $payload=$null; $result=$null; $summary=$null; $reviewedPreview=$null
  if ($request) { $request.Clear(); $request=$null }
  if ($adminPassword) { $adminPassword.Dispose() }
  if ($roPassword) { $roPassword.Dispose() }
  if ($appPassword) { $appPassword.Dispose() }
  if ($child) { $child.Dispose() }
  # Clearing references does not guarantee complete memory erasure.
}
