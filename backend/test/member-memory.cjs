'use strict';
// Serial memory transactions validate service behavior, not InnoDB row locks.
const { createMemberService } = require('../services/member-profile');
const { createEmailCrypto } = require('../services/member-email-crypto');
const crypto = require('node:crypto'),
  bcrypt = require('bcrypt');
function fixture() {
  let state = {
    users: [1, 2].map((id) => ({
      id,
      name: 'Synthetic',
      phone: '0912345678',
      email: `member${id}@example.test`,
      password: bcrypt.hashSync('synthetic-password', 4),
      status: 'active',
      is_deleted: 0,
      auth_version: 0,
    })),
    addresses: [],
    defaults: [],
    requests: [],
    challenges: [],
    rates: [],
    audit: [],
    jobs: [],
    bindings: [{ user_id: 1, line_user_id: 'SYNTHETIC_BINDING' }],
  };
  let tail = Promise.resolve(),
    clock = Date.parse('2026-10-22T00:00:00Z'),
    failAt = '',
    commitUnknown = false;
  const traces = [];
  const raw = {
    async lockUser(id) {
      traces.push(['user', id]);
      return state.users.find((u) => u.id === id);
    },
    async profile(id) {
      const u = state.users.find((x) => x.id === id);
      return u && { name: u.name, phone: u.phone, birthday: u.birthday ?? null };
    },
    async memberNo(id) {
      return state.users.find((x) => x.id === id)?.member_no ?? null;
    },
    async updateProfile(id, p) {
      Object.assign(
        state.users.find((u) => u.id === id),
        p,
      );
    },
    async listAddresses(user) {
      return state.addresses
        .filter((a) => a.user_id === user)
        .map((a) => ({
          ...a,
          is_default: state.defaults.some((d) => d.user_id === user && d.address_id === a.id),
        }));
    },
    async lockAddress(user, id) {
      traces.push(['address', id]);
      return state.addresses.find((a) => a.user_id === user && a.id === id);
    },
    async countAddresses(user) {
      return state.addresses.filter((a) => a.user_id === user).length;
    },
    async insertAddress(user, a) {
      const id = Math.max(0, ...state.addresses.map((a) => a.id)) + 1;
      state.addresses.push({
        id,
        user_id: user,
        recipient_name: a.recipientName,
        phone: a.phone,
        county: a.county,
        district: a.district,
        address_detail: a.detail,
        postal_code: a.postalCode,
        address_data_version: a.dataVersion,
        version: 1,
      });
      return id;
    },
    async updateAddress(user, id, a, version) {
      const row = state.addresses.find(
        (a) => a.user_id === user && a.id === id && a.version === version,
      );
      Object.assign(row, {
        recipient_name: a.recipientName,
        phone: a.phone,
        county: a.county,
        district: a.district,
        address_detail: a.detail,
        postal_code: a.postalCode,
        address_data_version: a.dataVersion,
        version: version + 1,
      });
    },
    async defaultAddress(user) {
      return state.defaults.find((d) => d.user_id === user);
    },
    async setDefault(user, id) {
      const old = state.defaults.find((d) => d.user_id === user);
      if (old) old.address_id = id;
      else state.defaults.push({ user_id: user, address_id: id });
    },
    async bumpAddress(user, id) {
      state.addresses.find((a) => a.user_id === user && a.id === id).version++;
    },
    async clearDefault(user, id) {
      state.defaults = state.defaults.filter((d) => !(d.user_id === user && d.address_id === id));
    },
    async deleteAddress(user, id) {
      state.addresses = state.addresses.filter((a) => !(a.user_id === user && a.id === id));
    },
    async addressRequest(user, key) {
      return state.requests.find((r) => r.user_id === user && r.key === key);
    },
    async saveAddressRequest(user, key, payload_hash, result) {
      state.requests.push({
        user_id: user,
        key,
        payload_hash,
        result_json: JSON.stringify(result),
      });
    },
    async emailOwner(email) {
      return state.users.find((u) => u.email.trim().toLowerCase() === email);
    },
    async challenge(user, id) {
      return state.challenges.find((c) => c.user_id === user && c.id === id);
    },
    async latestChallenge(user) {
      return state.challenges.filter((c) => c.user_id === user).at(-1);
    },
    async invalidateChallenges(user) {
      for (const c of state.challenges)
        if (c.user_id === user && !c.consumed_at && !c.invalidated_at)
          c.invalidated_at = new Date(clock);
    },
    async insertChallenge(row) {
      state.challenges.push({
        ...structuredClone(row),
        purpose: 'email_change',
        failed_attempts: 0,
      });
    },
    async challengeFailure(user, id) {
      state.challenges.find((c) => c.user_id === user && c.id === id).failed_attempts++;
    },
    async consumeChallenge(user, id, now) {
      state.challenges.find((c) => c.user_id === user && c.id === id).consumed_at = now;
    },
    async changeEmail(user, email) {
      if (state.users.some((u) => u.id !== user && u.email.toLowerCase() === email))
        throw Object.assign(Error('synthetic collision'), { code: 'ER_DUP_ENTRY' });
      const u = state.users.find((u) => u.id === user);
      u.email = email;
      u.reset_token = null;
      u.reset_token_expiry = null;
      u.email_verified_at = new Date(clock);
      u.auth_version++;
    },
    async rate(key, window) {
      let r = state.rates.find((r) => r.key === key && r.window === window.toISOString());
      if (!r) {
        r = { key, window: window.toISOString(), attempts: 0 };
        state.rates.push(r);
      }
      return ++r.attempts;
    },
    async audit(user, action, reference) {
      state.audit.push({ user, action, reference });
    },
    async enqueue(job) {
      state.jobs.push({ ...job, status: 'queued' });
    },
    async mailJob(id) {
      return state.jobs.find((j) => j.id === id);
    },
    async findMailJob(id) {
      return state.jobs.find((j) => j.id === id);
    },
    async mailStatus(id, status) {
      const j = state.jobs.find((j) => j.id === id);
      j.status = status;
      if (['sent', 'suppressed'].includes(status)) j.payload_cipher = null;
    },
  };
  const view = new Proxy(raw, {
    get(target, key) {
      const method = target[key];
      return async (...args) => {
        if (failAt === key) throw Error('synthetic injected failure');
        return method(...args);
      };
    },
  });
  const repository = {
    read: view,
    async transaction(work) {
      let release;
      const before = tail;
      tail = new Promise((r) => (release = r));
      await before;
      const snapshot = structuredClone(state);
      let committed = false;
      try {
        const result = await work(view);
        committed = true;
        if (commitUnknown) {
          commitUnknown = false;
          throw Object.assign(Error('synthetic lost ack'), { status: 503, code: 'COMMIT_UNKNOWN' });
        }
        return result;
      } catch (e) {
        if (!committed) state = snapshot;
        throw e;
      } finally {
        release();
      }
    },
  };
  const emailCrypto = createEmailCrypto(crypto.randomBytes(32), crypto.randomBytes(32));
  const mails = [];
  let failMail = false;
  const mailer = {
    async sendMail(message) {
      mails.push(message);
      if (failMail) throw Error('synthetic SMTP timeout');
      return { accepted: [message.to] };
    },
  };
  const service = createMemberService({
    repository,
    emailCrypto,
    mailer,
    comparePassword: bcrypt.compare,
    now: () => clock,
  });
  return {
    service,
    repository,
    emailCrypto,
    traces,
    mails,
    mailer,
    failMail: () => (failMail = true),
    get state() {
      return state;
    },
    now: () => clock,
    advance: (milliseconds) => (clock += milliseconds),
    fail: (method) => (failAt = method),
    unknownCommit: () => (commitUnknown = true),
    context: (userId = 1) => ({ userId, authVersion: 0, ip: '192.0.2.10' }),
    code: (id) => {
      const c = state.challenges.find((c) => c.id === id);
      return mails
        .map((m) => m.text.match(/\b\d{8}\b/)?.[0])
        .find(
          (code) =>
            code &&
            emailCrypto.matches(
              c.code_hmac,
              emailCrypto.mac(
                'email_change',
                c.id,
                c.user_id,
                c.new_email_canonical,
                c.auth_version,
                code,
              ),
            ),
        );
    },
  };
}
module.exports = { fixture };
