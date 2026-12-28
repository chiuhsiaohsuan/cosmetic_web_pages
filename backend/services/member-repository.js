'use strict';
// All SQL is scoped to the current application DB. No DDL or mail delivery here.
function createMemberRepository(pool) {
  function view(c) {
    // Serialize new-table timestamps explicitly as UTC; do not change the legacy
    // pool's timezone semantics for existing order/dispatch timestamps.
    const rows = async (sql, args = []) =>
      (
        await c.query(
          sql,
          args.map((v) => (v instanceof Date ? v.toISOString().slice(0, 23).replace('T', ' ') : v)),
        )
      )[0];
    const one = async (sql, args = []) => (await rows(sql, args))[0];
    const challenges =
      "SELECT id,user_id,purpose,previous_email,new_email_canonical,code_hmac,auth_version,failed_attempts,consumed_at,invalidated_at,DATE_FORMAT(expires_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS expires_at,DATE_FORMAT(resend_after,'%Y-%m-%dT%H:%i:%s.%fZ') AS resend_after,DATE_FORMAT(reauthenticated_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS reauthenticated_at FROM member_email_change_requests";
    return {
      lockUser: (id) => one('SELECT * FROM users WHERE id=? FOR UPDATE', [id]),
      updateProfile: (id, p) =>
        Object.hasOwn(p, 'birthday')
          ? rows('UPDATE users SET name=?,phone=?,birthday=? WHERE id=?', [p.name, p.phone, p.birthday, id])
          : rows('UPDATE users SET name=?,phone=? WHERE id=?', [p.name, p.phone, id]),
      /** 顯示用會員號 (085); null before 085 or while it is being issued. */
      memberNo: (id) =>
        one('SELECT member_no AS memberNo FROM users WHERE id=?', [id]).then((r) => r?.memberNo || null, (e) => (e.code === 'ER_BAD_FIELD_ERROR' ? null : Promise.reject(e))),
      profile: (id) =>
        one("SELECT name,phone,DATE_FORMAT(birthday,'%Y-%m-%d') AS birthday FROM users WHERE id=?", [id]),
      listAddresses: (id) =>
        rows(
          'SELECT a.*, (d.address_id=a.id) AS is_default FROM member_addresses a LEFT JOIN member_address_defaults d ON d.user_id=a.user_id WHERE a.user_id=? ORDER BY a.id',
          [id],
        ),
      lockAddress: (user, id) =>
        one('SELECT * FROM member_addresses WHERE user_id=? AND id=? FOR UPDATE', [user, id]),
      countAddresses: async (user) =>
        Number((await one('SELECT COUNT(*) AS n FROM member_addresses WHERE user_id=?', [user])).n),
      insertAddress: async (user, a) =>
        (
          await rows(
            'INSERT INTO member_addresses(user_id,recipient_name,phone,county,district,address_detail,postal_code,address_data_version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))',
            [
              user,
              a.recipientName,
              a.phone,
              a.county,
              a.district,
              a.detail,
              a.postalCode,
              a.dataVersion,
            ],
          )
        ).insertId,
      updateAddress: (user, id, a, v) =>
        rows(
          'UPDATE member_addresses SET recipient_name=?,phone=?,county=?,district=?,address_detail=?,postal_code=?,address_data_version=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=? AND id=? AND version=?',
          [
            a.recipientName,
            a.phone,
            a.county,
            a.district,
            a.detail,
            a.postalCode,
            a.dataVersion,
            user,
            id,
            v,
          ],
        ),
      defaultAddress: (user) =>
        one('SELECT address_id FROM member_address_defaults WHERE user_id=? FOR UPDATE', [user]),
      setDefault: (user, id) =>
        rows(
          'INSERT INTO member_address_defaults(user_id,address_id) VALUES(?,?) ON DUPLICATE KEY UPDATE address_id=VALUES(address_id)',
          [user, id],
        ),
      bumpAddress: (user, id) =>
        rows(
          'UPDATE member_addresses SET version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=? AND id=?',
          [user, id],
        ),
      clearDefault: (user, id) =>
        rows('DELETE FROM member_address_defaults WHERE user_id=? AND address_id=?', [user, id]),
      deleteAddress: (user, id) =>
        rows('DELETE FROM member_addresses WHERE user_id=? AND id=?', [user, id]),
      addressRequest: (user, key) =>
        one(
          'SELECT payload_hash,result_json FROM member_address_requests WHERE user_id=? AND request_key=?',
          [user, key],
        ),
      saveAddressRequest: (user, key, digest, result) =>
        rows(
          'INSERT INTO member_address_requests(user_id,request_key,payload_hash,result_json,created_at) VALUES(?,?,?,?,UTC_TIMESTAMP(3))',
          [user, key, digest, JSON.stringify(result)],
        ),
      emailOwner: (e) => one('SELECT id FROM users WHERE email_canonical=? LIMIT 1', [e]),
      challenge: (user, id) => one(challenges + ' WHERE user_id=? AND id=? FOR UPDATE', [user, id]),
      latestChallenge: (user) =>
        one(challenges + ' WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE', [
          user,
        ]),
      invalidateChallenges: (user) =>
        rows(
          'UPDATE member_email_change_requests SET invalidated_at=UTC_TIMESTAMP(3) WHERE user_id=? AND consumed_at IS NULL AND invalidated_at IS NULL',
          [user],
        ),
      insertChallenge: (r) =>
        rows(
          'INSERT INTO member_email_change_requests(id,user_id,purpose,previous_email,new_email_canonical,code_hmac,auth_version,failed_attempts,expires_at,resend_after,reauthenticated_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          [
            r.id,
            r.user_id,
            'email_change',
            r.previous_email,
            r.new_email_canonical,
            r.code_hmac,
            r.auth_version,
            0,
            r.expires_at,
            r.resend_after,
            r.reauthenticated_at,
            r.created_at,
          ],
        ),
      challengeFailure: (user, id) =>
        rows(
          'UPDATE member_email_change_requests SET failed_attempts=failed_attempts+1 WHERE user_id=? AND id=?',
          [user, id],
        ),
      consumeChallenge: (user, id, now) =>
        rows('UPDATE member_email_change_requests SET consumed_at=? WHERE user_id=? AND id=?', [
          now,
          user,
          id,
        ]),
      changeEmail: (user, e) =>
        rows(
          'UPDATE users SET email=?,email_verified_at=UTC_TIMESTAMP(3),auth_version=auth_version+1,reset_token=NULL,reset_token_expiry=NULL WHERE id=?',
          [e, user],
        ),
      rate: async (key, window) => {
        await rows(
          'INSERT INTO member_security_rates(scope_hash,window_start,attempts) VALUES(?,?,1) ON DUPLICATE KEY UPDATE attempts=attempts+1',
          [key, window],
        );
        return Number(
          (
            await one(
              'SELECT attempts FROM member_security_rates WHERE scope_hash=? AND window_start=? FOR UPDATE',
              [key, window],
            )
          ).attempts,
        );
      },
      audit: async (user, action, reference) => {
        await rows(
          'INSERT INTO member_security_audit(user_id,action,reference_id,created_at) VALUES(?,?,?,UTC_TIMESTAMP(3))',
          [user, action, reference],
        );
        if(action==='email_changed')await require('./in-app-notifications').enqueueNotification(c,{userId:user,kind:'email_changed',reference,eventKey:'email-change:'+reference});
      },
      enqueue: (j) =>
        rows(
          'INSERT INTO member_mail_jobs(id,user_id,event_key,kind,challenge_id,payload_cipher,status,created_at) VALUES(?,?,?,?,?,?,?,?)',
          [
            j.id,
            j.user_id,
            j.event_key,
            j.kind,
            j.challenge_id,
            j.payload_cipher,
            'queued',
            j.created_at,
          ],
        ),
      mailJob: (id) => one('SELECT * FROM member_mail_jobs WHERE id=? FOR UPDATE', [id]),
      findMailJob: (id) =>
        one('SELECT user_id,challenge_id FROM member_mail_jobs WHERE id=?', [id]),
      mailStatus: (id, status) =>
        rows(
          "UPDATE member_mail_jobs SET status=?,payload_cipher=CASE WHEN ? IN ('sent','suppressed') THEN NULL ELSE payload_cipher END WHERE id=?",
          [status, status, id],
        ),
    };
  }
  return {
    read: view(pool),
    async transaction(work) {
      const c = await pool.getConnection();
      let commitStarted = false;
      try {
        await c.beginTransaction();
        const result = await work(view(c));
        commitStarted = true;
        await c.commit();
        return result;
      } catch (e) {
        try {
          await c.rollback();
        } catch {}
        if (commitStarted)
          throw Object.assign(new Error('操作結果尚未確認，請先查詢，不會自動重試'), {
            status: 503,
            code: 'COMMIT_UNKNOWN',
          });
        throw e;
      } finally {
        c.release();
      }
    },
  };
}
module.exports = { createMemberRepository };
