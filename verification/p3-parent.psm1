Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function New-P3ParentPolicy {
    $sid='S-1-5-21-3424453350-3708514365-1616155733-1001'
    [ordered]@{version=1;target='C:\ProgramData\CosmeticLineP3';executorSid=$sid;operatorSid=$sid;ownerSid='S-1-5-32-544';inheritanceProtected=$true;sddl=('O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;'+$sid+')');creationMethod='CreateDirectoryW-with-DirectorySecurity';mustNotExist=$true;rejectAncestorReparse=$true;readbackRequired=$true;automaticRollback=$false}
}
function Get-P3ParentDigest($Policy) {
    $h=[Security.Cryptography.SHA256]::Create()
    try{([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Policy -Depth 8 -Compress))))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}
}
function Assert-P3ParentSnapshot($Snapshot,$Policy) {
    if(!$Snapshot.exists -or !$Snapshot.isDirectory -or $Snapshot.reparsePoint -or $Snapshot.canonicalPath -ine $Policy.target){throw 'parent_path_rejected'}
    if($Snapshot.ownerSid -cne $Policy.ownerSid -or $Snapshot.groupSid -cne 'S-1-5-32-544' -or !$Snapshot.inheritanceProtected){throw 'parent_acl_rejected'}
    $expected=@{'S-1-5-18'=2032127;'S-1-5-32-544'=2032127};$expected[$Policy.executorSid]=0x1200a9
    $seen=@{};if(@($Snapshot.aces).Count -ne 3){throw 'parent_acl_rejected'}
    foreach($ace in $Snapshot.aces){if(!$expected.ContainsKey($ace.sid) -or $seen.ContainsKey($ace.sid) -or $ace.type -cne 'Allow' -or $ace.mask -ne $expected[$ace.sid] -or $ace.inherited -or $ace.inheritance -ne 3 -or $ace.propagation -ne 0){throw 'parent_acl_rejected'};$seen[$ace.sid]=$true}
}
function Invoke-P3ParentOperation {
    param($Policy,[ValidateSet('DryRun','Apply','Verify','VerifyAdmin')][string]$Mode='DryRun',[string]$ApprovedPolicyDigest,[string]$Confirm,[Parameter(Mandatory=$true)]$Adapter)
    $created=$false;$attempted=$false;$stage='policy'
    try{
        if((ConvertTo-Json -InputObject $Policy -Depth 8 -Compress) -cne (ConvertTo-Json -InputObject (New-P3ParentPolicy) -Depth 8 -Compress)){throw 'parent_policy_rejected'}
        $digest=Get-P3ParentDigest $Policy
        $stage='ancestry';$before=@{}
        foreach($path in @('C:\','C:\ProgramData')){$s=& $Adapter.probe $path;if(!$s.exists -or !$s.isDirectory -or $s.reparsePoint -or $s.canonicalPath -ine $path){throw 'parent_ancestor_rejected'};$before[$path]=$s.sddl}
        $stage='target';$target=& $Adapter.probe $Policy.target
        if($Mode -in @('DryRun','Apply') -and $target.exists){throw 'parent_already_exists'}
        $identity=& $Adapter.identity
        if($Mode -eq 'DryRun'){return [ordered]@{valid=$true;status='UNAPPROVED';mode=$Mode;policyDigest=$digest;target=$Policy.target;targetExists=$false;operatorSid=$identity.sid;operatorMatch=($identity.sid -ceq $Policy.operatorSid);elevated=$identity.elevated;sddl=$Policy.sddl;applied=$false;parentRequiredForStorage=$true}}
        if($Mode -in @('Apply','VerifyAdmin')){$stage='identity';if($identity.sid -cne $Policy.operatorSid -or !$identity.elevated){throw 'parent_operator_rejected'}}
        if($Mode -eq 'Apply'){
            $stage='approval';if($ApprovedPolicyDigest -cne $digest -or $Confirm -cne "CREATE-P3-PARENT:$digest"){throw 'parent_approval_required'}
            $descriptor=[Security.AccessControl.DirectorySecurity]::new();$descriptor.SetSecurityDescriptorSddlForm($Policy.sddl)
            $stage='create';$attempted=$true;$null=& $Adapter.createExclusive $Policy.target $descriptor;$created=$true
        }
        $stage='readback';$after=& $Adapter.probe $Policy.target;Assert-P3ParentSnapshot $after $Policy
        $stage='ancestor_readback';foreach($path in @('C:\','C:\ProgramData')){$s=& $Adapter.probe $path;if(!$s.exists -or !$s.isDirectory -or $s.reparsePoint -or $s.canonicalPath -ine $path -or $s.sddl -cne $before[$path]){throw 'parent_ancestor_changed'}}
        return [ordered]@{valid=$true;mode=$Mode;policyDigest=$digest;target=$Policy.target;operatorSid=$identity.sid;elevated=$identity.elevated;created=$created;applied=($Mode -eq 'Apply');readbackVerified=$true;ancestorAclUnchanged=$true;automaticRollback=$false}
    }catch{
        return [ordered]@{valid=$false;errorClass='parent_operation_stopped';stage=$stage;created=$created;creationAttempted=$attempted;partialArtifactsMayExist=($created -or $attempted);automaticRollback=$false;automaticRetry=$false;recovery='Stop; preserve restricted artifacts; inspect only; no delete or ACL widening'}
    }
}
function Get-P3WindowsParentAdapter {
    @{
        identity={ $i=[Security.Principal.WindowsIdentity]::GetCurrent();[pscustomobject]@{sid=$i.User.Value;elevated=([Security.Principal.WindowsPrincipal]::new($i)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)} }
        probe={param($path)
            try{$item=Get-Item -LiteralPath $path -Force -ErrorAction Stop}catch [System.Management.Automation.ItemNotFoundException]{return [pscustomobject]@{exists=$false}}
            $acl=Get-Acl -LiteralPath $path -ErrorAction Stop
            [pscustomobject]@{exists=$true;isDirectory=$item.PSIsContainer;reparsePoint=[bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint);canonicalPath=$item.FullName;ownerSid=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;groupSid=$acl.GetGroup([Security.Principal.SecurityIdentifier]).Value;inheritanceProtected=$acl.AreAccessRulesProtected;sddl=$acl.Sddl;aces=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|ForEach-Object{[pscustomobject]@{sid=$_.IdentityReference.Value;type=$_.AccessControlType.ToString();mask=[int]$_.FileSystemRights;inherited=$_.IsInherited;inheritance=[int]$_.InheritanceFlags;propagation=[int]$_.PropagationFlags}})}
        }
        createExclusive={param($path,[Security.AccessControl.DirectorySecurity]$descriptor)
            # DirectorySecurity supplies the protected descriptor at creation, never Set-Acl.
            # Native exclusive creation also rejects a target racing into existence.
            if(([IO.DriveInfo]::new('C:\')).DriveFormat -cne 'NTFS'){throw 'persistent_ntfs_acl_required'}
            if(-not ('P3ParentNative' -as [type])){
                Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class P3ParentNative {
 [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; [MarshalAs(UnmanagedType.Bool)] public bool bInheritHandle; }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 [return:MarshalAs(UnmanagedType.Bool)] static extern bool CreateDirectoryW(string path,ref SECURITY_ATTRIBUTES attributes);
 public static void Create(string path,byte[] descriptor) {
  IntPtr p=Marshal.AllocHGlobal(descriptor.Length);
  try { Marshal.Copy(descriptor,0,p,descriptor.Length);var a=new SECURITY_ATTRIBUTES{nLength=Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)),lpSecurityDescriptor=p,bInheritHandle=false};if(!CreateDirectoryW(path,ref a))throw new Win32Exception(Marshal.GetLastWin32Error()); }
  finally { Marshal.FreeHGlobal(p); }
 }
}
'@
            }
            [P3ParentNative]::Create($path,$descriptor.GetSecurityDescriptorBinaryForm())
        }
    }
}
Export-ModuleMember -Function New-P3ParentPolicy,Get-P3ParentDigest,Assert-P3ParentSnapshot,Invoke-P3ParentOperation,Get-P3WindowsParentAdapter
