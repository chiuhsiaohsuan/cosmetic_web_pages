'use strict';
module.exports=async function hiddenPassword(label){
 if(!process.stdin.isTTY||!process.stdout.isTTY)throw Object.assign(Error('Local interactive terminal required'),{code:'LOCAL_TTY_REQUIRED'});
 const {Writable}=require('node:stream'),rl=require('node:readline').createInterface({input:process.stdin,output:new Writable({write(_chunk,_encoding,done){done();}}),terminal:true,historySize:0});
 process.stdout.write(label);return new Promise((resolve,reject)=>{let answered=false;const cancel=()=>reject(Object.assign(Error('Input cancelled'),{code:'INPUT_CANCELLED'}));rl.once('line',text=>{answered=true;rl.close();process.stdout.write('\n');if(!text)return cancel();if(/[\u0000-\u001f\u007f-\u009f]/.test(text))return reject(Object.assign(Error('Password contains control characters'),{code:'INVALID_PASSWORD_INPUT'}));resolve(text);});rl.once('SIGINT',()=>{rl.close();cancel();});rl.once('close',()=>{if(!answered)cancel();});});
};
