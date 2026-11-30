'use strict';
const {SQL,base,added}=require('../services/line-push-schema');
function metadata(){
  const specs=structuredClone(base);for(const [t,c] of Object.entries(added))Object.assign(specs[t]||=( {}),c);
  const columns=Object.entries(specs).flatMap(([t,cs])=>Object.entries(cs).map(([n,type])=>({table_name:t,column_name:n,column_type:type||'int',is_nullable:'NO',column_default:n==='phase'?'claimed':null,character_set_name:type?.startsWith('char(')?'ascii':null})));
  for(const c of columns)if(c.table_name==='notification_attempts'&&['retry_key','error_class'].includes(c.column_name))c.is_nullable='YES';
  let indexes=[];for(const [t,names] of Object.entries({notification_outbox:['id','event_key','retry_key'],notification_attempts:['lease_token'],notification_send_reservations:['retry_key','outbox_id','lease_token']}))for(const n of names)indexes.push({table_name:t,index_name:n==='id'||t==='notification_send_reservations'&&n==='retry_key'?'PRIMARY':n,non_unique:0,column_name:n,seq_in_index:1,sub_part:null});
  return {server:{server_version:'8.4.11'},tables:Object.keys(specs).map(table_name=>({table_name,engine:'InnoDB'})),columns,indexes,foreignKeys:['notification_attempts','notification_send_reservations'].map(table_name=>({table_name,column_name:'outbox_id',referenced_table_name:'notification_outbox',referenced_column_name:'id',delete_rule:'RESTRICT'}))};
}
function schemaReply(sql,m=metadata()){
  for(const key of Object.keys(SQL))if(sql===SQL[key])return [key==='server'?[m.server]:m[key]];
  return null;
}
module.exports={metadata,schemaReply};
