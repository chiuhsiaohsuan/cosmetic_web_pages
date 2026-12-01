'use strict';
// Offline design tests only. No driver, credentials or database connection.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const sql=fs.readFileSync(require('node:path').join(__dirname,'028-shipment-time-basis.proposed.sql'),'utf8').replace(/^--.*$/gm,'');
test('proposal is exactly two qualified table alterations with no data rewrite or settings',()=>{
 const statements=sql.split(';').map(s=>s.trim()).filter(Boolean);assert.equal(statements.length,2);
 assert.match(statements[0],/^ALTER TABLE cosmetic_e2e_phase4_20261108\.orders\b/);
 assert.match(statements[1],/^ALTER TABLE cosmetic_e2e_phase4_20261108\.shipments\b/);
 assert.doesNotMatch(sql,/\b(?:UPDATE|INSERT|DELETE|DROP|TRUNCATE|REPLACE|SET|USE|CREATE)\b/i);
 assert.equal((sql.match(/ADD COLUMN \w+_basis ENUM\('UTC'\) NULL DEFAULT NULL/g)||[]).length,4);
 assert.equal((sql.match(/\) ENFORCED/g)||[]).length,4);
});
test('each timestamp has a separate marker and a NULL-safe non-null timestamp check',()=>{
 for(const name of ['shipped_at','delivered_at','status_updated_at'])assert.ok(sql.includes(`${name}_basis IS NULL OR (${name}_basis='UTC' AND ${name} IS NOT NULL)`));
 // SQL three-valued logic: with a non-null UTC marker, IS NOT NULL is false
 // for a missing timestamp, so CHECK rejects it instead of yielding UNKNOWN.
 const check=(basis,time)=>basis===null||(basis==='UTC'&&time!==null);
 assert.equal(check(null,'historical unverified'),true);assert.equal(check(null,null),true);
 assert.equal(check('UTC',null),false);assert.equal(check('UTC','2026-11-11 00:00:00'),true);
});
