const crypto = require('crypto');
module.exports = (req, res, next) => {
  if (req.method === 'GET' && req.path === '/csrf-token') {
    const token = /^[a-f0-9]{64}$/.test(req.cookies?.csrf || '')
      ? req.cookies.csrf
      : crypto.randomBytes(32).toString('hex');
    res.cookie('csrf', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
    });
    res.set('Cache-Control', 'no-store');
    return res.json({ token });
  }
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const cookie = req.cookies?.csrf,
    header = req.get('X-CSRF-Token');
  if (
    !cookie ||
    !header ||
    !/^[a-f0-9]{64}$/.test(cookie) ||
    !/^[a-f0-9]{64}$/.test(header) ||
    !crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(header))
  )
    return res.status(403).json({ message: 'CSRF 驗證失敗，請重新整理頁面' });
  next();
};
