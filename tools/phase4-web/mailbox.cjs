'use strict';
// In-memory sink only. No SMTP library, network, filesystem, or verification bypass.
function createMailbox(tag){
 if(!/^WEB-[a-f0-9]{16}$/.test(tag))throw Error('Invalid local mail tag');
 const messages=[];
 return Object.freeze({
  async sendMail(options){
   const to=String(options.to||'').toLowerCase(),prefix=tag.toLowerCase()+'-';
   if(!to.startsWith(prefix)||!to.endsWith('@example.invalid')||!/^[a-z0-9-]+@example\.invalid$/.test(to))throw Error('Only this run synthetic recipients are accepted');
   const code=String(options.html||'').match(/<h1>(\d{6})<\/h1>/)?.[1]||String(options.text||'').match(/驗證碼為 (\d{8})/)?.[1];
   const resetUrl=String(options.text||'').match(/http:\/\/127\.0\.0\.1:4200\/reset-password\?token=[a-f0-9]{64}/)?.[0];
   const changed=options.subject==='會員 Email 已變更通知';
   if(!code&&!resetUrl&&!changed)throw Error('Expected a local verification code or local reset link');
   if(messages.length>=100)throw Error('Local mailbox capacity reached');
   messages.push({to,...(code?{code}:{}),...(resetUrl?{resetUrl}:{}),...(changed?{notice:'email_changed'}:{})});return {accepted:[to],localOnly:true};
  },
  read(){return messages.map(x=>({...x}));},
 });
}
module.exports={createMailbox};
