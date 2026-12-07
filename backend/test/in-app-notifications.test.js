'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express');
const {
  enqueueNotification,
  createNotificationRepository,
  templates,
  id,
} = require('../services/in-app-notifications');
const { createNotificationRouter } = require('../routes/notifications');
const enabled = { IN_APP_NOTIFICATIONS_ENABLED: 'true' };
function fixture() {
  let data = [],
    serial = 0;
  const pool = {
    getConnection: async () => {
      let rows = data;
      return {
        beginTransaction: async () => {
          rows = structuredClone(data);
        },
        commit: async () => {
          data = rows;
        },
        rollback: async () => {},
        release() {},
        async query(sql, args = []) {
          if (sql.startsWith('SET TRANSACTION')) return [[]];
          if (sql.startsWith('INSERT INTO member_notifications')) {
            if (rows.some((r) => r.user_id === args[0] && r.event_key === args[1]))
              throw Object.assign(Error('duplicate'), { code: 'ER_DUP_ENTRY' });
            rows.push({
              id: String(++serial),
              user_id: args[0],
              event_key: args[1],
              kind: args[2],
              category: args[3],
              reference_id: args[4],
              title: args[5],
              summary: args[6],
              createdAt: '2026-10-22T00:00:00.000Z',
              readAt: null,
            });
            return [{ insertId: serial }];
          }
          if (sql.startsWith('SELECT kind,reference_id'))
            return [rows.filter((r) => r.user_id === args[0] && r.event_key === args[1])];
          if (sql.startsWith('SELECT COUNT')) {
            const own = rows.filter((r) => r.user_id === args[0]);
            return [
              [{ unread: own.filter((r) => !r.readAt).length, throughId: own.at(-1)?.id ?? null }],
            ];
          }
          if (sql.startsWith('SELECT CAST')) {
            let own = rows.filter((r) => r.user_id === args[0]);
            let i = 1;
            if (sql.includes('AND id<?')) {
              const cursor = args[i++];
              own = own.filter((r) => BigInt(r.id) < BigInt(cursor));
            }
            if (sql.includes('AND category=?')) {
              const cat = args[i];
              own = own.filter((r) => r.category === cat);
            }
            return [
              own
                .toReversed()
                .slice(0, 21)
                .map((r) => ({
                  id: r.id,
                  kind: r.kind,
                  category: r.category,
                  title: r.title,
                  summary: r.summary,
                  orderId: ['order', 'payment', 'shipment'].includes(r.category) ? r.reference_id : null,
                  createdAt: r.createdAt,
                  readAt: r.readAt,
                })),
            ];
          }
          if (sql.startsWith('SELECT id FROM member_notifications'))
            return [rows.filter((r) => r.user_id === args[0] && r.id === args[1])];
          if (sql.startsWith('UPDATE member_notifications')) {
            for (const r of rows)
              if (
                r.user_id === args[0] &&
                (sql.includes('id<=?') ? BigInt(r.id) <= BigInt(args[1]) : r.id === args[1])
              )
                r.readAt ??= '2026-10-22T01:00:00Z';
            return [{}];
          }
          throw Error('Unexpected Mock SQL');
        },
      };
    },
  };
  const repo = createNotificationRepository(pool);
  return {
    pool,
    repo,
    get rows() {
      return data;
    },
    add: (userId, kind = 'order_created', reference = 1, key = 'order:1:created') =>
      repo.transaction((c) =>
        enqueueNotification(c, { userId, kind, reference, eventKey: key }, enabled),
      ),
  };
}
test('persistent event insert is idempotent, templates are safe, and failed source transaction leaves no notification', async () => {
  const f = fixture();
  await f.add(1);
  await f.add(1);
  assert.equal(f.rows.length, 1);
  await f.add(2);
  assert.equal(f.rows.length, 2);
  await assert.rejects(
    f.repo.transaction(async (c) => {
      await enqueueNotification(
        c,
        { userId: 1, kind: 'payment_confirmed', reference: 2, eventKey: 'payment:2' },
        enabled,
      );
      throw Error('source rollback');
    }),
  );
  assert.equal(f.rows.length, 2);
  assert.ok(Object.keys(templates).includes('email_changed'));
  assert.ok(!JSON.stringify(f.rows).includes('@'));
});
test('disabled producer never touches the DB and unknown source types fail closed', async () => {
  let queries = 0;
  const c = {
    query() {
      queries++;
      throw Error('no SQL');
    },
  };
  await enqueueNotification(c, {}, {});
  assert.equal(queries, 0);
  await assert.rejects(
    enqueueNotification(
      c,
      { userId: 1, kind: 'line_accepted', reference: 1, eventKey: 'x' },
      enabled,
    ),
  );
  assert.equal(queries, 0);
  for (const bad of ['0', '-1', '1 OR 1', '18446744073709551616', 1]) assert.throws(() => id(bad));
});
test('actual HTTP notification router scopes list/read/read-all, cursor and category to current member', async () => {
  const f = fixture();
  await f.add(1);
  await f.add(2);
  for (let i = 2; i < 24; i++) await f.add(1, 'shipment_updated', i, 'shipment:' + i);
  const app = express();
  app.use(express.json());
  app.use(
    '/api/member/notifications',
    createNotificationRouter({
      pool: f.pool,
      env: enabled,
      verifyToken(req, res, next) {
        const user = Number(req.get('X-Mock-Member'));
        if (![1, 2].includes(user)) return res.sendStatus(401);
        req.user = { id: user };
        next();
      },
    }),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/member/notifications';
  const request = (suffix = '', method = 'GET', body, user = 1) =>
    fetch(base + suffix, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Mock-Member': String(user) },
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    assert.equal((await request('', 'GET', null, 0)).status, 401);
    const res = await request('?user_id=2');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const first = await res.json();
    assert.equal(first.items.length, 20);
    assert.equal(first.unreadCount, 23);
    assert.ok(first.nextCursor);
    assert.ok(first.items.every((r) => r.id !== '2'));
    const next = await (await request('?before=' + first.nextCursor)).json();
    assert.equal(next.items.length, 3);
    assert.ok(next.items.every((r) => !first.items.some((p) => p.id === r.id)));
    assert.equal((await request('/2/read', 'POST', {})).status, 404);
    let read = await (await request('/1/read', 'POST', {})).json();
    assert.equal(read.unreadCount, 22);
    read = await (await request('/1/read', 'POST', {})).json();
    assert.equal(read.unreadCount, 22);
    await f.add(1, 'order_created', 99, 'order:99');
    const all = await (await request('/read-all', 'POST', { throughId: first.throughId })).json();
    assert.equal(all.unreadCount, 1);
    assert.equal(f.rows.find((r) => r.user_id === 2).readAt, null);
    const filter = await (await request('?category=shipment')).json();
    assert.ok(filter.items.every((r) => r.category === 'shipment'));
    assert.equal(filter.unreadCount, 1);
    assert.equal((await request('?before=invalid')).status, 400);
    assert.equal((await request('?category=unknown')).status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
test('list query orders by the numeric column, not the string id alias', async () => {
  const sqls = [];
  const c = {
    async query(sql) {
      sqls.push(sql);
      return sqls.length === 1 ? [[{ unread: 0, throughId: null }]] : [[]];
    },
  };
  await require('../services/in-app-notifications').snapshot(c, 1);
  assert.match(sqls[1], /ORDER BY member_notifications\.id DESC/);
});
test('points notifications use the points category, fixed safe text, and never expose a lot id as an order link', async () => {
  const inserts = [];
  const c = { query: async (sql, args) => (inserts.push({ sql, args }), [{}]) };
  for (const kind of ['points_pending', 'points_available', 'points_expiring_30', 'points_expiring_7']) {
    assert.equal(templates[kind][0], 'points');
    assert.doesNotMatch(templates[kind].join(' '), /\d{2,}(?!\s*天)/);
  }
  await enqueueNotification(c, { userId: 5, kind: 'points_available', reference: '77', eventKey: 'lot:77:available' }, enabled);
  assert.equal(inserts[0].args[3], 'points');
  assert.equal(inserts[0].args[4], '77');
  const sqls = [];
  const reader = { async query(sql) { sqls.push(sql); return sqls.length === 1 ? [[{ unread: 0, throughId: null }]] : [[]]; } };
  await require('../services/in-app-notifications').snapshot(reader, 5);
  assert.match(sqls[1], /category IN \('order','payment','shipment'\) THEN reference_id ELSE NULL END AS orderId/);
});
test('unknown commit result never reports success or retries', async () => {
  let commits = 0;
  const repo = createNotificationRepository({
    getConnection: async () => ({
      query: async () => {},
      beginTransaction: async () => {},
      commit: async () => {
        commits++;
        throw Error('lost');
      },
      rollback: async () => {},
      release() {},
    }),
  });
  await assert.rejects(
    repo.transaction(async () => ({ read: true })),
    (e) => e.status === 503,
  );
  assert.equal(commits, 1);
});
test('real member repository security audit and notification roll back together with failed Mail Job',async()=>{
 const old=process.env.IN_APP_NOTIFICATIONS_ENABLED;process.env.IN_APP_NOTIFICATIONS_ENABLED='true';
 let pending=[],stored=[];
 const pool={getConnection:async()=>({beginTransaction:async()=>{pending=[];},commit:async()=>{stored=pending;},rollback:async()=>{pending=[];},release(){},query:async(sql)=>{
  if(sql.startsWith('INSERT INTO member_mail_jobs'))throw Error('synthetic mail-job failure');
  if(sql.startsWith('INSERT INTO member_security_audit')||sql.startsWith('INSERT INTO member_notifications')){pending.push(sql);return [{}];}
  throw Error('unexpected SQL');
 }})};
 try{
  const repo=require('../services/member-repository').createMemberRepository(pool);
  await assert.rejects(repo.transaction(async r=>{await r.audit(1,'email_changed','123e4567-e89b-42d3-a456-426614174000');await r.enqueue({});}));
  assert.deepEqual(stored,[]);assert.deepEqual(pending,[]);
 }finally{if(old===undefined)delete process.env.IN_APP_NOTIFICATIONS_ENABLED;else process.env.IN_APP_NOTIFICATIONS_ENABLED=old;}
});

test('通知 headings are short and never repeat the sentence below them', () => {
  const N = require('../services/commerce-notifications');
  for (const kind of Object.keys(N.TEMPLATES)) {
    const title = N.notificationTitle(kind);
    assert.ok(N.TITLES[kind], kind);
    assert.notEqual(title, N.notificationText(kind), kind);
    assert.ok(title.length <= 20, kind);
  }
});
