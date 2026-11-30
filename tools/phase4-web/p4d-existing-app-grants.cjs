'use strict';
const OLD=require('../phase4-simple/run.cjs').TARGET;
const Grants=require('../../backend/test/points-innodb-checks.cjs');
const RECIPIENT=' TO `'+OLD.user+'`@`127.0.0.1`';
const USAGE='GRANT USAGE ON *.*'+RECIPIENT;
function texts(rows){
 if(!Array.isArray(rows)||rows.length===0||!rows.every(row=>Object.values(row).length===1&&typeof Object.values(row)[0]==='string'))
  throw Object.assign(Error('P4D_REUSE_GRANTS_UNAVAILABLE'),{code:'P4D_REUSE_GRANTS_UNAVAILABLE'});
 return rows.map(row=>Object.values(row)[0]);
}
function oldOnly(values,partialRevokes){
 const schema=partialRevokes===0?OLD.database.replace(/_/g,'\\_'):OLD.database;
 const prefix=' ON `'+schema+'`.*'+RECIPIENT;
 const scoped=values.filter(t=>t.endsWith(prefix));
 if(values.length!==2||scoped.length!==1||values.filter(t=>t===USAGE).length!==1)return false;
 const privileges=scoped[0].slice(0,-prefix.length);
 if(!privileges.startsWith('GRANT '))return false;
 return JSON.stringify(privileges.slice(6).split(',').map(p=>p.trim()).sort())===JSON.stringify(['DELETE','INSERT','SELECT','UPDATE']);
}
function combinedGrants(rows,partialRevokes,wanted,schema){
 const all=texts(rows),old=all.filter(text=>oldOnly([USAGE,text],partialRevokes));
 if(old.length!==1||all.filter(text=>text===USAGE).length!==1)return false;
 const remainder=all.filter(text=>text!==old[0]);
 return remainder.every(text=>text.endsWith(RECIPIENT))&&Grants.compareGrants(remainder,wanted,schema).length===0;
}
module.exports={texts,oldOnly,combinedGrants};
