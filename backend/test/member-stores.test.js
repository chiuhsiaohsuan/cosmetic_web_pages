'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/member-stores');

/** A tiny in-memory member_store_addresses, enough for the service's queries. */
function fakeDb() {
  const rows = [];
  let next = 1;
  const run = async (sql, p = []) => {
    if (/^SELECT id FROM users/.test(sql)) return [[{ id: p[0] }]];
    if (/^SELECT \* FROM member_store_addresses WHERE user_id=\? ORDER BY id/.test(sql)) return [rows.filter((r) => r.user_id === p[0])];
    if (/^INSERT INTO member_store_addresses/.test(sql)) {
      const [user_id, recipient_name, phone, service, store_id, store_name, store_address] = p;
      rows.push({ id: next, user_id, recipient_name, phone, service, store_id, store_name, store_address, version: 1 });
      return [{ insertId: next++ }];
    }
    if (/^SELECT \* FROM member_store_addresses WHERE id=\?/.test(sql)) return [[rows.find((r) => r.id === p[0])]];
    if (/^SELECT \* FROM member_store_addresses WHERE user_id=\? AND id=\?/.test(sql)) return [[rows.find((r) => r.user_id === p[0] && String(r.id) === p[1])]];
    if (/^SELECT id FROM member_store_addresses/.test(sql)) return [[rows.find((r) => r.user_id === p[0] && String(r.id) === p[1])]];
    if (/^UPDATE member_store_addresses/.test(sql)) {
      const r = rows.find((x) => x.user_id === p[6] && String(x.id) === p[7] && x.version === p[8]);
      if (r) Object.assign(r, { recipient_name: p[0], phone: p[1], service: p[2], store_id: p[3], store_name: p[4], store_address: p[5], version: r.version + 1 });
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (/^DELETE FROM member_store_addresses/.test(sql)) {
      const i = rows.findIndex((x) => x.user_id === p[0] && String(x.id) === p[1] && x.version === p[2]);
      if (i >= 0) rows.splice(i, 1);
      return [{ affectedRows: i >= 0 ? 1 : 0 }];
    }
    throw Error('unexpected SQL: ' + sql);
  };
  const conn = { query: run, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} };
  return { rows, pool: { query: run, getConnection: async () => conn } };
}
const store = { recipientName: '王小明', phone: '0912-345-678', service: 'UNIMARTC2C', storeId: '131386', storeName: '<b>測試</b>門市', storeAddress: '臺北市測試路一號' };

test('a saved store keeps 綠界物流 rules: name, mobile, chain and a store from the map', () => {
  assert.equal(S.input(store).phone, '0912345678');
  assert.equal(S.input(store).storeName, 'b測試/b門市');
  assert.throws(() => S.input({ ...store, recipientName: '王' }), /取件人姓名/);
  assert.throws(() => S.input({ ...store, phone: '0212345678' }), /手機/);
  assert.throws(() => S.input({ ...store, service: 'TCAT' }), /門市地圖/);
  assert.throws(() => S.input({ ...store, storeId: '' }), /門市地圖/);
  assert.throws(() => S.input({ ...store, extra: 1 }), /格式/);
  assert.throws(() => S.input(store, { edit: true }), /版本/);
});

test('create, list, edit with version, delete; a double click saves one row; at most 10', async () => {
  const { pool, rows } = fakeDb();
  const a = await S.create(pool, 7, store);
  assert.deepEqual(a, { id: '1', version: 1, recipientName: '王小明', phone: '0912345678', service: 'UNIMARTC2C', storeId: '131386', storeName: 'b測試/b門市', storeAddress: '臺北市測試路一號' });
  assert.equal((await S.create(pool, 7, store)).id, '1');
  assert.equal(rows.length, 1);
  assert.deepEqual((await S.list(pool, 7)).map((x) => x.id), ['1']);
  assert.deepEqual(await S.list(pool, 8), []);
  const edited = await S.update(pool, 7, '1', { ...store, recipientName: '陳大文', expectedVersion: 1 });
  assert.equal(edited.recipientName, '陳大文');
  assert.equal(edited.version, 2);
  await assert.rejects(S.update(pool, 7, '1', { ...store, expectedVersion: 1 }), { status: 409 });
  await assert.rejects(S.update(pool, 8, '1', { ...store, expectedVersion: 2 }), { status: 404 });
  await assert.rejects(S.remove(pool, 7, '1', { expectedVersion: 1 }), { status: 409 });
  assert.deepEqual(await S.remove(pool, 7, '1', { expectedVersion: 2 }), { id: '1', deleted: true });
  for (let i = 0; i < S.MAX; i++) await S.create(pool, 7, { ...store, storeId: String(200000 + i) });
  await assert.rejects(S.create(pool, 7, { ...store, storeId: '999999' }), { status: 409, code: 'STORE_ADDRESS_LIMIT' });
});

test('before schema 073 the list says it is not open yet', async () => {
  const pool = { query: async () => { throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); } };
  await assert.rejects(S.list(pool, 7), { status: 503, code: 'STORE_ADDRESS_UNAVAILABLE' });
});
