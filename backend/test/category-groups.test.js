'use strict';
// SQL contract / HTTP tests, entirely in memory. No db.js or MySQL process is loaded.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express');
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
let state, queries;
const clone = (x) => structuredClone(x);
async function query(sql, args = []) {
  queries.push({ sql, args });
  if (sql.startsWith('SELECT id FROM product_families WHERE category_id='))
    return [(state.families||[]).filter(f=>f.category_id===Number(args[0])).slice(0,1)];
  if (sql.startsWith('SELECT f.id FROM product_families f JOIN'))
    return [(state.families||[]).filter(f=>state.categories.some(c=>c.id===f.category_id&&c.group_id===Number(args[0]))).slice(0,1)];
  if (sql.startsWith('SELECT * FROM product_category_groups WHERE id='))
    return [[state.groups.find((g) => g.id === Number(args[0]))].filter(Boolean)];
  if (sql.startsWith('SELECT id FROM product_category_groups WHERE id='))
    return [[state.groups.find((g) => g.id === Number(args[0]))].filter(Boolean)];
  if (sql.startsWith('SELECT * FROM product_category_groups WHERE slug='))
    return [[state.groups.find((g) => g.slug === args[0])].filter(Boolean)];
  if (sql.startsWith('SELECT g.*'))
    return [
      state.groups
        .filter((g) => !sql.includes('WHERE g.is_active=1') || g.is_active)
        .map((g) => ({
          ...g,
          category_count: String(state.categories.filter((c) => c.group_id === g.id).length),
        })),
    ];
  if (sql.startsWith('INSERT INTO product_category_groups')) {
    if (
      state.groups.some((g) => g.name.toLowerCase() === args[0].toLowerCase() || g.slug === args[1])
    )
      throw Object.assign(Error('duplicate'), { code: 'ER_DUP_ENTRY' });
    const id = Math.max(0, ...state.groups.map((g) => g.id)) + 1;
    state.groups.push({
      id,
      name: args[0],
      slug: args[1],
      sort_order: args[2],
      is_active: args[3],
      show_in_nav: args[4],
    });
    return [{ insertId: id }];
  }
  if (sql.startsWith('UPDATE product_category_groups')) {
    Object.assign(
      state.groups.find((g) => g.id === Number(args[4])),
      { name: args[0], sort_order: args[1], is_active: args[2], show_in_nav: args[3] },
    );
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('DELETE FROM product_category_groups')) {
    state.groups = state.groups.filter((g) => g.id !== Number(args[0]));
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('SELECT id FROM product_categories WHERE group_id='))
    return [state.categories.filter((c) => c.group_id === Number(args[0])).slice(0, 1)];
  if (sql.startsWith('SELECT group_id FROM product_categories WHERE id='))
    return [
      state.categories
        .filter((c) => c.id === Number(args[0]))
        .map((c) => ({ group_id: c.group_id })),
    ];
  if (sql.startsWith('SELECT * FROM product_categories WHERE id='))
    return [state.categories.filter((c) => c.id === Number(args[0]))];
  if (sql.startsWith('SELECT id FROM product_categories WHERE id='))
    return [state.categories.filter((c) => c.id === Number(args[0]))];
  if (sql.startsWith('SELECT * FROM products WHERE id='))
    return [state.products.filter((p) => p.id === Number(args[0]))];
  if (sql.startsWith('UPDATE product_categories SET name=')) {
    const c=state.categories.find(c=>c.id===Number(args[5]));
    Object.assign(c,{name:args[0],sort_order:args[1],is_active:args[2],show_in_nav:args[3],group_id:args[4]});
    return [{affectedRows:1}];
  }
  if (sql.startsWith('UPDATE products SET category=')) {
    state.products.filter(p=>p.category_id===Number(args[1])).forEach(p=>p.category=args[0]);
    return [{affectedRows:1}];
  }
  if(sql.startsWith('SELECT c.id,')){
    let rows=state.categories.map(c=>{const g=state.groups.find(g=>g.id===c.group_id);return {...c,group_name:g?.name,group_slug:g?.slug,group_is_active:g?.is_active,group_show_in_nav:g?.show_in_nav};});
    if(sql.includes('WHERE c.slug=?'))rows=rows.filter(c=>c.slug===args[0]);
    else if(sql.includes('WHERE c.is_active=1'))rows=rows.filter(c=>c.is_active&&(c.group_id==null||c.group_is_active));
    return [rows];
  }
  throw Error('Unmocked SQL: ' + sql);
}
const run = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    res.status(e.status || 500).json({ message: e.message });
  }
};
require.cache[require.resolve('../services/orders')] = {
  id: require.resolve('../services/orders'),
  filename: require.resolve('../services/orders'),
  loaded: true,
  exports: {
    pool: { query },
    fail,
    run,
    transaction: async (fn) => {
      const before = clone(state);
      try {
        return await fn({ query });
      } catch (e) {
        state = before;
        throw e;
      }
    },
  },
};
for (const [file, guard] of [
  [
    '../middleware/verifyToken',
    (req, res, next) => (req.headers['x-role'] ? next() : res.sendStatus(401)),
  ],
  [
    '../middleware/verifyAdmin',
    (req, res, next) => (req.headers['x-role'] === 'admin' ? next() : res.sendStatus(403)),
  ],
])
  require.cache[require.resolve(file)] = {
    id: require.resolve(file),
    filename: require.resolve(file),
    loaded: true,
    exports: guard,
  };
const routers = require('../routes/category-groups');
const categories = require('../routes/categories');
const { groupId, lockGroup } = require('../services/category-groups');
const { forProduct } = require('../services/categories');
const body = { name: '禮盒', slug: 'gifts', sort_order: 1, is_active: true, show_in_nav: true };
test('child reassignment updates only category metadata and canonical display name, retaining URLs and stock',async t=>{
  const req=await server(t);await req('/admin','POST',body);
  const before=clone(state.products);const draft={...state.categories[0],group_id:2,name:'Gift care'};
  assert.equal((await req('/admin-categories/1','PUT',draft)).status,200);
  assert.equal(state.categories[0].group_id,2);assert.equal(state.categories[0].slug,'groups');
  assert.deepEqual(state.products,before.map(p=>({...p,category:'Gift care'})));
  const direct=await req('/categories/groups');assert.equal(direct.status,200);assert.equal(direct.body.group_slug,'gifts');
});
test('child assignment to an inactive parent rolls back, and omission preserves the original parent',async t=>{
  const req=await server(t);await req('/admin','POST',{...body,is_active:false});
  const draft={...state.categories[0],name:'Care'};const before=clone(state);
  assert.equal((await req('/admin-categories/1','PUT',{...draft,group_id:2})).status,400);assert.deepEqual(state,before);
  delete draft.group_id;assert.equal((await req('/admin-categories/1','PUT',draft)).status,200);assert.equal(state.categories[0].group_id,1);
});
test('public child queries hide disabled parents but preserve ungrouped legacy categories and direct disabled state',async t=>{
  const req=await server(t);state.groups[0].is_active=false;
  state.categories.push({id:2,name:'Legacy',slug:'legacy',group_id:null,is_active:true,show_in_nav:true});
  assert.deepEqual((await req('/categories')).body.map(c=>c.id),[2]);
  assert.equal((await req('/categories/groups')).body.is_active,false);
  assert.equal((await req('/categories/legacy')).body.is_active,true);
});
test.beforeEach(() => {
  state = {
    groups: [
      { id: 1, name: '商品', slug: 'products', sort_order: 0, is_active: true, show_in_nav: true },
    ],
    categories: [{ id: 1, name:'Care',slug:'groups',group_id: 1, is_active: true,show_in_nav:true,sort_order:0 }],
    products: [{ id: 1, category_id: 1 }],
  };
  queries = [];
});
async function server(t) {
  const app = express();
  app.use(express.json());
  app.use('/categories',categories.publicRouter);
  app.use('/admin-categories',categories.adminRouter);
  app.use('/public', routers.publicRouter);
  app.use('/admin', routers.adminRouter);
  const s = app.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  t.after(
    () =>
      new Promise((r) => {
        s.closeAllConnections();
        s.close(r);
      }),
  );
  return async (path, method = 'GET', b, role = 'admin') => {
    const res = await fetch(`http://127.0.0.1:${s.address().port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(role ? { 'x-role': role } : {}) },
      body: b === undefined ? undefined : JSON.stringify(b),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}
test('group IDs reject malformed, negative, fractional, unsafe and boolean values', () => {
  for (const id of ['0', '01', -1, 1.2, true, '1 OR 1', Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => groupId(id));
  assert.equal(groupId('2'), 2);
  assert.equal(groupId(null), null);
});

test('legacy category rename/move/delete and parent edits cannot bypass mapped family authority',async t=>{
 const req=await server(t);state.families=[{id:'9007199254740993',category_id:1}];
 const before=clone(state);for(const [url,method,input] of [['/admin-categories/1','PUT',{...state.categories[0],name:'Changed'}],['/admin-categories/1','DELETE'],['/admin/1','PUT',{...body,name:'Changed'}],['/admin/1','DELETE']]){assert.equal((await req(url,method,input)).status,409);assert.deepEqual(state,before);}
});
test('parent admin API keeps both login and admin guards', async (t) => {
  const req = await server(t);
  for (const [role, status] of [
    [null, 401],
    ['member', 403],
  ])
    for (const method of ['GET', 'POST', 'PUT', 'DELETE'])
      assert.equal(
        (
          await req(
            '/admin' + (['PUT', 'DELETE'].includes(method) ? '/1' : ''),
            method,
            method === 'GET' ? undefined : body,
            role,
          )
        ).status,
        status,
      );
  assert.equal((await req('/public', 'GET', undefined, null)).status, 200);
});
test('create and rename preserve slug; invalid fields and duplicates are rejected', async (t) => {
  const req = await server(t);
  const r = await req('/admin', 'POST', body);
  assert.equal(r.status, 200);
  assert.equal((await req('/admin', 'POST', body)).status, 409);
  assert.equal((await req('/admin/2', 'PUT', { ...body, name: '節慶禮盒' })).status, 200);
  assert.equal(state.groups[1].slug, 'gifts');
  assert.equal((await req('/admin/2', 'PUT', { ...body, slug: 'changed' })).status, 400);
  for (const b of [
    { ...body, name: '\n' },
    { ...body, sort_order: '1' },
    { ...body, slug: 'Bad Slug' },
    { ...body, is_active: 'true' },
  ])
    assert.equal((await req('/admin', 'POST', b)).status, 400);
});
test('delete rejects any child, including inactive children; empty parent can be deleted', async (t) => {
  const req = await server(t);
  state.categories[0].is_active = false;
  assert.equal((await req('/admin/1', 'DELETE')).status, 409);
  assert.equal(state.groups.length, 1);
  assert.equal((await req('/admin', 'POST', body)).status, 200);
  assert.equal((await req('/admin/2', 'DELETE')).status, 200);
  assert.equal((await req('/admin/999', 'DELETE')).status, 404);
});
test('disabled groups are absent from public list but retain direct URL state', async (t) => {
  const req = await server(t);
  state.groups[0].is_active = false;
  assert.deepEqual((await req('/public')).body, []);
  assert.equal((await req('/public/products')).body.is_active, false);
  assert.equal((await req('/public/missing')).status, 404);
});
test('new assignments reject disabled or missing parents; original inactive assignment may remain', async () => {
  state.groups[0].is_active = false;
  await assert.rejects(lockGroup({ query }, 1), (e) => e.status === 400);
  await lockGroup({ query }, 1, 1);
  await assert.rejects(lockGroup({ query }, 99), (e) => e.status === 400);
  await lockGroup({ query }, null);
});
test('product edits lock group, category, product in order; preserve original inactive association', async () => {
  state.groups[0].is_active = false;
  await assert.rejects(forProduct({ query }, 1));
  queries = [];
  await forProduct({ query }, 1, 1);
  assert.deepEqual(
    queries.filter((q) => q.sql.endsWith('FOR UPDATE')).map((q) => q.sql.match(/FROM (\w+)/)[1]),
    ['product_category_groups', 'product_categories', 'products'],
  );
});
test('category reassignment during lock wait fails before writing a product', async () => {
  let reads = 0;
  const racing = {
    query: async (sql, args) => {
      const r = await query(sql, args);
      if (sql.startsWith('SELECT * FROM product_categories')) {
        reads++;
        return [[{ ...r[0][0], group_id: 2 }]];
      }
      return r;
    },
  };
  await assert.rejects(forProduct(racing, 1, 1), (e) => e.status === 409);
  assert.equal(reads, 1);
  assert.ok(!queries.some((q) => /^(INSERT|UPDATE)/.test(q.sql)));
});
test('proposed migration is additive and does not seed groups or rewrite commerce data', () => {
  const sql = require('node:fs')
    .readFileSync(
      require('node:path').join(
        __dirname,
        '../migrations/014_product_category_groups.proposed.sql',
      ),
      'utf8',
    )
    .replace(/--[^\n]*/g, '');
  assert.match(sql, /FOREIGN KEY\(group_id\)[\s\S]+ON DELETE RESTRICT/);
  assert.ok(!/^\s*(INSERT|UPDATE|DELETE FROM|DROP)\b/im.test(sql));
  assert.ok(!/ALTER TABLE\s+(products|orders|order_items)\b/i.test(sql));
});
