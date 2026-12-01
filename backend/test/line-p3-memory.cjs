'use strict';
// Deliberately tiny in-memory SQL adapter. Never opens mysql2 or any database socket.
const {schemaReply}=require('./line-schema-fixture.cjs');
function memory(){
  let s={users:[],bindings:[],orders:[],shipments:[],outboxes:[],attempts:[],reservations:[],challenges:[],bindingAudit:[]},snap;
  const statements=[];
  const db={get state(){return s;},statements,
    async beginTransaction(){if(snap)throw Error('nested_mock_transaction');snap=structuredClone(s);},
    async commit(){snap=null;},async rollback(){if(snap)s=snap;snap=null;},
    async query(sql,v=[]){
      statements.push(sql);const metadata=schemaReply(sql);if(metadata)return metadata;
      const user=()=>s.users.find(x=>x.id===Number(v[0]));const binding=()=>s.bindings.find(x=>x.user_id===Number(v[0]));const ob=()=>s.outboxes.find(x=>x.id===Number(v[0]));
      const done=()=>[{affectedRows:1}];
      if(sql.startsWith('SELECT COUNT(*) n FROM orders'))return [[{n:s.orders.filter(x=>x.user_id===Number(v[0])).length}]];
      if(sql.includes(' FROM users WHERE id=?'))return [[user()].filter(Boolean)];
      if(sql.includes(' FROM line_bindings WHERE user_id=?'))return [[binding()].filter(Boolean)];
      if(sql.includes(' FROM orders WHERE id=?'))return [[s.orders.find(x=>x.id===Number(v[0]))].filter(Boolean)];
      if(sql.includes(' FROM shipments WHERE id=?'))return [[s.shipments.find(x=>x.id===Number(v[0]))].filter(Boolean)];
      if(sql.includes(' FROM shipments WHERE order_id=?'))return [[s.shipments.find(x=>x.order_id===Number(v[0]))].filter(Boolean)];
      if(sql.includes(' FROM notification_outbox WHERE id=?'))return [[structuredClone(ob())].filter(Boolean)];
      if(sql.includes(' FROM notification_attempts WHERE outbox_id=?'))return [s.attempts.filter(x=>x.outbox_id===Number(v[0])).map(x=>({...x}))];
      if(sql.includes(' FROM notification_send_reservations WHERE outbox_id=?'))return [s.reservations.filter(x=>x.outbox_id===Number(v[0])||x.retry_key===v[1]).map(x=>({...x}))];
      if(sql.startsWith('INSERT INTO users')){s.users.push({id:v[0],email:v[1],password:v[2],role:'user',status:'active',is_deleted:0});return done();}
      if(sql.startsWith('INSERT INTO line_bindings')){s.bindings.push({user_id:v[0],line_user_id:v[1],binding_version:v[2],notifications_enabled:1,consent_at:'now',blocked:0});return done();}
      if(sql.startsWith('INSERT INTO orders')){s.orders.push({id:v[0],user_id:v[1],order_status:'已出貨'});return done();}
      if(sql.startsWith('INSERT INTO shipments')){s.shipments.push({id:v[0],order_id:v[1],shipped_at:'now',carrier_name:'Synthetic',tracking_number:v[2]});return done();}
      if(sql.startsWith('INSERT INTO notification_outbox')){s.outboxes.push({id:v[0],event_key:v[1],order_id:v[2],user_id:v[3],recipient_id:v[4],binding_version:v[5],payload:v[6],sender_mode:'line',status:'pending',retry_key:v[7],attempts:0});return done();}
      if(sql.startsWith("UPDATE notification_outbox SET status='processing'")){const r=s.outboxes.find(x=>x.id===Number(v[2]));Object.assign(r,{status:'processing',attempts:v[0],lease_token:v[1],first_attempt_at:new Date().toISOString()});return done();}
      if(sql.startsWith('INSERT INTO notification_attempts')){s.attempts.push({outbox_id:v[0],lease_token:v[1],retry_key:v[2],outcome:'started',phase:'claimed',finished_at:null});return done();}
      if(sql.startsWith('INSERT INTO notification_send_reservations')){if(s.reservations.some(x=>x.retry_key===v[0]))throw Object.assign(Error('synthetic_duplicate'),{code:'ER_DUP_ENTRY'});s.reservations.push({retry_key:v[0],outbox_id:v[1],lease_token:v[2],created_at:'now'});return done();}
      if(sql.startsWith('UPDATE notification_attempts SET phase=')){s.attempts.find(x=>x.lease_token===v[1]).phase=v[0];return done();}
      if(sql.startsWith('UPDATE notification_attempts SET outcome=?,phase=?')){Object.assign(s.attempts.find(x=>x.lease_token===v[5]),{outcome:v[0],phase:v[1],http_status:v[2],error_class:v[4],finished_at:'now'});return done();}
      if(sql.startsWith('UPDATE notification_outbox SET status=?,last_result=')){const r=s.outboxes.find(x=>x.id===Number(v[2]));if(r.status!=='processing'||r.lease_token!==v[3])return [{affectedRows:0}];Object.assign(r,{status:v[0],last_result:v[1],lease_token:null});return done();}
      if(sql.startsWith('UPDATE notification_outbox SET user_id=NULL')){Object.assign(ob(),{user_id:null,recipient_id:null,binding_version:null,payload:{type:'text',text:'[REDACTED P3 ACCEPTANCE]'}});return done();}
      if(sql.startsWith('UPDATE orders SET user_id=NULL')){s.orders.find(x=>x.id===Number(v[0])).user_id=null;return done();}
      if(sql.startsWith('UPDATE line_bindings SET notifications_enabled=0')){Object.assign(binding(),{notifications_enabled:0,line_user_id:null});return done();}
      if(sql.startsWith("UPDATE users SET status='disabled'")){Object.assign(user(),{status:'disabled',is_deleted:1});return done();}
      if(sql.startsWith('INSERT IGNORE INTO line_bindings')){if(!binding())s.bindings.push({user_id:v[0],binding_version:v[1],line_user_id:null});return done();}
      if(sql.startsWith('DELETE FROM line_link_requests')){s.challenges=s.challenges.filter(x=>x.user_id!==Number(v[0]));return done();}
      if(sql.startsWith('INSERT INTO line_link_requests')){s.challenges.push({state_hash:v[0],user_id:v[1],session_hash:v[2],nonce:v[3],code_verifier:v[4],expected_version:v[5],valid:1});return done();}
      if(sql.includes(' FROM line_link_requests WHERE state_hash=?'))return [[structuredClone(s.challenges.find(x=>x.state_hash===v[0]))].filter(Boolean)];
      if(sql.startsWith('UPDATE line_link_requests SET consumed_at=')){s.challenges.find(x=>x.state_hash===v[0]).consumed_at='now';return done();}
      if(sql.startsWith('UPDATE line_bindings SET line_user_id=?')){Object.assign(s.bindings.find(x=>x.user_id===Number(v[3])),{line_user_id:v[0],binding_version:v[1],notifications_enabled:1,consent_at:'now',blocked:0});return done();}
      if(sql.startsWith('INSERT INTO line_binding_audit')){s.bindingAudit.push({user_id:v[0],binding_version:v[1],action:v[2]});return done();}
      throw Error('unimplemented_mock_sql');
    }
  };return db;
}
function config(){const now=Date.now();return {version:1,target:{host:'127.0.0.1',port:33307,database:'cosmetic_test_line_p3_abcdef123456',serverUuid:'123e4567-e89b-42d3-a456-426614174000'},allowedDatabases:['cosmetic_test_line_p3_abcdef123456'],memberId:1001,apiPort:3113,site:'https://p3.example.test/',callback:'https://p3.example.test/api/line/callback',loginChannelId:'123',messagingChannelId:'456',companyBotId:'U'+'b'.repeat(32),privateStateDirectory:require('node:path').resolve(require('node:os').tmpdir(),'p3-mock'),association:{operatorConfirmed:true,loginChannelId:'123',messagingChannelId:'456',companyBotId:'U'+'b'.repeat(32),loginProviderId:'789',messagingProviderId:'789',reviewedAt:now-1000,expiresAt:now+3600000}};}
module.exports={memory,config};
