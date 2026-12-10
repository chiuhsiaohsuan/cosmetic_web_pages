const test = require('node:test'), assert = require('node:assert/strict');
const { service } = require('../services/line');

const LINE_USER = 'U' + 'a'.repeat(32);
function fixture(binding) {
  const state = { binding: { user_id: 7, line_user_id: LINE_USER, bound_at: '2026-12-01T00:00:00Z', ...binding }, updates: [], audits: [], cancels: 0, receipts: new Set() };
  const c = { async query(sql, args = []) {
    if (sql.startsWith('INSERT IGNORE INTO line_webhook_receipts')) { if (state.receipts.has(args[0])) return [{ affectedRows: 0 }]; state.receipts.add(args[0]); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('SELECT user_id FROM line_bindings')) return [[{ user_id: 7 }]];
    if (sql.startsWith('SELECT id FROM users')) return [[{ id: 7 }]];
    if (sql.startsWith('SELECT * FROM line_bindings')) return [[{ ...state.binding }]];
    if (sql.startsWith('UPDATE line_bindings')) { state.updates.push(sql); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('UPDATE notification_outbox')) { state.cancels++; return [{ affectedRows: 0 }]; }
    if (sql.startsWith('INSERT INTO line_binding_audit')) { state.audits.push(args[2]); return [{ affectedRows: 1 }]; }
    throw Error('unexpected ' + sql);
  } };
  const api = service({ pool: { query: async () => [[]] }, transaction: async (work) => work(c) });
  return { api, state };
}
const event = (type, id = type) => ({ type, webhookEventId: 'evt-' + id, timestamp: Date.parse('2026-12-10T00:00:00Z'), source: { userId: LINE_USER } });

test('follow after a block restores the friendship but leaves notifications off for the member to turn on', async () => {
  const f = fixture({ blocked: 1, notifications_enabled: 0 });
  await f.api.webhook([event('follow')]);
  assert.equal(f.state.updates.length, 1);
  assert.match(f.state.updates[0], /blocked=FALSE,notifications_enabled=FALSE/);
  assert.match(f.state.updates[0], /friendship_confirmed_at=NOW\(3\)/);
  assert.deepEqual(f.state.audits, ['follow']);
  assert.equal(f.state.cancels, 0);
});

test('follow of a member who never blocked changes nothing; a repeated event is ignored; unfollow still blocks', async () => {
  const fine = fixture({ blocked: 0, notifications_enabled: 1 });
  await fine.api.webhook([event('follow')]);
  assert.equal(fine.state.updates.length, 0);
  const again = fixture({ blocked: 1, notifications_enabled: 0 });
  await again.api.webhook([event('follow', 'same'), event('follow', 'same')]);
  assert.equal(again.state.updates.length, 1);
  const block = fixture({ blocked: 0, notifications_enabled: 1 });
  await block.api.webhook([event('unfollow')]);
  assert.match(block.state.updates[0], /blocked=TRUE,notifications_enabled=FALSE/);
  assert.deepEqual(block.state.audits, ['unfollow']); assert.equal(block.state.cancels, 1);
});
