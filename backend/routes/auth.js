'use strict';
const express = require('express');
const crypto = require('node:crypto');
const { normalizeEmail } = require('../services/email-policy');
function queryWithIdentity(database, sql, args, callback) {
  if (!database || typeof database.getConnection !== 'function')
    return callback(Object.assign(Error('Login database identity unavailable'), { code: 'LOGIN_IDENTITY_UNAVAILABLE' }));
  database.getConnection((connectionError, connection) => {
    if (connectionError || !connection)
      return callback(connectionError || Error('Login database connection unavailable'));
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      try { connection.release(); } catch { /* A broken release must not create an unhandled rejection. */ }
    };
    const fail = error => {
      release();
      try { callback(error); } catch { /* The route owns its response and must not be invoked twice. */ }
    };
    connection.query(sql, args, (queryError, rows) => {
      if (queryError) {
        return fail(queryError);
      }
      connection.query('SELECT DATABASE() AS identity_db, @@server_uuid AS identity_server_uuid', [], (identityError, identityRows) => {
        const identity = identityRows?.[0];
        if (identityError || !identity || typeof identity.identity_db !== 'string' || !identity.identity_db ||
            typeof identity.identity_server_uuid !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity.identity_server_uuid)) {
          return fail(identityError || Error('Login database identity unavailable'));
        }
        if (rows?.[0]) Object.assign(rows[0], identity);
        Promise.resolve().then(() => callback(null, rows)).catch(fail).then(release, release);
      });
    });
  });
}
// Production handlers share an injectable database/mailer for real HTTP Mock tests.
function createAuthRouter({
  database: db,
  mailer: transporter,
  env = process.env,
  securityEnabled = () => env.MEMBER_SECURITY_ENABLED === 'true',
  verifyToken = require('../middleware/verifyToken'),
  lineVerifier = null,
}) {
  const app = express.Router();
  const verificationCodes = new Map();
  // 後台兩步驟驗證 (075): codes tried per admin (after the password was right), 10 per 15 minutes.
  const otpTries = require('../services/guest-buyers').limiter(10, 15 * 60 * 1000);
  // 登入紀錄 (075): best effort, never blocks signing in.
  const Logins = require('../services/login-events');
  const logLogin = (req, res, user, outcome, method = 'password') => typeof db.promise === 'function'
    ? Logins.record(db.promise(), { userId: user.id, outcome, method, req, res, env }) : Promise.resolve({ newDevice: false });
  const newDeviceAlert = (req, user, seen) => {
    if (!seen.newDevice || user.role !== 'admin' || !transporter || !user.email) return;
    const mail = Logins.newDeviceMail(user, req);
    transporter.sendMail({ from: `"${env.MAIL_FROM_NAME}"<${env.MAIL_FROM}>`, to: user.email, subject: mail.subject, html: mail.html })
      .catch((e) => console.error({ event: 'admin_new_device_mail_failed', code: e.code || 'UNKNOWN' }));
  };
  app.get('/me/login-events', verifyToken, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json(await Logins.recent(db.promise(), req.user.id, req)); }
    catch { res.status(503).json({ message: '登入紀錄暫時無法載入' }); }
  });
  app.use((req, res, next) => {
    if (
      req.method !== 'POST' ||
      !['/register', '/login', '/send-verification-code', '/verify-email'].includes(req.path)
    )
      return next();
    const email = normalizeEmail(req.body?.email);
    if (!email) return res.status(400).json({ message: 'Email 格式不正確或超過 254 字元' });
    req.body.email = email;
    if (['/register', '/login'].includes(req.path) && !require('../services/password-reset-token').validPassword(req.body.password))
      return res.status(400).json({ message: '密碼須至少 8 碼、最多 72 UTF-8 bytes，不限制大小寫或特殊符號組合。' });
    next();
  });
  app.post('/send-verification-code', async (req, res) => {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: '請輸入電子郵件',
      });
    }

    // 產生 6 位數驗證碼
    const code = crypto.randomInt(100000, 1000000).toString();

    // 儲存驗證碼，5 分鐘後過期
    verificationCodes.set(email, {
      code: code,
      expires: Date.now() + 5 * 60 * 1000,
      verified: false,
    });

    try {
      await transporter.sendMail({
        from: `"${env.MAIL_FROM_NAME}"<${env.MAIL_FROM}>`,
        to: email,
        subject: '會員註冊 Email 驗證碼',
        html: `
                <h2>會員註冊驗證</h2>

                <p>您好，您的電子郵件驗證碼是：</p>

                <h1>${code}</h1>

                <p>驗證碼 5 分鐘內有效。</p>

                <p>如果不是您本人操作，請忽略此信件。</p>
            `,
      });

      res.json({
        success: true,
        message: '驗證碼已寄出',
      });
    } catch (error) {
      console.error('Email 發送失敗:', error);

      // 寄信失敗就把驗證碼刪掉
      verificationCodes.delete(email);

      res.status(500).json({
        success: false,
        message: '驗證碼寄送失敗',
      });
    }
  });
  app.post('/verify-email', (req, res) => {
    const { email, code } = req.body;

    if (!email || !code) {
      return res.status(400).json({
        success: false,
        message: '請輸入 Email 和驗證碼',
      });
    }

    const data = verificationCodes.get(email);

    // 找不到驗證碼
    if (!data) {
      return res.status(400).json({
        success: false,
        message: '驗證碼不存在或已失效',
      });
    }

    // 驗證碼過期
    if (Date.now() > data.expires) {
      verificationCodes.delete(email);

      return res.status(400).json({
        success: false,
        message: '驗證碼已過期，請重新取得',
      });
    }

    // 驗證碼錯誤
    if (data.code !== code) {
      return res.status(400).json({
        success: false,
        message: '驗證碼錯誤',
      });
    }

    // 驗證成功
    data.verified = true;

    verificationCodes.set(email, data);

    res.json({
      success: true,
      message: 'Email 驗證成功',
    });
  });
  /** The version of 會員權益與條款 a new member agrees to (its 最後更新日期); change it whenever the terms change. */
  const MEMBER_TERMS_VERSION = '2026-12-27';
  const SIGNUP_SOURCES = ['friend', 'social', 'onsite', 'other']; // 親友介紹 / 社群媒體 / 現場體驗 / 其他 (086)
  app.post('/register', async (req, res) => {
    const { name, birthday, password, phone, email } = req.body;
    // 會員權益與條款＋隱私權政策 (083): registration needs the box ticked; the time and terms version are recorded.
    if (req.body.acceptTerms !== true) {
      return res.status(400).json({ success: false, field: 'acceptTerms', message: '請閱讀並勾選同意會員權益與條款及隱私權政策' });
    }

    // 檢查 Email 是否已驗證
    const verification = verificationCodes.get(email);

    if (!verification || !verification.verified || Date.now() > verification.expires) {
      return res.status(400).json({
        success: false,
        message: '請先完成電子郵件驗證',
      });
    }
    // Birthday and phone are optional on the form: a blank value is stored as NULL. Strict MySQL rejects ''
    // for a DATE column, which used to fail every registration that skipped the birthday.
    const optionalText = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
    const nameValue = optionalText(name);
    if (!nameValue) return res.status(400).json({ success: false, field: 'name', message: '請輸入姓名' });
    if (nameValue.length > 100) return res.status(400).json({ success: false, field: 'name', message: '姓名最多 100 字' });
    const birthdayValue = optionalText(birthday);
    const phoneValue = optionalText(phone);
    if (birthdayValue && !(/^\d{4}-\d{2}-\d{2}$/.test(birthdayValue) &&
        !Number.isNaN(Date.parse(birthdayValue + 'T00:00:00Z')) &&
        new Date(birthdayValue + 'T00:00:00Z').toISOString().slice(0, 10) === birthdayValue)) {
      return res.status(400).json({ success: false, field: 'birthday', message: '出生年月日格式不正確' });
    }
    if (phoneValue && phoneValue.length > 30) {
      return res.status(400).json({ success: false, field: 'phone', message: '手機號碼過長' });
    }
    // 註冊問卷 (086): 職業 optional; 得知管道 one of four (the form requires it; a client without it registers without one);
    // 其他 needs a short note.
    const occupationValue = optionalText(req.body.occupation);
    if (occupationValue && occupationValue.length > 50) return res.status(400).json({ success: false, field: 'occupation', message: '職業最多 50 字' });
    const sourceValue = optionalText(req.body.signupSource);
    if (sourceValue && !SIGNUP_SOURCES.includes(sourceValue)) return res.status(400).json({ success: false, field: 'signupSource', message: '請選擇得知管道' });
    const sourceNote = sourceValue === 'other' ? optionalText(req.body.signupSourceNote) : null;
    if (sourceValue === 'other' && !sourceNote) return res.status(400).json({ success: false, field: 'signupSourceNote', message: '請填寫其他得知管道' });
    if (sourceNote && sourceNote.length > 50) return res.status(400).json({ success: false, field: 'signupSourceNote', message: '其他得知管道最多 50 字' });
    const bcrypt = require('bcrypt');
    const hashPassword = await bcrypt.hash(password, 10);
    // Verified self-registration grants buyer membership, never a client-selected role.
    const acceptedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const values = [nameValue, birthdayValue, hashPassword, phoneValue, email, 'active'];
    // Newest schema first. Without 086 the answers are not kept; without 083 neither is the consent record
    // (the box was ticked all the same).
    // 088 adds registered_at (會員資料分析), the same moment as the consent.
    const attempts = [
      ["INSERT INTO users(name,birthday,password,phone,email,status,role,terms_accepted_at,terms_version,occupation,signup_source,signup_source_note,registered_at)VALUES(?,?,?,?,?,?,'member',?,?,?,?,?,?)",
        [...values, acceptedAt, MEMBER_TERMS_VERSION, occupationValue, sourceValue, sourceNote, acceptedAt], 'apply schema 088'],
      ["INSERT INTO users(name,birthday,password,phone,email,status,role,terms_accepted_at,terms_version,occupation,signup_source,signup_source_note)VALUES(?,?,?,?,?,?,'member',?,?,?,?,?)",
        [...values, acceptedAt, MEMBER_TERMS_VERSION, occupationValue, sourceValue, sourceNote], 'apply schema 086'],
      ["INSERT INTO users(name,birthday,password,phone,email,status,role,terms_accepted_at,terms_version)VALUES(?,?,?,?,?,?,'member',?,?)",
        [...values, acceptedAt, MEMBER_TERMS_VERSION], 'apply schema 083'],
      ["INSERT INTO users(name,birthday,password,phone,email,status,role)VALUES(?,?,?,?,?,?,'member')", values],
    ];
    const insert = (done, i = 0) => db.query(attempts[i][0], attempts[i][1], (err, result) => {
      if (err?.code !== 'ER_BAD_FIELD_ERROR' || i === attempts.length - 1) return done(err, result);
      console.warn('[register] users columns missing: ' + attempts[i][2]);
      insert(done, i + 1);
    });

    insert((err, result) => {
      if (err) {
        return res
          .status(err.code === 'ER_DUP_ENTRY' ? 409 : 500)
          .json({
            message:
              err.code === 'ER_DUP_ENTRY' ? '此信箱無法使用，請確認帳號或登入' : '註冊暫時無法完成',
          });
      }
      // 註冊完成後刪除驗證碼
      verificationCodes.delete(email);
      // 推薦好友 (075): a code from the shared link links this member to the referrer. Never fails the registration.
      // 顯示用會員號 (085): issued now; if this fails the worker gives one within 10 minutes. Never fails the registration.
      if (result?.insertId && typeof db.promise === 'function') require('../services/member-numbers').assign(db.promise(), result.insertId).catch((e) => console.warn('[register] member number:', e.code || e.message));
      if (req.body.referralCode && result?.insertId) require('../services/referrals').attach(db.promise(), result.insertId, req.body.referralCode).catch(() => {});
      res.json({
        success: true,
        message: '註冊成功',
      });
    });
  });
  const jwt = require('jsonwebtoken');
  const bcrypt = require('bcrypt');
  /** Signs the website session cookie (same claims for password and LINE login). */
  function issueSession(res, user, rememberMe, versionedSession) {
    const token = jwt.sign(
      {
        id: user.id,
        email: user.email,
        role: user.role,
        identity_db: user.identity_db,
        identity_server_uuid: user.identity_server_uuid,
        ...(versionedSession ? { auth_version: Number(user.auth_version) } : {}),
      },
      env.JWT_SECRET,
      {
        expiresIn: rememberMe ? '30d' : '2h',
      },
    );

    const cookieOptions = {
      httpOnly: true,
      secure: env.NODE_ENV === 'production',
      sameSite: env.NODE_ENV === 'production' ? 'none' : 'lax',
    };

    if (rememberMe) {
      cookieOptions.maxAge = 30 * 24 * 60 * 60 * 1000;
    }

    res.cookie('token', token, cookieOptions);
  }

  app.post('/login', (req, res) => {
    const { email, password, rememberMe } = req.body;

    const sql = securityEnabled()
      ? 'SELECT * FROM users WHERE email_canonical=?'
      : 'SELECT * FROM users WHERE email=?';

    queryWithIdentity(
      db,
      sql,
      [securityEnabled() && typeof email === 'string' ? email.trim().toLowerCase() : email],
      async (err, result) => {
        if (err) {
          if (res.headersSent) return;
          return res.status(503).json({ message: '登入服務暫時無法完成' });
        }

        if (result.length === 0) {
          return res.status(401).json({
            message: '帳號不存在',
          });
        }

        const user = result[0];

        const checkPassword = await bcrypt.compare(password, user.password);

        if (!checkPassword) {
          await logLogin(req, res, user, 'bad_password');
          return res.status(401).json({
            message: '帳號或密碼錯誤',
          });
        }

        if (user.status === 'disabled') {
          await logLogin(req, res, user, 'disabled');
          return res.status(403).json({
            message: '帳號已停權，請聯絡管理員',
          });
        }

        if (user.is_deleted === 1) {
          return res.status(403).json({
            message: '帳號或密碼錯誤',
          });
        }

        const versionedSession = securityEnabled();
        if (
          versionedSession &&
          (!Number.isSafeInteger(Number(user.auth_version)) || user.auth_version == null)
        )
          return res.status(503).json({ message: '會員安全資料結構尚未準備完成' });
        // 後台兩步驟驗證 (075): an admin who turned it on also gives the authenticator code (or a 備用碼).
        if (user.role === 'admin' && typeof db.promise === 'function') {
          if (req.body.otp && !otpTries(String(user.id))) return res.status(429).json({ code: 'OTP_RATE_LIMITED', message: '驗證碼嘗試次數過多，請 15 分鐘後再試' });
          let otp;
          try { otp = await require('../services/admin-totp').check(db.promise(), user.id, req.body.otp, env); }
          catch (e) { console.error({ event: 'admin_totp_check_failed', code: e.code || 'UNKNOWN' }); return res.status(503).json({ message: '兩步驟驗證暫時無法完成，請稍後再試' }); }
          if (otp.required && !otp.ok) {
            const asked = typeof req.body.otp === 'string' && req.body.otp.trim();
            if (asked) await logLogin(req, res, user, 'bad_code');
            return res.status(401).json({ code: asked ? 'OTP_INVALID' : 'OTP_REQUIRED', otpRequired: true,
              message: asked ? '驗證碼不正確，請重新輸入' : '請輸入驗證器 App 上的 6 位數驗證碼' });
          }
        }
        issueSession(res, user, rememberMe, versionedSession);
        newDeviceAlert(req, user, await logLogin(req, res, user, 'ok'));

        res.json({
          message: '登入成功',
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: user.role,
          },
        });
      },
    );
  });

  app.get('/me', verifyToken, (req, res) => {
    // 會員等級 (084): tier (white / blue / red) for the storefront's tier-only offers; a database without 084 reads without it.
    const sql = (tier) => `
        SELECT id, name, email, phone, role${tier ? ', tier' : ''}
        FROM users
        WHERE id = ?
          AND is_deleted = 0
          AND status != 'disabled'
    `;
    const read = (done) => db.query(sql(true), [req.user.id], (err, result) => {
      if (err?.code === 'ER_BAD_FIELD_ERROR') return db.query(sql(false), [req.user.id], done);
      done(err, result);
    });

    read((err, result) => {
      if (err) {
        return res.status(500).json({
          message: '資料庫錯誤',
        });
      }

      if (result.length === 0) {
        return res.status(401).json({
          message: '使用者不存在',
        });
      }

      // A guest buyer's placeholder e-mail is never shown or used as a contact address.
      const user = result[0];
      res.json({
        user: user.role === 'guest' ? { ...user, email: '' } : user,
      });
    });
  });
  app.post('/logout', (req, res) => {
    res.clearCookie('token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
    });

    res.json({
      message: '登出成功',
    });
  });

  // ---- LINE one-tap login (LIFF member entrance) ----
  // A member who has bound LINE (官網會員中心 → LINE 綁定) can sign in from the LINE app with the
  // LIFF ID token, verified by LINE. Admin accounts must use Email and password.
  const lineMemberLiff = () => {
    const id = env.LINE_LIFF_MEMBER_ID || '', channel = env.LINE_LIFF_CHANNEL_ID || '';
    return env.LINE_LIFF_LOGIN_ENABLED === 'true' && /^\d{5,20}-[A-Za-z0-9_-]+$/.test(id) && /^\d{5,20}$/.test(channel) && id.split('-')[0] === channel
      ? { liffId: id, channelId: channel } : null;
  };
  app.get('/line-login/capabilities', (_req, res) => {
    const cfg = lineMemberLiff();
    res.set('Cache-Control', 'no-store');
    res.json({ enabled: !!cfg, liffId: cfg ? cfg.liffId : null, bindingEnabled: require('../services/line').settings().enabled });
  });
  app.post('/line-login', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const cfg = lineMemberLiff();
    if (!cfg) return res.status(503).json({ code: 'LINE_LOGIN_DISABLED', message: 'LINE 登入尚未開放' });
    let lineUserId;
    try {
      const verify = lineVerifier || require('../services/line-liff-booking').createVerifier({ channelId: cfg.channelId, approved: true });
      lineUserId = await verify(req.body?.idToken);
    } catch (e) {
      return res.status(e.status === 401 ? 401 : 503).json({ code: e.status === 401 ? 'LIFF_TOKEN_INVALID' : 'LIFF_VERIFICATION_UNAVAILABLE',
        message: e.status === 401 ? 'LINE 身分驗證失敗，請重新開啟頁面' : 'LINE 身分驗證暫時無法完成，請稍後再試' });
    }
    queryWithIdentity(
      db,
      'SELECT u.* FROM users u JOIN line_bindings b ON b.user_id=u.id WHERE b.line_user_id=? AND b.consent_at IS NOT NULL',
      [lineUserId],
      async (err, result) => {
        if (res.headersSent) return;
        if (err) return res.status(503).json({ message: '登入服務暫時無法完成' });
        const user = result?.[0];
        if (!user) return res.status(404).json({ code: 'LINE_NOT_BOUND', message: '這個 LINE 帳號尚未綁定會員' });
        if (user.status === 'disabled' || user.is_deleted === 1) return res.status(403).json({ code: 'ACCOUNT_UNAVAILABLE', message: '帳號已停用，請聯絡客服' });
        if (user.role !== 'member') return res.status(403).json({ code: 'LINE_LOGIN_MEMBERS_ONLY', message: '管理員請使用 Email 與密碼登入' });
        const versionedSession = securityEnabled();
        if (versionedSession && (!Number.isSafeInteger(Number(user.auth_version)) || user.auth_version == null))
          return res.status(503).json({ message: '會員安全資料結構尚未準備完成' });
        issueSession(res, user, false, versionedSession);
        await logLogin(req, res, user, 'ok', 'line');
        res.json({ message: '登入成功', user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role } });
      },
    );
  });

  // ---- 訪客結帳 (guest checkout): see services/guest-buyers.js ----
  const Guest = require('../services/guest-buyers');
  const guestStarts = Guest.limiter(10, 60 * 60 * 1000),
    guestAccess = Guest.limiter(20, 60 * 60 * 1000),
    guestMails = Guest.limiter(5, 60 * 60 * 1000);
  const clientKey = (req) => String(req.ip || req.socket?.remoteAddress || 'unknown');
  function guestSession(res, id) {
    queryWithIdentity(db, 'SELECT * FROM users WHERE id=? AND role=? AND is_deleted=0', [id, Guest.ROLE], (err, result) => {
      if (res.headersSent) return;
      const user = result?.[0];
      if (err || !user) return res.status(503).json({ code: 'GUEST_SESSION_UNAVAILABLE', message: '訪客結帳暫時無法使用，請稍後再試' });
      const versionedSession = securityEnabled();
      if (versionedSession && (!Number.isSafeInteger(Number(user.auth_version)) || user.auth_version == null))
        return res.status(503).json({ message: '會員安全資料結構尚未準備完成' });
      issueSession(res, user, false, versionedSession);
      res.json({ user: { id: user.id, name: user.name, email: '', phone: user.phone, role: user.role } });
    });
  }
  // Start a guest checkout: creates the guest buyer and signs the browser in as that buyer (2 h session).
  app.post('/guest-checkout/session', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (env.GUEST_CHECKOUT_ENABLED === 'false') return res.status(503).json({ code: 'GUEST_CHECKOUT_DISABLED', message: '目前未開放訪客結帳，請登入會員' });
    if (!guestStarts(clientKey(req))) return res.status(429).json({ code: 'GUEST_RATE_LIMITED', message: '操作過於頻繁，請稍後再試' });
    let hash;
    try { hash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10); } catch { return res.status(503).json({ message: '訪客結帳暫時無法使用' }); }
    db.query("INSERT INTO users(name,email,password,role,status) VALUES(?,?,?,?,'active')",
      [Guest.guestName(req.body?.name), Guest.guestEmail(), hash, Guest.ROLE], (err, result) => {
        if (err || !result?.insertId) return res.status(503).json({ code: 'GUEST_SESSION_UNAVAILABLE', message: '訪客結帳暫時無法使用，請稍後再試' });
        guestSession(res, result.insertId);
      });
  });
  // Back from the order e-mail: the link token signs the browser in as that guest buyer again.
  app.post('/guest-checkout/access', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!guestAccess(clientKey(req))) return res.status(429).json({ code: 'GUEST_RATE_LIMITED', message: '操作過於頻繁，請稍後再試' });
    const token = req.body?.token;
    if (!Guest.validAccessToken(token)) return res.status(400).json({ code: 'GUEST_LINK_INVALID', message: '訂單連結不正確或已失效' });
    db.query('SELECT id FROM users WHERE reset_token=? AND role=? AND is_deleted=0 AND reset_token_expiry>UTC_TIMESTAMP(3)',
      [Guest.storedAccess(token), Guest.ROLE], (err, rows) => {
        if (err) return res.status(503).json({ message: '查詢暫時無法完成' });
        if (!rows?.[0]) return res.status(404).json({ code: 'GUEST_LINK_INVALID', message: '訂單連結不正確或已失效' });
        guestSession(res, rows[0].id);
      });
  });
  // Right after a guest order: e-mail the order, transfer instructions and a fresh access link to the order e-mail.
  app.post('/guest-checkout/orders/:id/mail', verifyToken, (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.user?.role !== Guest.ROLE) return res.status(403).json({ code: 'GUEST_ONLY', message: '僅限訪客訂單' });
    if (!/^[1-9][0-9]{0,18}$/.test(String(req.params.id))) return res.status(404).json({ message: '找不到訂單' });
    if (!guestMails(String(req.user.id))) return res.status(429).json({ code: 'GUEST_RATE_LIMITED', message: '寄送過於頻繁，請稍後再試' });
    db.query("SELECT o.id,o.receiver_name,o.receiver_email,o.total_amount,o.payment_method,DATE_FORMAT(t.payment_due_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS due_at FROM orders o LEFT JOIN commerce_order_terms t ON t.order_id=o.id WHERE o.id=? AND o.user_id=?",
      [req.params.id, req.user.id], (err, rows) => {
        const order = rows?.[0];
        if (err) return res.status(503).json({ message: '寄送暫時無法完成' });
        if (!order || !order.receiver_email) return res.status(404).json({ message: '找不到訂單' });
        db.query('SELECT product_name_snapshot AS name,sku_label_snapshot AS label,quantity FROM order_items WHERE order_id=? ORDER BY id', [order.id], (itemErr, items) => {
          if (itemErr) return res.status(503).json({ message: '寄送暫時無法完成' });
          const token = Guest.newAccessToken();
          db.query('UPDATE users SET reset_token=?,reset_token_expiry=UTC_TIMESTAMP(3)+INTERVAL ? DAY WHERE id=? AND role=?',
            [Guest.storedAccess(token), Guest.ACCESS_DAYS, req.user.id, Guest.ROLE], async (updateErr) => {
              if (updateErr) return res.status(503).json({ message: '寄送暫時無法完成' });
              const origin = String(env.FRONTEND_URL || req.get('origin') || '').replace(/\/+$/, '');
              order.order_no = await require('../services/order-numbers').numberOf(db.promise(), order.id);
              const mail = Guest.orderMail({ order, items: items || [], dueAt: order.due_at,
                instructions: require('../services/commerce-policy').transferInstructions(env), link: origin + '/guest-order?t=' + token + '&o=' + order.id });
              try {
                await transporter.sendMail({ from: `"${env.MAIL_FROM_NAME}"<${env.MAIL_FROM}>`, to: order.receiver_email, subject: mail.subject, html: mail.html });
                res.json({ sent: true, to: order.receiver_email });
              } catch (e) {
                console.error('Guest order mail failed:', e?.code || e?.message);
                res.status(503).json({ code: 'GUEST_MAIL_FAILED', message: '訂單確認信寄送失敗，請記下訂單編號並聯絡客服' });
              }
            });
        });
      });
  });

  return app;
}
module.exports = { createAuthRouter };
