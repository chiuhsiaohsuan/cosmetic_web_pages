'use strict';
// This executable acceptance target is deliberately local-only; not production settings.
const P=require('./commerce-policy');
const TARGET=Object.freeze({host:'127.0.0.1',port:33386,database:'cosmetic_e2e_phase4_20261108',user:'cosmetic_phase4_app',uuid:'8264d309-dad9-11f1-8f2b-bcfce7f2591c'});
async function verify(c){
 const [[r]]=await c.query('SELECT @@server_uuid AS uuid,@@port AS port,@@bind_address AS bindAddress,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS role,@@SESSION.foreign_key_checks AS fk,@@SESSION.sql_mode AS mode,VERSION() AS version');
 if(r.uuid!==TARGET.uuid||Number(r.port)!==TARGET.port||r.bindAddress!==TARGET.host||r.db!==TARGET.database||r.account!==TARGET.user+'@127.0.0.1'||r.role!=='NONE'||Number(r.fk)!==1||!String(r.mode).split(',').includes('STRICT_TRANS_TABLES')||r.version!=='8.4.13')P.fail('WRONG_TARGET','本機資料庫身分不符',503);
 const [grants]=await c.query('SHOW GRANTS');let scoped=false;
 for(const row of grants){const value=String(Object.values(row)[0]);if(value==='GRANT USAGE ON *.* TO `cosmetic_phase4_app`@`127.0.0.1`')continue;const m=/^GRANT ([A-Z, ]+) ON `([^`]+)`\.\* TO `cosmetic_phase4_app`@`127\.0\.0\.1`$/.exec(value);if(!m||m[2]!==TARGET.database.replace(/_/g,'\\_')||!m[1].split(', ').every(x=>['SELECT','INSERT','UPDATE','DELETE'].includes(x)))P.fail('UNEXPECTED_GRANTS','帳號權限不符',503);scoped=true;}
 if(!scoped)P.fail('UNEXPECTED_GRANTS','缺少測試 Schema 權限',503);
 return r;
}
module.exports={TARGET,verify};
