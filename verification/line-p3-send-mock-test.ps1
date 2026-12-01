param([string]$Endpoint,[string]$TranscriptPath)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot 'line-p3-send.psm1') -Force
$module=Get-Module line-p3-send
$run='123e4567-e89b-42d3-a456-426614174001'
$digest='a'*64
$checks=0
$null=Start-Transcript -LiteralPath $TranscriptPath
try {
    # Hostless runspace exercises provider-error containment, using synthetic error text only.
    & $module {
        param($run,$digest)
        $engine=(Get-Command Invoke-P3SendEngine).Definition
        $runner=[PowerShell]::Create()
        try {
            $code='param($run,$digest)' + "`nfunction Invoke-P3SendEngine {`n$engine`n}`n" + 'Invoke-P3SendEngine -Config mock -RunId $run -ApprovalDigest $digest -InvokeNode { [pscustomobject]@{ready=$true;runId=$run;reservationStrategy="db"} } -ReadSecret { throw "P3_WRAPPER_SYNTHETIC_ONLY" }'
            $null=$runner.AddScript($code).AddArgument($run).AddArgument($digest)
            $r=$runner.Invoke()
            if($r.Count -ne 1 -or $r[0].errorClass -ne 'secret_unavailable_or_locked' -or $r[0].requestMayHaveStarted){throw 'isolation_check_failed'}
        } finally { $runner.Streams.Error.Clear();$runner.Dispose() }
    } $run $digest
    $checks++
    & $module {
        param($run,$digest)
        $script:reads=0
        $r=Invoke-P3SendEngine -Config mock -RunId $run -ApprovalDigest $digest -InvokeNode {throw 'preflight'} -ReadSecret {$script:reads++;throw 'must_not_read'}
        if($script:reads -ne 0 -or $r.errorClass -ne 'preflight_failed'){throw 'preflight_order_failed'}
        $r=Invoke-P3SendEngine -Config mock -RunId $run -ApprovalDigest $digest -InvokeNode {[pscustomobject]@{ready=$true;runId=$run;reservationStrategy='db'}} -ReadSecret {$null}
        if($r.errorClass -ne 'secret_unavailable_or_locked'){throw 'missing_secret_failed'}
    } $run $digest
    $checks+=2
    & $module {
        param($run,$digest,$endpoint,$root)
        $script:P3Node=(Get-Command node.exe).Source
        $script:P3Bridge=[IO.Path]::GetFullPath((Join-Path $root '../backend/test/line-p3-send-child-mock.cjs'))
        $script:reads=0
        $reader={ $script:reads++;ConvertTo-SecureString 'P3_WRAPPER_SYNTHETIC_ONLY' -AsPlainText -Force }
        $r=Invoke-P3SendEngine -Config $endpoint -RunId $run -ApprovalDigest $digest -InvokeNode ${function:Invoke-P3Node} -ReadSecret $reader
        if($r.status -notin @('accepted','uncertain') -or $script:reads -ne 1){throw 'pipe_check_failed'}
        $r=Invoke-P3SendEngine -Config $endpoint -RunId $run -ApprovalDigest $digest -InvokeNode ${function:Invoke-P3Node} -ReadSecret $reader
        if($r.errorClass -ne 'preflight_failed' -or $script:reads -ne 1){throw 'repeat_check_failed'}
    } $run $digest $Endpoint $PSScriptRoot
    $checks+=2
    & $module {
        param($run,$digest,$endpoint,$root)
        $env:P3_WRAPPER_MOCK_CAPTURE='polluted'
        $env:P3_WRAPPER_MOCK_ONCE=$env:P3_WRAPPER_MOCK_ONCE+'.capture'
        try {
            $r=Invoke-P3IsolatedCore -Config $endpoint -RunId $run -ApprovalDigest $digest -Node (Get-Command node.exe).Source -Bridge ([IO.Path]::GetFullPath((Join-Path $root '../backend/test/line-p3-send-child-mock.cjs'))) -ReadSecret { ConvertTo-SecureString 'P3_WRAPPER_SYNTHETIC_ONLY' -AsPlainText -Force }
            $safe=ConvertFrom-Json $r
            if($safe.errorClass -ne 'send_or_capture_unknown' -or !$safe.requestMayHaveStarted -or $safe.automaticRetry){throw 'capture_check_failed'}
        } finally { Remove-Item Env:P3_WRAPPER_MOCK_CAPTURE }
    } $run $digest $Endpoint $PSScriptRoot
    $checks++
} finally { $null=Stop-Transcript }
[ordered]@{tests=$checks;pass=$checks;fail=0;skip=0;todo=0} | ConvertTo-Json -Compress
