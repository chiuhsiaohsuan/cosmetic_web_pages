'use strict';
// Explicit composition only. No default pool, environment credentials, legacy
// routes, notifications, workers, migrations or production server imports.
const TARGET = Object.freeze({host:'127.0.0.1',port:33386,database:'cosmetic_e2e_p4_transaction_20261119',
  user:'cosmetic_p4_tx_app',uuid:'8264d309-dad9-11f1-8f2b-bcfce7f2591c'});
async function verify(c) {
  const [[i]] = await c.query('SELECT DATABASE() AS db,CURRENT_USER() AS account,@@server_uuid AS uuid,@@port AS port,@@foreign_key_checks AS fk');
  if (i.db !== TARGET.database || i.account !== TARGET.user+'@127.0.0.1' || i.uuid !== TARGET.uuid || Number(i.port)!==TARGET.port || Number(i.fk)!==1)
    throw Object.assign(Error('POINTS_ISOLATED_TARGET_MISMATCH'),{code:'POINTS_ISOLATED_TARGET_MISMATCH',status:503});
  return {verified:true,kind:'isolated',reservationPayment038:true};
}
async function create({ pool, target, secret, shipping, clock, approved = false, fulfillment = false, bankTransferInstructions = null, environment = process.env.NODE_ENV } = {}) {
  if (!approved || environment !== 'test' || !Buffer.isBuffer(secret) || secret.length !== 32 ||
      !target || Object.keys(TARGET).some(k=>target[k]!==TARGET[k])) throw Error('Explicit isolated checkout configuration required');
  const checked = { async getConnection() {
    const c = await pool.getConnection(); try { await verify(c); return c; } catch(e) {c.destroy();throw e;}
  }};
  const initial = await checked.getConnection(); initial.release();
  const database = { query(sql,args,cb) { checked.getConnection().then(async c => {
    try { const [rows] = await c.query(sql,args); cb(null,rows); } catch(e) {cb(e);} finally {c.release();}
  },cb); }};
  const verifyToken = require('../middleware/verifyToken').createVerifyToken({database,enabled:()=>true,secret:()=>secret});
  const verifyAdmin = require('../middleware/verifyAdmin'), csrf = require('../middleware/csrf');
  const application = require('./points-mall-checkout').create({pool:checked,verifyTarget:verify,shipping,clock,fulfillment});
  const express = require('express'), app = express();
  app.disable('x-powered-by'); app.use(express.json({limit:'64kb'})); app.use(require('cookie-parser')());
  app.use('/api',csrf);
  // Reuse the signed Cookie verifier; clients cannot supply actor/role/auth_version.
  app.get('/api/me',verifyToken,(req,res)=>res.json({user:req.user}));
  app.post('/api/logout',csrf,(_req,res)=>{res.clearCookie('token');res.json({ok:true});});
  app.use('/api',require('../routes/points-mall-checkout').createRouter({application,verifyToken,verifyAdmin,csrf,enabled:true,fulfillment,bankTransferInstructions}));
  // Unknown/old routes never reach another writer in this isolated composition.
  app.use('/api',(_req,res)=>res.status(404).json({code:'POINTS_ISOLATED_ROUTE_NOT_FOUND'}));
  return {app,application,verifyToken};
}
module.exports = {TARGET,verify,create};
