'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{expand}=require('../services/service-weekly-slots'),B=require('../services/service-schedule');
const now=new Date('2026-11-12T00:00:00.000Z'),body={resourceId:'1',fromDate:'2026-11-16',toDate:'2026-11-18',weekdays:[1,2,3],opensAt:'09:00',closesAt:'12:00',slotMinutes:90,capacity:1,excludeDates:['2026-11-17']};
test('weekly expansion is explicit Taipei to UTC, excludes holidays and never creates partial tail slots',()=>{
 const slots=expand(body,now);assert.equal(slots.length,4);assert.equal(slots[0].startsAt,'2026-11-16T01:00:00.000Z');assert.equal(slots[1].endsAt,'2026-11-16T04:00:00.000Z');assert.equal(slots[2].startsAt,'2026-11-18T01:00:00.000Z');
 assert.equal(expand({...body,closesAt:'12:15'},now).length,4);
 assert.deepEqual(expand(body,now),slots);
});
test('calendar mistakes, huge batches, empty output, past slots and invalid weekdays fail before SQL',()=>{
 for(const patch of [{fromDate:'2026-02-30'},{toDate:'2027-01-01'},{weekdays:[1,1]},{weekdays:[7]},{weekdays:[]},{excludeDates:['2026-12-01']},{capacity:1.5},{slotMinutes:1},{opensAt:'24:00'},{closesAt:'08:00'},{fromDate:'2026-11-01',toDate:'2026-11-02',excludeDates:[]},{excludeDates:['2026-11-16','2026-11-17','2026-11-18']},{toDate:'2026-11-30',slotMinutes:5}])assert.throws(()=>expand({...body,...patch},now));
});
test('duration and both buffers fit inside the reserved slot; service times exclude the buffers',()=>{
 const slot={starts_at:'2026-11-16T01:00:00.000Z',ends_at:'2026-11-16T02:30:00.000Z'},rule={duration_minutes:60,buffer_before_minutes:15,buffer_after_minutes:15};
 assert.deepEqual(B.treatmentTimes(slot,rule),{startsAt:'2026-11-16T01:15:00.000Z',endsAt:'2026-11-16T02:15:00.000Z'});
 assert.throws(()=>B.treatmentTimes({...slot,ends_at:'2026-11-16T02:00:00.000Z'},rule),{code:'SERVICE_DURATION_DOES_NOT_FIT'});
 for(const patch of [{durationMinutes:0},{durationMinutes:481},{bufferBeforeMinutes:-1},{bufferAfterMinutes:121},{durationMinutes:60.5}])assert.throws(()=>B.ruleMinutes({durationMinutes:60,bufferBeforeMinutes:0,bufferAfterMinutes:0,...patch}));
});
