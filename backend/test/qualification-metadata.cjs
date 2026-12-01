'use strict';
// Shared offline SQL-double metadata for explicitly preconfigured qualifications.
module.exports=sql=>{
 if(!sql.includes("TABLE_NAME='service_resource_qualifications'"))return undefined;
 if(sql.includes('FROM information_schema.COLUMNS'))return [['resource_id','product_id','is_active','version'].map(COLUMN_NAME=>({COLUMN_NAME}))];
 if(sql.includes('FROM information_schema.TABLE_CONSTRAINTS'))return [[{ENFORCED:'YES'}]];
 if(sql.includes('FROM information_schema.STATISTICS'))return [[{COLUMN_NAME:'resource_id',SEQ_IN_INDEX:1,NON_UNIQUE:0},{COLUMN_NAME:'product_id',SEQ_IN_INDEX:2,NON_UNIQUE:0}]];
 if(sql.includes('FROM information_schema.KEY_COLUMN_USAGE'))return [[{COLUMN_NAME:'resource_id',REFERENCED_TABLE_NAME:'service_schedule_resources',REFERENCED_COLUMN_NAME:'id'},{COLUMN_NAME:'product_id',REFERENCED_TABLE_NAME:'products',REFERENCED_COLUMN_NAME:'id'}]];
 return undefined;
};
