param([ValidateSet('success','unknown')][string]$Outcome)
$ErrorActionPreference='Stop'
$root=$null;$secrets=@();$oldHashes=$env:P3_MOCK_PASSWORD_HASHES;$oldOutcome=$env:P3_MOCK_OUTCOME;$oldCounter=$env:P3_MOCK_COUNTER
try{
    $tempParent=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    $root=Join-Path $tempParent ('p3-initialize-wrapper-'+[Guid]::NewGuid().ToString('N'))
    $null=New-Item -ItemType Directory -Path (Join-Path $root 'verification'),(Join-Path $root 'backend/tools')
    $wrapper=Join-Path $root 'verification/p3-initialize.ps1'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../../verification/p3-initialize.ps1') -Destination $wrapper
    for($i=0;$i -lt 3;$i++){$secrets+=([Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N'))}
    $hashes=@();foreach($secret in $secrets){$h=[Security.Cryptography.SHA256]::Create();try{$hashes+=([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($secret)))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
    $env:P3_MOCK_PASSWORD_HASHES=ConvertTo-Json $hashes -Compress
    $env:P3_MOCK_OUTCOME=$Outcome;$env:P3_MOCK_COUNTER=Join-Path $root 'counter.txt'
    $fake=@'
const fs=require('fs'),crypto=require('crypto');
if(process.argv[2]==='preview'){
 console.log(JSON.stringify({previewDigest:'SYNTHETIC',readyForCredentials:true,scope:{parent:'SYNTHETIC_PARENT',root:'SYNTHETIC_ROOT',subdirectories:[],database:'SYNTHETIC_DATABASE',accounts:{readonly:{user:'SYNTHETIC_RO',tables:{}},service:{user:'SYNTHETIC_SVC',tables:{}}},preserve:['OLD_DATABASES']}}));
}else{(async()=>{let body='';for await(const b of process.stdin)body+=b;const input=JSON.parse(body),keys=['adminPassword','readonly','service'],hashes=JSON.parse(process.env.P3_MOCK_PASSWORD_HASHES);
 fs.appendFileSync(process.env.P3_MOCK_COUNTER,'execute\n');
 if(input.confirmation!=='INITIALIZE P3'||!keys.every((k,i)=>crypto.createHash('sha256').update(input.credentials[k]).digest('hex')===hashes[i]&&!process.argv.join(' ').includes(input.credentials[k]))){console.log(JSON.stringify({status:'FAIL'}));process.exitCode=1;return;}
 if(process.env.P3_MOCK_OUTCOME==='unknown'){process.stdout.write('{');process.exitCode=1;return;}
 console.log(JSON.stringify({status:'PASS',checks:{stdin_credentials:'PASS'},runtimeConfig:'SYNTHETIC_RUNTIME',lineApiCalled:false}));})().catch(()=>process.exitCode=1);}
'@
    [IO.File]::WriteAllText((Join-Path $root 'backend/tools/line-p3-initialize.cjs'),$fake,[Text.UTF8Encoding]::new($false))
    $global:p3MockInitializerPrompts=@{values=$secrets;index=0;confirmations=0}
    function Read-Host {
        param([string]$Prompt,[switch]$AsSecureString)
        if($AsSecureString){$value=ConvertTo-SecureString $global:p3MockInitializerPrompts.values[$global:p3MockInitializerPrompts.index] -AsPlainText -Force;$global:p3MockInitializerPrompts.index++;return $value}
        if($Prompt -like 'Confirm*'){$global:p3MockInitializerPrompts.confirmations++;return 'INITIALIZE P3'}
        if($Prompt -eq 'MySQL administrator account'){return 'synthetic_admin'}
        throw 'unexpected_prompt'
    }
    $output=(& $wrapper 6>&1 | Out-String);$code=$LASTEXITCODE
    $leak=$false;foreach($secret in $secrets){if($output.Contains($secret)){$leak=$true}}
    $executions=if(Test-Path -LiteralPath $env:P3_MOCK_COUNTER){@(Get-Content -LiteralPath $env:P3_MOCK_COUNTER).Count}else{0}
    $summary=($output -split "`r?`n" | Where-Object { $_.StartsWith('{') } | Select-Object -Last 1) | ConvertFrom-Json
    [ordered]@{exitCode=$code;failedStage=$summary.failedStage;passwordPrompts=$global:p3MockInitializerPrompts.index;confirmationPrompts=$global:p3MockInitializerPrompts.confirmations;secretLeaked=$leak;executeCalls=$executions;passSummary=$output.Contains('"status":"PASS"');unknownSummary=$output.Contains('initialization_stopped_or_capture_unknown');realCredentialRead=$false}|ConvertTo-Json -Compress
}finally{
    $secrets=$hashes=$secret=$value=$output=$null
    Remove-Variable p3MockInitializerPrompts -Scope Global -ErrorAction SilentlyContinue
    $env:P3_MOCK_PASSWORD_HASHES=$oldHashes;$env:P3_MOCK_OUTCOME=$oldOutcome;$env:P3_MOCK_COUNTER=$oldCounter
    if($root -and (Test-Path -LiteralPath $root)){
        $resolved=(Resolve-Path -LiteralPath $root).Path
        if((Split-Path $resolved -Parent) -ine $tempParent -or (Split-Path $resolved -Leaf) -notlike 'p3-initialize-wrapper-*'){throw 'unsafe_mock_cleanup_path'}
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
