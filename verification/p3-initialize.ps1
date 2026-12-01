[CmdletBinding()]
param([switch]$Preview)
$ErrorActionPreference='Stop'
$passwords=@();$process=$null;$credentials=$result=$null;$body=$plain=$raw=$stderr=$null;$ptr=[IntPtr]::Zero;$exitCode=1
$stage='preview'
try {
    $node=(Get-Command node.exe -ErrorAction Stop).Source
    $bridge=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../backend/tools/line-p3-initialize.cjs'))
    $previewText=& $node $bridge preview
    if($LASTEXITCODE -ne 0){throw 'preflight_failed'}
    $review=$previewText|ConvertFrom-Json
    $scope=$review.scope
    Write-Host "Private parent: $($scope.parent)"
    Write-Host "Private root:   $($scope.root)"
    Write-Host "Subdirectories: $($scope.subdirectories -join ', ')"
    Write-Host "New database:   $($scope.database) at 127.0.0.1:33307"
    foreach($role in @('readonly','service')){
        $account=$scope.accounts.$role
        Write-Host "$role account: $($account.user)@127.0.0.1"
        foreach($table in $account.tables.PSObject.Properties){Write-Host "  $($table.Name): $($table.Value -join ', ')"}
    }
    Write-Host "Preserve unchanged: $($scope.preserve -join ', ')"
    Write-Host 'LINE API: NO. Member creation: NO. MySQL/service startup: NO.'
    Write-Host 'Live DB identity and name collisions: checked after credential input, before any write.'
    if($Preview){[ordered]@{status='PREVIEW';readyForCredentials=$review.readyForCredentials;changed=$false}|ConvertTo-Json -Compress;$exitCode=0}
    else {
        if(!$review.readyForCredentials){throw 'own_elevated_terminal_required'}
        $stage='confirmation';$confirmation=Read-Host 'Confirm this initialization scope once: type INITIALIZE P3'
        if($confirmation -cne 'INITIALIZE P3'){throw 'cancelled'}
        $stage='credentials';$adminUser=Read-Host 'MySQL administrator account'
        $passwords+=Read-Host 'MySQL administrator password' -AsSecureString
        $passwords+=Read-Host 'New readonly password (24+ characters)' -AsSecureString
        $passwords+=Read-Host 'New service password (24+ characters)' -AsSecureString
        $credentials=@{adminUser=$adminUser};$keys=@('adminPassword','readonly','service')
        for($i=0;$i -lt $keys.Count;$i++){
            $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($passwords[$i])
            try{$credentials[$keys[$i]]=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr);$ptr=[IntPtr]::Zero}
        }
        if($bridge -match '["\r\n]' -or $bridge.EndsWith('\')){throw 'invalid_path'}
        $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node;$info.Arguments='"'+$bridge+'" execute'
        $info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
        foreach($key in @('LINE_MESSAGING_CHANNEL_ACCESS_TOKEN','P3_LOGIN_CHANNEL_SECRET','P3_TEST_PASSWORD')){$info.EnvironmentVariables.Remove($key)}
        $body=@{confirmation=$confirmation;previewDigest=$review.previewDigest;credentials=$credentials}
        $plain=ConvertTo-Json $body -Depth 6 -Compress
        $stage='pipe';$process=[Diagnostics.Process]::new();$process.StartInfo=$info;$null=$process.Start()
        $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
        $process.StandardInput.Write($plain);$process.StandardInput.Close();$plain=$null;$credentials.Clear();$body.Clear()
        if(!$process.WaitForExit(120000)){$process.Kill();throw 'initialization_outcome_unknown'}
        $stage='capture';$raw=$outTask.GetAwaiter().GetResult();$stderr=$errTask.GetAwaiter().GetResult()
        if($raw.Length -gt 65536 -or $stderr){throw 'summary_unavailable'}
        $result=ConvertFrom-Json $raw
        if($result.status -cnotin @('PASS','FAIL')){throw 'summary_invalid'}
        foreach($step in $result.checks.PSObject.Properties){Write-Host "$($step.Name): $($step.Value)"}
        [ordered]@{status=$result.status;checks=$result.checks;runtimeConfig=$result.runtimeConfig;failedStage=$result.failedStage;partialArtifactsMayExist=($result.partialArtifactsMayExist -eq $true);automaticRetry=$false;lineApiCalled=$false}|ConvertTo-Json -Depth 5 -Compress
        $exitCode=if($process.ExitCode -eq 0 -and $result.status -ceq 'PASS'){0}else{1}
    }
}catch{[ordered]@{status='FAIL';errorClass='initialization_stopped_or_capture_unknown';failedStage=$stage;partialArtifactsMayExist=($null -ne $process);automaticRetry=$false;automaticRollback=$false}|ConvertTo-Json -Compress}
finally{
    if($ptr -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}
    if($process){if(!$process.HasExited){$process.Kill()};$process.Dispose()}
    foreach($s in $passwords){$s.Dispose()}
    if($credentials){$credentials.Clear()};if($body){$body.Clear()}
    $passwords=$credentials=$body=$plain=$raw=$stderr=$result=$null;$Error.Clear()
}
exit $exitCode
