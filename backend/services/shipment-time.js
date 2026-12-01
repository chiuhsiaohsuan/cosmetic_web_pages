'use strict';
// Read SQL DATE_FORMAT strings, never driver-created Dates with inferred timezone.
function serialize(row, fields) {
  const result={...row};
  for(const field of fields){
    const value=row[field],basis=row[field+'_basis'];
    if(basis!=null&&basis!=='UTC')throw invalid();
    if(value==null){if(basis==='UTC')throw invalid();continue;}
    if(typeof value!=='string')throw invalid();
    if(basis!=='UTC')continue; // Historical data stays explicitly unverified.
    const m=/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?$/.exec(value);
    if(!m)throw invalid();
    const iso=m[1]+'T'+m[2]+'.'+(m[3]||'').padEnd(3,'0').slice(0,3)+'Z';
    const date=new Date(iso);
    if(!Number.isFinite(date.getTime())||date.toISOString()!==iso)throw invalid();
    result[field]=iso;
  }
  return result;
}
function invalid(){return Object.assign(Error('Shipment timestamp provenance is invalid'),{code:'SHIPMENT_TIME_INVALID',status:503});}
module.exports={serialize};
