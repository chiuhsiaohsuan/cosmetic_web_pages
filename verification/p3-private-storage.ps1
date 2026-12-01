[CmdletBinding()]
param([ValidateSet('DryRun','Verify','VerifyAdmin','SealBaseline','SealMetadata','Apply','InspectRecovery')][string]$Mode='DryRun',[string]$Confirm,[string]$ApprovedPolicyDigest)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$created=$false
try {
    $inputText=[Console]::In.ReadToEnd()
    if($inputText.Length -gt 32768){throw 'invalid_input'}
    $policy=ConvertFrom-Json $inputText
    $hasher=[Security.Cryptography.SHA256]::Create()
    try{$policyDigest=([BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($inputText)))).Replace('-','').ToLowerInvariant()}finally{$hasher.Dispose()}
    $root=[IO.Path]::GetFullPath($policy.paths.root).TrimEnd('\')
    if(!$root.StartsWith([IO.Path]::GetPathRoot($root)) -or $root -match 'p3-acceptance-rBu52M|cosmetic_copy|\.\.' -or $root -eq [IO.Path]::GetPathRoot($root).TrimEnd('\')){throw 'invalid_target'}
    $sids=@($policy.executorSids)
    if($sids.Count -eq 0){throw 'explicit_sid_required'}
    foreach($sid in $sids){if($sid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$'){throw 'invalid_sid'}}
    $names=@('state','journal','approval','once','baseline')
    foreach($name in $names){if([IO.Path]::GetFullPath($policy.paths.$name) -ine (Join-Path $root $name)){throw 'layout_mismatch'}}
    function Descriptor([bool]$write) {
        $rights=if($write){'0x1301bf'}else{'0x1200a9'}
        $sddl='O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)'
        foreach($sid in $sids){$sddl+='(A;OICI;'+$rights+';;;'+$sid+')'}
        $d=[Security.AccessControl.DirectorySecurity]::new();$d.SetSecurityDescriptorSddlForm($sddl);return $d
    }
    function CheckItem([string]$target,[bool]$write,[bool]$directory) {
        $item=Get-Item -LiteralPath $target -Force
        if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'reparse_point_forbidden'}
        $acl=Get-Acl -LiteralPath $target
        if($directory -and !$acl.AreAccessRulesProtected){throw 'inheritance_not_protected'}
        $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
        if($owner -notin @('S-1-5-18','S-1-5-32-544') -and !(!$directory -and $write -and $owner -in $sids)){throw 'unexpected_owner'}
        $seen=@{}
        foreach($r in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
            $sid=$r.IdentityReference.Value
            if($r.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow){throw 'unexpected_deny'}
            $limit=if($sid -in @('S-1-5-18','S-1-5-32-544')){[int][Security.AccessControl.FileSystemRights]::FullControl}elseif($sid -in $sids){if($write){0x1301bf}else{0x1200a9}}else{throw 'unexpected_principal'}
            $actual=[int]$r.FileSystemRights
            if(($actual -band (-bnot $limit)) -ne 0 -or ($actual -band $limit) -ne $limit){throw 'rights_mismatch'}
            if($directory -and ($r.InheritanceFlags -band 3) -ne 3){throw 'missing_child_inheritance'}
            $seen[$sid]=$true
        }
        foreach($sid in (@('S-1-5-18','S-1-5-32-544')+$sids)){if(!$seen.ContainsKey($sid)){throw 'missing_principal'}}
    }
    # Reject reparse points throughout existing ancestry before traversal or creation.
    $ancestor=$root
    while($ancestor){if(Test-Path -LiteralPath $ancestor){if((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'ancestor_reparse'}};$ancestor=Split-Path $ancestor -Parent}
    if($Mode -eq 'DryRun') {
        [ordered]@{valid=$true;mode=$Mode;rootExists=(Test-Path -LiteralPath $root);policyDigest=$policyDigest;rootSddl=(Descriptor $false).Sddl;writableChildSddl=(Descriptor $true).Sddl;baselineSddl=(Descriptor $false).Sddl;applied=$false;rollback='Before absent: retain restricted partial directory; no recursive delete, no old ACL reset'}|ConvertTo-Json -Compress
        exit 0
    }
    if($Mode -eq 'Apply') {
        $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
        if(!([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'elevated_administrator_required'}
        if($ApprovedPolicyDigest -cne $policyDigest -or $Confirm -cne "CREATE-NEW-P3-PRIVATE-ROOT:$policyDigest" -or (Test-Path -LiteralPath $root)){throw 'explicit_new_root_required'}
        $parent=Split-Path $root -Parent
        # Parent must already be protected/admin-only; never modifies a parent or old directory.
        $parentAcl=Get-Acl -LiteralPath $parent
        if(!$parentAcl.AreAccessRulesProtected){throw 'approved_private_parent_required'}
        if($parentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-18','S-1-5-32-544')){throw 'private_parent_owner_required'}
        foreach($r in $parentAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544') -and ([int]$r.FileSystemRights -band 0xD0156) -ne 0){throw 'parent_writable_by_other'}}
        $null=[IO.Directory]::CreateDirectory($root,(Descriptor $false));$created=$true
        foreach($name in $names){$null=[IO.Directory]::CreateDirectory($policy.paths.$name,(Descriptor ($name -ne 'baseline')))}
    }
    if($Mode -in @('VerifyAdmin','SealBaseline','SealMetadata') -and !([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'elevated_administrator_required'}
    if($Mode -in @('SealBaseline','SealMetadata')){
        $prefix=if($Mode -eq 'SealBaseline'){'SEAL-P3-BASELINE:'}else{'SEAL-P3-METADATA:'}
        if($ApprovedPolicyDigest -cne $policyDigest -or $Confirm -cne "$prefix$policyDigest"){throw 'explicit_baseline_seal_required'}
        $files=if($Mode -eq 'SealBaseline'){@('initial-baseline.json')}else{@('approved-plan.json','environment.json')}
        foreach($name in $files){
        $file=Join-Path $policy.paths.baseline $name
        if($Mode -eq 'SealMetadata' -and !(Test-Path -LiteralPath $file)){continue}
        $item=Get-Item -LiteralPath $file -Force
        if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'baseline_reparse_forbidden'}
        $acl=Get-Acl -LiteralPath $file
        $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
        if($owner -notin @('S-1-5-18','S-1-5-32-544',[Security.Principal.WindowsIdentity]::GetCurrent().User.Value)){throw 'unexpected_baseline_owner'}
        $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
        Set-Acl -LiteralPath $file -AclObject $acl
        }
    }
    CheckItem $root $false $true
    foreach($entry in (Get-ChildItem -LiteralPath $root -Force)){if(!$entry.PSIsContainer -or $entry.Name -notin $names){throw 'unexpected_root_entry'}}
    $missing=0
    foreach($name in $names){
        $dir=$policy.paths.$name
        if(!(Test-Path -LiteralPath $dir)){if($Mode -eq 'InspectRecovery'){$missing++;continue};throw 'missing_directory'}
        CheckItem $dir ($name -ne 'baseline') $true
        foreach($entry in (Get-ChildItem -LiteralPath $dir -Force)){if($entry.PSIsContainer){throw 'unexpected_nested_directory'};CheckItem $entry.FullName ($name -ne 'baseline') $false}
    }
    [ordered]@{valid=($missing -eq 0);mode=$Mode;applied=($Mode -in @('Apply','SealBaseline','SealMetadata'));restrictedPartial=($Mode -eq 'InspectRecovery');missingDirectories=$missing;automaticRollback=$false}|ConvertTo-Json -Compress
    if($missing){exit 2}
} catch {
    # Never widens permissions, deletes evidence, or resets an existing ACL on failure.
    [ordered]@{valid=$false;errorClass='private_storage_rejected';createdRestrictedRoot=$created;automaticRollback=$false;recovery='Stop; preserve partial root; InspectRecovery; explicit new approval required'}|ConvertTo-Json -Compress
    exit 1
}
