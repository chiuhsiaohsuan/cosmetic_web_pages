[CmdletBinding()]
param([switch]$Run,[string]$ServerUuid,[switch]$PrepareDedicated,[switch]$LongEmail,[string]$RunId,[switch]$ReadOnlyDiagnose)
$ErrorActionPreference='Stop'
if ($PrepareDedicated -and $LongEmail) { throw 'Choose one scoped operation only.' }
if ($ReadOnlyDiagnose -and (-not $LongEmail -or $PrepareDedicated)) { throw 'Readonly diagnosis requires LongEmail only.' }
$repo=Split-Path -Parent $PSScriptRoot
$runner=Join-Path $repo 'backend/test/member-innodb.cjs'
$previousEncoding=[Console]::OutputEncoding
try {
  [Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
  if ($LongEmail) {
    if ($ReadOnlyDiagnose) { Write-Output '{"mode":"READONLY_DIAGNOSIS","port":33308,"sqlWrites":0,"testsRun":0}' }
    else { Write-Output '{"mode":"LONG_EMAIL_ONLY","port":33308,"tests":8,"requiresReceiverEmail254":true,"ddlAllowed":false,"original27WillNotRun":true,"automaticRetry":false}' }
  } else { & node.exe $runner --plan }
} finally { [Console]::OutputEncoding=$previousEncoding }
if (-not $LongEmail -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not $Run) { return }
if ($ServerUuid -notmatch '^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$' -or $ServerUuid -eq 'ec5a8106-cc6d-11f1-9085-bcfce7f2591c') { throw 'An independently approved NEW instance UUID is required.' }
if ((Read-Host 'Dedicated 33308 ONLY. Type RUN MEMBER INNODB') -cne 'RUN MEMBER INNODB') { throw 'Cancelled; no connection made.' }
function PlainText([Security.SecureString]$Value) {
  $p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}
$seed=$null;$app=$null;$ro=$null;$payload=$null;$bytes=$null;$child=$null;$request=$null
try {
  if ($PrepareDedicated) {
    $seedUser='root'
    $seed=Read-Host 'NEW isolated root password (16+ characters; never reuse source credentials)' -AsSecureString
    $app=Read-Host 'NEW isolated mem_app password (24+ characters, different)' -AsSecureString
    $ro=Read-Host 'NEW isolated mem_ro password (24+ characters, different)' -AsSecureString
  } else {
    if ($ReadOnlyDiagnose) {
      $seedUser=Read-Host '33308 diagnostic account: explicitly choose root or mem_ro_64c9ab31 (no fallback)'
      if ($seedUser -cnotin @('root','mem_ro_64c9ab31')) { throw 'Unsupported diagnostic account; no connection made.' }
      $seed=Read-Host 'Original 33308 password for the account you selected (not 33307)' -AsSecureString
    } else {
      $seedUser=Read-Host 'Dedicated instance fixture administrator (never the app identity)'
      $seed=Read-Host 'Fixture administrator password' -AsSecureString
    }
    if (-not $ReadOnlyDiagnose) {
      $app=Read-Host 'Dedicated instance mem_app_64c9ab31 password' -AsSecureString
      $ro=Read-Host 'Dedicated instance mem_ro_64c9ab31 password' -AsSecureString
    }
  }
  $request=@{approved=$true;host='127.0.0.1';port=33308;database='cosmetic_test_member_20261022_64c9ab31';datadir=(Join-Path $repo 'tmp/mysql8-member-innodb/data');serverUuid=$ServerUuid;seedUser=$seedUser;seedPassword=(PlainText $seed);appPassword=$(if($app){PlainText $app}else{$null});roPassword=$(if($ro){PlainText $ro}else{$null})}
  if ($LongEmail) {
    if (-not $RunId) { $RunId=[guid]::NewGuid().ToString() }
    $request.runId=$RunId
    Write-Output ('LongEmailRunId='+$RunId)
  }
  $payload=$request | ConvertTo-Json -Compress;$request.Clear();$request=$null
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=(Get-Command node.exe -ErrorAction Stop).Source
  $start.Arguments='"'+$runner+'" --run'
  if ($PrepareDedicated) { $start.Arguments='"'+$runner+'" --bootstrap-run' }
  if ($LongEmail) { $start.Arguments='"'+$runner+'" --long-email' }
  if ($ReadOnlyDiagnose) { $start.Arguments='"'+$runner+'" --long-email-diagnose' }
  $start.WorkingDirectory=$repo;$start.UseShellExecute=$false;$start.CreateNoWindow=$true
  $start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
  $start.StandardOutputEncoding=[Text.Encoding]::UTF8;$start.StandardErrorEncoding=[Text.Encoding]::UTF8
  $child=New-Object Diagnostics.Process;$child.StartInfo=$start;[void]$child.Start()
  $stdout=$child.StandardOutput.ReadToEndAsync();$stderr=$child.StandardError.ReadToEndAsync()
  $bytes=[Text.Encoding]::UTF8.GetBytes($payload)
  $child.StandardInput.BaseStream.Write($bytes,0,$bytes.Length);$child.StandardInput.Close()
  [Array]::Clear($bytes,0,$bytes.Length);$bytes=$null;$payload=$null
  $child.WaitForExit()
  $summary=$stdout.Result.Trim() | ConvertFrom-Json -ErrorAction Stop
  if ($summary.status -notin @('PASS','FAIL')) { throw 'Unrecognized test summary' }
  Write-Output ($summary | ConvertTo-Json -Compress -Depth 6)
  if ($summary.status -ne 'PASS' -or $child.ExitCode -ne 0 -or $stderr.Result.Trim()) { exit 1 }
  exit 0
} catch {
  Write-Output '{"status":"FAIL","errorClass":"TEST_CAPTURE_OR_INPUT_UNKNOWN","automaticRetry":false,"automaticCleanup":false,"partialArtifactsMayExist":true}'
  exit 1
} finally {
  if ($request) { $request.Clear() }
  if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
  $payload=$null;$request=$null
  if ($seed) { $seed.Dispose() };if ($app) { $app.Dispose() };if ($ro) { $ro.Dispose() }
  if ($child) { $child.Dispose() }
  # Clearing references is not a guarantee of complete memory erasure.
}
