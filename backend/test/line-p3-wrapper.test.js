'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
// The wrapper drives backend/test/line-p3-send-child-mock.cjs, which was never committed; without it the test says why.
const NO_CHILD_MOCK=fs.existsSync(path.join(__dirname,'line-p3-send-child-mock.cjs'))?false:'needs backend/test/line-p3-send-child-mock.cjs (not in git)';
for(const hang of [false,true])test(`PowerShell 5.1 wrapper synthetic pipe, isolation, preflight ordering, ${hang?'timeout uncertain':'accepted'}, replay, transcript redaction`,{skip:NO_CHILD_MOCK},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p3-ps-mock-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let hits=0;const server=http.createServer((req,res)=>{hits++;assert.equal(req.headers.authorization,'Bearer P3_WRAPPER_SYNTHETIC_ONLY');if(!hang){res.writeHead(200);res.end('{}');}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
  const output=await new Promise((resolve,reject)=>{const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.resolve(__dirname,'../../verification/line-p3-send-mock-test.ps1'),'-Endpoint',`http://127.0.0.1:${server.address().port}/push`,'-TranscriptPath',path.join(dir,'transcript.txt')],{windowsHide:true,env:{...process.env,P3_WRAPPER_MOCK_ONCE:path.join(dir,'once.json')},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));});
  const transcript=fs.readFileSync(path.join(dir,'transcript.txt'),'utf8');assert.ok(!JSON.stringify(output).includes('P3_WRAPPER_SYNTHETIC_ONLY'));assert.ok(!transcript.includes('P3_WRAPPER_SYNTHETIC_ONLY'));assert.equal(output.code,0,output.stderr);assert.equal(output.stderr,'');const stats=JSON.parse(output.stdout.trim());assert.equal(stats.tests,6);assert.equal(stats.pass,6);assert.equal(hits,1);
});
