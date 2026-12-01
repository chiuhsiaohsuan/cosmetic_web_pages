'use strict';
const crypto=require('node:crypto');
function validToken(value){return typeof value==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(value);}
function storedToken(token){return 'u1:'+crypto.createHash('sha256').update(token).digest('hex');}
function validPassword(value){return typeof value==='string'&&Array.from(value).length>=8&&Buffer.byteLength(value,'utf8')<=72;}
const acceptedMessage='重設密碼申請已受理。若此信箱符合資格，請留意重設通知及垃圾信件匣。';
module.exports={validToken,storedToken,validPassword,acceptedMessage};
