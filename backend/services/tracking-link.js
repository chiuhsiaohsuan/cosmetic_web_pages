'use strict';
// Exact, operator-reviewed carrier hosts only. No default trust in an admin-entered URL.
function trustedTrackingLink(value,hosts=process.env.TRUSTED_CARRIER_HOSTS||''){
  if(typeof value!=='string'||!value)return '';
  try{
    const url=new URL(value),allowed=hosts.split(',').map(h=>h.trim().toLowerCase()).filter(Boolean);
    if(url.protocol!=='https:'||url.username||url.password||url.port||!allowed.includes(url.hostname.toLowerCase()))return '';
    return url.href;
  }catch{return '';}
}
module.exports={trustedTrackingLink};
