'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {metadata}=require('./line-schema-fixture.cjs');
const {evaluate,assertReservationPolicy}=require('../services/line-push-schema');
const {createLinePushWorker}=require('../services/line-push-worker');
const {createLineReconciler}=require('../services/line-push-reconciler');
const {settings}=require('./line-push-acceptance.cjs');
const os=require('node:os');
test('complete 005 structural contract is required, not a three-column count',()=>{
  assert.equal(evaluate(metadata()).ready,true);
  const mutations=[
    m=>m.columns.splice(m.columns.findIndex(c=>c.table_name==='notification_attempts'&&c.column_name==='phase'),1),
    m=>m.columns.find(c=>c.table_name==='notification_attempts'&&c.column_name==='phase').column_type='varchar(40)',
    m=>m.columns.find(c=>c.table_name==='notification_attempts'&&c.column_name==='phase').column_default='request_started',
    m=>m.columns.find(c=>c.table_name==='notification_send_reservations'&&c.column_name==='retry_key').character_set_name='utf8mb4',
    m=>m.columns.find(c=>c.table_name==='notification_send_reservations'&&c.column_name==='lease_token').is_nullable='YES',
    m=>m.tables.find(t=>t.table_name==='notification_send_reservations').engine='MyISAM',
    m=>m.indexes.splice(m.indexes.findIndex(i=>i.table_name==='notification_send_reservations'&&i.column_name==='outbox_id'),1),
    m=>m.indexes.find(i=>i.table_name==='notification_send_reservations'&&i.column_name==='lease_token').non_unique=1,
    m=>m.indexes.find(i=>i.table_name==='notification_send_reservations'&&i.column_name==='retry_key').sub_part=10,
    m=>m.foreignKeys.find(f=>f.table_name==='notification_send_reservations').delete_rule='CASCADE',
    m=>m.columns.find(c=>c.table_name==='notification_outbox'&&c.column_name==='status').column_type="enum('pending','accepted')",
    m=>m.server.server_version='5.7.44'
  ];
  for(const mutate of mutations){const m=metadata();mutate(m);assert.equal(evaluate(m).ready,false);}
});
test('004-compatible schema is reported separately and cannot start a 005 worker',()=>{
  const m=metadata();m.columns=m.columns.filter(c=>c.table_name!=='notification_send_reservations'&&!(c.table_name==='notification_attempts'&&['phase','retry_key','error_class'].includes(c.column_name)));
  const view=evaluate(m);assert.equal(view.compatible004,true);assert.equal(view.compatible005,false);assert.equal(view.ready,false);
});
test('file-only and conflicting reservation settings fail closed; API default is DB',()=>{
  assert.doesNotThrow(()=>assertReservationPolicy(true,{}));
  for(const [enabled,env] of [[false,{}],[undefined,{LINE_DB_RESERVATION:'false'}],[true,{LINE_RESERVATION_STRATEGY:'file'}]])assert.throws(()=>assertReservationPolicy(enabled,env),/reservation_policy/);
  assert.throws(()=>createLinePushWorker({transaction:async()=>{},sender:{mode:'line',send:async()=>{}},dbReservation:false}),/reservation_policy/);
});
test('repair is disabled unless separately opted in, even with an operator string',async()=>{
  let writes=0;const rec=createLineReconciler({query:async()=>[[]],transaction:async()=>{writes++;}});
  await assert.rejects(rec.repair({outboxId:41,action:'mark_uncertain',confirm:'REPAIR-OUTBOX:41:mark_uncertain'}),/repair_disabled/);assert.equal(writes,0);
});
test('acceptance requires explicit isolated identity and rejects historical ports and real credentials in mock',()=>{
  const good={P3_HOST:'127.0.0.1',P3_PORT:'33473',P3_EXPECTED_SERVER_UUID:'123e4567-e89b-42d3-a456-426614174000',P3_EXPECTED_DATADIR:os.tmpdir(),P3_ACCEPTANCE_DB:'cosmetic_test_line_p3_0123456789abcdef',P3_TEST_USER:'ephemeral',P3_TEST_PASSWORD:require('node:crypto').randomBytes(32).toString('hex'),P3_ACCEPTANCE_STATE_DIR:os.tmpdir()};
  assert.doesNotThrow(()=>settings(good));
  for(const patch of [{P3_ACCEPTANCE_DB:'cosmetic_copy_categories_010'},{P3_HOST:'remote.test'},{P3_PORT:''},{P3_PORT:'33306'},{P3_PORT:'33307'},{P3_EXPECTED_SERVER_UUID:''},{P3_EXPECTED_DATADIR:''},{LINE_MESSAGING_CHANNEL_ACCESS_TOKEN:'synthetic-present-only'},{LINE_DB_RESERVATION:'false'}])assert.throws(()=>settings({...good,...patch}));
});
test('MySQL integration entry refuses missing identity and historical port before connecting',()=>{
  const {spawnSync}=require('node:child_process'),path=require('node:path');
  const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('P3_')||k==='LINE_MESSAGING_CHANNEL_ACCESS_TOKEN')delete env[k];
  const file=path.join(__dirname,'line-push-p3-mysql.cjs');
  for(const extra of [{},{P3_PORT:'33307',P3_EXPECTED_SERVER_UUID:'123e4567-e89b-42d3-a456-426614174000',P3_EXPECTED_DATADIR:os.tmpdir()}]){
    const r=spawnSync(process.execPath,[file],{env:{...env,...extra},encoding:'utf8',timeout:5000});
    assert.notEqual(r.status,0);assert.match(r.stderr,/explicit isolated MySQL identity required/);
  }
});
