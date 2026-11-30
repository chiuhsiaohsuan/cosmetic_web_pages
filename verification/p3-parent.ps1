[CmdletBinding()]
param([ValidateSet('DryRun','Apply','Verify','VerifyAdmin')][string]$Mode='DryRun',[string]$ApprovedPolicyDigest,[string]$Confirm)
$ErrorActionPreference='Stop'
try{
    Import-Module (Join-Path $PSScriptRoot 'p3-parent.psm1') -Force -WarningAction SilentlyContinue
    $raw=[Console]::In.ReadToEnd();if($raw.Length -gt 16384){throw 'input_size'}
    $policy=ConvertFrom-Json $raw
    $result=Invoke-P3ParentOperation -Policy $policy -Mode $Mode -ApprovedPolicyDigest $ApprovedPolicyDigest -Confirm $Confirm -Adapter (Get-P3WindowsParentAdapter)
    ConvertTo-Json -InputObject $result -Depth 8 -Compress
    if(!$result.valid){exit 1}
}catch{[ordered]@{valid=$false;errorClass='parent_launch_or_capture_stopped';automaticRetry=$false;automaticRollback=$false}|ConvertTo-Json -Compress;exit 1}
