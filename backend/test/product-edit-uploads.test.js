'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const express=require('express');
test('unknown upload commit preserves files for review; known failure cleans only staged files',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'product-edit-upload-'));process.env.UPLOAD_ROOT=root;const uploads=require('../services/uploads');await fs.mkdir(path.join(root,'products'));const staged='products/staged.png',shared='products/shared.png';await fs.writeFile(path.join(root,staged),'synthetic');await fs.writeFile(path.join(root,shared),'shared');
 const app=express();app.use((req,res,next)=>{req.newImages=[staged];next();});app.post('/unknown',uploads.operation(async()=>{throw Object.assign(Error('lost acknowledgement'),{code:'COMMIT_UNKNOWN'});}));app.post('/invalid',uploads.operation(async()=>{throw Object.assign(Error('invalid'),{status:400});}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const url='http://127.0.0.1:'+server.address().port;let response=await fetch(url+'/unknown',{method:'POST'});assert.equal(response.status,503);assert.equal((await response.json()).code,'COMMIT_UNKNOWN');assert.equal(await fs.readFile(path.join(root,staged),'utf8'),'synthetic');
 response=await fetch(url+'/invalid',{method:'POST'});assert.equal(response.status,400);await assert.rejects(fs.stat(path.join(root,staged)),{code:'ENOENT'});assert.equal(await fs.readFile(path.join(root,shared),'utf8'),'shared');
});
