'use strict';
async function assertShipmentSchema(c) {
  const [rows] = await c.query("SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,CHARACTER_SET_NAME,COLLATION_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('orders','shipments')");
  for (const [table, name, type] of [['orders','shipped_at','datetime(3)'], ['shipments','source','varchar(32)'], ['shipments','status_updated_at','datetime(3)']]) {
    const column = rows.find(r => r.TABLE_NAME === table && r.COLUMN_NAME === name);
    if (!column || column.COLUMN_TYPE !== type || column.IS_NULLABLE !== 'YES' || column.COLUMN_DEFAULT !== null ||
        name === 'source' && (column.CHARACTER_SET_NAME !== 'ascii' || column.COLLATION_NAME !== 'ascii_bin'))
      throw Object.assign(Error('Shipment schema contract is not ready'), { code: 'SHIPMENT_SCHEMA_NOT_READY', status: 503 });
  }
  for(const [table,name]of [['orders','shipped_at_basis'],['shipments','shipped_at_basis'],['shipments','delivered_at_basis'],['shipments','status_updated_at_basis']]){
    const column=rows.find(r=>r.TABLE_NAME===table&&r.COLUMN_NAME===name);
    if(!column||column.COLUMN_TYPE!=="enum('UTC')"||column.IS_NULLABLE!=='YES'||column.COLUMN_DEFAULT!==null)
      throw Object.assign(Error('Shipment UTC basis migration is not ready'),{code:'SHIPMENT_SCHEMA_NOT_READY',status:503});
  }
}
module.exports = { assertShipmentSchema };
