'use strict';
const P=require('./commerce-policy'),V=require('./sku-validation');
function date(value){if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))P.fail('WEEKLY_DATE_INVALID','請填寫完整日期');const d=new Date(value+'T00:00:00.000Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)P.fail('WEEKLY_DATE_INVALID','日期不存在');return d.getTime();}
function minutes(value){if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))P.fail('WEEKLY_TIME_INVALID','請填寫有效的每日時間');return Number(value.slice(0,2))*60+Number(value.slice(3));}
function expand(body,now=new Date()){
 const resourceId=V.id(body.resourceId),from=date(body.fromDate),to=date(body.toDate),open=minutes(body.opensAt),close=minutes(body.closesAt),step=body.slotMinutes;
 if(to<from||to-from>41*86400000)P.fail('WEEKLY_RANGE_INVALID','日期範圍最多 42 天');
 if(!Array.isArray(body.weekdays)||!body.weekdays.length||new Set(body.weekdays).size!==body.weekdays.length||!body.weekdays.every(d=>Number.isInteger(d)&&d>=0&&d<=6))P.fail('WEEKLY_DAYS_INVALID','請選擇不重複的星期');
 if(!Number.isInteger(step)||step<5||step>480||close<=open||step>close-open)P.fail('WEEKLY_TIME_INVALID','每日結束須晚於開始，時段長度須為 5–480 分鐘且可容納於營業時間');
 if(!Number.isInteger(body.capacity)||body.capacity<1||body.capacity>20)P.fail('SLOT_CAPACITY_INVALID','容量須為 1 至 20 的整數');
 const holidays=body.excludeDates??[];if(!Array.isArray(holidays)||holidays.length>42)P.fail('WEEKLY_DATE_INVALID','排除日期最多 42 筆');
 for(const day of holidays){const t=date(day);if(t<from||t>to)P.fail('WEEKLY_DATE_INVALID','排除日期須在指定日期範圍內');}
 const excluded=new Set(holidays),slots=[];
 for(let day=from;day<=to;day+=86400000){const d=new Date(day);if(excluded.has(d.toISOString().slice(0,10))||!body.weekdays.includes(d.getUTCDay()))continue;
  for(let minute=open;minute+step<=close;minute+=step){const start=day+(minute-480)*60000;if(start<=now.getTime())P.fail('SLOT_TIME_INVALID','批次不可包含已開始的時段，請調整起始日期');slots.push({resourceId,startsAt:new Date(start).toISOString(),endsAt:new Date(start+step*60000).toISOString(),capacity:body.capacity});if(slots.length>60)P.fail('WEEKLY_SLOT_LIMIT','單次最多建立 60 個時段，請縮短日期範圍');}
 }
 if(!slots.length)P.fail('WEEKLY_EMPTY','指定範圍沒有可建立時段');return slots;
}
module.exports={expand};
