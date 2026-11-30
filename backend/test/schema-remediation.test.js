'use strict';
const test=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {MEMBER_LIMIT_CHECK,validMemberLimitCheck}=require('../services/sku-points-contract');
const S=require('../services/sku-points-schema'),{fixture}=require('./sku-points-memory.cjs');
test('new empty-schema baseline contains exact nullable shipment and points contracts; no ALTER/destructive DDL',()=>{
  const sql=fs.readFileSync(path.join(__dirname,'../schema/fresh-install-001.sql'),'utf8');
  assert(!/^\s*(ALTER|DROP|TRUNCATE|DELETE)\b/im.test(sql));
  for(const pattern of [/shipped_at DATETIME\(3\) NULL DEFAULT NULL/,/source VARCHAR\(32\) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL/,/status_updated_at DATETIME\(3\) NULL DEFAULT NULL/,/member_limit_unit VARCHAR\(16\)/,/per_member_limit INT UNSIGNED NULL DEFAULT NULL/,/member_limit_scope VARCHAR\(24\)/,/KEY idx_sku_redemption_member_limit \(user_id, product_id, quantity\)/,/CONSTRAINT fk_sku_redemption_item_identity FOREIGN KEY \(order_item_id, order_id, product_id\)/])assert.match(sql,pattern);
  const check=sql.match(/CONSTRAINT chk_sku_offer_member_limit CHECK \(([\s\S]*?)\n  \),/)[1];assert(validMemberLimitCheck(check));
});
test('CHECK semantic comparison preserves NULL/precedence and rejects fake or weakened definitions',()=>{
  assert(validMemberLimitCheck(MEMBER_LIMIT_CHECK));
  assert(validMemberLimitCheck('('+MEMBER_LIMIT_CHECK.replaceAll("'sku_lifetime'","_ascii'sku_lifetime'")+')'));
  for(const clause of ['1',MEMBER_LIMIT_CHECK.replace('> 0','> 1'),MEMBER_LIMIT_CHECK.replaceAll(' AND ',' OR '),MEMBER_LIMIT_CHECK.replace("'sku_lifetime'","'other'"),MEMBER_LIMIT_CHECK.replace("'sku_lifetime'","'sku'")])assert(!validMemberLimitCheck(clause));
});
test('points gate accepts reviewed old FK name only with complete matching semantics (metadata double)',async()=>{
  const f=fixture();
  const wrap=change=>({query:async(sql,args)=>{const result=await f.query(sql,args);return [change(sql,result[0])];}});
  await S.schema(wrap((sql,rows)=>sql.includes('KEY_COLUMN_USAGE')?rows.map(r=>({...r,CONSTRAINT_NAME:'fk_points_redemption_item_identity'})):rows));
  for(const change of [
    (sql,rows)=>sql.includes('KEY_COLUMN_USAGE')?rows.map(r=>({...r,REFERENCED_TABLE_NAME:'orders'})):rows,
    (sql,rows)=>sql.includes('KEY_COLUMN_USAGE')?rows.map(r=>({...r,DELETE_RULE:'CASCADE'})):rows,
    (sql,rows)=>sql.includes('KEY_COLUMN_USAGE')?rows.map(r=>({...r,UPDATE_RULE:'CASCADE'})):rows,
    (sql,rows)=>sql.includes('CHECK_CONSTRAINTS')?[{CHECK_CLAUSE:'1'}]:rows,
    (sql,rows)=>sql.includes('STATISTICS')&&sql.includes("TABLE_NAME='points_redemption_orders'")?[]:rows,
    (sql,rows)=>sql.includes('STATISTICS')&&sql.includes("TABLE_NAME='order_items'")?[]:rows,
    (sql,rows)=>sql.includes('@@SESSION.foreign_key_checks')?[{fk_checks:0}]:rows,
    (sql,rows)=>sql.includes('INFORMATION_SCHEMA.COLUMNS')&&sql.includes('TABLE_NAME=?')?rows.map(r=>({...r,IS_NULLABLE:'NO'})):rows,
    (sql,rows)=>sql.includes('INFORMATION_SCHEMA.COLUMNS')&&sql.includes('TABLE_NAME=?')?rows.map(r=>({...r,COLLATION_NAME:'ascii_general_ci'})):rows,
  ])await assert.rejects(S.schema(wrap(change)),{code:'SKU_POINTS_SCHEMA_NOT_READY'});
});
test('member-limit CHECK truth table rejects SQL UNKNOWN bypasses for partial configuration (pure AST model, not MySQL)',()=>{
  const tree=require('../services/sku-points-contract').checkTree(MEMBER_LIMIT_CHECK);
  function evaluate(node,row){
    const [op,...args]=node;
    if(op==='and'||op==='or'){
      const values=args.map(x=>evaluate(x,row));
      if(op==='and')return values.includes(false)?false:values.includes(null)?null:true;
      return values.includes(true)?true:values.includes(null)?null:false;
    }
    const left=row[args[0]];
    if(op==='is')return args[1]==='null'?left===null:left!==null;
    if(left===null)return null;
    const literal=x=>x.startsWith("'")?x.slice(1,-1):Number(x);
    if(op==='in')return args.slice(1).map(literal).includes(left);
    return op==='='?left===literal(args[1]):left>literal(args[1]);
  }
  for(const unit of [null,'requests','units','unlimited','bad'])for(const limit of [null,0,1,4294967295])for(const scope of [null,'sku_lifetime','bad']){
    const expected=(unit===null&&limit===null&&scope===null)||(scope==='sku_lifetime'&&
      ((unit==='unlimited'&&limit===null)||(['requests','units'].includes(unit)&&limit!==null&&limit>0)));
    const result=evaluate(tree,{member_limit_unit:unit,per_member_limit:limit,member_limit_scope:scope});
    assert.equal(result,expected); // Must be FALSE, not UNKNOWN, for each invalid row.
  }
});
test('shipment schema fails closed before work with missing/wrong columns (metadata double)',async()=>{
  const {assertShipmentSchema}=require('../services/shipment-schema');
  await assert.rejects(assertShipmentSchema({query:async()=>[[]]}),{code:'SHIPMENT_SCHEMA_NOT_READY'});
});
