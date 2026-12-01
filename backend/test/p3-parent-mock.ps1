param([string]$Case)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot '../../verification/p3-parent.psm1') -Force -WarningAction SilentlyContinue
$policy=New-P3ParentPolicy
$state=@{target=$null;writes=0;operatorSid=$policy.operatorSid;elevated=$true;ancestorReparse=$false;ancestorChanged=$false;failCreate=$false;failAfterCreate=$false;wrongReadback=$false;race=$false}
function New-Snapshot {
    [pscustomobject]@{exists=$true;isDirectory=$true;reparsePoint=$false;canonicalPath=$policy.target;ownerSid=$policy.ownerSid;groupSid='S-1-5-32-544';inheritanceProtected=$true;sddl=$policy.sddl;aces=@(
        [pscustomobject]@{sid='S-1-5-18';type='Allow';mask=2032127;inherited=$false;inheritance=3;propagation=0},
        [pscustomobject]@{sid='S-1-5-32-544';type='Allow';mask=2032127;inherited=$false;inheritance=3;propagation=0},
        [pscustomobject]@{sid=$policy.executorSid;type='Allow';mask=0x1200a9;inherited=$false;inheritance=3;propagation=0})}
}
$adapter=@{
    identity={ [pscustomobject]@{sid=$state.operatorSid;elevated=$state.elevated} }
    probe={param($path)
        if($path -eq $policy.target){if($state.target){return $state.target};return [pscustomobject]@{exists=$false}}
        [pscustomobject]@{exists=$true;isDirectory=$true;canonicalPath=$path;reparsePoint=($state.ancestorReparse -and $path -eq 'C:\ProgramData');sddl=($(if($state.ancestorChanged -and $state.writes){'CHANGED'}else{'SYNTHETIC_ANCESTOR'}))}
    }
    createExclusive={param($path,[Security.AccessControl.DirectorySecurity]$descriptor)
        if($state.race){$state.target=New-Snapshot;throw 'racing_existing_target'}
        if($state.failCreate){throw 'SYNTHETIC_ERROR_NOT_FOR_LOGS'}
        if($descriptor.Sddl -cne $policy.sddl){throw 'descriptor_invalid'}
        $state.writes++;$state.target=New-Snapshot
        if($state.wrongReadback){$state.target.aces[2].mask=0x1301bf}
        if($state.failAfterCreate){throw 'SYNTHETIC_ERROR_NOT_FOR_LOGS'}
    }
}
$mode='Apply'
switch($Case){
 'absent' {$mode='DryRun'}
 'existing' {$state.target=New-Snapshot}
 'reparse' {$state.ancestorReparse=$true}
 'wrong_owner' {$mode='Verify';$state.target=New-Snapshot;$state.target.ownerSid=$policy.executorSid}
 'inheritance' {$mode='Verify';$state.target=New-Snapshot;$state.target.inheritanceProtected=$false}
 'broad_write' {$mode='Verify';$state.target=New-Snapshot;$state.target.aces+= [pscustomobject]@{sid='S-1-5-32-545';type='Allow';mask=0x1301bf;inherited=$false;inheritance=3;propagation=0}}
 'wrong_sid' {$policy.executorSid='S-1-5-21-3424453350-3708514365-1616155733-1003'}
 'wrong_target' {$policy.target='C:\ProgramData\Other'}
 'wrong_operator' {$state.operatorSid='S-1-5-21-3424453350-3708514365-1616155733-1003'}
 'unelevated' {$state.elevated=$false}
 'create_failure' {$state.failCreate=$true}
 'partial_failure' {$state.failAfterCreate=$true}
 'readback_mismatch' {$state.wrongReadback=$true}
 'ancestor_changed' {$state.ancestorChanged=$true}
 'race' {$state.race=$true}
 'success' {}
 default {throw 'unknown_case'}
}
$digest=Get-P3ParentDigest $policy
$result=Invoke-P3ParentOperation -Policy $policy -Mode $mode -ApprovedPolicyDigest $digest -Confirm "CREATE-P3-PARENT:$digest" -Adapter $adapter
[ordered]@{case=$Case;result=$result;writes=$state.writes;targetRetained=[bool]$state.target;policyDigest=$digest;nativeCreateInvoked=$false}|ConvertTo-Json -Depth 8 -Compress
