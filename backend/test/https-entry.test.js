const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {spawnSync}=require('node:child_process');
const {createProxy}=require('./https-test-proxy.cjs');
const host='synthetic-test.trycloudflare.com';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
function request(port,url,method='GET',body='',headers={}){
  return new Promise((resolve,reject)=>{const r=http.request({hostname:'127.0.0.1',port,path:url,method,headers:{host,...headers}},res=>{let text='';res.on('data',d=>text+=d);res.on('end',()=>resolve({status:res.statusCode,text}));});r.on('error',reject);r.end(body);});
}
test('HTTPS proxy preserves raw webhook bytes and replaces untrusted forwarded headers',async t=>{
  const backend=http.createServer((req,res)=>{let body='';req.on('data',d=>body+=d);req.on('end',()=>res.end(JSON.stringify({body,headers:req.headers})));});
  const bp=await listen(backend),proxy=http.createServer(createProxy(host,bp)),port=await listen(proxy);
  t.after(()=>{proxy.closeAllConnections();proxy.close();backend.closeAllConnections();backend.close();});
  const raw='{ "events": [] }';
  const r=await request(port,'/api/line/webhook','POST',raw,{'content-type':'application/json','x-line-signature':'synthetic-signature','forwarded':'host=attacker','x-forwarded-host':'attacker','x-forwarded-proto':'http'});
  assert.equal(r.status,200);const data=JSON.parse(r.text);assert.equal(data.body,raw);assert.equal(data.headers['x-line-signature'],'synthetic-signature');assert.equal(data.headers.forwarded,undefined);assert.equal(data.headers.host,host);assert.equal(data.headers['x-forwarded-host'],host);assert.equal(data.headers['x-forwarded-proto'],'https');
  assert.equal((await request(port,'/api/line/callback?code=synthetic&state=synthetic')).status,200);
  for(const url of ['/api/orders/my?category=all','/api/product-category-groups'])assert.equal((await request(port,url)).status,200);
  for(const [method,url] of [['GET','/api/cart/1'],['POST','/api/cart/add'],['POST','/api/orders'],['POST','/api/payments'],['PUT','/api/orders/1/status'],['PUT','/api/cart/update/1'],['PUT','/api/cart/set-items'],['DELETE','/api/cart/1']])assert.equal((await request(port,url,method)).status,200);
  assert.equal((await request(port,'/cart')).status,200);
  for(const [method,url] of [['GET','/api/admin/orders/1'],['PUT','/api/admin/orders/1/status'],['PUT','/api/admin/orders/1/shipment'],['POST','/api/admin/orders/1/dispatch']])assert.equal((await request(port,url,method)).status,200);
  for(const url of ['/api/admin/products','/api/admin/product-categories','/api/admin/product-category-groups','/admin/products'])assert.equal((await request(port,url)).status,200);
  assert.equal((await request(port,'/admin/orders')).status,200);
  for(const url of ['/member/orders','/product','/product/category/local'])assert.equal((await request(port,url)).status,200);
});
test('HTTPS proxy rejects wrong host, secret/source paths and mail/business-write routes',async t=>{
  const proxy=http.createServer(createProxy(host)),port=await listen(proxy);t.after(()=>{proxy.closeAllConnections();proxy.close();});
  assert.equal((await request(port,'/','GET','',{host:'attacker.test'})).status,421);
  for(const url of ['/.env','/backend/.env','/tmp/mysql8/line-https.env','/src/app/app.ts','/x.sql','/x.map','/%2eenv','/uploads/.env','/api/unknown'])assert.equal((await request(port,url)).status,404);
  for(const url of ['/api/register','/api/send-verification-code','/api/admin/orders','/api/admin/products','/api/admin/product-categories','/api/admin/product-category-groups'])assert.equal((await request(port,url,'POST')).status,404);
});
test('disabled mail transport never loads nodemailer and rejects sending',()=>{
  const code="const assert=require('node:assert/strict');const t=require('./middleware/mailer');assert.equal(Object.keys(require.cache).some(x=>x.includes('node_modules')&&x.includes('nodemailer')),false);t.sendMail({},e=>assert.match(e.message,/disabled/));assert.rejects(t.sendMail({}),/disabled/).then(()=>console.log('pass'));";
  const r=spawnSync(process.execPath,['-e',code],{cwd:require('node:path').join(__dirname,'..'),env:{...process.env,MAIL_DISABLED:'true'},encoding:'utf8'});assert.equal(r.status,0);assert.match(r.stdout,/pass/);
});
