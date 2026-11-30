'use strict';
const {service}=require('./line');
const {checkP3Member,validateP3Config}=require('./line-p3-config');
const {createP3Identity}=require('./line-p3-identity');
function createP3Binding({config,query,transaction,loginSecret,fetchImpl,onConfirmed=async()=>{},now=Date.now,deadline=now()+1800000}={}){
  const c=validateP3Config(config,{now:now()});
  if(typeof loginSecret!=='string'||!loginSecret||!Number.isFinite(deadline)||deadline>now()+1800000)throw Error('p3_binding_not_configured');
  const open=()=>{if(now()>=deadline||now()>=c.association.expiresAt)throw Error('p3_binding_window_expired');};
  const authorized=auth=>{open();if(!auth||Number(auth.id)!==c.memberId||auth.scope!=='p3-binding')throw Error('p3_member_login_required');};
  const guardedTx=fn=>transaction(async db=>{open();await checkP3Member(db.query.bind(db),c);const r=await fn(db);open();return r;});
  const identity=createP3Identity({fetchImpl,now,assertOpen:open});
  // P3 retains its existing external friendship receipt and its existing schema.
  const base=service({pool:{query},transaction:guardedTx,identity,persistFriendship:false,authorizationScope:'openid profile',config:()=>({enabled:true,clientId:c.loginChannelId,secret:loginSecret,callback:c.callback,site:c.site})});
  return {
    async start(auth,session,consent){authorized(auth);if(typeof session!=='string'||!session)throw Error('p3_member_login_required');await checkP3Member(query,c);return base.start(c.memberId,session,consent);},
    async complete(auth,session,state,code){authorized(auth);if(typeof session!=='string'||!session)throw Error('p3_member_login_required');const r=await base.complete(c.memberId,session,state,code);open();const [[b]]=await query('SELECT binding_version FROM line_bindings WHERE user_id=?',[c.memberId]);await onConfirmed({memberId:c.memberId,bindingVersion:b.binding_version,confirmedAt:now(),expiresAt:Math.min(now()+1800000,c.association.expiresAt)});return {...r,friendship_confirmed:true};},
    async status(auth){authorized(auth);const s=await base.status(c.memberId);return {...s,friendship_confirmation_required:true};},
    assertOpen:open
  };
}
module.exports={createP3Binding};
