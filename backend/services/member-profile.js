'use strict';
const crypto = require('node:crypto');
const v = require('./member-validation');
const { createMemberMailJobs } = require('./member-mail-jobs');
const dto = (a) => ({
  id: Number(a.id),
  version: Number(a.version),
  isDefault: !!a.is_default,
  recipientName: a.recipient_name,
  phone: a.phone,
  county: a.county,
  district: a.district,
  detail: a.address_detail,
  postalCode: a.postal_code,
  dataVersion: a.address_data_version,
});
const problem = (code, message, status = 400) => ({ problem: { code, message, status } });
const ms = 60000;
function createMemberService({
  repository,
  comparePassword,
  emailCrypto,
  mailer,
  now = () => Date.now(),
}) {
  async function tx(context, work) {
    const result = await repository.transaction(async (r) => {
      const user = await r.lockUser(context.userId);
      if (!user || user.is_deleted || user.status === 'disabled')
        v.fail('SESSION_INVALID', '請重新登入', 401);
      if (user.auth_version === undefined || user.auth_version === null)
        v.fail('MEMBER_SCHEMA_UNAVAILABLE', '會員安全 Schema 尚未準備完成', 503);
      if (
        !Number.isSafeInteger(context.authVersion) ||
        Number(user.auth_version) !== context.authVersion
      )
        v.fail('SESSION_INVALID', '登入已失效，請重新登入', 401);
      return work(r, user);
    });
    if (result?.problem) throw Object.assign(new Error(result.problem.message), result.problem);
    return result;
  }
  async function addressRow(r, user, id, expected) {
    const row = await r.lockAddress(user, id);
    if (!row) v.fail('ADDRESS_NOT_FOUND', '找不到地址', 404);
    if (expected !== undefined && Number(row.version) !== expected)
      v.fail('ADDRESS_CONFLICT', '地址版本已變更，請重新核對', 409);
    return row;
  }
  async function rate(r, context, target) {
    const bucket = new Date(Math.floor(now() / (60 * ms)) * 60 * ms);
    const scopes = [
      ['user', String(context.userId), 5],
      ['email', target, 5],
      ['ip', context.ip || 'unknown', 20],
    ];
    // Stable sorting prevents cross-user/email/IP counter deadlocks.
    const values = scopes
      .map(([scope, value, max]) => ({ key: emailCrypto.mac('rate', scope, value), max }))
      .sort((a, b) => a.key.localeCompare(b.key));
    let exceeded = false;
    for (const { key, max } of values) if ((await r.rate(key, bucket)) > max) exceeded = true;
    return exceeded;
  }
  function requireCrypto() {
    if (!emailCrypto) v.fail('MEMBER_KEYS_UNAVAILABLE', '會員安全設定未完成', 503);
  }
  function usable(c, user, time) {
    return (
      c &&
      c.purpose === 'email_change' &&
      !c.consumed_at &&
      !c.invalidated_at &&
      Number(c.auth_version) === Number(user.auth_version) &&
      c.previous_email === user.email &&
      new Date(c.expires_at).getTime() > time &&
      c.failed_attempts < 5
    );
  }
  async function issue(r, user, newEmail, reauthenticatedAt) {
    const time = now(),
      id = crypto.randomUUID(),
      code = emailCrypto.code();
    const row = {
      id,
      user_id: user.id,
      previous_email: user.email,
      new_email_canonical: newEmail,
      auth_version: Number(user.auth_version),
      code_hmac: emailCrypto.mac(
        'email_change',
        id,
        user.id,
        newEmail,
        Number(user.auth_version),
        code,
      ),
      expires_at: new Date(time + 10 * ms),
      resend_after: new Date(time + ms),
      reauthenticated_at: new Date(reauthenticatedAt),
      created_at: new Date(time),
    };
    await r.invalidateChallenges(user.id);
    await r.insertChallenge(row);
    const jobId = crypto.randomUUID();
    await r.enqueue({
      id: jobId,
      user_id: user.id,
      event_key: 'email-code:' + id,
      kind: 'email_change_code',
      challenge_id: id,
      payload_cipher: emailCrypto.seal(jobId, {
        to: newEmail,
        expiresAt: row.expires_at.toISOString(),
      }),
      created_at: new Date(time),
    });
    await r.audit(user.id, 'email_change_requested', id);
    return {
      challengeId: id,
      expiresAt: row.expires_at.toISOString(),
      resendAt: row.resend_after.toISOString(),
      delivery: { jobId, code },
    };
  }
  async function finishIssue(result) {
    const { delivery, ...summary } = result;
    // The code exists only in this call's memory, not in the durable job. A crash
    // cannot replay it: the member must explicitly request a fresh challenge.
    let deliveryStatus = 'uncertain';
    try {
      deliveryStatus = (
        await createMemberMailJobs({ repository, emailCrypto, now }).deliverOne(
          delivery.jobId,
          mailer,
          delivery.code,
        )
      ).status;
    } catch {}
    delivery.code = '';
    return {
      ...summary,
      deliveryStatus:
        deliveryStatus === 'sent'
          ? 'sent'
          : deliveryStatus === 'suppressed'
            ? 'suppressed'
            : 'uncertain',
    };
  }
  return {
    /** 基本資料 as stored: name, phone and birthday (the session copy has no birthday). */
    getProfile: (context) =>
      tx(context, async (r, user) => {
        const p = await r.profile(user.id);
        const memberNo = r.memberNo ? await r.memberNo(user.id) : null;
        return { name: p?.name ?? '', phone: p?.phone ?? '', birthday: p?.birthday || null, memberNo };
      }),
    async updateProfile(context, body) {
      const p = v.profile(body);
      return tx(context, async (r, user) => {
        await r.updateProfile(user.id, p);
        return p;
      });
    },
    listAddresses: (context) =>
      tx(context, async (r, user) => (await r.listAddresses(user.id)).map(dto)),
    async createAddress(context, body, key) {
      const a = v.address(body);
      v.requestKey(key);
      const digest = v.hash(a);
      return tx(context, async (r, user) => {
        const old = await r.addressRequest(user.id, key);
        if (old) {
          if (old.payload_hash !== digest)
            v.fail('REQUEST_CONFLICT', '同一請求不可用於不同地址', 409);
          return typeof old.result_json === 'string'
            ? JSON.parse(old.result_json)
            : old.result_json;
        }
        const count = await r.countAddresses(user.id);
        if (count >= 10) v.fail('ADDRESS_LIMIT', '最多可儲存 10 筆地址', 409);
        const id = await r.insertAddress(user.id, a);
        if (count === 0) await r.setDefault(user.id, id);
        const result = dto(
          (await r.listAddresses(user.id)).find((a) => Number(a.id) === Number(id)),
        );
        await r.saveAddressRequest(user.id, key, digest, result);
        return result;
      });
    },
    async addressRequest(context, key) {
      v.requestKey(key);
      return tx(context, async (r, user) => {
        const old = await r.addressRequest(user.id, key);
        return old
          ? {
              status: 'committed',
              address:
                typeof old.result_json === 'string' ? JSON.parse(old.result_json) : old.result_json,
            }
          : { status: 'not_found' };
      });
    },
    async updateAddress(context, id, body) {
      id = v.id(id);
      const a = v.address(body, true),
        expected = v.version(body.expectedVersion);
      return tx(context, async (r, user) => {
        await addressRow(r, user.id, id, expected);
        await r.updateAddress(user.id, id, a, expected);
        return dto((await r.listAddresses(user.id)).find((a) => Number(a.id) === id));
      });
    },
    async deleteAddress(context, id, body) {
      id = v.id(id);
      v.fields(body, ['expectedVersion']);
      const expected = v.version(body.expectedVersion);
      return tx(context, async (r, user) => {
        await addressRow(r, user.id, id, expected);
        await r.clearDefault(user.id, id);
        await r.deleteAddress(user.id, id);
        return { deleted: true };
      });
    },
    async setDefault(context, id, body) {
      id = v.id(id);
      v.fields(body, ['expectedVersion']);
      const expected = v.version(body.expectedVersion);
      return tx(context, async (r, user) => {
        await addressRow(r, user.id, id, expected);
        const old = await r.defaultAddress(user.id);
        if (Number(old?.address_id) !== id) {
          if (old) await r.bumpAddress(user.id, old.address_id);
          await r.setDefault(user.id, id);
          await r.bumpAddress(user.id, id);
        }
        return { updated: true };
      });
    },
    async startEmail(context, body) {
      requireCrypto();
      v.fields(body, ['newEmail', 'password']);
      const target = v.email(body.newEmail);
      const password = body.password;
      if (
        typeof password !== 'string' ||
        !password.length ||
        Buffer.byteLength(password, 'utf8') > 72
      )
        v.fail('VERIFICATION_FAILED', '身分驗證未完成');
      return tx(context, async (r, user) => {
        if (await rate(r, context, target))
          return problem('RATE_LIMIT', '操作太頻繁，請稍後再試', 429);
        if (!(await comparePassword(password, user.password)))
          return problem('VERIFICATION_FAILED', '身分驗證未完成');
        const owner = await r.emailOwner(target);
        if (owner || String(user.email).trim().toLowerCase() === target)
          return problem('EMAIL_UNAVAILABLE', '新信箱無法使用', 409);
        // Separate starts cannot bypass the one-minute resend interval.
        const previous = await r.latestChallenge(user.id);
        if (previous && new Date(previous.resend_after).getTime() > now())
          return problem('RATE_LIMIT', '請稍候再寄送', 429);
        return issue(r, user, target, now());
      }).then(finishIssue);
    },
    async resendEmail(context, id) {
      requireCrypto();
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))
        v.fail('CHALLENGE_INVALID', '驗證未完成');
      return tx(context, async (r, user) => {
        const c = await r.challenge(user.id, id);
        if (
          !usable(c, user, now()) ||
          new Date(c.reauthenticated_at).getTime() + 30 * ms < now() + 10 * ms
        )
          return problem('CHALLENGE_EXPIRED', '驗證已過期，請重新確認密碼', 410);
        if (await rate(r, context, c.new_email_canonical))
          return problem('RATE_LIMIT', '操作太頻繁，請稍後再試', 429);
        if (new Date(c.resend_after).getTime() > now())
          return problem('RATE_LIMIT', '請稍候再寄送', 429);
        return issue(r, user, c.new_email_canonical, c.reauthenticated_at);
      }).then(finishIssue);
    },
    async verifyEmail(context, id, body) {
      requireCrypto();
      v.fields(body, ['code']);
      if (
        typeof id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(id) ||
        typeof body.code !== 'string' ||
        !/^\d{8}$/.test(body.code)
      )
        v.fail('VERIFICATION_FAILED', '驗證碼格式不正確');
      return tx(context, async (r, user) => {
        const c = await r.challenge(user.id, id);
        if (!usable(c, user, now()))
          return problem('CHALLENGE_EXPIRED', '驗證已過期或失效，請重新申請', 410);
        const expected = emailCrypto.mac(
          'email_change',
          c.id,
          user.id,
          c.new_email_canonical,
          Number(user.auth_version),
          body.code,
        );
        if (!emailCrypto.matches(c.code_hmac, expected)) {
          await r.challengeFailure(user.id, id);
          return problem('VERIFICATION_FAILED', '驗證碼不正確');
        }
        if (await r.emailOwner(c.new_email_canonical))
          return problem('EMAIL_UNAVAILABLE', '新信箱無法使用', 409);
        await r.changeEmail(user.id, c.new_email_canonical);
        await r.consumeChallenge(user.id, id, new Date(now()));
        await r.invalidateChallenges(user.id);
        await r.audit(user.id, 'email_changed', id);
        const jobId = crypto.randomUUID();
        await r.enqueue({
          id: jobId,
          user_id: user.id,
          event_key: 'email-old-notice:' + id,
          kind: 'email_changed_notice',
          challenge_id: null,
          payload_cipher: emailCrypto.seal(jobId, {
            to: c.previous_email,
            changedAt: new Date(now()).toISOString(),
          }),
          created_at: new Date(now()),
        });
        return { verified: true, email: c.new_email_canonical, sessionInvalidated: true };
      }).catch((e) => {
        if (e.code === 'ER_DUP_ENTRY') v.fail('EMAIL_UNAVAILABLE', '新信箱無法使用', 409);
        throw e;
      });
    },
  };
}
module.exports = { createMemberService };
