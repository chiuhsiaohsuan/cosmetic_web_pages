const express=require('express'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {root}=require('./https-test-config.cjs');
function createProxy(hostname, backendPort=3101, webhookPort=backendPort) {
  if(!/^[a-z0-9-]+\.trycloudflare\.com$/.test(hostname)) throw Error('Exact Quick Tunnel hostname required');
  const app=express();app.disable('x-powered-by');
  app.use((req,res,next)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'"});
    if(req.headers.host!==hostname) return res.sendStatus(421);
    let p;try {p=decodeURIComponent(req.path);}catch{return res.sendStatus(400);}
    if(p.includes('\\')||p.split('/').some(s=>s==='..'||s.startsWith('.'))||/\.(env|sql|map|log|ts|cjs|md|ini)$/i.test(p))return res.sendStatus(404);
    next();
  });
  const read=/^\/api\/(csrf-token|me|user|news|cart|products(?:\/\d+)?|product-category-groups(?:\/[^/]+)?|product-categories(?:\/[^/]+)?|orders(?:\/my|\/\d+(?:\/shipments)?)?|line\/status|line\/callback|admin\/(?:orders(?:\/\d+)?|products|product-categories|product-category-groups))$/;
  const write=/^\/api\/(login|logout|line\/bind|line\/webhook|cart\/add|orders|payments)$/;
  app.use((req,res,next)=>{
    if(!req.path.startsWith('/api/'))return next();
    const cartRead=req.method==='GET'&&/^\/api\/cart\/\d+$/.test(req.path);
    const cartWrite=(req.method==='PUT'&&/^\/api\/cart\/(?:set-items|update\/\d+)$/.test(req.path))||(req.method==='DELETE'&&/^\/api\/cart\/\d+$/.test(req.path));
    const orderWrite=req.method==='PUT'&&/^\/api\/orders\/\d+\/status$/.test(req.path);
    const adminOrderWrite=(req.method==='PUT'&&/^\/api\/admin\/orders\/\d+\/(?:status|shipment)$/.test(req.path))||(req.method==='POST'&&/^\/api\/admin\/orders\/\d+\/dispatch$/.test(req.path));
    const allowed=adminOrderWrite||orderWrite||cartRead||cartWrite||(req.method==='GET'&&read.test(req.path))||(req.method==='POST'&&write.test(req.path))||(req.method==='PUT'&&req.path==='/api/line/notifications')||(req.method==='DELETE'&&req.path==='/api/line/binding');
    if(!allowed)return res.sendStatus(404);
    // Host was already checked against the exact runtime hostname. LINE routes validate it.
    const headers={...req.headers,host:hostname};
    for(const k of Object.keys(headers))if(k.startsWith('x-forwarded-')||['forwarded','connection','upgrade','proxy-authorization'].includes(k))delete headers[k];
    headers['x-forwarded-proto']='https';headers['x-forwarded-host']=hostname;
    const upstream=http.request({hostname:'127.0.0.1',port:req.path==='/api/line/webhook'?webhookPort:backendPort,path:req.originalUrl,method:req.method,headers,timeout:15000},incoming=>{
      res.status(incoming.statusCode);
      for(const [k,v] of Object.entries(incoming.headers))if(!['connection','transfer-encoding','access-control-allow-origin','access-control-allow-credentials'].includes(k)&&v!==undefined)res.setHeader(k,v);
      incoming.pipe(res);
    });
    upstream.on('timeout',()=>upstream.destroy());upstream.on('error',()=>{if(!res.headersSent)res.sendStatus(502);else res.destroy();});
    req.on('aborted',()=>upstream.destroy());req.pipe(upstream); // Never parse/re-serialize signed webhook bodies.
  });
  app.use('/uploads',(req,res,next)=>/\.(png|jpe?g|webp|gif)$/i.test(req.path)?next():res.sendStatus(404),express.static(path.join(root,'tmp/line-https/uploads'),{dotfiles:'deny',index:false,redirect:false}));
  const build=path.join(root,'dist/https-test/browser');
  app.use(express.static(build,{dotfiles:'deny',index:'index.html',redirect:false}));
  app.use((req,res)=>{
    if(req.method==='GET'&&/^\/(?:member(?:\/(?:profile|orders))?|admin\/(?:orders(?:\/\d+)?|products)|login|cart|checkout|payment\/\d+|orders|product(?:\/(?:category\/[^/]+|group\/[^/]+|\d+))?|products(?:\/category\/[^/]+)?)\/?$/.test(req.path))return res.sendFile(path.join(build,'index.html'));
    res.sendStatus(404);
  });
  return app;
}
if(require.main===module){
  const {hostname}=JSON.parse(fs.readFileSync(path.join(root,'tmp/line-https/runtime.json')));
  const front=Number(process.env.LINE_HTTPS_PROXY_PORT||4310),back=Number(process.env.LINE_HTTPS_BACKEND_PORT||3101);
  if(![4310,4320].includes(front)||![3101,3111].includes(back)) throw Error('Unexpected proxy ports');
  createProxy(hostname,back).listen(front,'127.0.0.1',()=>console.log('Isolated compiled frontend proxy on loopback:'+front));
}
module.exports={createProxy};
