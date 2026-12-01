'use strict';
const jwt = require('jsonwebtoken');
const securityEnabled = () => process.env.MEMBER_SECURITY_ENABLED === 'true';
function createVerifyToken({
  database = null,
  verify = jwt.verify,
  enabled = securityEnabled,
  secret = () => process.env.JWT_SECRET,
} = {}) {
  return function verifyToken(req, res, next) {
    const token = req.cookies?.token;
    if (!token) return res.status(401).json({ message: '請先登入' });
    verify(token, secret(), (error, claims) => {
      if (error || !claims || !Number.isSafeInteger(Number(claims.id)))
        return res.status(401).json({ message: '登入已過期或無效' });
      const guarded = enabled();
      (database || require('../db')).query(
        guarded
          ? 'SELECT status, is_deleted, role, auth_version FROM users WHERE id = ?'
          : 'SELECT status, is_deleted, role FROM users WHERE id = ?',
        [claims.id],
        (dbError, rows) => {
          if (dbError) return res.status(503).json({ message: '登入驗證暫時無法完成' });
          const user = rows[0];
          if (!user) return res.status(401).json({ message: '請重新登入' });
          if (user.is_deleted === 1) return res.status(403).json({ message: '帳號不存在' });
          if (user.status === 'disabled') {
            res.set('X-Account-Disabled', 'true');
            return res.status(403).json({ message: '帳號已停權' });
          }
          if (
            guarded &&
            (!Number.isSafeInteger(claims.auth_version) ||
              claims.auth_version < 0 ||
              user.auth_version == null ||
              Number(user.auth_version) !== claims.auth_version)
          )
            return res
              .status(401)
              .json({ code: 'SESSION_INVALID', message: '登入已失效，請重新登入' });
          req.user = {
            ...claims,
            role: user.role,
            auth_version: guarded ? Number(user.auth_version) : 0,
          };
          next();
        },
      );
    });
  };
}
module.exports = createVerifyToken();
module.exports.createVerifyToken = createVerifyToken;
module.exports.securityEnabled = securityEnabled;
