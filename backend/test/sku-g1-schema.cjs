'use strict';
// G1 review artifact compiler/reader only. No driver, socket, .env or SQL execution.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const sqlPath = path.join(root, 'verification/SKU_G1_R2_SCHEMA.review.sql');
const manifestPath = path.join(root, 'verification/SKU_G1_R2_STATEMENTS.review.json');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const guard = "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='G1 REVIEW ONLY - no execution authorization';";
const ids = ['S02','S04','S05','S06','S07','S10','M01','M02','M03','M05','M06','M07','M08','M09','M10','M11'];
function requireValue(condition, message) { if (!condition) throw Error(message); }
function splitDefinitions(text) {
  const out = []; let depth = 0, quote = '', start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote && text[i-1] !== '\\') quote = ''; continue; }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { out.push(text.slice(start,i).trim()); start=i+1; }
  }
  out.push(text.slice(start).trim()); return out;
}
// Narrow CHECK grammar used by CP00-04. An unknown expression fails closed.
function checkAst(expression) {
  const input = expression.replace(/`([^`]+)`/g,'$1').replace(/\b_[a-z0-9]+(?=')/gi,'');
  const tokens = []; const lexer = /\s+|'(?:''|[^'])*'|>=|<=|<>|!=|[(),+*=<>-]|[0-9]+|[a-z_][a-z0-9_]*/giy;
  let pos=0;
  while(pos<input.length) { lexer.lastIndex=pos; const m=lexer.exec(input); requireValue(m,'Unsupported CHECK syntax'); pos=lexer.lastIndex; if(!/^\s+$/.test(m[0])) tokens.push(m[0]); }
  let cursor=0; const peek=()=>tokens[cursor]?.toLowerCase();
  const take=expected=>{ const t=tokens[cursor++]; requireValue(!expected || t?.toLowerCase()===expected,'CHECK token mismatch'); return t; };
  function primary() {
    const t=take(); requireValue(t!==undefined,'Incomplete CHECK');
    if(t==='(') { const value=expr(0); take(')'); return value; }
    if(t[0]==="'") return ['string',t.slice(1,-1).replace(/''/g,"'")];
    if(/^\d+$/.test(t)) return ['number',BigInt(t).toString()];
    if(t.toLowerCase()==='not') return ['not',expr(3)];
    requireValue(/^[a-z_][a-z0-9_]*$/i.test(t),'Unsupported CHECK atom');
    if(peek()==='(') { take('('); const args=[]; if(peek()!==')') { do { args.push(expr(0)); if(peek()!==',')break; take(','); }while(true); } take(')'); return ['call',t.toLowerCase(),args]; }
    return ['id',t.toLowerCase()];
  }
  function expr(min) {
    let left=primary();
    while(true) {
      const op=peek(), prec=({or:1,and:2,is:3,in:3,'=':3,'<>':3,'!=':3,'>':3,'<':3,'>=':3,'<=':3,'+':4,'-':4,'*':5})[op];
      if(prec===undefined||prec<min)break;
      take();
      if(op==='is') { const not=peek()==='not'; if(not)take(); take('null'); left=['is',left,not?'not null':'null']; }
      else if(op==='in') { take('('); const list=[]; do { list.push(expr(0)); if(peek()!==',')break; take(','); }while(true); take(')'); left=['in',left,list]; }
      else left=[op==='!='?'<>':op,left,expr(prec+1)];
    }
    return left;
  }
  const ast=expr(0); requireValue(cursor===tokens.length,'Remaining CHECK tokens'); return ast;
}
const normType=t=>t.toLowerCase().replace(/^boolean$/,'tinyint(1)').replace(/^(int|bigint)\(\d+\)/,'$1').replace(/\s+/g,' ');
const names=s=>s.split(',').map(v=>v.trim().replace(/`/g,''));
function addDefinitions(model, table, definitions) {
  for (let def of splitDefinitions(definitions)) {
    def=def.replace(/^ADD\s+(COLUMN\s+)?/i,'');
    let m;
    if((m=/^(?:CONSTRAINT\s+(\w+)\s+)?CHECK\s*\(([\s\S]*)\)$/i.exec(def))) {
      requireValue(m[1],'Named CHECK required'); model[table].checks[m[1]]=checkAst(m[2]);
    } else if((m=/^CONSTRAINT\s+(\w+)\s+FOREIGN KEY\s*\(([^)]+)\)\s+REFERENCES\s+(\w+)\s*\(([^)]+)\)([\s\S]*)$/i.exec(def))) {
      const rule=kind=>new RegExp('ON '+kind+' (RESTRICT|NO ACTION|CASCADE|SET NULL)','i').exec(m[5])?.[1].toUpperCase()||'RESTRICT';
      model[table].fks[m[1]]={columns:names(m[2]),parent:m[3],parentColumns:names(m[4]),delete:rule('DELETE'),update:rule('UPDATE')};
    } else if((m=/^(PRIMARY KEY|UNIQUE KEY|KEY|INDEX)\s*(\w+)?\s*\(([^)]+)\)$/i.exec(def))) {
      model[table].indexes[m[1].toUpperCase()==='PRIMARY KEY'?'PRIMARY':m[2]]={unique:/PRIMARY|UNIQUE/i.test(m[1]),columns:names(m[3])};
    } else {
      m=/^`?(\w+)`?\s+([a-z]+(?:\([^)]*\))?(?:\s+UNSIGNED)?)([\s\S]*)$/i.exec(def);
      requireValue(m,'Unsupported G1 column definition: '+def);
      const tail=m[3], defaultMatch=/\bDEFAULT\s+('(?:''|[^'])*'|CURRENT_TIMESTAMP(?:\(\d*\))?|NULL|TRUE|FALSE|-?\d+(?:\.\d+)?)/i.exec(tail);
      let defaultValue=defaultMatch?defaultMatch[1]:null;
      if(defaultValue!==null)defaultValue=defaultValue.toUpperCase()==='NULL'?null:defaultValue.toUpperCase()==='TRUE'?'1':defaultValue.toUpperCase()==='FALSE'?'0':defaultValue.replace(/^'|'$/g,'').replace(/CURRENT_TIMESTAMP\(\)/i,'CURRENT_TIMESTAMP');
      const col={type:normType(m[2]),nullable:!(/NOT NULL|PRIMARY KEY/i.test(tail)),autoIncrement:/AUTO_INCREMENT/i.test(tail),defaultValue,onUpdate:/ON UPDATE CURRENT_TIMESTAMP/i.test(tail)};
      const collation=/COLLATE\s+(\w+)/i.exec(tail); if(collation)col.collation=collation[1];
      model[table].columns[m[1]]=col;
      if(/PRIMARY KEY/i.test(tail))model[table].indexes.PRIMARY={unique:true,columns:[m[1]]};
    }
  }
}
function evolve(model, sql) {
  let m=/^CREATE TABLE (\w+)\s*\(([\s\S]*)\)\s*ENGINE=InnoDB[\s\S]*;$/i.exec(sql);
  if(m) { requireValue(!model[m[1]],'Duplicate table'); model[m[1]]={engine:'InnoDB',collation:/COLLATE=(\w+)/i.exec(sql)?.[1]||null,columns:{},indexes:{},fks:{},checks:{}}; addDefinitions(model,m[1],m[2]); return; }
  m=/^ALTER TABLE (\w+)\s+([\s\S]*);$/i.exec(sql); requireValue(m&&model[m[1]],'Unsupported G1 statement'); addDefinitions(model,m[1],m[2]);
}
function compileDraft() {
  const sources={}, statements=[], counter={}; let previous=null; const model={};
  function append(cp,sql,source,provenance) {
    const id=cp+'-'+String(counter[cp]=(counter[cp]||0)+1).padStart(2,'0');
    evolve(model,sql);
    statements.push({id,checkpoint:cp,source,provenance,sql,sha256:sha(sql),dependsOn:previous?[previous]:[],expectedFingerprint:JSON.parse(JSON.stringify(model)),expectedFingerprintSha256:sha(JSON.stringify(model)),stopOn:'ANY_UNEXPECTED_SQLSTATE_OR_FINGERPRINT_DIFFERENCE_NO_RETRY'}); previous=id;
  }
  const options=' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;';
  append('CP00',`CREATE TABLE users (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL, email VARCHAR(254) NOT NULL, role VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'active', is_deleted TINYINT NOT NULL DEFAULT 0, auth_version INT NOT NULL DEFAULT 1)`+options,'R1 + verifyToken.js','R1:id only; TEST_ONLY:all other users columns/collation; no member migration implied');
  append('CP00',`CREATE TABLE products (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL, price INT NOT NULL, image VARCHAR(255) NOT NULL, category VARCHAR(50) NOT NULL, isHot TINYINT(1) NOT NULL DEFAULT 0, stock INT NOT NULL DEFAULT 0, created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP, specification TEXT NULL, storage TEXT NULL, \`usage\` TEXT NULL, notice TEXT NULL, status VARCHAR(20) NOT NULL DEFAULT 'active')`+options,'R1 user metadata','R1:listed columns; TEST_ONLY:collation and constraint naming');
  append('CP00',`CREATE TABLE orders (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id INT NULL, KEY idx_g1_orders_user(user_id), CONSTRAINT fk_g1_orders_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE NO ACTION ON UPDATE NO ACTION)`+options,'R1 + G1 FK parent need','TEST_ONLY:orders id/user_id definitions; schema-only parent, no order/payment operations');
  append('CP00',`CREATE TABLE order_items (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, order_id INT NOT NULL, product_id INT NOT NULL, quantity INT NOT NULL, price INT NOT NULL, KEY idx_g1_items_order(order_id), KEY idx_g1_items_product(product_id), CONSTRAINT fk_g1_items_order FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE NO ACTION ON UPDATE NO ACTION, CONSTRAINT fk_g1_items_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE NO ACTION ON UPDATE NO ACTION)`+options,'R1 user metadata','R1:five columns and FK actions; TEST_ONLY:names/collation');
  append('CP00',`CREATE TABLE cart_item (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, product_id INT NOT NULL, quantity INT NOT NULL, KEY idx_g1_cart_user(user_id), KEY idx_g1_cart_product(product_id), CONSTRAINT fk_g1_cart_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE NO ACTION ON UPDATE NO ACTION, CONSTRAINT fk_g1_cart_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE NO ACTION ON UPDATE NO ACTION)`+options,'R1 + sku-cart contract','TEST_ONLY:column types/nullability; R1:PK/index columns/FK actions; no cart UNIQUE');
  function source(name) {const rel='backend/migrations/'+name; const bytes=fs.readFileSync(path.join(root,rel)); sources[rel]=sha(bytes); return bytes.toString('utf8').replace(/\r\n/g,'\n');}
  function extract(name,pattern,cp,provenance,transform=x=>x) {const s=source(name), matches=[...s.matchAll(pattern)]; requireValue(matches.length>0,'Missing reviewed source '+name); for(const match of matches)append(cp,transform(match[0]),name,provenance);}
  extract('001_shipments.sql',/CREATE TABLE IF NOT EXISTS order_requests\s*\([\s\S]*?ENGINE=InnoDB[^;]*;/g,'CP01','TEST_ONLY:necessary order_requests only; no shipment/payment/001 procedure',s=>s.replace('IF NOT EXISTS ',''));
  extract('002_product_categories.sql',/CREATE TABLE IF NOT EXISTS product_categories\s*\([\s\S]*?ENGINE=InnoDB[^;]*;/g,'CP02','TEST_ONLY:category BIGINT UNSIGNED/collation; formal CATEGORY UNKNOWN; no backfill',s=>s.replace('IF NOT EXISTS ',''));
  append('CP02','ALTER TABLE products ADD COLUMN category_id BIGINT UNSIGNED NULL, ADD INDEX idx_products_category(category_id), ADD CONSTRAINT fk_products_category FOREIGN KEY(category_id) REFERENCES product_categories(id);','002 structural slice','TEST_ONLY category endpoint; no procedure/INSERT/UPDATE');
  extract('014_product_category_groups.proposed.sql',/CREATE TABLE product_category_groups[\s\S]*?ENGINE=InnoDB[^;]*;|ALTER TABLE product_categories[\s\S]*?;/g,'CP02','TEST_ONLY taxonomy candidate; exact product_category_groups name');
  for(const name of ['015_product_catalog_channels.proposed.sql','016_product_content_layout.proposed.sql','019_product_member_price.proposed.sql','020_product_variants.proposed.sql'])extract(name,/ALTER TABLE products[\s\S]*?;/g,'CP03','Candidate additive structure; original proposed untouched');
  extract('021_sku_foundation.proposed.sql',/(?:CREATE TABLE|ALTER TABLE) [a-z_]+[\s\S]*?;/g,'CP04','TEST_ONLY:category/group type and Family/asset AUTO_INCREMENT seed; three parent INT from R1',sql=>sql.replace(/\{\{(?:USER_ID_TYPE|PRODUCT_ID_TYPE|ORDER_ITEM_ID_TYPE)\}\}/g,'INT').replace(/\{\{CATEGORY_ID_TYPE\}\}/g,'BIGINT UNSIGNED').replace(/(CREATE TABLE (?:product_families|product_media_assets)[\s\S]*?)( ENGINE=InnoDB)/,'$1$2 AUTO_INCREMENT=9007199254740993'));
  // AUTO_INCREMENT belongs after the table options, not within the definition.
  const family=statements.find(s=>/^CREATE TABLE product_families/.test(s.sql));
  if(family) {family.sql=family.sql.replace(' AUTO_INCREMENT=9007199254740993 ENGINE=InnoDB',' ENGINE=InnoDB AUTO_INCREMENT=9007199254740993'); family.sha256=sha(family.sql);}
  const text='-- G1 CP00-CP04 TEST_ONLY REVIEW. Never source this file. Original migrations unchanged.\n'+guard+'\n\n'+statements.map(s=>'-- @statement '+s.id+' BEGIN\n'+s.sql+'\n-- @statement '+s.id+' END').join('\n\n')+'\n';
  const rolePlan={
    status:'REVIEW_ONLY_NOT_PROVISIONED_NO_GRANT_EXECUTOR',
    userPattern:'g1_<role>_<run8>@127.0.0.1',
    schema:{schemaPrivileges:['CREATE','ALTER','INDEX','REFERENCES','SELECT'],no:['DROP','GRANT OPTION','TRIGGER','ROUTINE','CROSS_SCHEMA']},
    fixture:{select:tablesForRoles(),insert:['users','products','cart_item','business_divisions','product_category_groups','product_categories','product_media_assets','product_families'],update:['products','product_media_assets','product_families'],no:['DELETE','DDL','GRANT OPTION','POINTS','ORDER_OR_PAYMENT_WRITES']},
    catalog:{select:tablesForRoles(),insert:['products','product_families','product_media_assets','catalog_admin_audit','sku_inventory_movements','order_requests'],update:{products:['name','image','product_code','variant_label','options_json','spec_key','price','member_price','status','variant_asset_id','sort_order','sku_version','sku_updated_at','stock','stock_version'],product_families:['name','description','main_asset_id','version','updated_by','updated_at'],product_media_assets:['status','attached_at','version'],order_requests:['result_json']},no:['DELETE','DDL','GRANT OPTION','ORDER_OR_PAYMENT_WRITES']},
    observer:{select:['performance_schema.data_lock_waits','performance_schema.threads'],purpose:'filtered waiting/blocking connection IDs in this new instance only',no:['PROCESS','DML','DDL','OTHER_INSTANCES']}
  };
  return {text, manifest:{status:'REVIEW_ONLY_NOT_AUTHORIZED',scope:'G1_ONLY_CP00_CP04',caseIds:ids,formalCategoryIdType:'UNKNOWN_BLOCKED',testOnlyApprovalRequired:true,unresolvedFormalDdl:['users non-id fields','orders complete DDL','cart_item complete DDL','legacy collation/trigger definitions','legacy images/payments not used by G1'],blockedCases:{M11:'No complete family-media image-order writer; cannot substitute SKU reorder'},rolePlan,sources,sqlFile:path.relative(root,sqlPath).replace(/\\/g,'/'),sqlFileSha256:sha(text),statements}};
}
function tablesForRoles(){return ['users','products','orders','order_items','cart_item','order_requests','product_categories','product_category_groups','business_divisions','product_media_assets','product_families','product_family_media','catalog_admin_audit','sku_inventory_movements'];}
function writeDraft() {const p=compileDraft(); fs.writeFileSync(sqlPath,p.text);fs.writeFileSync(manifestPath,JSON.stringify(p.manifest,null,2)+'\n');return p.manifest;}
function loadPack() {
  const p=compileDraft(), stored=JSON.parse(fs.readFileSync(manifestPath,'utf8')), sql=fs.readFileSync(sqlPath,'utf8');
  requireValue(sql===p.text&&JSON.stringify(stored)===JSON.stringify(p.manifest),'G1 artifact/source hash mismatch; review before regenerate');
  requireValue(sql.includes(guard),'Missing G1 stop guard'); return stored;
}
async function assertFingerprint(c, expected) {
  const [columns]=await c.query('SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,EXTRA,COLUMN_DEFAULT,COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()');
  const [tables]=await c.query('SELECT TABLE_NAME,ENGINE,TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE=\'BASE TABLE\'');
  requireValue(tables.length===Object.keys(expected).length,'Unexpected/missing G1 table');
  const [keys]=await c.query('SELECT TABLE_NAME,INDEX_NAME,COLUMN_NAME,SEQ_IN_INDEX,NON_UNIQUE,SUB_PART,IS_VISIBLE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()');
  const [fks]=await c.query('SELECT k.TABLE_NAME,k.CONSTRAINT_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,k.ORDINAL_POSITION,r.DELETE_RULE,r.UPDATE_RULE FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME WHERE k.CONSTRAINT_SCHEMA=DATABASE() ORDER BY k.ORDINAL_POSITION');
  const [checks]=await c.query("SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,c.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS c ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.CONSTRAINT_SCHEMA=DATABASE() AND t.CONSTRAINT_TYPE='CHECK'");
  for(const [table, shape] of Object.entries(expected)) {
    requireValue(new Set(fks.filter(r=>r.TABLE_NAME===table).map(r=>r.CONSTRAINT_NAME)).size===Object.keys(shape.fks).length,'G1 unexpected FK '+table);
    requireValue(checks.filter(r=>r.TABLE_NAME===table).length===Object.keys(shape.checks).length,'G1 unexpected CHECK '+table);
    requireValue(tables.some(t=>t.TABLE_NAME===table&&t.ENGINE==='InnoDB'&&(!shape.collation||t.TABLE_COLLATION===shape.collation)),'G1 engine/collation mismatch '+table);
    requireValue(columns.filter(c=>c.TABLE_NAME===table).length===Object.keys(shape.columns).length,'G1 column count '+table);
    const normDefault=value=>value==null?null:String(value).replace(/current_timestamp\(\)/i,'CURRENT_TIMESTAMP').replace(/^current_timestamp$/i,'CURRENT_TIMESTAMP');
    for(const [name,want] of Object.entries(shape.columns)) {const col=columns.find(c=>c.TABLE_NAME===table&&c.COLUMN_NAME===name);requireValue(col&&normType(col.COLUMN_TYPE)===want.type&&(col.IS_NULLABLE==='YES')===want.nullable&&/auto_increment/i.test(col.EXTRA)===want.autoIncrement&&/on update CURRENT_TIMESTAMP/i.test(col.EXTRA)===want.onUpdate&&normDefault(col.COLUMN_DEFAULT)===normDefault(want.defaultValue)&&(!want.collation||col.COLLATION_NAME===want.collation),'G1 column mismatch '+table+'.'+name);}
    for(const [name,want] of Object.entries(shape.indexes)) {const rows=keys.filter(k=>k.TABLE_NAME===table&&k.INDEX_NAME===name).sort((a,b)=>a.SEQ_IN_INDEX-b.SEQ_IN_INDEX);requireValue(JSON.stringify(rows.map(r=>r.COLUMN_NAME))===JSON.stringify(want.columns)&&rows.every(r=>Number(r.NON_UNIQUE)===(want.unique?0:1)&&r.SUB_PART==null&&r.IS_VISIBLE==='YES'),'G1 index mismatch '+name);}
    for(const [name,want] of Object.entries(shape.fks)) {const rows=fks.filter(f=>f.TABLE_NAME===table&&f.CONSTRAINT_NAME===name);const rule=s=>s==='NO ACTION'?'RESTRICT':s;requireValue(JSON.stringify(rows.map(r=>r.COLUMN_NAME))===JSON.stringify(want.columns)&&JSON.stringify(rows.map(r=>r.REFERENCED_COLUMN_NAME))===JSON.stringify(want.parentColumns)&&rows.every(r=>r.REFERENCED_TABLE_NAME===want.parent&&rule(r.DELETE_RULE)===rule(want.delete)&&rule(r.UPDATE_RULE)===rule(want.update)),'G1 FK mismatch '+name);}
    for(const [name,want] of Object.entries(shape.checks)) {const row=checks.find(r=>r.TABLE_NAME===table&&r.CONSTRAINT_NAME===name); requireValue(row&&row.ENFORCED==='YES'&&JSON.stringify(checkAst(row.CHECK_CLAUSE))===JSON.stringify(want),'G1 CHECK mismatch '+name);}
  }
  return {actualMetadataSha256:sha(JSON.stringify({columns,tables,keys,fks,checks})),expectedFingerprintSha256:sha(JSON.stringify(expected)),checkClauses:checks};
}
module.exports={ids,sha,guard,checkAst,splitDefinitions,compileDraft,writeDraft,loadPack,assertFingerprint,sqlPath,manifestPath,root};
if(require.main===module) {requireValue(process.argv[2]==='--write-review-artifacts','Only explicit offline artifact generation is supported'); const p=writeDraft(); console.log(JSON.stringify({status:p.status,statements:p.statements.length,scope:p.scope}));}
