'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../dist/points-demo/browser');
function createDemoServer(){return http.createServer((req,res)=>{
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'self'; form-action 'none'");res.setHeader('Cache-Control','no-store');res.setHeader('X-Robots-Tag','noindex, nofollow');res.setHeader('X-Content-Type-Options','nosniff');
 const u=new URL(req.url,'http://127.0.0.1');if(req.method!=='GET'&&req.method!=='HEAD'||u.pathname.startsWith('/api/')){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({code:'DEMO_NETWORK_API_BLOCKED'}));return;}
 let requested;try{requested=path.resolve(root,'.'+decodeURIComponent(u.pathname));}catch{res.writeHead(400);res.end();return;}
 if(!requested.startsWith(root+path.sep)){requested=path.join(root,'index.html');}
 if(!fs.existsSync(requested)||fs.statSync(requested).isDirectory())requested=path.join(root,'index.html');
 if(!fs.existsSync(requested)){res.writeHead(503);res.end('Run npm run demo:build first.');return;}
 res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.map':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.ico':'image/x-icon','.webp':'image/webp','.woff2':'font/woff2'})[path.extname(requested)]||'application/octet-stream');fs.createReadStream(requested).pipe(res);
 });}
module.exports={createDemoServer};if(require.main===module){const server=createDemoServer();server.on('error',e=>{console.error(e.code);process.exitCode=1;});server.listen(4201,'127.0.0.1',()=>console.log('原官網隔離展示／模擬資料／非真實交易： http://127.0.0.1:4201/  (Ctrl+C 停止)'));}
