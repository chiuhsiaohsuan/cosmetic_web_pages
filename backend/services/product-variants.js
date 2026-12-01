'use strict';
function invalid(message, status=400){throw Object.assign(Error(message),{status});}
function fields(body){
  if(!['product_code','variant_group','variant_label'].some(k=>body[k]!==undefined))return null;
  const code=body.product_code,group=body.variant_group??'',label=body.variant_label??'';
  if(typeof code!=='string'||!/^[-A-Za-z0-9_]{1,64}$/.test(code.trim()))invalid('商品編號限 1–64 碼英文、數字、連字號或底線');
  if(typeof group!=='string'||(group.trim()&&!/^[-A-Za-z0-9_]{1,64}$/.test(group.trim())))invalid('同款群組代碼格式不正確');
  if(typeof label!=='string'||label.trim().length>80||/[\u0000-\u001f\u007f]/.test(label))invalid('規格名稱格式不正確');
  if(Boolean(group.trim())!==Boolean(label.trim()))invalid('同款群組與規格名稱必須一起填寫');
  return {product_code:code.trim().toUpperCase(),variant_group:group.trim().toUpperCase()||null,variant_label:label.trim()||null};
}
async function save(c,id,value){
  if(!value)return;
  try{await c.query('UPDATE products SET product_code=?,variant_group=?,variant_label=? WHERE id=?',[value.product_code,value.variant_group,value.variant_label,id]);}
  catch(e){if(e.code==='ER_DUP_ENTRY')invalid('商品編號或同款規格已存在',409);if(e.code==='ER_BAD_FIELD_ERROR')invalid('商品編號及規格欄位尚未建置，請先完成核准的 Migration',503);throw e;}
}
module.exports={fields,save};
