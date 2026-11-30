const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express');
let state,
  missing = false;
let variantFailure = null;
let commitFailure=false;
const fail = (message, status = 400) => {
  throw Object.assign(Error(message), { status });
};
const query = async (sql, a = []) => {
  state.calls.push({ sql, a });
  if(sql.startsWith('UPDATE products SET product_code=')){
    if(variantFailure)throw Object.assign(Error(variantFailure),{code:variantFailure});
    Object.assign(state.product,{product_code:a[0],variant_group:a[1],variant_label:a[2]});return [{}];
  }
  if(sql.startsWith('SELECT image FROM product_detail_images'))return [state.details.map(image=>({image}))];
  if(sql.startsWith('DELETE FROM product_detail_images')){state.details=[];return [{}];}
  if(sql.startsWith('INSERT INTO product_detail_images')){state.details.push(a[1]);return [{}];}
  if(sql.startsWith('SELECT skin_type_id FROM product_skin_types'))return [state.skins.map(skin_type_id=>({skin_type_id}))];
  if (sql.startsWith('SELECT * FROM products')) return [[state.product]];
  if (sql.startsWith('INSERT INTO products')) {
    state.product = {
      id: 2,
      name: a[0],
      price: a[1],
      stock: a[8],
      specification: a[4],
      catalog_visibility: 'public',
      image: a[9],
    };
    return [{ insertId: 2 }];
  }
  if (sql.startsWith('UPDATE products SET name=')) {
    state.product.name = a[0];
    state.product.price = a[1];
    if(sql.includes(',member_price=?'))state.product.member_price=a.at(-2);
    // Metadata edits never alter stock.
    return [{}];
  }
  if(sql.startsWith('UPDATE products SET member_price=')){if(missing)throw Object.assign(Error(),{code:'ER_BAD_FIELD_ERROR'});state.product.member_price=a[0];return [{}];}
  if (sql.startsWith('UPDATE products SET content_layout=')) {
    if (missing)
      throw Object.assign(Error('synthetic missing column'), { code: 'ER_BAD_FIELD_ERROR' });
    state.product.content_layout = JSON.parse(a[0]);
    return [{}];
  }
  if (sql.startsWith('DELETE FROM product_skin_types')) {
    state.skins = [];
    return [{}];
  }
  if (sql.startsWith('INSERT INTO product_skin_types')) {
    state.skins.push(a[1]);
    return [{}];
  }
  throw Error(sql);
};
const stub = (p, exports) => {
  const id = require.resolve(p);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
stub('../services/orders', {
  fail,
  pool: { query },
  transaction: async (work) => {
    const old = structuredClone(state);
    try {
      const result=await work({ query });
      if(commitFailure)throw Object.assign(Error('synthetic commit lost'),{committed:true});
      return result;
    } catch (e) {
      if(!e.committed)state = old;
      throw e;
    }
  },
  run: (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      res.status(e.status || 500).json({ message: e.message,code:e.code });
    }
  },
});
stub('../services/categories', {
  forProduct: async (_c, _cat, id) => ({
    category: { id: 1, name: 'Canonical' },
    current: id ? state.product : null,
  }),
});
stub('../middleware/verifyToken', (req, res, next) =>
  req.get('X-Role') ? next() : res.sendStatus(401),
);
stub('../middleware/verifyAdmin', (req, res, next) =>
  req.get('X-Role') === 'admin' ? next() : res.sendStatus(403),
);
stub('../services/uploads', {
  uploader: () => (req, res, next) => {
    req.files=[{storedPath:'product-detail-images/new.png'}];
    req.file = { storedPath: 'products/synthetic.png' };
    next();
  },
  operation: (fn) => async (req, res) => {
    try {
      const result = await fn(req);
      res.json(result.body);
    } catch (e) {
      res.status(e.status || 500).json({ message: e.message,code:e.code });
    }
  },
});
const content = require('../services/product-content'),
  router = require('../routes/adminProducts');
const layout = () => ({
  version: 1,
  template: 'treatment',
  showSkinTypes: false,
  attributes: [{ label: '服務時間', value: '60 分鐘' }],
  sections: [
    { title: '服務流程', body: '諮詢\n體驗' },
    { title: '預約方式', body: '請聯絡門市' },
  ],
});
const body = () => ({
  name: '合成療程',
  price: 100,
  stock: 3,
  category_id: 1,
  skin_types: '[1]',
  specification: 'legacy',
  storage: '',
  usage: '',
  notice: '',
});
test.beforeEach(() => {
  missing = false;
  variantFailure = null;
  commitFailure=false;
  state = {
    product: {
      id: 1,
      name: 'Old',
      stock: 10,
      catalog_visibility: 'public',
      image: 'products/old.png',
    },
    skins: [1],
    calls: [],
    details: ['product-detail-images/old.png'],
  };
});
test('admin stores both prices as exact DECIMAL values and updates both in one statement',async(t)=>{
  const request=await app(t);assert.equal((await request('POST','/products',{...body(),member_price:80})).status,200);assert.equal(state.product.price,'100.00');assert.equal(state.product.member_price,'80.00');
  assert.equal((await request('PUT','/products/2',{...body(),price:70,member_price:60})).status,200);
  assert.equal(state.product.price,'70.00');assert.equal(state.product.member_price,'60.00');assert.ok(state.calls.some(c=>c.sql.startsWith('UPDATE products SET name=')&&c.sql.includes(',member_price=?')));
});
test('operator SKU and capacity persist within the existing admin transaction',async t=>{
  const request=await app(t);assert.equal((await request('POST','/products',{...body(),product_code:'CY-30',variant_group:'SERUM',variant_label:'30ml'})).status,200);
  assert.equal(state.product.id,2);assert.equal(state.product.product_code,'CY-30');assert.equal(state.product.stock,3);
});

test('legacy absolute stock, toggle retries, shared images and deletion all reject mapped SKUs before mutation',async t=>{
 const request=await app(t);state.product.family_id='9007199254740993';state.product.sku_version='1';
 for(const [method,url,input] of [['PUT','/products/1',body()],['PUT','/products/1/status',{}],['PUT','/products/1/status',{}],['PUT','/products/1/detail-images',{}],['PUT','/products/1/detail-images/order',{images:[]}],['DELETE','/products/1']]){const before=structuredClone(state.product);assert.equal((await request(method,url,input)).status,409);assert.deepEqual(state.product,before);}
 assert.ok(!state.calls.some(x=>/^(UPDATE|DELETE|INSERT)/.test(x.sql)));
});
test('duplicate SKU, missing schema and SQL failures roll back product, stock and prices',async t=>{
  const request=await app(t);for(const [code,status] of [['ER_DUP_ENTRY',409],['ER_BAD_FIELD_ERROR',503],['ER_LOCK_DEADLOCK',500]]){
    const before=structuredClone(state);variantFailure=code;
    assert.equal((await request('PUT','/products/1',{...body(),price:20,member_price:10,stock:1,product_code:'CY-30'})).status,status);
    assert.deepEqual(state,before);
    assert.equal((await request('POST','/products',{...body(),product_code:'CY-30'})).status,status);assert.deepEqual(state,before);
  }
});
test('missing member price column rolls back newly created product and bad member prices are rejected',async(t)=>{
  const request=await app(t);const prior=structuredClone(state.product);missing=true;
  assert.equal((await request('POST','/products',{...body(),member_price:80})).status,503);assert.deepEqual(state.product,prior);
  missing=false;assert.equal((await request('POST','/products',{...body(),member_price:101})).status,400);assert.deepEqual(state.product,prior);
});
async function app(t) {
  const a = express();
  a.use(express.json());
  a.use('/products', router);
  const server = a.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  return async (method, path, data, role = 'admin') => {
    if(method==='PUT'&&/^\/products\/\d+$/.test(path)&&data&&!Object.hasOwn(data,'expected_revision'))data={...data,expected_revision:require('../services/product-edit-revision').revision(state.product,state.skins)};
    const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(role ? { 'X-Role': role } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
}
test('new custom fields persist and round-trip in order through the actual admin router', async (t) => {
  const request = await app(t),
    l = layout();
  assert.equal(
    (await request('POST', '/products', { ...body(), content_layout: JSON.stringify(l) })).status,
    200,
  );
  const r = await request('GET', '/products/2');
  assert.deepEqual(r.body.content_layout, l);
  assert.equal(r.body.stock, 3);
  assert.deepEqual(state.skins, []);
  assert.deepEqual(
    state.calls.find((c) => c.sql.startsWith('UPDATE products SET content_layout')).a,
    [JSON.stringify(l), 2],
  );
});
test('editing a legacy product can add custom content without altering supplied commerce values', async (t) => {
  const request = await app(t);
  assert.equal(
    (await request('PUT', '/products/1', { ...body(), content_layout: layout() })).status,
    200,
  );
  assert.deepEqual(state.product.content_layout, layout());
  assert.equal(state.product.stock, 10);
});
test('missing migration blocks and rolls back the whole product change instead of dropping custom fields', async (t) => {
  const request = await app(t),
    old = structuredClone(state);
  missing = true;
  const r = await request('PUT', '/products/1', { ...body(), content_layout: layout() });
  assert.equal(r.status, 503);
  assert.match(r.body.message, /資料庫準備/);
  assert.deepEqual(state, old);
});
test('old clients can omit layout and retain existing custom data', async (t) => {
  state.product.content_layout = layout();
  const request = await app(t);
  assert.equal((await request('PUT', '/products/1', body())).status, 200);
  assert.deepEqual(state.product.content_layout, layout());
});
test('unknown versions, excessive data and forged structural fields are rejected', () => {
  for (const v of [
    { ...layout(), version: 2 },
    { ...layout(), price: 0 },
    { ...layout(), attributes: Array(13).fill({ label: 'a', value: '' }) },
    { ...layout(), sections: [{ title: ' ', body: 'text' }] },
    { ...layout(), sections: [{ title: 'a', body: 'x'.repeat(8001) }] },
    { ...layout(), sections: Array(3).fill({ title: 'a', body: '字'.repeat(8000) }) },
  ])
    assert.throws(() => content.parse(v));
  assert.throws(() => content.parse('{bad'));
  assert.equal(content.parse(undefined), undefined);
});
test('custom layout remains behind login/admin guards and invalid input writes nothing', async (t) => {
  const request = await app(t);
  assert.equal(
    (await request('PUT', '/products/1', { ...body(), content_layout: layout() }, null)).status,
    401,
  );
  assert.equal(
    (await request('PUT', '/products/1', { ...body(), content_layout: layout() }, 'member')).status,
    403,
  );
  assert.equal(
    (await request('PUT', '/products/1', { ...body(), content_layout: { version: 2 } })).status,
    400,
  );
  assert.deepEqual(state.calls, []);
});

test('metadata edit omits stock SQL even if a stale client sends absolute stock',async t=>{
 const request=await app(t),token=require('../services/product-edit-revision').revision(state.product,state.skins);state.product.stock=2;
 const result=await request('PUT','/products/1',{...body(),stock:999,expected_revision:token});assert.equal(result.status,200);assert.equal(state.product.stock,2);assert.ok(state.calls.some(c=>c.sql.startsWith('SELECT skin_type_id')&&c.sql.endsWith('FOR UPDATE')));assert.ok(state.calls.filter(c=>c.sql.startsWith('UPDATE products SET name=')).every(c=>!c.sql.includes('stock=')));
});
test('missing or stale revision blocks before all writes',async t=>{
 const request=await app(t);for(const expected_revision of ['',null,'x'.repeat(64)]){const before=structuredClone(state.product);assert.equal((await request('PUT','/products/1',{...body(),expected_revision})).status,409);assert.deepEqual(state.product,before);}assert.ok(!state.calls.some(c=>/^(UPDATE|INSERT|DELETE)/.test(c.sql)));
});
test('read revision detects another admin metadata or skin-type edit, excludes inventory',async t=>{
 const request=await app(t),read=await request('GET','/products/1'),token=read.body.edit_revision;assert.match(token,/^[a-f0-9]{64}$/);state.skins.push(2);assert.equal((await request('PUT','/products/1',{...body(),expected_revision:token})).status,409);
 state.skins.pop();state.product.name='Another admin';assert.equal((await request('PUT','/products/1',{...body(),expected_revision:token})).status,409);
});
test('product metadata update accepts omitted stock and never resets it',async t=>{
 const request=await app(t),input=body();delete input.stock;assert.equal((await request('PUT','/products/1',input)).status,200);assert.equal(state.product.stock,10);
});
test('commit acknowledgement failure is explicitly unknown and not retried',async t=>{
 const request=await app(t);commitFailure=true;const result=await request('PUT','/products/1',{...body(),name:'Attempt'});assert.equal(result.status,503);assert.equal(result.body.code,'COMMIT_UNKNOWN');assert.equal(state.product.name,'Attempt');assert.equal(state.calls.filter(c=>c.sql.startsWith('UPDATE products SET name=')).length,1);
});
test('detail upload atomically retains own references and appends new image',async t=>{
 const request=await app(t),old=[...state.details];const result=await request('PUT','/products/1/detail-images',{retained_images:JSON.stringify(old),expected_images:JSON.stringify(old)});assert.equal(result.status,200);assert.deepEqual(state.details,[...old,'product-detail-images/new.png']);
});
test('detail revisions and cross-product retained references safely reject',async t=>{
 const request=await app(t),old=[...state.details];assert.equal((await request('PUT','/products/1/detail-images',{})).status,409);assert.equal((await request('PUT','/products/1/detail-images',{retained_images:JSON.stringify(old),expected_images:'[]'})).status,409);assert.deepEqual(state.details,old);
 assert.equal((await request('PUT','/products/1/detail-images',{retained_images:'["other.png"]',expected_images:JSON.stringify(old)})).status,409);assert.deepEqual(state.details,old);
});
test('invalid detail manifests fail validation, not unknown commit',async t=>{
 const request=await app(t);assert.equal((await request('PUT','/products/1/detail-images',{retained_images:'{'})).status,400);
});
