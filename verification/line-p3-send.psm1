Set-StrictMode -Version Latest

# Private engine accepts synthetic dependencies for local tests; public command never does.
function Invoke-P3SendEngine {
    param([scriptblock]$ReadSecret, [scriptblock]$InvokeNode, [string]$Config, [string]$RunId, [string]$ApprovalDigest)
    $ErrorActionPreference = 'Stop'
    $secret = $null
    $stage = 'preflight'
    try {
        $preflight = & $InvokeNode 'readiness' $Config $RunId $ApprovalDigest $null
        if ($preflight.ready -ne $true -or $preflight.runId -cne $RunId -or $preflight.reservationStrategy -cne 'db') { throw 'preflight_failed' }
        $stage = 'secret'
        $secret = & $ReadSecret
        if ($secret -isnot [Security.SecureString] -or $secret.Length -eq 0) { throw 'secret_unavailable' }
        $stage = 'send'
        $result = & $InvokeNode 'send-once' $Config $RunId $ApprovalDigest $secret
        # Whitelist values rather than returning arbitrary provider or child output.
        if ($result.runId -cne $RunId -or $result.status -cnotin @('accepted','dead','uncertain','processing') -or $result.finalize -cnotin @('success','failed','unknown')) { throw 'unsafe_child_summary' }
        $http = $result.result.httpStatus
        if ($null -ne $http -and ($http -isnot [int] -or $http -lt 100 -or $http -gt 599)) { throw 'unsafe_child_summary' }
        $reported = if ($result.PSObject.Properties['finalizeReported']) { $result.finalizeReported } else { $null }
        $known = if ($result.result.PSObject.Properties['knownStatus']) { $result.result.knownStatus } else { $null }
        if ($null -ne $reported -and $reported -cnotin @('failed_or_commit_unknown','fenced')) { throw 'unsafe_child_summary' }
        if ($null -ne $known -and $known -cnotin @('accepted','dead','uncertain')) { throw 'unsafe_child_summary' }
        [pscustomobject][ordered]@{runId=$RunId; status=$result.status; finalize=$result.finalize; finalize_reported=$reported; known_api_status=$known; http_status=$http; requestMayHaveStarted=$result.requestMayHaveStarted -eq $true; automaticRetry=$false}
    } catch {
        [pscustomobject][ordered]@{runId=$RunId; status='inconclusive'; errorClass=(@{preflight='preflight_failed';secret='secret_unavailable_or_locked';send='send_or_capture_unknown'})[$stage]; requestMayHaveStarted=($stage -eq 'send'); automaticRetry=$false}
    } finally {
        if ($secret -is [IDisposable]) { $secret.Dispose() }
        $secret = $preflight = $result = $null
        $Error.Clear()
    }
}

function Invoke-P3Node {
    param([string]$Mode, [string]$Config, [string]$RunId, [string]$ApprovalDigest, [Security.SecureString]$Secret)
    $process = $plain = $stdout = $stderr = $outTask = $errTask = $data = $null
    $ptr = [IntPtr]::Zero
    try {
        # Quoted argv are public metadata only. Reject quotes/newlines; no shell is involved.
        $values = @($script:P3Bridge, $Mode, '--config', $Config, '--run', $RunId, '--approval', $ApprovalDigest)
        if ($Mode -eq 'readiness') { $values += '--for-send' }
        if ($Mode -eq 'send-once') { $values += @('--confirm', "SEND-ONE-LINE-PUSH:$RunId", '--confirm-real-push', "APPROVED-REAL-PUSH:$RunId") }
        foreach ($v in $values) { if ($v -match '["\r\n]' -or $v.EndsWith('\')) { throw 'invalid_public_argument' } }
        $info = [Diagnostics.ProcessStartInfo]::new()
        $info.FileName = $script:P3Node
        $info.Arguments = ($values | ForEach-Object { '"' + $_ + '"' }) -join ' '
        $info.UseShellExecute = $false; $info.CreateNoWindow = $true
        $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
        # The child gets credentials already scoped by the operator, never a Messaging token env var.
        $info.EnvironmentVariables.Remove('LINE_MESSAGING_CHANNEL_ACCESS_TOKEN')
        $process = [Diagnostics.Process]::new(); $process.StartInfo = $info
        $null = $process.Start()
        $outTask = $process.StandardOutput.ReadToEndAsync(); $errTask = $process.StandardError.ReadToEndAsync()
        if ($Mode -eq 'send-once') {
            $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secret)
            $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
            if ($plain -cnotmatch '^[\x21-\x7e]{1,2048}$') { throw 'invalid_secret_format' }
            $process.StandardInput.Write($plain)
        }
        $process.StandardInput.Close()
        if (!$process.WaitForExit(45000)) { $process.Kill(); throw 'child_timeout_unknown' }
        $stdout = $outTask.GetAwaiter().GetResult(); $stderr = $errTask.GetAwaiter().GetResult()
        if ($stdout.Length -gt 65536 -or $stderr.Length -ne 0) { throw 'child_capture_invalid' }
        $data = ConvertFrom-Json -InputObject $stdout -ErrorAction Stop
        if ($process.ExitCode -notin @(0,2) -or $data.PSObject.Properties['failed']) { throw 'child_failed' }
        return $data
    } finally {
        if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
        if ($process) { if (!$process.HasExited) { $process.Kill() }; $process.Dispose() }
        $plain = $stdout = $stderr = $data = $process = $outTask = $errTask = $null
    }
}

function Invoke-P3ApprovedSend {
    param([string]$Config, [string]$RunId, [string]$ApprovalDigest, [string]$Confirm)
    if ($RunId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' -or $ApprovalDigest -cnotmatch '^[a-f0-9]{64}$' -or $Confirm -cne "APPROVED-REAL-PUSH:$RunId") { throw 'explicit_run_approval_required' }
    $configPath = (Resolve-Path -LiteralPath $Config -ErrorAction Stop).Path
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $bridge = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../backend/tools/line-p3-context.cjs'))
    Invoke-P3IsolatedCore -Config $configPath -RunId $RunId -ApprovalDigest $ApprovalDigest -Node $node -Bridge $bridge -ReadSecret {
        Import-Module Microsoft.PowerShell.SecretManagement -ErrorAction Stop -WarningAction SilentlyContinue
        Microsoft.PowerShell.SecretManagement\Get-Secret -Vault CosmeticPushVault -Name CosmeticLineMessagingChannelAccessToken -ErrorAction Stop -WarningAction SilentlyContinue
    }
}

function Invoke-P3IsolatedCore {
    param([string]$Config,[string]$RunId,[string]$ApprovalDigest,[string]$Node,[string]$Bridge,[scriptblock]$ReadSecret)
    $runner = [PowerShell]::Create()
    try {
        # Hostless same-process runspace: provider errors never enter an interactive Host/transcript.
        # Unlock-SecretStore is performed by the operator beforehand in this same PowerShell process.
        $code = 'param($configPath,$runId,$approvalDigest,$nodePath,$bridgePath,$secretCode)' + "`n" +
            '$script:P3Node=$nodePath; $script:P3Bridge=$bridgePath' + "`n" +
            "function Invoke-P3Node {`n" + (Get-Command Invoke-P3Node).Definition + "`n}`n" +
            "function Invoke-P3SendEngine {`n" + (Get-Command Invoke-P3SendEngine).Definition + "`n}`n" +
            'Invoke-P3SendEngine -Config $configPath -RunId $runId -ApprovalDigest $approvalDigest -InvokeNode ${function:Invoke-P3Node} -ReadSecret ([scriptblock]::Create($secretCode))'
        $null = $runner.AddScript($code).AddArgument($Config).AddArgument($RunId).AddArgument($ApprovalDigest).AddArgument($Node).AddArgument($Bridge).AddArgument($ReadSecret.ToString())
        $safe = $runner.Invoke()
        if ($safe.Count -ne 1) { throw 'isolated_summary_unavailable' }
        $safe[0] | ConvertTo-Json -Compress
    } finally {
        $runner.Streams.Error.Clear(); $runner.Streams.Warning.Clear(); $runner.Streams.Information.Clear(); $runner.Dispose()
        $safe = $code = $runner = $null
    }
}
Export-ModuleMember -Function Invoke-P3ApprovedSend
