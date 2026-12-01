'use strict';
// Drop-in replacement for the object backend/db.js exports (a mysql2 callback pool), used only when the
// UAT launcher sets UAT_RUN_MODE=uat-local. PATCH PROPOSAL: not wired into backend/db.js in this round.
//
// Compatibility surface (from a scan of routes/services/middleware):
//   pool.query(sql[, values], cb)  pool.execute(...)  pool.getConnection(cb)  pool.end([cb])
//   pool.promise().query/execute/getConnection()/end()
//   connection.query/execute/beginTransaction/commit/rollback/release/destroy  (callback and promise)
// Guarantees:
//   - every checkout (explicit getConnection or implicit pool.query) is verified server side before the
//     first statement; COMMIT re-verifies; a failed check destroys the connection and fails closed;
//   - statements pass the runtime statement control (no USE/DDL/CALL/PREPARE/multi-statement);
//   - changeUser, raw connections, pool events and option-object queries are not exposed;
//   - driver errors keep code/errno/sqlState but drop .sql/.values (no interpolated parameters in logs).
const I = require('./uat-identity.cjs');

const { fail } = I;

function splitArgs(values, cb) {
  if (typeof values === 'function') return [[], values];
  return [values === undefined ? [] : values, cb];
}
// mysql2 invokes callbacks outside its own promise chain; do the same so a throwing route callback
// surfaces as an uncaught error instead of being swallowed or double-invoking the callback.
function deliver(promise, cb, spread = true) {
  promise.then(
    (r) => process.nextTick(() => (spread && Array.isArray(r) ? cb(null, r[0], r[1]) : cb(null, r))),
    (e) => process.nextTick(() => cb(e)),
  );
}

function createUatPool({ env, createPool }) {
  const cfg = I.runtimeConfig(env); // fail closed before any driver object exists
  const raw = createPool(cfg.driver).promise();

  function guardConnection(rc) {
    // Lifecycle: once release is requested the wrapper is closed for good. A stale reference can never reach
    // rc again (it may already belong to another request). A release that arrives while an operation is in
    // flight is deferred and the connection is destroyed, never returned to the pool, because its state is unknown.
    let broken = false;
    let closed = false; // release requested
    let handedBack = false; // rc.release()/rc.destroy() called
    let inflight = 0;
    const finalize = () => {
      if (handedBack) return;
      handedBack = true;
      if (broken) rc.destroy();
      else rc.release();
    };
    const guarded = async (fn) => {
      if (closed) throw fail('UAT_CONNECTION_RELEASED');
      inflight++;
      try {
        return await fn();
      } finally {
        inflight--;
        if (closed && inflight === 0) finalize();
      }
    };
    const open = () => {
      if (closed) throw fail('UAT_CONNECTION_RELEASED'); // re-checked after every await, before touching rc
      if (broken) throw fail('UAT_CONNECTION_REJECTED');
    };
    const run = (method, sql, values) =>
      guarded(async () => {
        open();
        if (!I.statementAllowed(sql)) throw fail('UAT_SQL_CONTROL_REJECTED');
        try {
          return await rc[method](sql, values);
        } catch (e) {
          if (e?.fatal) broken = true;
          throw I.sanitizeDriverError(e);
        }
      });
    const verified = async () => {
      try {
        await I.verify(rc, cfg.expected);
      } catch (e) {
        broken = true;
        throw e;
      }
    };
    const release = () => {
      if (closed) return;
      closed = true;
      if (inflight > 0) broken = true; // state unknown: destroy when the in-flight operation settles
      else finalize();
    };
    const p = Object.freeze({
      query: (sql, values = []) => run('query', sql, values),
      execute: (sql, values = []) => run('execute', sql, values),
      beginTransaction: () =>
        guarded(async () => {
          open();
          try {
            await rc.beginTransaction();
          } catch (e) {
            throw I.sanitizeDriverError(e);
          }
        }),
      commit: () =>
        guarded(async () => {
          open();
          await verified();
          open(); // release may have arrived while verifying: never send COMMIT then
          try {
            await rc.commit();
          } catch (e) {
            broken = true;
            throw Object.assign(fail('UAT_COMMIT_OUTCOME_UNKNOWN'), { driverCode: e?.code });
          }
        }),
      rollback: async () => {
        if (closed) return; // no-op after release (callers use it in finally blocks)
        return guarded(async () => {
          try {
            await rc.rollback();
          } catch (e) {
            broken = true;
            throw I.sanitizeDriverError(e);
          }
        });
      },
      release,
      destroy: () => {
        if (closed) return; // after release rc may belong to another request: never touch it
        broken = true;
        release();
      },
    });
    const cbConn = Object.freeze({
      query: (sql, values, cb) => {
        const [v, done] = splitArgs(values, cb);
        deliver(p.query(sql, v), done);
      },
      execute: (sql, values, cb) => {
        const [v, done] = splitArgs(values, cb);
        deliver(p.execute(sql, v), done);
      },
      beginTransaction: (cb) => deliver(p.beginTransaction(), cb, false),
      commit: (cb) => deliver(p.commit(), cb, false),
      rollback: (cb) => deliver(p.rollback(), cb, false),
      release,
      destroy: p.destroy,
      promise: () => p,
    });
    return { p, cbConn, verified, release };
  }

  async function checkout() {
    const rc = await raw.getConnection();
    const g = guardConnection(rc);
    try {
      await g.verified();
    } catch (e) {
      g.release(); // destroys: marked broken by verified()
      throw e;
    }
    return g;
  }
  async function once(method, sql, values) {
    const g = await checkout();
    try {
      return await g.p[method](sql, values);
    } finally {
      g.release();
    }
  }

  const promisePool = Object.freeze({
    query: (sql, values = []) => once('query', sql, values),
    execute: (sql, values = []) => once('execute', sql, values),
    getConnection: async () => (await checkout()).p,
    end: () => raw.end(),
  });

  return Object.freeze({
    expected: cfg.expected,
    query: (sql, values, cb) => {
      const [v, done] = splitArgs(values, cb);
      deliver(once('query', sql, v), done);
    },
    execute: (sql, values, cb) => {
      const [v, done] = splitArgs(values, cb);
      deliver(once('execute', sql, v), done);
    },
    getConnection: (cb) => deliver(checkout().then((g) => g.cbConn), cb, false),
    promise: () => promisePool,
    end: (cb) => (typeof cb === 'function' ? deliver(raw.end(), cb, false) : raw.end()),
  });
}

module.exports = { createUatPool };
