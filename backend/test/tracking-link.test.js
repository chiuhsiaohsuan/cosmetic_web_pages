'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {trustedTrackingLink}=require('../services/tracking-link');
test('customer tracking URL requires an exact trusted HTTPS carrier host',()=>{
  assert.equal(trustedTrackingLink('https://track.example.test/lookup?id=SYN','track.example.test'),'https://track.example.test/lookup?id=SYN');
  for(const value of ['https://track.example.test/','https://track.example.test.evil.test/','http://track.example.test/','https://u:p@track.example.test/','https://track.example.test:444/','javascript:alert(1)'])assert.equal(trustedTrackingLink(value,value==='https://track.example.test/'?'':'track.example.test'),'');
});
