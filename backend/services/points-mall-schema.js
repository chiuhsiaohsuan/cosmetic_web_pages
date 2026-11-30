'use strict';
// Structural contract from reviewed MySQL 8.4 metadata, not a count-only approval.
const contract=require('./data/points-mall-schema-032.json');
const Read=require('./points-mall-mysql-read-store'),Write=require('./points-mall-mysql-write-store');
const TABLES=Object.freeze(['points_mall_fulfillment','points_mall_shipping_receipts','points_mall_cancellations','points_mall_cancellation_lots']);
const fail=(schemaStage='unspecified',differences=[])=>{throw Object.assign(Error('Points mall schema is not verified'),{code:'POINTS_MYSQL_SCHEMA_NOT_VERIFIED',status:503,schemaStage,differences:differences.slice(0,5)});};
function clause(value,fromLog=false){
 if(typeof value!=='string')fail('check_syntax');let sql=value;
 // MySQL 8.4 INFORMATION_SCHEMA can return backslash-delimited introducer
 // literals, exactly as recorded in the reviewed metadata. Normalize only
 // known ASCII constants, never arbitrary SQL escapes or parentheses.
 const literals=new Set(contract.checks.flatMap(r=>(r.CHECK_CLAUSE.replace(/\\'/g,"'").match(/'[^']*'/g)||[]).map(s=>s.slice(1,-1))));
 sql=sql.replace(/_utf8mb4\\'([A-Za-z0-9_.$-]+)\\'/g,(_match,literal)=>{if(!literals.has(literal))fail('check_syntax');return "'"+literal+"'";});
 sql=sql.replace(/`([a-z_][a-z_0-9]*)`/gi,'$1').replace(/_[a-z0-9]+(?=')/gi,'');
 const tokens=sql.match(/'(?:''|[^'])*'|[a-z_][a-z_0-9]*|\d+|>=|<=|<>|!=|[(),=+><]/gi)||[];
 if(tokens.join('')!==sql.replace(/\s+(?=(?:[^']*'[^']*')*[^']*$)/g,''))fail('check_syntax');
 return tokens.map(t=>t.startsWith("'")?t:t.toLowerCase()).join('');
}
function validate(data,database){
 if(typeof database!=='string'||!database)fail('database');
 if(data.tables?.length!==4||!TABLES.every(t=>data.tables.some(r=>r.TABLE_NAME===t&&r.TABLE_TYPE==='BASE TABLE'&&r.ENGINE==='InnoDB'&&r.TABLE_COLLATION==='utf8mb4_0900_ai_ci')))fail('tables',data.tables||[]);
 const groups=[['columns',['TABLE_NAME','COLUMN_NAME','ORDINAL_POSITION','COLUMN_TYPE','IS_NULLABLE','COLUMN_DEFAULT','EXTRA','CHARACTER_SET_NAME','COLLATION_NAME']],['indexes',['TABLE_NAME','INDEX_NAME','NON_UNIQUE','SEQ_IN_INDEX','COLUMN_NAME','INDEX_TYPE','IS_VISIBLE']],['foreignKeys',['TABLE_NAME','CONSTRAINT_NAME','ORDINAL_POSITION','COLUMN_NAME','REFERENCED_TABLE_NAME','REFERENCED_COLUMN_NAME','UPDATE_RULE','DELETE_RULE']]];
 for(const [group,keys]of groups){const rows=data[group];if(!Array.isArray(rows)||rows.length!==contract[group].length)fail(group+'_count',[{expected:contract[group].length,actual:rows?.length??null}]);
  const fingerprint=r=>JSON.stringify(keys.map(k=>r[k]==null?null:String(r[k])));
  const actual=rows.map(fingerprint).sort(),expected=contract[group].map(fingerprint).sort();if(JSON.stringify(actual)!==JSON.stringify(expected))fail(group+'_definition',[
   ...expected.filter(v=>!actual.includes(v)).slice(0,2).map(v=>({missingExpected:Object.fromEntries(keys.map((k,i)=>[k,JSON.parse(v)[i]]))})),
   ...actual.filter(v=>!expected.includes(v)).slice(0,2).map(v=>({unexpectedActual:Object.fromEntries(keys.map((k,i)=>[k,JSON.parse(v)[i]]))}))]);
 }
 if(data.foreignKeys.some(r=>r.REFERENCED_TABLE_SCHEMA!==database))fail('foreign_key_schema');
 if(!Array.isArray(data.checks)||data.checks.length!==7)fail('checks_count');
 for(const expected of contract.checks){const rows=data.checks.filter(r=>r.TABLE_NAME===expected.TABLE_NAME&&r.CONSTRAINT_NAME===expected.CONSTRAINT_NAME);const details=[{table:expected.TABLE_NAME,constraint:expected.CONSTRAINT_NAME,enforced:rows[0]?.ENFORCED,expected:expected.CHECK_CLAUSE,actual:rows[0]?.CHECK_CLAUSE}];
  if(rows.length!==1||rows[0].ENFORCED!=='YES')fail('check_identity',details);
  let actual,required;try{actual=clause(rows[0].CHECK_CLAUSE);required=clause(expected.CHECK_CLAUSE,true);}catch{fail('check_syntax',details);}
  if(actual!==required)fail('check_definition',details);
 }
 return true;
}
async function verify(c,{write=false}={}){
 if(typeof write!=='boolean')fail();
 const read=async(sql,args=[])=>{const [rows]=await c.query(sql,args),[warnings]=await c.query('SHOW WARNINGS');if(warnings.length)fail('metadata_warning',warnings.map(w=>({code:w.Code})));return rows;};
 const [session]=await read('SELECT DATABASE() AS db,@@SESSION.foreign_key_checks AS fk,@@SESSION.sql_mode AS mode');
 if(!session||Number(session.fk)!==1||!String(session.mode).split(',').includes('STRICT_TRANS_TABLES'))fail('session');
 const filter=' TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?,?,?,?)';
 const tables=await read('SELECT TABLE_NAME,TABLE_TYPE,ENGINE,TABLE_COLLATION FROM information_schema.TABLES WHERE'+filter,TABLES);
 const columns=await read('SELECT TABLE_NAME,COLUMN_NAME,ORDINAL_POSITION,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME FROM information_schema.COLUMNS WHERE'+filter,TABLES);
 const indexes=await read('SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,INDEX_TYPE,IS_VISIBLE FROM information_schema.STATISTICS WHERE'+filter,TABLES);
 const foreignKeys=await read('SELECT k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION,k.COLUMN_NAME,k.REFERENCED_TABLE_SCHEMA,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,r.UPDATE_RULE,r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME WHERE k.CONSTRAINT_SCHEMA=DATABASE() AND k.TABLE_NAME IN (?,?,?,?)',TABLES);
 const checks=await read('SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,k.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS k ON k.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.CONSTRAINT_SCHEMA=DATABASE() AND t.TABLE_NAME IN (?,?,?,?)',TABLES);
 validate({tables,columns,indexes,foreignKeys,checks},session.db);
 // Reuse existing point/catalog/ledger and append-only audit preconditions.
 try{await require('./sku-points-schema').schema(c);}catch(e){if(e.code==='SKU_POINTS_SCHEMA_NOT_READY'){e.schemaStage='sku_points_prerequisite';e.schemaReason=e.message;}throw e;}
 await require('./commerce-store').assertSchema(c);
 const address=await read("SELECT COLUMN_NAME,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND COLUMN_NAME IN ('receiver_county','receiver_district','receiver_postal_code','receiver_address_detail','receiver_address_data_version')");
 if(address.length!==5)fail('address_columns');
 return Object.freeze({verified:true,contract:write?Write.CONTRACT:Read.CONTRACT,storeAddressNullable:address.every(r=>r.IS_NULLABLE==='YES'),schemaVersion:contract.version});
}
module.exports={verify,validate,clause,TABLES};
