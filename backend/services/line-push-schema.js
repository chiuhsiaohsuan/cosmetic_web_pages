'use strict';

// Structural version detection, not a migration runner. All statements are SELECT.
const TABLES=['notification_outbox','notification_attempts','notification_send_reservations','line_bindings','orders','users','shipments'];
const tableList=TABLES.map(t=>`'${t}'`).join(',');
const SQL={
  server:'SELECT DATABASE() AS database_name, VERSION() AS server_version, @@server_uuid AS server_uuid',
  tables:`SELECT table_name AS table_name,engine AS engine FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN (${tableList})`,
  columns:`SELECT table_name AS table_name,column_name AS column_name,column_type AS column_type,is_nullable AS is_nullable,column_default AS column_default,character_set_name AS character_set_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN (${tableList})`,
  indexes:`SELECT table_name AS table_name,index_name AS index_name,non_unique AS non_unique,column_name AS column_name,seq_in_index AS seq_in_index,sub_part AS sub_part FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name IN (${tableList})`,
  foreignKeys:`SELECT k.table_name AS table_name,k.column_name AS column_name,k.referenced_table_name AS referenced_table_name,k.referenced_column_name AS referenced_column_name,r.delete_rule AS delete_rule FROM information_schema.key_column_usage k JOIN information_schema.referential_constraints r ON r.constraint_schema=k.constraint_schema AND r.constraint_name=k.constraint_name AND r.table_name=k.table_name WHERE k.table_schema=DATABASE() AND k.table_name IN (${tableList}) AND k.referenced_table_name IS NOT NULL`
};
const base={
  notification_outbox:{id:'bigint unsigned',event_key:'varchar(120)',order_id:null,user_id:null,recipient_id:'varchar(33)',binding_version:'char(36)',payload:'json',sender_mode:"enum('mock','line')",status:"enum('pending','processing','retry','simulated','accepted','cancelled','dead','uncertain')",retry_key:'char(36)',attempts:'int unsigned',available_at:'datetime(3)',lease_token:'char(36)',lease_until:'datetime(3)',first_attempt_at:'datetime(3)',finished_at:'datetime(3)',last_result:'varchar(80)'},
  notification_attempts:{id:'bigint unsigned',outbox_id:'bigint unsigned',lease_token:'char(36)',sender_mode:"enum('mock','line')",outcome:'varchar(40)',http_status:'int',request_id:'varchar(100)',started_at:'datetime(3)',finished_at:'datetime(3)'},
  line_bindings:{user_id:null,line_user_id:'varchar(33)',binding_version:'char(36)',notifications_enabled:'tinyint(1)',consent_at:'datetime(3)',blocked:'tinyint(1)'},
  orders:{id:null,user_id:null,order_status:null},users:{id:null,status:null,is_deleted:null},shipments:{id:null,order_id:null,shipped_at:null,carrier_name:null,tracking_number:null}
};
const added={notification_attempts:{phase:'varchar(24)',retry_key:'char(36)',error_class:'varchar(40)'},notification_send_reservations:{retry_key:'char(36)',outbox_id:'bigint unsigned',lease_token:'char(36)',created_at:'datetime(3)'}};
function evaluate(metadata){
  const {server,tables,columns,indexes,foreignKeys}=metadata,errors004=[],errors005=[];
  const col=(t,n)=>columns.find(c=>c.table_name===t&&c.column_name===n);
  function columnsCheck(spec,errors){for(const [t,cs] of Object.entries(spec))for(const [n,type] of Object.entries(cs)){
    const c=col(t,n);if(!c||type&&c.column_type.toLowerCase()!==type)errors.push(`column:${t}.${n}`);
  }}
  function unique(t,cols,errors,primary=false){
    const groups=new Map();for(const i of indexes.filter(i=>i.table_name===t&&Number(i.non_unique)===0&&(!primary||i.index_name==='PRIMARY'))){
      if(!groups.has(i.index_name))groups.set(i.index_name,[]);groups.get(i.index_name).push(i);
    }
    if(![...groups.values()].some(v=>v.every(x=>x.sub_part==null)&&v.sort((a,b)=>a.seq_in_index-b.seq_in_index).map(x=>x.column_name).join(',')===cols))errors.push(`unique:${t}.${cols}`);
  }
  function fk(t,n,ref,errors){if(!foreignKeys.some(f=>f.table_name===t&&f.column_name===n&&f.referenced_table_name===ref&&f.referenced_column_name==='id'&&['RESTRICT','NO ACTION'].includes(f.delete_rule)))errors.push(`foreign_key:${t}.${n}`);}
  if(!/^8\./.test(server?.server_version||''))errors004.push('mysql_8_required');
  for(const t of Object.keys(base))if(!tables.some(r=>r.table_name===t&&r.engine==='InnoDB'))errors004.push(`innodb:${t}`);
  columnsCheck(base,errors004);columnsCheck(added,errors005);
  for(const [t,n,p] of [['notification_outbox','id',true],['notification_outbox','event_key'],['notification_outbox','retry_key'],['notification_attempts','lease_token']])unique(t,n,errors004,p);
  fk('notification_attempts','outbox_id','notification_outbox',errors004);
  if(!tables.some(t=>t.table_name==='notification_send_reservations'&&t.engine==='InnoDB'))errors005.push('innodb:notification_send_reservations');
  for(const n of ['retry_key','outbox_id','lease_token'])unique('notification_send_reservations',n,errors005,n==='retry_key');
  fk('notification_send_reservations','outbox_id','notification_outbox',errors005);
  for(const [t,n,nullable,charset] of [['notification_attempts','phase','NO',null],['notification_attempts','retry_key','YES','ascii'],['notification_attempts','error_class','YES',null],['notification_send_reservations','retry_key','NO','ascii'],['notification_send_reservations','outbox_id','NO',null],['notification_send_reservations','lease_token','NO','ascii'],['notification_send_reservations','created_at','NO',null]]){
    const c=col(t,n);if(c&&(c.is_nullable!==nullable||charset&&c.character_set_name!==charset))errors005.push(`attributes:${t}.${n}`);
  }
  if(col('notification_attempts','phase')?.column_default!=='claimed')errors005.push('default:notification_attempts.phase');
  for(const [t,n] of [['notification_outbox','id'],['notification_outbox','retry_key'],['notification_outbox','event_key'],['notification_attempts','outbox_id'],['notification_attempts','lease_token']]){
    const c=col(t,n);if(c?.is_nullable!=='NO')errors004.push(`required:${t}.${n}`);
  }
  const compatible004=errors004.length===0,compatible005=compatible004&&errors005.length===0;
  const any005=columns.some(c=>c.table_name==='notification_send_reservations'||c.table_name==='notification_attempts'&&['phase','retry_key','error_class'].includes(c.column_name));
  return {readOnly:true,detectedVersion:compatible005?'005':compatible004?(any005?'partial_or_incompatible_005':'004'):'incompatible',compatible004,compatible005,ready:compatible005,reservationStrategy:'db',auditTablesPresent:tables.filter(t=>['notification_outbox','notification_attempts','notification_send_reservations'].includes(t.table_name)).map(t=>t.table_name),errors:[...errors004,...errors005]};
}
async function inspectLineSchema(query){
  const [[server]]=await query(SQL.server),[tables]=await query(SQL.tables),[columns]=await query(SQL.columns),[indexes]=await query(SQL.indexes),[foreignKeys]=await query(SQL.foreignKeys);
  return evaluate({server,tables,columns,indexes,foreignKeys});
}
function assertReservationPolicy(dbReservation=true,env=process.env){if(dbReservation!==true||env.LINE_DB_RESERVATION&&env.LINE_DB_RESERVATION!=='true'||env.LINE_RESERVATION_STRATEGY&&env.LINE_RESERVATION_STRATEGY!=='db')throw Error('line_reservation_policy_not_ready: durable DB reservations are mandatory');}
async function assertLineSchema(query){const result=await inspectLineSchema(query);if(!result.ready)throw Error('line_schema_not_ready: '+result.errors.join(','));return result;}
module.exports={SQL,base,added,evaluate,inspectLineSchema,assertLineSchema,assertReservationPolicy};
