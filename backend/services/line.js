const crypto = require('node:crypto');
const { createLineIdentity } = require('./line-oauth-identity');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const uuid = () => crypto.randomUUID();
const policy = 'shipment-notice-v1';
const fail = (message, status=400) => { throw Object.assign(new Error(message),{status}); };
function settings() {
  const e=process.env;
  let valid=false;
  try {
    const callback=new URL(e.LINE_CALLBACK_URL), site=new URL(e.LINE_SITE_URL);
    const local=u=>e.NODE_ENV==='test' && u.protocol==='http:' && ['127.0.0.1','localhost'].includes(u.hostname);
    valid=[callback,site].every(u=>(u.protocol==='https:'||local(u))&&!u.username&&!u.password&&!u.hash&&!u.search)
      && callback.pathname==='/api/line/callback' && site.pathname==='/'
      && /^\d+$/.test(e.LINE_LOGIN_CHANNEL_ID||'') && !!e.LINE_LOGIN_CHANNEL_SECRET
      && !!e.LINE_MESSAGING_CHANNEL_SECRET && /^U[a-f0-9]{32}$/.test(e.LINE_BOT_USER_ID||'');
  } catch {}
  return {enabled:e.LINE_BINDING_ENABLED==='true'&&valid, clientId:e.LINE_LOGIN_CHANNEL_ID, secret:e.LINE_LOGIN_CHANNEL_SECRET, callback:e.LINE_CALLBACK_URL, site:valid?e.LINE_SITE_URL:undefined};
}
const officialIdentity = (...args) => createLineIdentity()(...args);
function service({pool,transaction,identity=officialIdentity,config=settings,authorizationScope='openid profile',persistFriendship=true}={}) {
  if(authorizationScope!=='openid profile')throw Error('Unsupported LINE authorization scope');
  const assertFriendshipSchema=async()=>{
    if(persistFriendship)await pool.query('SELECT friendship_confirmed_at FROM line_bindings WHERE user_id=? LIMIT 1',[-1]);
  };
  async function binding(c,userId) {
    const [[user]]=await c.query('SELECT id,status,is_deleted FROM users WHERE id=? FOR UPDATE',[userId]);
    if(!user||user.status!=='active'||user.is_deleted) fail('會員帳號不可使用',403);
    await c.query('INSERT IGNORE INTO line_bindings(user_id,binding_version) VALUES(?,?)',[userId,uuid()]);
    const [[row]]=await c.query('SELECT * FROM line_bindings WHERE user_id=? FOR UPDATE',[userId]);
    return row;
  }
  async function cancel(c,userId) {
    // An in-flight attempt belongs to the worker. Never impersonate Finalize here.
    await c.query("UPDATE notification_outbox SET status='cancelled',last_result='binding_or_consent_changed',finished_at=NOW(3),lease_token=NULL,lease_until=NULL WHERE user_id=? AND status IN ('pending','retry')",[userId]);
  }
  async function audit(c,userId,version,action) {
    await c.query('INSERT INTO line_binding_audit(user_id,binding_version,action,consent_version) VALUES(?,?,?,?)',[userId,version,action,policy]);
  }
  // 'line' when either sender really pushes to LINE: the v1 shipment notices (LINE_OFFICIAL_*) or the v2 commerce worker,
  // which reads this same binding and sends only with COMMERCE_LINE_SEND_APPROVED and a Messaging token.
  function senderMode(env=process.env) {
    if(env.COMMERCE_LINE_SEND_APPROVED==='true'&&env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN)return 'line';
    return require('./line-official-policy').officialPolicy(env).enabled?'line':'mock';
  }
  return {
    async status(userId) {
      const [[b]]=await pool.query(`SELECT line_user_id,notifications_enabled,consent_at,consent_version,bound_at,blocked${persistFriendship?',friendship_confirmed_at':''} FROM line_bindings WHERE user_id=?`,[userId]);
      return {available:config().enabled,linked:!!b?.line_user_id,notifications_enabled:!!b?.notifications_enabled,consent_at:b?.consent_at||null,consent_version:b?.consent_version||null,bound_at:b?.bound_at||null,blocked:!!b?.blocked,friendship_confirmed_at:b?.line_user_id?b.friendship_confirmed_at||null:null,current_friendship:b?.blocked?'not_friend':'unknown',sender_mode:senderMode()};
    },
    async start(userId,session,consent) {
      const cfg=config(); if(!cfg.enabled) fail('LINE 綁定尚未開放',503);
      if(consent!==true) fail('請同意綁定及出貨通知用途');
      await assertFriendshipSchema();
      const state=crypto.randomBytes(32).toString('hex'),nonce=crypto.randomBytes(32).toString('hex'),verifier=crypto.randomBytes(48).toString('base64url');
      await transaction(async c=>{
        const b=await binding(c,userId); if(b.line_user_id) fail('請先解除原綁定',409);
        await c.query('DELETE FROM line_link_requests WHERE user_id=?',[userId]);
        await c.query('INSERT INTO line_link_requests(state_hash,user_id,session_hash,nonce,code_verifier,expected_version,expires_at) VALUES(?,?,?,?,?,?,DATE_ADD(NOW(3),INTERVAL 10 MINUTE))',[hash(state),userId,hash(session),nonce,verifier,b.binding_version]);
      });
      const url=new URL('https://access.line.me/oauth2/v2.1/authorize');
      url.search=new URLSearchParams({response_type:'code',client_id:cfg.clientId,redirect_uri:cfg.callback,state,scope:authorizationScope,nonce,code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',prompt:'consent',bot_prompt:'normal'}).toString();
      return {authorization_url:url.href};
    },
    async complete(userId,session,state,code) {
      const cfg=config(); if(!cfg.enabled) fail('LINE 綁定尚未開放',503);
      if(typeof state!=='string'||! /^[a-f0-9]{64}$/.test(state)||typeof code!=='string'||!code||code.length>2048) fail('綁定回應無效');
      await assertFriendshipSchema();
      const challenge=await transaction(async c=>{
        const [[r]]=await c.query('SELECT *,expires_at>NOW(3) AS valid FROM line_link_requests WHERE state_hash=? FOR UPDATE',[hash(state)]);
        if(!r||!r.valid||r.consumed_at||Number(r.user_id)!==Number(userId)||r.session_hash!==hash(session)) fail('綁定已過期、已使用或登入工作階段不符');
        await c.query('UPDATE line_link_requests SET consumed_at=NOW(3) WHERE state_hash=?',[hash(state)]);
        return r;
      });
      const verified=await identity(code,challenge,cfg);
      if(verified?.friendship_confirmed!==true) fail('好友查核未通過，請加入官方帳號好友並重新綁定',409);
      if(verified.iss!=='https://access.line.me'||String(verified.aud)!==cfg.clientId||verified.nonce!==challenge.nonce||!Number.isFinite(verified.exp)||verified.exp*1000<=Date.now()||!/^U[a-f0-9]{32}$/.test(verified.sub||'')) fail('LINE 身分驗證不符');
      try {
        await transaction(async c=>{
          const b=await binding(c,userId);
          const [[r]]=await c.query('SELECT expires_at>NOW(3) AS valid FROM line_link_requests WHERE state_hash=?',[hash(state)]);
          if(!r?.valid||b.binding_version!==challenge.expected_version||b.line_user_id) fail('綁定要求已失效，請重新操作',409);
          const version=uuid();
          await c.query(`UPDATE line_bindings SET line_user_id=?,binding_version=?,notifications_enabled=TRUE,consent_at=NOW(3),consent_version=?,bound_at=NOW(3),blocked=FALSE${persistFriendship?',friendship_confirmed_at=NOW(3)':''} WHERE user_id=?`,[verified.sub,version,policy,userId]);
          await audit(c,userId,version,'bind');
        });
      } catch(e) { if(e.code==='ER_DUP_ENTRY') fail('此 LINE 帳號已有綁定，請先解除原綁定',409); throw e; }
      return {message:'LINE 綁定完成'};
    },
    async change(userId,enabled,unlink=false) {
      if(!unlink&&typeof enabled!=='boolean') fail('通知設定必須為布林值');
      await transaction(async c=>{
        const b=await binding(c,userId);
        if(!unlink&&!b.line_user_id) fail('請先綁定 LINE',409);
        if(!unlink&&enabled&&b.blocked) fail('請先在 LINE 解除封鎖官方帳號，再開啟通知',409);
        if(!unlink&&enabled&&persistFriendship&&!b.friendship_confirmed_at) fail('此綁定尚無好友查核紀錄，請解除後重新綁定',409);
        if(!unlink&&enabled===!!b.notifications_enabled) return;
        const version=uuid();
        await c.query(`UPDATE line_bindings SET line_user_id=?,binding_version=?,notifications_enabled=?,consent_at=?,consent_version=?${unlink&&persistFriendship?',friendship_confirmed_at=NULL':''} WHERE user_id=?`,[unlink?null:b.line_user_id,version,unlink?false:enabled,enabled&&!unlink?new Date():b.consent_at,policy,userId]);
        await c.query('DELETE FROM line_link_requests WHERE user_id=?',[userId]);
        await cancel(c,userId); await audit(c,userId,version,unlink?'unlink':enabled?'opt_in':'opt_out');
      });
      return {message:unlink?'已解除 LINE 綁定':'通知設定已更新'};
    },
    async webhook(events) {
      for(const e of events) {
        if(!e||typeof e!=='object') fail('Webhook 事件格式錯誤');
        // unfollow (blocked): stop pushes. follow (added again): the friendship is restored, but notifications stay off
        // until the member turns them on again on the site (their earlier consent ended with the block).
        if(e.type!=='unfollow'&&e.type!=='follow') continue;
        if(typeof e.webhookEventId!=='string'||e.webhookEventId.length>100||!/^U[a-f0-9]{32}$/.test(e.source?.userId||'')||!Number.isSafeInteger(e.timestamp)) fail('Webhook 事件格式錯誤');
        await transaction(async c=>{
          const [insert]=await c.query('INSERT IGNORE INTO line_webhook_receipts(event_id) VALUES(?)',[e.webhookEventId]); if(!insert.affectedRows) return;
          const [[candidate]]=await c.query('SELECT user_id FROM line_bindings WHERE line_user_id=?',[e.source.userId]); if(!candidate) return;
          // Match lock ordering used by user changes and dispatch.
          const [[user]]=await c.query('SELECT id FROM users WHERE id=? FOR UPDATE',[candidate.user_id]); if(!user) return;
          const [[b]]=await c.query('SELECT * FROM line_bindings WHERE user_id=? FOR UPDATE',[candidate.user_id]);
          if(b.line_user_id!==e.source.userId||e.timestamp<new Date(b.bound_at).getTime()) return;
          if(e.type==='follow'){
            if(!b.blocked) return;
            const version=uuid();
            await c.query(`UPDATE line_bindings SET blocked=FALSE,notifications_enabled=FALSE,binding_version=?${persistFriendship?',friendship_confirmed_at=NOW(3)':''} WHERE user_id=?`,[version,b.user_id]);
            await audit(c,b.user_id,version,'follow');return;
          }
          const version=uuid();
          await c.query('UPDATE line_bindings SET blocked=TRUE,notifications_enabled=FALSE,binding_version=? WHERE user_id=?',[version,b.user_id]);
          await cancel(c,b.user_id);await audit(c,b.user_id,version,'unfollow');
        });
      }
    }
  };
}
function signatureValid(raw,signature,secret) {
  if(!secret||!Buffer.isBuffer(raw)||typeof signature!=='string'||! /^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
  const expected=crypto.createHmac('sha256',secret).update(raw).digest();
  const received=Buffer.from(signature,'base64');return received.length===expected.length&&crypto.timingSafeEqual(expected,received);
}
module.exports={service,settings,signatureValid,hash,policy,officialIdentity};
