'use strict';
// Metadata only. No application DML, DDL, .env, workers or external sender.
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'../..'),Local=require('../../backend/services/local-commerce-target');
const NEW_TABLES=['points_mall_fulfillment','points_mall_shipping_receipts','points_mall_cancellations','points_mall_cancellation_lots'];
const ENDPOINTS=[['orders','id'],['points_redemption_orders','order_id'],['users','id'],['points_transactions','id'],['points_lots','id']];
const fail=code=>{throw Object.assign(Error(code),{code});};
function types(columns){
 const result={};
 for(const [table,column]of ENDPOINTS){const rows=columns.filter(r=>r.TABLE_NAME===table&&r.COLUMN_NAME===column);if(rows.length!==1||rows[0].IS_NULLABLE!=='NO'||rows[0].COLUMN_KEY!=='PRI'||! /^(int|bigint)( unsigned)?$/.test(rows[0].COLUMN_TYPE))fail('POINTS_ENDPOINT_TYPE_UNVERIFIED');result[table]=rows[0].COLUMN_TYPE;}
 if(result.orders!==result.points_redemption_orders)fail('POINTS_ORDER_TYPE_MISMATCH');
 return {ORDER_ID_TYPE:result.orders,USER_ID_TYPE:result.users,POINTS_TXN_ID_TYPE:result.points_transactions,POINTS_LOT_ID_TYPE:result.points_lots};
}
function render(source,columns){const resolved=types(columns);let sql=source.replace(/\{\{([A-Z_]+)\}\}/g,(_match,key)=>{if(!resolved[key])fail('POINTS_TEMPLATE_UNKNOWN_TYPE');return resolved[key];});
 if(sql.includes('{{')||!sql.includes("SIGNAL SQLSTATE '45000'"))fail('POINTS_TEMPLATE_GUARD_MISSING');
 // Only the newly created tables and existing FK references may be qualified.
 const names=[...NEW_TABLES,'points_redemption_orders','users','points_transactions','points_lots'];
 for(const name of names)sql=sql.replace(new RegExp('\\b(CREATE TABLE|REFERENCES) '+name+'(?=\\s|\\()','g'),'$1 '+Local.TARGET.database+'.'+name);
 return sql;
}
async function inspect(c){
 const read=async(sql,args=[])=>{if(!/^(SELECT|SHOW)\b/.test(sql))fail('POINTS_PREFLIGHT_READ_ONLY');const [rows]=await c.query({sql,timeout:10000},args),[warnings]=await c.query({sql:'SHOW WARNINGS',timeout:5000});if(warnings.length)fail('POINTS_PREFLIGHT_WARNING');return rows;};
 await Local.verify({query:async(sql,args)=>[await read(sql,args)]});
 await c.query('SET SESSION TRANSACTION READ ONLY');const [warnings]=await c.query('SHOW WARNINGS');if(warnings.length)fail('POINTS_PREFLIGHT_WARNING');
 const [session]=await read('SELECT @@SESSION.transaction_read_only AS readOnly');if(Number(session?.readOnly)!==1)fail('POINTS_PREFLIGHT_READ_ONLY');
 const existing=await read('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?,?,?,?)',[Local.TARGET.database,...NEW_TABLES]);if(existing.length)fail('POINTS_032_OBJECT_EXISTS');
 const [counts]=await read("SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE') AS tables_count,SUM(CONSTRAINT_TYPE='FOREIGN KEY') AS fk,SUM(CONSTRAINT_TYPE='CHECK') AS checks_count,SUM(CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES') AS enforced FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()");
 if(!counts||Number(counts.tables_count)!==59||Number(counts.fk)!==91||Number(counts.checks_count)!==66||Number(counts.enforced)!==66)fail('POINTS_032_BASELINE_MISMATCH');
 const columns=await read("SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_KEY FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND ((TABLE_NAME IN ('orders','users','points_transactions','points_lots') AND COLUMN_NAME='id') OR (TABLE_NAME='points_redemption_orders' AND COLUMN_NAME='order_id'))");
 const resolvedTypes=types(columns);
 const addressColumns=await read("SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND COLUMN_NAME IN ('receiver_county','receiver_district','receiver_postal_code','receiver_address_detail','receiver_address_data_version') ORDER BY COLUMN_NAME");
 if(addressColumns.length!==5)fail('POINTS_ADDRESS_COLUMNS_UNVERIFIED');
 return {target:Local.TARGET,baseline:counts,resolvedTypes,columns,addressColumns,ddlExecuted:false,businessWrites:false};
}
async function main(args){if(!args.length||args.length===1&&args[0]==='--plan'){console.log(JSON.stringify({status:'PLAN_ONLY',target:Local.TARGET,databaseConnected:false}));return;}
 if(args.length!==1||!['--check','--prepare'].includes(args[0])||process.env.NODE_OPTIONS||process.execArgv.length)fail('ARGUMENTS');
 let c,password=await require('../../backend/services/terminal-password')('Dedicated local APP password for metadata only (hidden): ');
 try{const mysql=require('node:module').createRequire(path.join(ROOT,'backend/package.json'))('mysql2/promise');c=await mysql.createConnection({host:Local.TARGET.host,port:Local.TARGET.port,database:Local.TARGET.database,user:Local.TARGET.user,password,multipleStatements:false,charset:'utf8mb4',dateStrings:true,connectTimeout:5000});password=null;
  const metadata=await inspect(c);let artifact;
  if(args[0]==='--prepare'){const sql=render(fs.readFileSync(path.join(ROOT,'backend/migrations/032_points_mall_shipping.proposed.sql'),'utf8'),metadata.columns);const dir=path.join(ROOT,'.tmp/phase4-points-mall');fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'032-local.guarded.sql');fs.writeFileSync(file,sql,{encoding:'utf8',flag:'wx'});artifact={file,sha256:crypto.createHash('sha256').update(sql).digest('hex'),guarded:true,executionApproved:false};}
  console.log(JSON.stringify({status:'POINTS_032_METADATA_READ_ONLY_PASS',...metadata,artifact,fullSchemaReview:false}));
 }finally{password=null;if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'BLOCKED',code:e.code||'POINTS_PREFLIGHT_STOPPED',retryAllowed:false}));process.exitCode=1;});
module.exports={types,render,inspect};
