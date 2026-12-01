const fs=require('node:fs'),path=require('node:path');
const {readExplicit}=require('./line-preflight.cjs');
const root=path.resolve(__dirname,'../..');
const file=path.join(root,'tmp/mysql8/line-https.env');
function load() {
  const e=readExplicit(file);
  if(e.TEST_DB_HOST!=='127.0.0.1'||e.TEST_DB_PORT!=='33306'||!/^cosmetic_(copy|test)_[a-z0-9_]+$/.test(e.TEST_DB_NAME||'')||!e.TEST_DB_PASSWORD||!e.JWT_SECRET) throw Error('Incomplete isolated local test settings');
  if(!['false','true'].includes(e.LINE_BINDING_ENABLED)||e.LINE_SENDER_MODE!=='mock') throw Error('Explicit binding flag and mock sender required');
  if(e.LINE_BINDING_ENABLED==='true'){
    const {inspect}=require('./line-preflight.cjs');
    const runtime=JSON.parse(fs.readFileSync(path.join(root,'tmp/line-https/runtime.json')));
    if(e.TEST_DB_NAME!=='cosmetic_test_line_recovery_20261030'||!inspect(e).configuration_complete||e.LINE_SITE_URL!==runtime.site) throw Error('Live binding restricted to approved synthetic DB and current HTTPS origin');
  }
  return e;
}
async function verify(e) {
  const c=await require('mysql2/promise').createConnection({host:e.TEST_DB_HOST,port:Number(e.TEST_DB_PORT),user:e.TEST_DB_USER,password:e.TEST_DB_PASSWORD,database:e.TEST_DB_NAME,connectTimeout:5000});
  try {
    const [[server]]=await c.query('SELECT DATABASE() AS db, @@port AS port, @@bind_address AS bind_address');
    if(server.db!==e.TEST_DB_NAME||server.port!==33306||server.bind_address!=='127.0.0.1') throw Error('MySQL target or listener mismatch');
    for(const table of ['shipments','order_requests','product_categories','line_bindings','notification_outbox','notification_attempts']) await c.query('SELECT 1 FROM `'+table+'` LIMIT 1');
    await c.query('SELECT payment_method,customer_received_at FROM orders LIMIT 1');
    await c.query('SELECT category_id FROM products LIMIT 1');
    await c.query('SELECT friendship_confirmed_at FROM line_bindings LIMIT 1');
    const [[u]]=await c.query("SELECT COUNT(*) AS count FROM users WHERE email NOT LIKE '%@example.test'");
    if(u.count) throw Error('Only previously verified synthetic users may be exposed');
    const [[counts]]=await c.query('SELECT (SELECT COUNT(*) FROM users) AS users,(SELECT COUNT(*) FROM products) AS products,(SELECT COUNT(*) FROM orders) AS orders');
    console.log(JSON.stringify({verified_local_database:server.db,port:server.port,bind:server.bind_address,...counts}));
  } finally {await c.end();}
}
module.exports={root,file,load,verify};
