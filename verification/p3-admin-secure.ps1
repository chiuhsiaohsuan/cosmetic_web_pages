[CmdletBinding()]
param([ValidateSet('DryRun','Initialize','Member')][string]$Action='DryRun',[string]$Plan,[string]$Config,[string]$Confirm,[int64]$MemberId)
$ErrorActionPreference='Stop'
$runner=$null;$passwords=@();$safe=$null;$wrapperExitCode=0
try {
    $node=(Get-Command node.exe).Source
    $bridge=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../backend/tools/line-p3-admin.cjs'))
    $runtimeMember=([bool]$Config)
    if($runtimeMember){
        if($Action -ne 'Member' -or $MemberId -ne 1000){throw 'member_runtime_scope_required'}
        $planPath=(Resolve-Path -LiteralPath $Config).Path
        $Confirm='CREATE-P3-SYNTHETIC-MEMBER:cosmetic_test_line_acceptance_5047e416bd5f3e3b:1000'
        $preflightText=& $node $bridge member-runtime --config $planPath --member 1000 --confirm $Confirm --check-only
        if($LASTEXITCODE -ne 0 -or (ConvertFrom-Json $preflightText).metadataReady -ne $true){throw 'metadata_preflight_failed'}
    }else{
    $planPath=(Resolve-Path -LiteralPath $Plan).Path
    if($Action -eq 'DryRun') { & $node $bridge dry-run --plan $planPath; exit $LASTEXITCODE }
    $p=Get-Content -LiteralPath $planPath -Raw | ConvertFrom-Json
    if($p.approval.approved -ne $true -or !$env:P3_APPROVED_PLAN_DIGEST){throw 'approval_required'}
    $expected=if($Action -eq 'Initialize'){"CREATE-NEW-P3:$env:P3_APPROVED_PLAN_DIGEST"}else{"CREATE-P3-SYNTHETIC-MEMBER:$($p.database):$MemberId"}
    if($Confirm -cne $expected){throw 'exact_confirmation_required'}
    $preflightText=& $node $bridge preflight --plan $planPath --action $Action.ToLowerInvariant()
    if($LASTEXITCODE -ne 0 -or (ConvertFrom-Json $preflightText).ready -ne $true){throw 'metadata_preflight_failed'}
    }
    # User interaction occurs in this visible local terminal; no actual secret is part of argv.
    $adminUser=Read-Host 'P3 administrator account'
    $passwords+=Read-Host 'P3 administrator password' -AsSecureString
    if($Action -eq 'Initialize'){$passwords+=Read-Host 'New readonly account password (24+ characters)' -AsSecureString;$passwords+=Read-Host 'New service account password (24+ characters)' -AsSecureString}
    else{
        if($runtimeMember){$passwords+=Read-Host 'Existing P3 readonly account password' -AsSecureString;$passwords+=Read-Host 'Existing P3 service account password' -AsSecureString}
        $passwords+=Read-Host 'New synthetic member password (16-128 characters)' -AsSecureString
    }
    $runner=[PowerShell]::Create()
    $code={
        param($node,$bridge,$planPath,$action,$confirm,$memberId,$adminUser,$passwords,$runtimeMember)
        $ErrorActionPreference='Stop';$process=$null;$body=$plain=$raw=$errors=$null;$ptr=[IntPtr]::Zero
        try {
            $argsList=@($bridge,($(if($action -eq 'Initialize'){'initialize'}else{'member'})),'--plan',$planPath,'--confirm',$confirm)
            if($runtimeMember){$argsList=@($bridge,'member-runtime','--config',$planPath,'--confirm',$confirm)}
            if($action -eq 'Member'){$argsList+=@('--member',([string]$memberId))}
            foreach($v in $argsList){if($v -match '["\r\n]' -or $v.EndsWith('\')){throw 'argument_rejected'}}
            $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node;$info.Arguments=($argsList|ForEach-Object{ '"'+$_+'"' }) -join ' '
            $info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
            $info.EnvironmentVariables.Remove('LINE_MESSAGING_CHANNEL_ACCESS_TOKEN')
            $body=@{adminUser=$adminUser};$keys=if($action -eq 'Initialize'){@('adminPassword','readonlyPassword','servicePassword')}else{@('adminPassword','memberPassword')}
            if($runtimeMember){$keys=@('adminPassword','readonlyPassword','servicePassword','memberPassword')}
            for($i=0;$i -lt $keys.Count;$i++){$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($passwords[$i]);try{$body[$keys[$i]]=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr);$ptr=[IntPtr]::Zero}}
            $process=[Diagnostics.Process]::new();$process.StartInfo=$info;$null=$process.Start();$outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
            $plain=ConvertTo-Json $body -Compress;$process.StandardInput.Write($plain);$process.StandardInput.Close();$body.Clear();$plain=$null
            if(!$process.WaitForExit(120000)){$process.Kill();throw 'administrative_result_unknown'}
            $raw=$outTask.GetAwaiter().GetResult();$errors=$errTask.GetAwaiter().GetResult()
            if($raw.Length -gt 65536 -or $errors){throw 'capture_failed'}
            $r=ConvertFrom-Json $raw
            if($process.ExitCode -ne 0 -or $r.PSObject.Properties['failed']){throw 'administration_failed'}
            if($action -eq 'Initialize'){
                if($r.initialized -ne $true -or $r.baselineDigest -cnotmatch '^[a-f0-9]{64}$'){throw 'summary_failed'}
                [ordered]@{initialized=$true;baselineDigest=$r.baselineDigest;storeDigestSeparately=$true;automaticRetry=$false}|ConvertTo-Json -Compress
            }else{if($r.created -ne $true){throw 'summary_failed'};[ordered]@{created=$true;memberId=$memberId;syntheticOriginRegistered=$true;bindingCreated=$false;counts=$r.counts;passwordLoginVerified=$r.passwordLoginVerified;lineApiCalled=$false;automaticRetry=$false}|ConvertTo-Json -Depth 4 -Compress}
        }catch{[ordered]@{failed=$true;errorClass='administration_stopped_or_unknown';automaticRetry=$false;partialNewArtifactsMayExist=$true}|ConvertTo-Json -Compress}
        finally{if($ptr -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)};if($process){if(!$process.HasExited){$process.Kill()};$process.Dispose()};$body=$plain=$raw=$errors=$r=$null;$Error.Clear()}
    }
    $null=$runner.AddScript($code.ToString()).AddArgument($node).AddArgument($bridge).AddArgument($planPath).AddArgument($Action).AddArgument($Confirm).AddArgument($MemberId).AddArgument($adminUser).AddArgument($passwords).AddArgument($runtimeMember)
    $safe=$runner.Invoke();if($safe.Count -ne 1){throw 'isolated_summary_failed'};if((ConvertFrom-Json $safe[0]).PSObject.Properties['failed']){$wrapperExitCode=1};$safe[0]
}catch{$wrapperExitCode=1;[ordered]@{failed=$true;errorClass='secure_admin_wrapper_stopped';automaticRetry=$false}|ConvertTo-Json -Compress}
finally{if($runner){$runner.Streams.Error.Clear();$runner.Dispose()};foreach($s in $passwords){$s.Dispose()};$passwords=$adminUser=$safe=$null;$Error.Clear()}
exit $wrapperExitCode
